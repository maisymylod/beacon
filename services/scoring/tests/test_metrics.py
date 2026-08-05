"""Tests for the deterministic evaluation metrics.

These are the numbers that gate CI, so they get the same treatment as the
scoring formula: the behaviour is pinned, including the awkward cases where a
naive implementation would quietly do the wrong thing.
"""

from __future__ import annotations

import typing

import pytest

from beacon_scoring.faithfulness import deterministic_faithfulness, jargon_density
from beacon_scoring.readability import count_syllables, flesch_kincaid, mask_entities

SIGNALS = [
    {
        "id": "sig_1",
        "title": "Webhook retries exhausting for two billing customers",
        "body": "Delivery attempts hit the retry ceiling and stop.",
        "project": "harbor-billing",
        "severity": "high",
        "kind": "error_event",
        "state": "open",
        "labels": ["customer-impact", "data-loss"],
        "dueAt": "2026-08-03T12:00:00Z",
        "score": 26.29,
    }
]


class TestSyllables:
    @pytest.mark.parametrize(
        ("word", "expected"),
        [("cat", 1), ("water", 2), ("beautiful", 3), ("the", 1), ("a", 1), ("make", 1)],
    )
    def test_common_words(self, word, expected):
        assert count_syllables(word) == expected

    def test_never_returns_zero(self):
        # A zero would divide through the whole formula and produce nonsense.
        for word in ["a", "I", "the", "rhythm", "x"]:
            assert count_syllables(word) >= 1

    def test_empty_string(self):
        assert count_syllables("") == 0


class TestMasking:
    @pytest.mark.parametrize(
        "text",
        [
            "The harbor-billing service failed.",
            "See acme/api#412 for details.",
            "Event evt-40118 fired.",
            "Visit https://example.invalid/x for more.",
            "The sourceCreatedAt field was null.",
        ],
    )
    def test_identifier_shapes_are_masked(self, text):
        masked, tokens = mask_entities(text)
        assert tokens, f"nothing masked in: {text}"
        assert "item" in masked

    def test_ordinary_prose_is_untouched(self):
        text = "Two customers stopped receiving invoice emails this week."
        masked, tokens = mask_entities(text)
        assert masked == text
        assert tokens == []

    # The whole reason masking exists: a digest is required to name the service
    # that broke, and naming it must not be punished as unreadable.
    def test_naming_a_service_does_not_inflate_the_grade(self):
        plain = "The billing service failed. Two customers were affected."
        named = "The harbor-billing service failed. Two customers were affected."
        assert flesch_kincaid(named).fk_grade == pytest.approx(
            flesch_kincaid(plain).fk_grade, abs=0.5
        )


class TestFleschKincaid:
    def test_simple_prose_scores_low(self):
        text = "The site was down. We fixed it. It works now."
        assert flesch_kincaid(text).fk_grade < 5

    def test_dense_prose_scores_high(self):
        text = (
            "The implementation demonstrates considerable architectural sophistication, "
            "incorporating numerous interdependent abstractions whose collective behaviour "
            "necessitates comprehensive documentation for subsequent maintainers."
        )
        assert flesch_kincaid(text).fk_grade > 14

    def test_empty_text_is_not_reported_as_maximally_readable(self):
        # 0.0 with zero words must be distinguishable from genuinely simple prose,
        # which is why the counts are reported alongside the grade.
        result = flesch_kincaid("")
        assert result.fk_grade == 0.0
        assert result.word_count == 0
        assert result.sentence_count == 0

    def test_counts_are_reported_for_auditing(self):
        result = flesch_kincaid("The site was down. We fixed it.")
        assert result.sentence_count == 2
        assert result.word_count == 7
        assert result.syllable_count >= 7

    def test_text_without_terminal_punctuation_still_counts_one_sentence(self):
        assert flesch_kincaid("The site was down").sentence_count == 1


class TestJargon:
    terms: typing.ClassVar[list[str]] = [
        "idempotent",
        "backpressure",
        "latency",
        "schema",
        "cost of delay",
    ]

    def test_plain_text_has_zero_density(self):
        result = jargon_density("Two customers could not download invoices.", self.terms)
        assert result.density == 0.0
        assert result.hits == []

    def test_reports_which_terms_fired_not_just_a_number(self):
        # "4.1%" is not actionable; "idempotent x2" is.
        text = "The idempotent write avoids backpressure. Idempotent means safe to retry."
        result = jargon_density(text, self.terms)

        assert result.density > 0
        hits = {hit.term: hit.count for hit in result.hits}
        assert hits["idempotent"] == 2
        assert hits["backpressure"] == 1

    def test_matching_is_case_insensitive(self):
        assert jargon_density("Latency was high.", self.terms).hits[0].term == "latency"

    def test_multi_word_terms_are_matched(self):
        result = jargon_density("The cost of delay was high.", self.terms)
        assert any(hit.term == "cost of delay" for hit in result.hits)

    def test_hits_are_ordered_by_frequency(self):
        text = "latency latency latency schema schema idempotent"
        counts = [hit.count for hit in jargon_density(text, self.terms).hits]
        assert counts == sorted(counts, reverse=True)

    def test_empty_text(self):
        assert jargon_density("", self.terms).density == 0.0


class TestDeterministicFaithfulness:
    def test_a_grounded_digest_scores_one(self):
        text = "Webhook retries are failing for harbor-billing. Two customers are affected."
        assert deterministic_faithfulness(text, SIGNALS).score == 1.0

    # The failure mode this exists to catch: a confidently stated specific that
    # appears nowhere in the data.
    def test_an_invented_service_name_is_caught(self):
        text = "The harbor-shipping service is down."
        result = deterministic_faithfulness(text, SIGNALS)

        assert result.score < 1.0
        assert "harbor-shipping" in result.ungrounded_tokens

    def test_an_invented_number_is_caught(self):
        text = "Roughly 4,182 customers were affected."
        result = deterministic_faithfulness(text, SIGNALS)
        assert any("4" in token for token in result.ungrounded_tokens)

    def test_an_invented_date_is_caught(self):
        result = deterministic_faithfulness("It started on 2019-01-01.", SIGNALS)
        assert "2019-01-01" in result.ungrounded_tokens

    def test_a_date_from_a_signal_is_accepted_without_its_time(self):
        # A digest would naturally write the day, not the full timestamp.
        result = deterministic_faithfulness("The deadline was 2026-08-03.", SIGNALS)
        assert result.score == 1.0

    def test_small_ordinary_numbers_are_not_treated_as_specifics(self):
        # "Two teams" and "3 customers" are prose, not claims worth tracing.
        result = deterministic_faithfulness("There were 2 problems and 3 fixes.", SIGNALS)
        assert result.score == 1.0

    def test_a_vague_digest_is_faithful_but_not_good(self):
        # Nothing to check means nothing false. Readability and the judge are
        # what should punish content-free prose, not this metric.
        result = deterministic_faithfulness("Things went well this week.", SIGNALS)
        assert result.score == 1.0
        assert result.checked_tokens == 0

    def test_the_score_is_a_proportion_not_a_boolean(self):
        text = "harbor-billing had problems, and so did harbor-invented."
        result = deterministic_faithfulness(text, SIGNALS)
        assert 0.0 < result.score < 1.0

    def test_empty_signal_set_makes_every_specific_ungrounded(self):
        result = deterministic_faithfulness("harbor-billing broke.", [])
        assert result.score == 0.0
