-- CreateTable
CREATE TABLE "Signal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "source" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "titleLower" TEXT NOT NULL,
    "body" TEXT,
    "url" TEXT,
    "state" TEXT NOT NULL,
    "author" TEXT,
    "project" TEXT,
    "labelsJson" TEXT NOT NULL DEFAULT '[]',
    "severity" TEXT,
    "diffSize" INTEGER,
    "dueAt" DATETIME,
    "sourceCreatedAt" DATETIME NOT NULL,
    "sourceUpdatedAt" DATETIME NOT NULL,
    "ingestedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rawJson" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "SignalEstimate" (
    "signalId" TEXT NOT NULL PRIMARY KEY,
    "businessValue" REAL,
    "timeCriticality" REAL,
    "riskReduction" REAL,
    "effort" REAL,
    "note" TEXT,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SignalEstimate_signalId_fkey" FOREIGN KEY ("signalId") REFERENCES "Signal" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Score" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "signalId" TEXT NOT NULL,
    "businessValue" REAL NOT NULL,
    "timeCriticality" REAL NOT NULL,
    "riskReduction" REAL NOT NULL,
    "effort" REAL NOT NULL,
    "costOfDelay" REAL NOT NULL,
    "wsjfBase" REAL NOT NULL,
    "deadlineMultiplier" REAL NOT NULL,
    "total" REAL NOT NULL,
    "breakdownJson" TEXT NOT NULL,
    "inputSource" TEXT NOT NULL,
    "engineVersion" TEXT NOT NULL,
    "scoredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Score_signalId_fkey" FOREIGN KEY ("signalId") REFERENCES "Signal" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SyncRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "source" TEXT NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    "status" TEXT NOT NULL,
    "cursor" TEXT,
    "itemsSeen" INTEGER NOT NULL DEFAULT 0,
    "itemsIngested" INTEGER NOT NULL DEFAULT 0,
    "itemsSkipped" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT
);

-- CreateTable
CREATE TABLE "WebhookDelivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "deliveryId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "receivedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "signatureValid" BOOLEAN NOT NULL,
    "outcome" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "DeadLetter" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "source" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "payloadJson" TEXT NOT NULL,
    "error" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "lastAttemptAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" DATETIME
);

-- CreateTable
CREATE TABLE "Digest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "periodStart" DATETIME NOT NULL,
    "periodEnd" DATETIME NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "DigestSection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "digestId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "heading" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "signalIdsJson" TEXT NOT NULL DEFAULT '[]',
    "editedByHuman" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "DigestSection_digestId_fkey" FOREIGN KEY ("digestId") REFERENCES "Digest" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Delivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "digestId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "responseJson" TEXT,
    "sentAt" DATETIME,
    CONSTRAINT "Delivery_digestId_fkey" FOREIGN KEY ("digestId") REFERENCES "Digest" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "EvalRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "promptVersion" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    "summaryJson" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "EvalCase" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "evalRunId" TEXT NOT NULL,
    "scenarioId" TEXT NOT NULL,
    "fkGrade" REAL NOT NULL,
    "jargonDensity" REAL NOT NULL,
    "faithfulnessDeterministic" REAL NOT NULL,
    "faithfulnessClaimLevel" REAL,
    "judgeTone" REAL,
    "judgeUsefulness" REAL,
    "passed" BOOLEAN NOT NULL,
    "failuresJson" TEXT NOT NULL DEFAULT '[]',
    "outputJson" TEXT NOT NULL,
    CONSTRAINT "EvalCase_evalRunId_fkey" FOREIGN KEY ("evalRunId") REFERENCES "EvalRun" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "Signal_idempotencyKey_key" ON "Signal"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Signal_dueAt_idx" ON "Signal"("dueAt");

-- CreateIndex
CREATE INDEX "Signal_state_idx" ON "Signal"("state");

-- CreateIndex
CREATE INDEX "Signal_ingestedAt_idx" ON "Signal"("ingestedAt");

-- CreateIndex
CREATE INDEX "Signal_titleLower_idx" ON "Signal"("titleLower");

-- CreateIndex
CREATE UNIQUE INDEX "Signal_source_sourceId_key" ON "Signal"("source", "sourceId");

-- CreateIndex
CREATE INDEX "Score_signalId_scoredAt_idx" ON "Score"("signalId", "scoredAt");

-- CreateIndex
CREATE INDEX "Score_total_idx" ON "Score"("total");

-- CreateIndex
CREATE INDEX "SyncRun_source_startedAt_idx" ON "SyncRun"("source", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookDelivery_deliveryId_key" ON "WebhookDelivery"("deliveryId");

-- CreateIndex
CREATE INDEX "WebhookDelivery_source_receivedAt_idx" ON "WebhookDelivery"("source", "receivedAt");

-- CreateIndex
CREATE INDEX "DeadLetter_resolvedAt_lastAttemptAt_idx" ON "DeadLetter"("resolvedAt", "lastAttemptAt");

-- CreateIndex
CREATE INDEX "Digest_periodStart_periodEnd_idx" ON "Digest"("periodStart", "periodEnd");

-- CreateIndex
CREATE INDEX "DigestSection_digestId_order_idx" ON "DigestSection"("digestId", "order");

-- CreateIndex
CREATE UNIQUE INDEX "DigestSection_digestId_key_key" ON "DigestSection"("digestId", "key");

-- CreateIndex
CREATE INDEX "Delivery_digestId_idx" ON "Delivery"("digestId");

-- CreateIndex
CREATE INDEX "EvalRun_promptVersion_startedAt_idx" ON "EvalRun"("promptVersion", "startedAt");

-- CreateIndex
CREATE INDEX "EvalCase_evalRunId_idx" ON "EvalCase"("evalRunId");

-- CreateIndex
CREATE UNIQUE INDEX "EvalCase_evalRunId_scenarioId_key" ON "EvalCase"("evalRunId", "scenarioId");
