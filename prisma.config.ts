import { defineConfig } from 'prisma/config';

try {
  process.loadEnvFile();
} catch {
  // sin .env: se usa el entorno del proceso
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    // Placeholder sólo para `prisma generate` (no abre conexión); migrate usa DATABASE_URL real.
    url:
      process.env.DATABASE_URL ?? 'postgresql://placeholder:placeholder@localhost:5432/placeholder',
  },
});
