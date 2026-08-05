"""Jargon density and the deterministic half of faithfulness.

The claim-level half needs a model and lives in the TypeScript harness. This
module holds only what can be computed exactly, which is deliberate: the layer
that gates CI must not itself be capable of hallucinating.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime

WORD = re.compile(r"[A-Za-z][A-Za-z'\-]*")

# The specifics a reader would act on, and therefore the ones that must be real.
NUMBER = re.compile(r"\b\d+(?:[.,]\d+)?\b")
SIGNAL_ID = re.compile(r"\b(?:evt-\d+|tkt-\d+|[\w.-]+/[\w.-]+#\d+|#\d+)\b")
DATE = re.compile(r"\b\d{4}-\d{2}-\d{2}\b")
ENTITY = re.compile(r"\b[\w]+(?:[-_][\w]+)+\b")

# Numbers a reader would not trace to a signal: ordinary quantities in prose.
BENIGN_NUMBERS = {"0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "100"}


@dataclass(frozen=True)
class JargonHit:
    term: str
    count: int


@dataclass(frozen=True)
class Jargon:
    density: float
    total_tokens: int
    hits: list[JargonHit]


@dataclass(frozen=True)
class DeterministicFaithfulness:
    score: float
    checked_tokens: int
    ungrounded_tokens: list[str]


def jargon_density(text: str, terms: list[str]) -> Jargon:
    """Share of tokens that are technical terms, plus which ones fired.

    The hit list is the point. "4.1%" tells a prompt author nothing actionable;
    "idempotent x3, backpressure x2" tells them exactly which sentence to rewrite.
    """
    words = [word.lower() for word in WORD.findall(text)]
    if not words:
        return Jargon(density=0.0, total_tokens=0, hits=[])

    normalized_terms = {term.strip().lower() for term in terms if term.strip()}

    counts: dict[str, int] = {}
    for word in words:
        if word in normalized_terms:
            counts[word] = counts.get(word, 0) + 1

    # Multi-word terms are matched against the raw text rather than the token
    # list, since they cannot appear as a single token.
    lowered = text.lower()
    for term in normalized_terms:
        if " " in term:
            occurrences = lowered.count(term)
            if occurrences:
                counts[term] = counts.get(term, 0) + occurrences

    total_hits = sum(counts.values())
    hits = sorted(
        (JargonHit(term=term, count=count) for term, count in counts.items()),
        key=lambda hit: (-hit.count, hit.term),
    )

    return Jargon(density=total_hits / len(words), total_tokens=len(words), hits=hits)


def _grounding_corpus(signals: list[dict]) -> str:
    """Everything a digest is allowed to draw a specific from."""
    parts: list[str] = []
    for signal in signals:
        for key in ("id", "title", "body", "project", "severity", "kind", "state"):
            value = signal.get(key)
            if isinstance(value, str):
                parts.append(value)
        labels = signal.get("labels")
        if isinstance(labels, list):
            parts.extend(str(label) for label in labels)
        for key in ("dueAt", "sourceCreatedAt", "sourceUpdatedAt"):
            value = signal.get(key)
            if isinstance(value, str):
                parts.append(value)
                # A digest may reasonably write the date without the time.
                parts.append(value[:10])
        for key in ("score", "daysOverdue", "diffSize"):
            value = signal.get(key)
            if value is not None:
                parts.append(str(value))
                if isinstance(value, float):
                    parts.append(str(round(value)))
                    parts.append(f"{value:.1f}")
                    parts.append(f"{value:.2f}")
    return " ".join(parts).lower()


def deterministic_faithfulness(text: str, signals: list[dict]) -> DeterministicFaithfulness:
    """Every specific in the digest must appear in the source signals.

    Exact matching, no model. This catches the most damaging failure mode there
    is: a confidently stated number, date, or service name that exists nowhere in
    the data. It cannot catch an unsupported causal claim, which is what the
    model-assisted layer is for, and the two are reported separately so it stays
    obvious which one moved.
    """
    corpus = _grounding_corpus(signals)

    candidates: list[str] = []
    candidates.extend(SIGNAL_ID.findall(text))
    candidates.extend(DATE.findall(text))
    candidates.extend(ENTITY.findall(text))
    candidates.extend(n for n in NUMBER.findall(text) if n not in BENIGN_NUMBERS)

    # Deduplicate but keep order, so the report reads in the order a person would
    # encounter the problems.
    seen: set[str] = set()
    unique: list[str] = []
    for candidate in candidates:
        key = candidate.lower()
        if key not in seen:
            seen.add(key)
            unique.append(candidate)

    if not unique:
        # A digest with no specifics is vague, not unfaithful. Readability and
        # the judge are the metrics that should punish that.
        return DeterministicFaithfulness(score=1.0, checked_tokens=0, ungrounded_tokens=[])

    ungrounded = [token for token in unique if token.lower() not in corpus]
    grounded = len(unique) - len(ungrounded)

    return DeterministicFaithfulness(
        score=grounded / len(unique),
        checked_tokens=len(unique),
        ungrounded_tokens=ungrounded,
    )


def parse_iso(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))
