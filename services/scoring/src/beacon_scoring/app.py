"""The scoring service HTTP surface."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import FastAPI

from .derivation import SignalAttributes, apply_overrides, derive
from .faithfulness import deterministic_faithfulness, jargon_density
from .models import (
    CompareRequest,
    CompareResponse,
    DeterministicFaithfulness,
    FaithfulnessRequest,
    Health,
    JargonHit,
    JargonMetric,
    JargonRequest,
    ReadabilityMetric,
    ReadabilityRequest,
    ScoreBreakdown,
    ScoreComponents,
    ScoreContribution,
    ScoreDelta,
    ScoreDerived,
    ScoreRequest,
    ScoreRequestItem,
    ScoreResponse,
    ScoreResult,
)
from .readability import flesch_kincaid
from .wsjf import ENGINE_VERSION, Breakdown, score

VERSION = "0.1.0"

app = FastAPI(title="Beacon scoring", version=VERSION)


@app.get("/health")
def health() -> Health:
    return Health(status="ok", version=VERSION, engineVersion=ENGINE_VERSION)


def _attributes(item: ScoreRequestItem) -> SignalAttributes:
    return SignalAttributes(
        kind=item.kind,
        state=item.state,
        labels=item.labels,
        severity=item.severity,
        due_at=_as_utc(item.dueAt),
        source_created_at=_as_utc(item.sourceCreatedAt),
        source_updated_at=_as_utc(item.sourceUpdatedAt),
        diff_size=item.diffSize,
    )


def _as_utc(value: datetime | None) -> datetime | None:
    """Normalises to aware UTC.

    Mixing naive and aware datetimes raises at subtraction time, and the inputs
    arrive from JSON where the offset is whatever the producer felt like sending.
    """
    if value is None:
        return None
    return value.astimezone(UTC) if value.tzinfo is not None else value.replace(tzinfo=UTC)


def score_item(item: ScoreRequestItem, now: datetime) -> Breakdown:
    attrs = _attributes(item)
    derived = derive(attrs, now)

    override = None
    if item.override is not None:
        override = {
            "business_value": item.override.businessValue,
            "time_criticality": item.override.timeCriticality,
            "risk_reduction": item.override.riskReduction,
            "effort": item.override.effort,
        }

    components, input_source = apply_overrides(derived, override)
    return score(components, attrs.due_at, now, input_source)


def to_wire(breakdown: Breakdown) -> ScoreBreakdown:
    return ScoreBreakdown(
        total=breakdown.total,
        components=ScoreComponents(
            businessValue=breakdown.components.business_value,
            timeCriticality=breakdown.components.time_criticality,
            riskReduction=breakdown.components.risk_reduction,
            effort=breakdown.components.effort,
        ),
        derived=ScoreDerived(
            costOfDelay=breakdown.derived.cost_of_delay,
            wsjfBase=breakdown.derived.wsjf_base,
            deadlineMultiplier=breakdown.derived.deadline_multiplier,
            daysUntilDue=breakdown.derived.days_until_due,
        ),
        contributions=[
            ScoreContribution(label=c.label, value=c.value, sharePct=c.share_pct)
            for c in breakdown.contributions
        ],
        deadlineUplift=breakdown.deadline_uplift,
        inputSource=breakdown.input_source,
        reasons=breakdown.reasons,
        engineVersion=breakdown.engine_version,
    )


@app.post("/score")
def score_batch(request: ScoreRequest) -> ScoreResponse:
    now = _as_utc(request.now) or datetime.now(UTC)

    results = [
        ScoreResult(id=item.id, score=to_wire(score_item(item, now))) for item in request.items
    ]
    return ScoreResponse(engineVersion=ENGINE_VERSION, results=results)


@app.post("/compare")
def compare(request: CompareRequest) -> CompareResponse:
    """Explains why one item outranks another.

    A ranked list answers "what next". This answers "why not that instead", which
    is the question that actually gets asked when someone disagrees.
    """
    now = _as_utc(request.now) or datetime.now(UTC)

    a = score_item(request.a, now)
    b = score_item(request.b, now)

    deltas = [
        ScoreDelta(
            label="Business value",
            a=a.components.business_value,
            b=b.components.business_value,
            delta=a.components.business_value - b.components.business_value,
        ),
        ScoreDelta(
            label="Time criticality",
            a=a.components.time_criticality,
            b=b.components.time_criticality,
            delta=a.components.time_criticality - b.components.time_criticality,
        ),
        ScoreDelta(
            label="Risk reduction",
            a=a.components.risk_reduction,
            b=b.components.risk_reduction,
            delta=a.components.risk_reduction - b.components.risk_reduction,
        ),
        ScoreDelta(
            label="Effort",
            a=a.components.effort,
            b=b.components.effort,
            delta=a.components.effort - b.components.effort,
        ),
        ScoreDelta(
            label="Deadline multiplier",
            a=a.derived.deadline_multiplier,
            b=b.derived.deadline_multiplier,
            delta=a.derived.deadline_multiplier - b.derived.deadline_multiplier,
        ),
    ]

    largest = max(deltas, key=lambda d: abs(d.delta))
    ahead, behind = ("first", "second") if a.total >= b.total else ("second", "first")

    if abs(largest.delta) < 1e-9:
        summary = (
            f"The two score within {abs(a.total - b.total):.2f} of each other "
            "with no single term separating them"
        )
    else:
        summary = (
            f"The {ahead} item outranks the {behind} by {abs(a.total - b.total):.2f}, "
            f"driven mainly by {largest.label.lower()} "
            f"({largest.a:.2f} against {largest.b:.2f})"
        )

    return CompareResponse(
        a=to_wire(a),
        b=to_wire(b),
        deltas=deltas,
        largestDifferentiator=largest.label,
        summary=summary,
    )


# --- text metrics ------------------------------------------------------------
#
# These back the evaluation harness. They live beside the scoring engine because
# both are pure functions over their inputs, and because keeping the harness's
# deterministic metrics out of the Node process means a slow evaluation run
# cannot block the API serving the triage board.


@app.post("/metrics/readability")
def readability(request: ReadabilityRequest) -> ReadabilityMetric:
    result = flesch_kincaid(request.text)
    return ReadabilityMetric(
        fkGrade=result.fk_grade,
        sentenceCount=result.sentence_count,
        wordCount=result.word_count,
        syllableCount=result.syllable_count,
        maskedTokens=result.masked_tokens,
    )


@app.post("/metrics/jargon")
def jargon(request: JargonRequest) -> JargonMetric:
    result = jargon_density(request.text, request.terms)
    return JargonMetric(
        density=result.density,
        totalTokens=result.total_tokens,
        hits=[JargonHit(term=hit.term, count=hit.count) for hit in result.hits],
    )


@app.post("/metrics/faithfulness")
def faithfulness(request: FaithfulnessRequest) -> DeterministicFaithfulness:
    result = deterministic_faithfulness(request.text, request.signals)
    return DeterministicFaithfulness(
        score=result.score,
        checkedTokens=result.checked_tokens,
        ungroundedTokens=result.ungrounded_tokens,
    )
