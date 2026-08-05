"""Boundary and property tests for the scoring formula.

Every case listed in SPEC section 6 is here. The properties matter more than the
point values: a formula that satisfies monotonicity in all three directions cannot
produce the class of ranking someone would call obviously wrong, whereas a handful
of example assertions can pass while the shape is broken.
"""

from __future__ import annotations

import math
from datetime import UTC, datetime, timedelta

import pytest

from beacon_scoring.wsjf import (
    DEADLINE_PEAK_MULTIPLIER,
    MAX_TOTAL_SCORE,
    MIN_EFFORT,
    Components,
    days_until,
    deadline_multiplier,
    score,
    sort_key,
)

NOW = datetime(2026, 8, 5, 12, 0, 0, tzinfo=UTC)


def at(days: float) -> datetime:
    return NOW + timedelta(days=days)


def components(bv=5.0, tc=5.0, rr=5.0, effort=3.0) -> Components:
    return Components(business_value=bv, time_criticality=tc, risk_reduction=rr, effort=effort)


class TestDeadlineMultiplier:
    def test_no_deadline_is_exactly_one(self):
        assert deadline_multiplier(None) == 1.0

    def test_due_today_is_the_peak(self):
        assert deadline_multiplier(0.0) == pytest.approx(DEADLINE_PEAK_MULTIPLIER)

    def test_two_days_out_matches_the_documented_example(self):
        # SPEC section 6 quotes 2.34x for two days out; this is where that comes from.
        assert deadline_multiplier(2.0) == pytest.approx(2.3406, abs=1e-4)

    def test_a_fortnight_out_barely_registers(self):
        assert deadline_multiplier(14.0) == pytest.approx(1.1216, abs=1e-4)

    def test_a_distant_deadline_is_indistinguishable_from_none(self):
        # exp(-730) underflows to zero in float64, so a deadline ten years out
        # collapses to exactly 1.0. That is the correct behaviour rather than a
        # defect: a deadline that far away carries no urgency today, and the
        # alternative would be a denormal that rounds to the same thing anyway.
        assert deadline_multiplier(3650.0) == 1.0
        assert deadline_multiplier(3650.0) == deadline_multiplier(None)

    def test_a_deadline_within_a_working_horizon_still_registers(self):
        # The boundary that matters: a quarter out is still above 1.0, so the
        # underflow above cannot be hiding a premature collapse.
        assert deadline_multiplier(90.0) > 1.0

    @pytest.mark.parametrize(
        ("overdue_days", "expected"),
        [(1.0, 3.0 + 1 / 7), (7.0, 4.0), (70.0, 4.0), (700.0, 4.0)],
    )
    def test_overdue_saturates_at_four(self, overdue_days, expected):
        assert deadline_multiplier(-overdue_days) == pytest.approx(expected)

    def test_the_cap_is_what_stops_one_stale_item_owning_the_queue(self):
        # A week overdue and a year overdue are treated identically on purpose.
        assert deadline_multiplier(-7.0) == deadline_multiplier(-365.0)

    def test_multiplier_is_continuous_across_the_deadline(self):
        just_before = deadline_multiplier(1e-9)
        just_after = deadline_multiplier(-1e-9)
        assert abs(just_before - just_after) < 1e-6


class TestDaysUntil:
    def test_none_when_no_deadline(self):
        assert days_until(None, NOW) is None

    def test_negative_when_overdue(self):
        assert days_until(at(-3), NOW) == pytest.approx(-3.0)

    def test_fractional(self):
        assert days_until(NOW + timedelta(hours=12), NOW) == pytest.approx(0.5)


class TestBoundaries:
    def test_zero_effort_does_not_divide_by_zero(self):
        result = score(components(effort=0.0), None, NOW, "derived")
        assert math.isfinite(result.total)
        # Falls back to the documented floor rather than an arbitrary epsilon.
        assert result.derived.wsjf_base == pytest.approx(15.0 / MIN_EFFORT)

    def test_all_components_zero_is_zero_and_not_nan(self):
        result = score(components(0, 0, 0, 0), None, NOW, "derived")
        assert result.total == 0.0
        assert not math.isnan(result.total)
        # Shares would be a division by zero; they are reported as zero instead.
        assert all(c.share_pct == 0.0 for c in result.contributions)

    def test_maximum_inputs_hit_the_documented_ceiling(self):
        result = score(components(10, 10, 10, 0), at(-30), NOW, "derived")
        assert result.total == pytest.approx(MAX_TOTAL_SCORE)

    def test_ceiling_matches_the_shared_constant(self):
        # The TypeScript contract asserts the same arithmetic. If these ever
        # disagree, one side is lying to the frontend about the scale.
        assert (30.0 / MIN_EFFORT) * (DEADLINE_PEAK_MULTIPLIER + 1.0) == MAX_TOTAL_SCORE

    def test_no_deadline_leaves_the_base_untouched(self):
        result = score(components(), None, NOW, "derived")
        assert result.total == pytest.approx(result.derived.wsjf_base)
        assert result.deadline_uplift == pytest.approx(0.0)

    def test_deadline_uplift_is_the_points_the_deadline_added(self):
        result = score(components(), at(2), NOW, "derived")
        assert result.deadline_uplift == pytest.approx(result.total - result.derived.wsjf_base)
        assert result.deadline_uplift > 0


