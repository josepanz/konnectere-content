import { z } from 'zod';
import { PATH_PATTERN } from './paths.js';
import { CONTEXT_FIELD_TYPES } from './rule.types.js';

export const contextFieldSchema = z
  .object({
    path: z.string().max(200).regex(PATH_PATTERN, 'ruta inválida'),
    type: z.enum(CONTEXT_FIELD_TYPES),
    label: z.string().min(1).max(100),
    sample: z.unknown().optional(),
  })
  .strict();

/** Campos del contexto de un evento: rutas únicas, hasta 100. */
export const contextSchemaSchema = z
  .array(contextFieldSchema)
  .max(100)
  .refine((fields) => new Set(fields.map((f) => f.path)).size === fields.length, {
    message: 'rutas repetidas en contextSchema',
  });
