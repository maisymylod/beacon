"""Flesch-Kincaid grade level, hand-rolled.

Implemented here rather than pulled from a package for two reasons. The
implementation is inspectable, which matters when a number gates CI, and the
entity-masking rule below needs to sit inside the tokenisation rather than be
bolted on around a library call.

The masking rule is the part worth arguing about. A digest is *required* to name
the service that broke, and names like "harbor-billing" or "reconciliation" are
long and polysyllabic. Scored naively, a digest is penalised for doing the thing
it exists to do, and the metric would push prompts toward vagueness. So entity
tokens are replaced with a neutral placeholder before scoring, and the masked
tokens are reported alongside the grade so the substitution is visible rather
than silent.

Flesch-Kincaid is itself a heuristic. What matters is that it is applied
identically across prompt versions, so a change in the number reflects a change
in the writing.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

SENTENCE_END = re.compile(r"[.!?]+(?:\s|$)")
WORD = re.compile(r"[A-Za-z][A-Za-z'\-]*")

# Anything that looks like an identifier rather than a word: hyphenated service
# names, snake_case, CamelCase, versions, ids, urls.
ENTITY = re.compile(
    r"""(
        https?://\S+
        | \b[\w.-]+/[\w.-]+\b          # owner/repo
        | \b\w+[-_]\w[\w-]*\b          # harbor-billing, error_event
        | \b[a-z]+[A-Z]\w*\b           # camelCase
        | \#\d+
        | \b[A-Za-z]*\d[\w.]*\b        # evt-40118, v1.2
    )""",
    re.VERBOSE,
)

# Two syllables, deliberately. A one-syllable placeholder makes a digest that
# names its services score *easier* than the same digest with the names removed,
# which just inverts the bias instead of removing it. Two syllables is close to
# the average English content word, so a masked entity counts as one ordinary
# noun rather than as either a penalty or a discount.
PLACEHOLDER = "item"

VOWELS = "aeiouy"


@dataclass(frozen=True)
class Readability:
    fk_grade: float
    sentence_count: int
    word_count: int
    syllable_count: int
    masked_tokens: list[str] = field(default_factory=list)


def count_syllables(word: str) -> int:
    """Heuristic English syllable count.

    Vowel groups, minus a silent trailing 'e', with a floor of one. This is the
    standard approximation and it is wrong on individual words ("queue" counts
    as two). It is consistent, which is the property the comparison needs.
    """
    word = word.lower().strip("'-")
    if not word:
        return 0

    count = 0
    previous_was_vowel = False
    for char in word:
        is_vowel = char in VOWELS
        if is_vowel and not previous_was_vowel:
            count += 1
        previous_was_vowel = is_vowel

    # Silent terminal 'e', but never reduce below one syllable.
    if word.endswith("e") and not word.endswith(("le", "ee")) and count > 1:
        count -= 1

    return max(count, 1)


def mask_entities(text: str) -> tuple[str, list[str]]:
    """Replaces identifier-shaped tokens with a neutral two-syllable placeholder."""
    masked: list[str] = []

    def replace(match: re.Match[str]) -> str:
        masked.append(match.group(0))
        return PLACEHOLDER

    return ENTITY.sub(replace, text), masked


def split_sentences(text: str) -> list[str]:
    parts = [part.strip() for part in SENTENCE_END.split(text)]
    return [part for part in parts if part]


def flesch_kincaid(text: str) -> Readability:
    masked_text, masked = mask_entities(text)

    sentences = split_sentences(masked_text)
    words = WORD.findall(masked_text)

    if not sentences or not words:
        # An empty digest has no reading level. Reporting 0.0 would make it look
        # like the easiest possible text rather than the absence of text.
        return Readability(
            fk_grade=0.0,
            sentence_count=len(sentences),
            word_count=len(words),
            syllable_count=0,
            masked_tokens=masked,
        )

    syllables = sum(count_syllables(word) for word in words)

    words_per_sentence = len(words) / len(sentences)
    syllables_per_word = syllables / len(words)
    grade = 0.39 * words_per_sentence + 11.8 * syllables_per_word - 15.59

    return Readability(
        fk_grade=round(grade, 2),
        sentence_count=len(sentences),
        word_count=len(words),
        syllable_count=syllables,
        masked_tokens=masked,
    )
