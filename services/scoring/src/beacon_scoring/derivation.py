"""Deriving WSJF components from signal attributes.

GitHub does not hand out business value and time criticality, so they are derived
from what a signal actually carries: its kind, labels, severity, age, and deadline.

Every rule lives in this one table and every row is covered by a test. The rules
encode opinions, which is unavoidable, so the point is that they are visible and
arguable rather than buried in a scoring expression. Anything a team disagrees with
can be overridden per signal, and the override is recorded as such.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from .wsjf import Components

# Business value by kind. An error event outranks an issue by default because it is
# already affecting someone, whereas an issue is a report about something that might.
BASE_BUSINESS_VALUE: dict[str, float] = {
    "error_event": 6.0,
    "support_ticket": 5.0,
    "pull_request": 4.0,
    "review_request": 4.0,
    "issue": 3.0,
}

BUSINESS_VALUE_LABEL_BOOSTS: dict[str, float] = {
    "customer-impact": 3.0,
    "revenue": 3.0,
    "security": 2.0,
}

SEVERITY_TIME_CRITICALITY: dict[str, float] = {
    "critical": 10.0,
    "high": 7.0,
    "medium": 4.0,
    "low": 2.0,
}
DEFAULT_TIME_CRITICALITY = 3.0

RISK_REDUCTION_LABEL_BOOSTS: dict[str, float] = {
    "security": 5.0,
    "data-loss": 5.0,
    "regression": 3.0,
    "flaky": 3.0,
    "tech-debt": 1.0,
}
DEFAULT_RISK_REDUCTION = 1.0

SIZE_LABEL_EFFORT: dict[str, float] = {
    "size/s": 1.0,
    "size/m": 3.0,
    "size/l": 5.0,
    "size/xl": 8.0,
}
DEFAULT_EFFORT = 3.0

# Diff size buckets, used only when no size label is present.
DIFF_SIZE_BUCKETS: list[tuple[int, float]] = [
    (50, 1.0),
    (250, 3.0),
    (750, 5.0),
    (10_000_000, 8.0),
]

# A review request left sitting blocks a named person, and that compounds. It is
# capped so an ancient forgotten request cannot dominate on staleness alone.
REVIEW_STALENESS_PER_DAY = 0.5
MAX_REVIEW_STALENESS = 4.0

COMPONENT_MIN = 0.0
COMPONENT_MAX = 10.0


@dataclass(frozen=True)
class SignalAttributes:
    kind: str
    state: str
    labels: list[str]
    severity: str | None
    due_at: datetime | None
    source_created_at: datetime
    source_updated_at: datetime
    diff_size: int | None


def clamp(value: float) -> float:
    return max(COMPONENT_MIN, min(COMPONENT_MAX, value))


def _normalized_labels(labels: list[str]) -> set[str]:
    return {label.strip().lower() for label in labels}


def derive_business_value(attrs: SignalAttributes) -> float:
    value = BASE_BUSINESS_VALUE.get(attrs.kind, 3.0)
    labels = _normalized_labels(attrs.labels)

    for label, boost in BUSINESS_VALUE_LABEL_BOOSTS.items():
        if label in labels:
            value += boost

    return clamp(value)


def derive_time_criticality(attrs: SignalAttributes, now: datetime) -> float:
    value = (
        DEFAULT_TIME_CRITICALITY
        if attrs.severity is None
        else SEVERITY_TIME_CRITICALITY.get(attrs.severity, DEFAULT_TIME_CRITICALITY)
    )

    # A deadline is itself a statement that timing matters, independently of how
    # severe the underlying problem is.
    if attrs.due_at is not None:
        value += 2.0

    if attrs.kind == "review_request":
        age_days = max((now - attrs.source_updated_at).total_seconds() / 86_400.0, 0.0)
        value += min(age_days * REVIEW_STALENESS_PER_DAY, MAX_REVIEW_STALENESS)

    return clamp(value)


def derive_risk_reduction(attrs: SignalAttributes) -> float:
    labels = _normalized_labels(attrs.labels)
    boosts = [boost for label, boost in RISK_REDUCTION_LABEL_BOOSTS.items() if label in labels]

    if not boosts:
        return clamp(DEFAULT_RISK_REDUCTION)

    # Boosts accumulate: something both a security issue and a regression carries
    # more risk than either alone.
    return clamp(DEFAULT_RISK_REDUCTION + sum(boosts))


def derive_effort(attrs: SignalAttributes) -> float:
    labels = _normalized_labels(attrs.labels)

    # An explicit human estimate always beats an inferred one.
    for label, effort in SIZE_LABEL_EFFORT.items():
        if label in labels:
            return clamp(effort)

    if attrs.diff_size is not None:
        for threshold, effort in DIFF_SIZE_BUCKETS:
            if attrs.diff_size <= threshold:
                return clamp(effort)

    return clamp(DEFAULT_EFFORT)


def derive(attrs: SignalAttributes, now: datetime) -> Components:
    return Components(
        business_value=derive_business_value(attrs),
        time_criticality=derive_time_criticality(attrs, now),
        risk_reduction=derive_risk_reduction(attrs),
        effort=derive_effort(attrs),
    )


def apply_overrides(
    derived: Components, override: dict[str, float | None] | None
) -> tuple[Components, str]:
    """Merges human overrides over derived values.

    Returns the merged components and where they came from, so the UI can show that
    a person moved something rather than presenting it as the engine's own opinion.
    """
    if not override:
        return derived, "derived"

    fields = {
        "business_value": derived.business_value,
        "time_criticality": derived.time_criticality,
        "risk_reduction": derived.risk_reduction,
        "effort": derived.effort,
    }

    overridden = 0
    for name in fields:
        value = override.get(name)
        if value is not None:
            fields[name] = clamp(float(value))
            overridden += 1

    if overridden == 0:
        return derived, "derived"

    merged = Components(**fields)
    return merged, "override" if overridden == len(fields) else "mixed"
