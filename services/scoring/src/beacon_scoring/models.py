"""Wire models.

Field names are camelCase to match the shared zod contract exactly. The contract
test asserts these against the committed JSON Schema, so a change on either side
that breaks the other fails in CI rather than as a malformed response in
production.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

SignalKind = Literal["issue", "pull_request", "review_request", "error_event", "support_ticket"]
SignalState = Literal["open", "closed"]
Severity = Literal["critical", "high", "medium", "low"]
InputSource = Literal["derived", "override", "mixed"]


class Base(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")


class ScoreComponents(Base):
    businessValue: float = Field(ge=0, le=10)
    timeCriticality: float = Field(ge=0, le=10)
    riskReduction: float = Field(ge=0, le=10)
    effort: float = Field(ge=0, le=10)


class ScoreComponentsPartial(Base):
    businessValue: float | None = Field(default=None, ge=0, le=10)
    timeCriticality: float | None = Field(default=None, ge=0, le=10)
    riskReduction: float | None = Field(default=None, ge=0, le=10)
    effort: float | None = Field(default=None, ge=0, le=10)


class ScoreRequestItem(Base):
    id: str
    kind: SignalKind
    state: SignalState
    labels: list[str] = []
    severity: Severity | None = None
    dueAt: datetime | None = None
    sourceCreatedAt: datetime
    sourceUpdatedAt: datetime
    diffSize: int | None = None
    override: ScoreComponentsPartial | None = None


class ScoreRequest(Base):
    items: list[ScoreRequestItem] = Field(max_length=1000)
    # Explicit rather than read from the system clock, so callers control time and
    # the tests are deterministic.
    now: datetime | None = None


class ScoreDerived(Base):
    costOfDelay: float
    wsjfBase: float
    deadlineMultiplier: float
    daysUntilDue: float | None


class ScoreContribution(Base):
    label: str
    value: float
    sharePct: float


class ScoreBreakdown(Base):
    total: float
    components: ScoreComponents
    derived: ScoreDerived
    contributions: list[ScoreContribution]
    deadlineUplift: float
    inputSource: InputSource
    reasons: list[str]
    engineVersion: str


class ScoreResult(Base):
    id: str
    score: ScoreBreakdown


class ScoreResponse(Base):
    engineVersion: str
    results: list[ScoreResult]


class ScoreDelta(Base):
    label: str
    a: float
    b: float
    delta: float


class CompareRequest(Base):
    a: ScoreRequestItem
    b: ScoreRequestItem
    now: datetime | None = None


class CompareResponse(Base):
    a: ScoreBreakdown
    b: ScoreBreakdown
    deltas: list[ScoreDelta]
    largestDifferentiator: str
    summary: str


class Health(Base):
    status: Literal["ok"]
    version: str
    engineVersion: str


# --- text metrics ------------------------------------------------------------


class ReadabilityRequest(Base):
    text: str


class ReadabilityMetric(Base):
    fkGrade: float
    sentenceCount: int
    wordCount: int
    syllableCount: int
    maskedTokens: list[str]


class JargonRequest(Base):
    text: str
    terms: list[str]


class JargonHit(Base):
    term: str
    count: int


class JargonMetric(Base):
    density: float
    totalTokens: int
    hits: list[JargonHit]


class FaithfulnessRequest(Base):
    text: str
    signals: list[dict]


class DeterministicFaithfulness(Base):
    score: float
    checkedTokens: int
    ungroundedTokens: list[str]
