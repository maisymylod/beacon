"""Every row of the derivation rule table.

The rules encode opinions, so they are worth pinning down: a silent change to one
of these reorders the whole board without anything looking broken.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from beacon_scoring.derivation import (
    BASE_BUSINESS_VALUE,
    DEFAULT_EFFORT,
    DEFAULT_RISK_REDUCTION,
    DEFAULT_TIME_CRITICALITY,
    MAX_REVIEW_STALENESS,
    SignalAttributes,
    apply_overrides,
    derive,
    derive_business_value,
    derive_effort,
    derive_risk_reduction,
    derive_time_criticality,
)
from beacon_scoring.wsjf import Components

NOW = datetime(2026, 8, 5, 12, 0, 0, tzinfo=UTC)


def attrs(**overrides) -> SignalAttributes:
    base = {
        "kind": "issue",
        "state": "open",
        "labels": [],
        "severity": None,
        "due_at": None,
        "source_created_at": NOW - timedelta(days=1),
        "source_updated_at": NOW - timedelta(days=1),
        "diff_size": None,
    }
    return SignalAttributes(**{**base, **overrides})


class TestBusinessValue:
    @pytest.mark.parametrize(("kind", "expected"), list(BASE_BUSINESS_VALUE.items()))
    def test_base_by_kind(self, kind, expected):
        assert derive_business_value(attrs(kind=kind)) == expected

    @pytest.mark.parametrize(
        ("label", "expected"),
        [("customer-impact", 6.0), ("revenue", 6.0), ("security", 5.0)],
    )
    def test_label_boosts(self, label, expected):
        assert derive_business_value(attrs(labels=[label])) == expected

    def test_boosts_accumulate(self):
        assert derive_business_value(attrs(labels=["customer-impact", "revenue"])) == 9.0

    def test_clamped_at_ten(self):
        value = derive_business_value(
            attrs(kind="error_event", labels=["customer-impact", "revenue", "security"])
        )
        assert value == 10.0

    def test_labels_are_matched_case_insensitively(self):
        assert derive_business_value(attrs(labels=["Customer-Impact"])) == 6.0

    def test_unknown_kind_falls_back(self):
        assert derive_business_value(attrs(kind="something_new")) == 3.0


class TestTimeCriticality:
    @pytest.mark.parametrize(
        ("severity", "expected"),
        [("critical", 10.0), ("high", 7.0), ("medium", 4.0), ("low", 2.0)],
    )
    def test_severity_mapping(self, severity, expected):
        assert derive_time_criticality(attrs(severity=severity), NOW) == expected

    def test_missing_severity_uses_the_default(self):
        assert derive_time_criticality(attrs(), NOW) == DEFAULT_TIME_CRITICALITY

    def test_a_deadline_raises_criticality_on_its_own(self):
        # Setting a date is itself a statement that timing matters.
        assert derive_time_criticality(attrs(due_at=NOW + timedelta(days=5)), NOW) == 5.0

    def test_review_requests_escalate_with_age(self):
        fresh = derive_time_criticality(attrs(kind="review_request", source_updated_at=NOW), NOW)
        stale = derive_time_criticality(
            attrs(kind="review_request", source_updated_at=NOW - timedelta(days=4)), NOW
        )
        assert stale > fresh

    def test_review_staleness_is_capped(self):
        ancient = derive_time_criticality(
            attrs(kind="review_request", source_updated_at=NOW - timedelta(days=400)), NOW
        )
        assert ancient == pytest.approx(min(DEFAULT_TIME_CRITICALITY + MAX_REVIEW_STALENESS, 10.0))

    def test_a_future_updated_at_does_not_produce_negative_staleness(self):
        # Clock skew between systems is ordinary and must not reduce urgency.
        value = derive_time_criticality(
            attrs(kind="review_request", source_updated_at=NOW + timedelta(days=2)), NOW
        )
        assert value == DEFAULT_TIME_CRITICALITY

    def test_clamped_at_ten(self):
        value = derive_time_criticality(
            attrs(
                kind="review_request",
                severity="critical",
                due_at=NOW,
                source_updated_at=NOW - timedelta(days=30),
            ),
            NOW,
        )
        assert value == 10.0


class TestRiskReduction:
    def test_default_when_nothing_matches(self):
        assert derive_risk_reduction(attrs()) == DEFAULT_RISK_REDUCTION

    @pytest.mark.parametrize(
        ("label", "expected"),
        [
            ("security", 6.0),
            ("data-loss", 6.0),
            ("regression", 4.0),
            ("flaky", 4.0),
            ("tech-debt", 2.0),
        ],
    )
    def test_label_boosts(self, label, expected):
        assert derive_risk_reduction(attrs(labels=[label])) == expected

    def test_boosts_accumulate(self):
        # Both a security hole and a regression is riskier than either alone.
        assert derive_risk_reduction(attrs(labels=["security", "regression"])) == 9.0

    def test_clamped_at_ten(self):
        assert derive_risk_reduction(attrs(labels=["security", "data-loss", "regression"])) == 10.0


class TestEffort:
    @pytest.mark.parametrize(
        ("label", "expected"),
        [("size/S", 1.0), ("size/M", 3.0), ("size/L", 5.0), ("size/XL", 8.0)],
    )
    def test_size_labels(self, label, expected):
        assert derive_effort(attrs(labels=[label])) == expected

    @pytest.mark.parametrize(
        ("diff", "expected"), [(10, 1.0), (50, 1.0), (51, 3.0), (250, 3.0), (700, 5.0), (5000, 8.0)]
    )
    def test_diff_size_buckets(self, diff, expected):
        assert derive_effort(attrs(diff_size=diff)) == expected

    def test_an_explicit_label_beats_an_inferred_size(self):
        # A human estimate is better evidence than a line count.
        assert derive_effort(attrs(labels=["size/S"], diff_size=5000)) == 1.0

    def test_default_when_nothing_is_known(self):
        assert derive_effort(attrs()) == DEFAULT_EFFORT

    def test_zero_diff_is_treated_as_trivial_not_unknown(self):
        assert derive_effort(attrs(diff_size=0)) == 1.0


class TestOverrides:
    derived = Components(business_value=5, time_criticality=5, risk_reduction=5, effort=3)

    def test_no_override_reports_derived(self):
        merged, source = apply_overrides(self.derived, None)
        assert merged == self.derived
        assert source == "derived"

    def test_an_empty_override_still_reports_derived(self):
        merged, source = apply_overrides(self.derived, {"business_value": None})
        assert merged == self.derived
        assert source == "derived"

    def test_a_partial_override_reports_mixed(self):
        merged, source = apply_overrides(self.derived, {"effort": 1.0})
        assert merged.effort == 1.0
        assert merged.business_value == 5
        # The UI shows that a person moved this, which is why the distinction exists.
        assert source == "mixed"

    def test_a_full_override_reports_override(self):
        _, source = apply_overrides(
            self.derived,
            {"business_value": 1.0, "time_criticality": 2.0, "risk_reduction": 3.0, "effort": 4.0},
        )
        assert source == "override"

    def test_overrides_are_clamped(self):
        merged, _ = apply_overrides(self.derived, {"business_value": 99.0})
        assert merged.business_value == 10.0


class TestDeriveTogether:
    def test_a_critical_customer_facing_incident_ranks_high(self):
        components = derive(
            attrs(
                kind="error_event",
                severity="critical",
                labels=["customer-impact", "regression"],
                due_at=NOW + timedelta(days=1),
            ),
            NOW,
        )
        assert components.business_value == 9.0
        assert components.time_criticality == 10.0
        assert components.risk_reduction == 4.0

    def test_a_trivial_cleanup_ranks_low(self):
        components = derive(
            attrs(kind="issue", labels=["tech-debt", "size/S"], severity="low"), NOW
        )
        assert components.business_value == 3.0
        assert components.time_criticality == 2.0
        assert components.effort == 1.0
