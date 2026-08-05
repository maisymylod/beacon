"""The prioritisation engine.

Pure functions from inputs to a score and its derivation. There is deliberately
nothing here that reaches outside its arguments: no clock, no database, no
configuration. `now` is passed in, which is what makes deadline decay testable
rather than flaky at midnight, and it is why the property tests below can assert
things like monotonicity at all.

The formula is weighted shortest job first, with a deadline term:

    costOfDelay        = businessValue + timeCriticality + riskReduction   # 0..30
    effortSafe         = max(effort, 0.5)                                  # zero guard
    wsjfBase           = costOfDelay / effortSafe                          # 0..60
    deadlineMultiplier = 1.0                        when there is no due date
                       = 1 + (K-1) * exp(-d / tau)  d days remaining
                       = K + min(n / 7, 1.0)        n days overdue, so 3.0..4.0
    total              = wsjfBase * deadlineMultiplier                     # 0..240
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime

ENGINE_VERSION = "1.0.0"

MIN_EFFORT = 0.5
DEADLINE_TAU_DAYS = 5.0
DEADLINE_PEAK_MULTIPLIER = 3.0
OVERDUE_SATURATION_DAYS = 7.0
MAX_TOTAL_SCORE = 240.0

SECONDS_PER_DAY = 86_400.0


@dataclass(frozen=True)
class Components:
    business_value: float
    time_criticality: float
    risk_reduction: float
    effort: float


@dataclass(frozen=True)
class Derived:
    cost_of_delay: float
    wsjf_base: float
    deadline_multiplier: float
    days_until_due: float | None


@dataclass(frozen=True)
class Contribution:
    label: str
    value: float
    share_pct: float


@dataclass(frozen=True)
class Breakdown:
    total: float
    components: Components
    derived: Derived
    contributions: list[Contribution]
    deadline_uplift: float
    input_source: str
    reasons: list[str]
    engine_version: str = ENGINE_VERSION


def days_until(due_at: datetime | None, now: datetime) -> float | None:
    """Fractional days until the deadline. Negative when overdue, None when absent."""
    if due_at is None:
        return None
    return (due_at - now).total_seconds() / SECONDS_PER_DAY


def deadline_multiplier(days: float | None) -> float:
    """How much a deadline escalates the base score.

    The decay is exponential rather than linear because urgency does not rise
    steadily as a deadline approaches, it accelerates. With tau at 5 days a
    fortnight out barely registers (1.06x) while two days out is substantial
    (2.34x).

    Overdue items saturate at 4.0 instead of growing without bound. Something 80
    days overdue is arguably not a real deadline, and without the cap one forgotten
    item would own the top of the queue permanently, which is precisely the failure
    that makes people stop trusting a ranking.
    """
    if days is None:
        return 1.0

    if days < 0:
        overdue = min(-days / OVERDUE_SATURATION_DAYS, 1.0)
        return DEADLINE_PEAK_MULTIPLIER + overdue

    return 1.0 + (DEADLINE_PEAK_MULTIPLIER - 1.0) * math.exp(-days / DEADLINE_TAU_DAYS)


def score(
    components: Components, due_at: datetime | None, now: datetime, input_source: str
) -> Breakdown:
    cost_of_delay = (
        components.business_value + components.time_criticality + components.risk_reduction
    )

    # Effort divides, so a zero would be a division by zero. The floor is a
    # documented constant rather than a magic epsilon: it defines the ceiling of
    # the whole scale, and the shared contract asserts the two agree.
    effort_safe = max(components.effort, MIN_EFFORT)
    wsjf_base = cost_of_delay / effort_safe

    days = days_until(due_at, now)
    multiplier = deadline_multiplier(days)
    total = wsjf_base * multiplier

    contributions = _contributions(components, cost_of_delay)
    reasons = _reasons(components, cost_of_delay, multiplier, days, contributions)

    return Breakdown(
        total=total,
        components=components,
        derived=Derived(
            cost_of_delay=cost_of_delay,
            wsjf_base=wsjf_base,
            deadline_multiplier=multiplier,
            days_until_due=days,
        ),
        contributions=contributions,
        deadline_uplift=total - wsjf_base,
        input_source=input_source,
        reasons=reasons,
    )


def _contributions(components: Components, cost_of_delay: float) -> list[Contribution]:
    parts = [
        ("Business value", components.business_value),
        ("Time criticality", components.time_criticality),
        ("Risk reduction", components.risk_reduction),
    ]

    # All-zero cost of delay is legitimate (a closed, trivial item), and must not
    # produce a division by zero or a NaN share.
    if cost_of_delay == 0:
        return [Contribution(label=label, value=value, share_pct=0.0) for label, value in parts]

    return sorted(
        (
            Contribution(label=label, value=value, share_pct=value / cost_of_delay * 100.0)
            for label, value in parts
        ),
        key=lambda c: (-c.share_pct, c.label),
    )


def _reasons(
    components: Components,
    cost_of_delay: float,
    multiplier: float,
    days: float | None,
    contributions: list[Contribution],
) -> list[str]:
    """Plain sentences explaining the ranking.

    This is the part that makes the score arguable rather than merely visible.
    Someone who disagrees with an ordering can see which term to attack.
    """
    reasons: list[str] = []

    if days is None:
        reasons.append("No due date, so the deadline term does not apply")
    elif days < 0:
        overdue = -days
        reasons.append(
            f"Overdue by {overdue:.0f} day{'s' if round(overdue) != 1 else ''}, "
            f"multiplying the base score by {multiplier:.2f}x"
        )
    else:
        reasons.append(f"Due in {days:.0f} days, multiplying the base score by {multiplier:.2f}x")

    if contributions and cost_of_delay > 0:
        top = contributions[0]
        reasons.append(
            f"{top.label} is the largest single contributor "
            f"at {top.share_pct:.0f}% of cost of delay"
        )

    if components.effort > MIN_EFFORT:
        reasons.append(
            f"Effort of {components.effort:g} divides the cost of delay, "
            "so a cheaper fix would rank higher still"
        )
    else:
        reasons.append("Effort is negligible, so the cost of delay is barely divided at all")

    return reasons


def sort_key(breakdown: Breakdown, source_created_at: datetime, signal_id: str) -> tuple:
    """Deterministic ordering.

    Ties break on age and then id, so a page of equal scores comes back in the same
    order every time. Without this, two items with identical inputs would swap
    places between requests and the board would appear to reshuffle at random.
    """
    return (-breakdown.total, source_created_at, signal_id)
