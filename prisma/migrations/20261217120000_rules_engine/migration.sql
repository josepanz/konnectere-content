-- Motor de reglas de notificación (ADR 0013: migración aditiva, compatible con la versión anterior).
-- Agrega columnas con default o nulables y tablas nuevas; no altera ni borra nada existente.
-- CreateEnum
CREATE TYPE "EmissionStatus" AS ENUM ('QUEUED', 'PROCESSING', 'PROCESSED', 'PARTIAL', 'FAILED', 'NO_RULES');

-- AlterTable
ALTER TABLE "known_user" ADD COLUMN     "username" TEXT;

-- AlterTable
ALTER TABLE "event_definition" ADD COLUMN     "contextSchema" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "resourceType" TEXT,
ADD COLUMN     "source" TEXT;

-- CreateTable
CREATE TABLE "notification_rule" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "eventKey" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "conditions" JSONB,
    "recipients" JSONB NOT NULL DEFAULT '[]',
    "excludeActor" BOOLEAN NOT NULL DEFAULT true,
    "excludeUserIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "channels" "Channel"[] DEFAULT ARRAY[]::"Channel"[],
    "templateOverrides" JSONB,
    "content" JSONB,
    "action" JSONB,
    "category" TEXT,
    "severity" "Severity",
    "throttle" JSONB,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "last_changed_at" TIMESTAMPTZ(3),
    "last_changed_by" TEXT,
    "changed_reason" TEXT,
    "aud_version" INTEGER NOT NULL DEFAULT 1,
    "checksum" TEXT,
    "change_signature" TEXT,

    CONSTRAINT "notification_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_emission" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "source" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "actorId" TEXT,
    "resourceType" TEXT,
    "resourceId" TEXT,
    "context" JSONB NOT NULL DEFAULT '{}',
    "pendingInput" JSONB,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "EmissionStatus" NOT NULL DEFAULT 'PROCESSING',
    "rulesMatched" INTEGER NOT NULL DEFAULT 0,
    "recipients" INTEGER NOT NULL DEFAULT 0,
    "deliveries" JSONB NOT NULL DEFAULT '{}',
    "evaluation" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,
    "traceId" TEXT,

    CONSTRAINT "event_emission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rule_throttle" (
    "ruleId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "rule_throttle_pkey" PRIMARY KEY ("ruleId","key")
);

-- CreateIndex
CREATE INDEX "notification_rule_eventKey_active_priority_idx" ON "notification_rule"("eventKey", "active", "priority");

-- CreateIndex
CREATE INDEX "event_emission_eventKey_receivedAt_idx" ON "event_emission"("eventKey", "receivedAt" DESC);

-- CreateIndex
CREATE INDEX "event_emission_resourceType_resourceId_idx" ON "event_emission"("resourceType", "resourceId");

-- CreateIndex
CREATE INDEX "event_emission_source_receivedAt_idx" ON "event_emission"("source", "receivedAt" DESC);

-- CreateIndex
CREATE INDEX "event_emission_status_updatedAt_idx" ON "event_emission"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "event_emission_receivedAt_idx" ON "event_emission"("receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "event_emission_source_idempotencyKey_key" ON "event_emission"("source", "idempotencyKey");

-- CreateIndex
CREATE INDEX "rule_throttle_expiresAt_idx" ON "rule_throttle"("expiresAt");

-- CreateIndex
CREATE INDEX "event_definition_source_idx" ON "event_definition"("source");


-- Auditoría de datos (knx-audit) de las reglas: opt-in idempotente + sincronización de columnas y trigger.
INSERT INTO "data_audit_table" ("table_name", "pk_columns", "volatile_columns") VALUES
  ('notification_rule', NULL, ARRAY['updatedAt']::TEXT[])
ON CONFLICT ("table_name") DO UPDATE SET
  "pk_columns" = coalesce(EXCLUDED."pk_columns", "data_audit_table"."pk_columns"),
  "volatile_columns" = EXCLUDED."volatile_columns";

SELECT fn_knx_data_audit_sync();
