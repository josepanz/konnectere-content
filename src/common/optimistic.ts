import { BadRequestException } from '@nestjs/common';
import { PreconditionRequiredException } from './errors.js';

type Headers_ = Record<string, string | string[] | undefined>;

/** Parsea `If-Match` (`"3"`, `W/"3"` o `3`) a número; `undefined` si no vino. */
export function ifMatchVersion(headers: Headers_): number | undefined {
  const raw = headers['if-match'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined) return undefined;
  const match = /^(?:W\/)?"?(\d{1,9})"?$/.exec(value.trim());
  if (!match)
    throw new BadRequestException('If-Match inválido (se espera la versión del registro)');
  return Number(match[1]);
}

/**
 * Versión esperada de una escritura: header `If-Match` o campo `version` del cuerpo.
 * Si vienen ambos deben coincidir. Sin ninguno: 428.
 */
export function expectedVersion(headers: Headers_, bodyVersion: number | undefined): number {
  const header = ifMatchVersion(headers);
  if (header !== undefined && bodyVersion !== undefined && header !== bodyVersion) {
    throw new BadRequestException('If-Match y version del cuerpo no coinciden');
  }
  const version = header ?? bodyVersion;
  if (version === undefined) throw new PreconditionRequiredException();
  return version;
}
