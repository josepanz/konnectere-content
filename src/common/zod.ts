import { BadRequestException } from '@nestjs/common';
import type { z } from 'zod';

/** Valida con zod; los errores salen como 400 problem+json. */
export function parseOrBadRequest<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new BadRequestException(
      result.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`),
    );
  }
  return result.data;
}