class TestWorkedExamples:
    """The three examples in SPEC section 6, which the README also quotes."""

    def test_a_deadline_beats_a_better_ratio(self):
        a = score(components(8, 9, 5, 3), at(2), NOW, "derived")
        b = score(components(9, 4, 6, 2), None, NOW, "derived")

        assert a.derived.wsjf_base == pytest.approx(7.333, abs=1e-3)
        assert b.derived.wsjf_base == pytest.approx(9.5)
        # B has the better value-to-effort ratio and still loses, which is the
        # entire point of the deadline term.
        assert b.derived.wsjf_base > a.derived.wsjf_base
        assert a.total > b.total
        assert a.total == pytest.approx(17.16, abs=1e-2)

    def test_overdue_beats_a_stronger_base(self):
        b = score(components(9, 4, 6, 2), None, NOW, "derived")
        c = score(components(5, 5, 2, 4), at(-3), NOW, "derived")

        assert c.derived.wsjf_base == pytest.approx(3.0)
        assert c.total == pytest.approx(10.29, abs=1e-2)
        assert c.total > b.total


class TestProperties:
    @pytest.mark.parametrize("field", ["business_value", "time_criticality", "risk_reduction"])
    @pytest.mark.parametrize("due", [None, 2.0, -2.0])
    def test_raising_any_cost_of_delay_component_never_lowers_the_total(self, field, due):
        due_at = None if due is None else at(due)

        for value in range(0, 10):
            low = score(
                Components(**{**components().__dict__, field: float(value)}), due_at, NOW, "derived"
            )
            high = score(
                Components(**{**components().__dict__, field: float(value + 1)}),
                due_at,
                NOW,
                "derived",
            )
            assert high.total >= low.total

    @pytest.mark.parametrize("due", [None, 2.0, -2.0])
    def test_raising_effort_never_raises_the_total(self, due):
        due_at = None if due is None else at(due)

        previous = None
        for effort in [0.0, 0.5, 1.0, 2.0, 5.0, 10.0]:
            result = score(components(effort=effort), due_at, NOW, "derived")
            if previous is not None:
                assert result.total <= previous
            previous = result.total

    def test_moving_a_due_date_closer_never_lowers_the_total(self):
        previous = None
        for days in [30.0, 14.0, 7.0, 3.0, 1.0, 0.0, -1.0, -7.0, -30.0]:
            result = score(components(), at(days), NOW, "derived")
            if previous is not None:
                assert result.total >= previous - 1e-9
            previous = result.total

    def test_any_deadline_ranks_at_or_above_no_deadline(self):
        without = score(components(), None, NOW, "derived")
        for days in [365.0, 30.0, 1.0, -1.0]:
            assert score(components(), at(days), NOW, "derived").total >= without.total

    def test_total_stays_within_the_documented_range(self):
        for bv in [0.0, 5.0, 10.0]:
            for effort in [0.0, 3.0, 10.0]:
                for days in [None, 30.0, 0.0, -30.0]:
                    result = score(
                        components(bv, bv, bv, effort),
                        None if days is None else at(days),
                        NOW,
                        "derived",
                    )
                    assert 0.0 <= result.total <= MAX_TOTAL_SCORE


class TestExplainability:
    def test_contributions_sum_to_one_hundred_percent(self):
        result = score(components(8, 9, 5, 3), at(2), NOW, "derived")
        assert sum(c.share_pct for c in result.contributions) == pytest.approx(100.0)

    def test_contributions_are_ordered_by_share(self):
        result = score(components(8, 9, 5, 3), at(2), NOW, "derived")
        shares = [c.share_pct for c in result.contributions]
        assert shares == sorted(shares, reverse=True)
        assert result.contributions[0].label == "Time criticality"

    def test_reasons_name_the_deadline_and_the_top_contributor(self):
        result = score(components(8, 9, 5, 3), at(2), NOW, "derived")
        joined = " ".join(result.reasons).lower()
        assert "due in 2 days" in joined
        assert "2.34x" in joined
        assert "time criticality" in joined

    def test_reasons_say_so_when_there_is_no_deadline(self):
        result = score(components(), None, NOW, "derived")
        assert any("no due date" in r.lower() for r in result.reasons)

    def test_reasons_report_overdue_days(self):
        result = score(components(), at(-3), NOW, "derived")
        assert any("overdue by 3 days" in r.lower() for r in result.reasons)

    def test_singular_day_is_not_reported_as_one_days(self):
        result = score(components(), at(-1), NOW, "derived")
        assert any("overdue by 1 day," in r.lower() for r in result.reasons)

    def test_input_source_is_carried_through(self):
        assert score(components(), None, NOW, "override").input_source == "override"


class TestSortKey:
    def test_higher_total_sorts_first(self):
        high = score(components(9, 9, 9, 1), None, NOW, "derived")
        low = score(components(1, 1, 1, 9), None, NOW, "derived")
        assert sort_key(high, NOW, "a") < sort_key(low, NOW, "b")

    def test_ties_break_on_age_then_id(self):
        a = score(components(), None, NOW, "derived")
        b = score(components(), None, NOW, "derived")

        older = sort_key(a, at(-10), "zzz")
        newer = sort_key(b, at(-1), "aaa")
        # Older first, so the id never has to arbitrate between different ages.
        assert older < newer

    def test_identical_inputs_order_deterministically_by_id(self):
        a = score(components(), None, NOW, "derived")
        assert sort_key(a, NOW, "aaa") < sort_key(a, NOW, "bbb")

    def test_shuffled_input_produces_the_same_order(self):
        items = [
            ("c", score(components(5, 5, 5, 3), None, NOW, "derived"), at(-1)),
            ("a", score(components(5, 5, 5, 3), None, NOW, "derived"), at(-1)),
            ("b", score(components(9, 9, 9, 1), None, NOW, "derived"), at(-1)),
        ]
        forward = [i[0] for i in sorted(items, key=lambda i: sort_key(i[1], i[2], i[0]))]
        backward = [i[0] for i in sorted(reversed(items), key=lambda i: sort_key(i[1], i[2], i[0]))]
        assert forward == backward == ["b", "a", "c"]
