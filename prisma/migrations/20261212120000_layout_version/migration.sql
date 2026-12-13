-- AlterTable
-- Aditiva y compatible con la versión anterior (ADR 0013): la columna tiene default y el código viejo la ignora.
ALTER TABLE "layout" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
