-- Marca de reglas por defecto sembradas (ADR 0013: migración aditiva; sólo tabla nueva).
-- CreateTable
CREATE TABLE "rule_seed" (
    "eventKey" TEXT NOT NULL,
    "seedKey" TEXT NOT NULL,
    "ruleId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rule_seed_pkey" PRIMARY KEY ("eventKey","seedKey")
);
