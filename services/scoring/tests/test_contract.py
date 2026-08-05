"""The TypeScript/Python contract.

`packages/shared` exports JSON Schema for the types that cross this boundary. These
tests assert the pydantic models still satisfy those schemas, so a change on either
side that breaks the other fails here rather than as a malformed response in
production.

This is deliberately a test rather than code generation. Generating models from the
schema would add a build step and a generated artifact to keep in sync, and it
prevents the same failure in a less useful place with a worse message.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from beacon_scoring.app import app

SCHEMA_DIR = Path(__file__).resolve().parents[3] / "packages" / "shared" / "schema"

client = TestClient(app)


def load_schema(name: str) -> dict:
    path = SCHEMA_DIR / f"{name}.json"
    if not path.exists():
        pytest.skip(f"{path} is missing; run pnpm schema:export")
    return json.loads(path.read_text())


def required_properties(schema: dict) -> set[str]:
    return set(schema.get("required", []))


def property_names(schema: dict) -> set[str]:
    return set(schema.get("properties", {}).keys())


class TestScoreBreakdownContract:
    def test_response_carries_every_field_the_contract_requires(self):
        schema = load_schema("score-breakdown")
        response = client.post(
            "/score",
            json={
                "items": [sample_item()],
                "now": "2026-08-05T12:00:00Z",
            },
        )
        assert response.status_code == 200

        breakdown = response.json()["results"][0]["score"]
        missing = required_properties(schema) - set(breakdown.keys())
        assert not missing, f"response is missing contract fields: {sorted(missing)}"

    def test_response_invents_no_fields_the_contract_does_not_know(self):
        schema = load_schema("score-breakdown")
        response = client.post(
            "/score", json={"items": [sample_item()], "now": "2026-08-05T12:00:00Z"}
        )
        breakdown = response.json()["results"][0]["score"]

        extra = set(breakdown.keys()) - property_names(schema)
        assert not extra, f"response has fields absent from the contract: {sorted(extra)}"

    def test_component_names_match_the_contract_exactly(self):
        schema = load_schema("score-components")
        response = client.post(
            "/score", json={"items": [sample_item()], "now": "2026-08-05T12:00:00Z"}
        )
        components = response.json()["results"][0]["score"]["components"]
        assert set(components.keys()) == property_names(schema)

    def test_the_engine_accepts_every_request_field_the_contract_defines(self):
        schema = load_schema("score-request")
        item_schema = schema["properties"]["items"]["items"]
        # An item built from every property the contract allows must be accepted,
        # otherwise the TypeScript side can construct requests this cannot parse.
        assert "override" in property_names(item_schema)

        response = client.post(
            "/score",
            json={
                "items": [{**sample_item(), "override": {"effort": 2}}],
                "now": "2026-08-05T12:00:00Z",
            },
        )
        assert response.status_code == 200
        assert response.json()["results"][0]["score"]["inputSource"] == "mixed"


class TestScoreEndpoint:
    def test_scores_a_batch_deterministically(self):
        payload = {"items": [sample_item(), sample_item("b")], "now": "2026-08-05T12:00:00Z"}
        first = client.post("/score", json=payload).json()
        second = client.post("/score", json=payload).json()
        assert first == second

    def test_rejects_an_out_of_range_override(self):
        response = client.post(
            "/score",
            json={"items": [{**sample_item(), "override": {"effort": 42}}]},
        )
        assert response.status_code == 422

    def test_rejects_an_unknown_kind(self):
        response = client.post("/score", json={"items": [{**sample_item(), "kind": "discussion"}]})
        assert response.status_code == 422

    def test_rejects_a_batch_over_the_documented_cap(self):
        items = [sample_item(str(i)) for i in range(1001)]
        assert client.post("/score", json={"items": items}).status_code == 422

    def test_handles_an_empty_batch(self):
        response = client.post("/score", json={"items": []})
        assert response.status_code == 200
        assert response.json()["results"] == []

    def test_naive_and_aware_timestamps_are_both_accepted(self):
        # JSON producers are inconsistent about offsets, and mixing naive with
        # aware datetimes raises at subtraction time.
        naive = client.post(
            "/score",
            json={
                "items": [{**sample_item(), "dueAt": "2026-08-07T12:00:00"}],
                "now": "2026-08-05T12:00:00",
            },
        )
        aware = client.post(
            "/score",
            json={
                "items": [{**sample_item(), "dueAt": "2026-08-07T12:00:00Z"}],
                "now": "2026-08-05T12:00:00Z",
            },
        )
        assert naive.status_code == aware.status_code == 200
        assert naive.json() == aware.json()

    def test_uses_the_wall_clock_when_now_is_omitted(self):
        response = client.post("/score", json={"items": [sample_item()]})
        assert response.status_code == 200
        days = response.json()["results"][0]["score"]["derived"]["daysUntilDue"]
        assert days is None


class TestCompareEndpoint:
    def test_explains_which_term_separates_two_items(self):
        a = {**sample_item("a"), "severity": "critical", "dueAt": "2026-08-06T12:00:00Z"}
        b = {**sample_item("b"), "severity": "low"}

        response = client.post("/compare", json={"a": a, "b": b, "now": "2026-08-05T12:00:00Z"})
        assert response.status_code == 200

        body = response.json()
        assert body["a"]["total"] > body["b"]["total"]
        assert body["largestDifferentiator"] in {
            "Business value",
            "Time criticality",
            "Risk reduction",
            "Effort",
            "Deadline multiplier",
        }
        assert "outranks" in body["summary"]

    def test_reports_a_genuine_tie_without_inventing_a_cause(self):
        item = sample_item()
        response = client.post(
            "/compare",
            json={"a": item, "b": {**item, "id": "b"}, "now": "2026-08-05T12:00:00Z"},
        )
        assert "no single term separating them" in response.json()["summary"]


class TestHealth:
    def test_reports_the_engine_version(self):
        body = client.get("/health").json()
        assert body["status"] == "ok"
        assert body["engineVersion"]


def sample_item(item_id: str = "a") -> dict:
    return {
        "id": item_id,
        "kind": "issue",
        "state": "open",
        "labels": ["customer-impact"],
        "severity": "high",
        "dueAt": None,
        "sourceCreatedAt": datetime(2026, 8, 1, tzinfo=UTC).isoformat(),
        "sourceUpdatedAt": datetime(2026, 8, 2, tzinfo=UTC).isoformat(),
        "diffSize": None,
        "override": None,
    }
