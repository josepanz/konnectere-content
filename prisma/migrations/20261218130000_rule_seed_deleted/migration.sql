-- Una regla por defecto borrada por el operador no se vuelve a sembrar (aditiva: columna nulable).
ALTER TABLE "rule_seed" ADD COLUMN "deletedAt" TIMESTAMPTZ(3);
