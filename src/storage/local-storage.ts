import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { MessagingConfig } from '../config/messaging-config.js';
import {
  CONTENT_TYPES,
  ImageStorage,
  type ObjectInfo,
  type SignedUpload,
  type UploadRequest,
} from './image-storage.js';

type LocalConfig = MessagingConfig['storage']['local'];

/** Partes que cubre la firma. */
export interface SignedParts {
  method: 'GET' | 'PUT';
  name: string;
  exp: number;
  ct?: string;
  len?: number;
}

/** Ruta pública del controlador local (relativa al origen; el shell la sirve por el mismo ingress). */
export const LOCAL_STORAGE_PATH = '/api/content/v1/storage/local';

/** Adaptador de desarrollo: guarda en disco y "prefirma" con HMAC hacia el propio controlador local. */
export class LocalImageStorage extends ImageStorage {
  readonly driver = 'local' as const;
  readonly root: string;

  constructor(private readonly config: LocalConfig) {
    super();
    this.root = resolve(config.dir);
  }

  /** Firma HMAC sobre método, nombre, vencimiento y (en PUT) tipo y tamaño. */
  signature(p: SignedParts): string {
    return createHmac('sha256', this.config.secret ?? '')
      .update([p.method, p.name, p.exp, p.ct ?? '', p.len ?? 0].join('|'))
      .digest('hex');
  }

  verify(p: SignedParts, sig: string): boolean {
    if (!Number.isFinite(p.exp) || p.exp < Date.now() / 1000) return false;
    const expected = Buffer.from(this.signature(p));
    const given = Buffer.from(sig);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  pathOf(name: string): string {
    return join(this.root, name);
  }

  private base(): string {
    return `${this.config.publicBaseUrl ?? ''}${LOCAL_STORAGE_PATH}`;
  }

  async signUpload(request: UploadRequest): Promise<SignedUpload> {
    await mkdir(this.root, { recursive: true });
    const name = request.key.replace(/^images\//, '');
    const exp = Math.floor((request.now ?? new Date()).getTime() / 1000) + request.ttlSeconds;
    const sig = this.signature({
      method: 'PUT',
      name,
      exp,
      ct: request.contentType,
      len: request.size,
    });
    const query = new URLSearchParams({
      exp: String(exp),
      ct: request.contentType,
      len: String(request.size),
      sig,
    });
    return {
      url: `${this.base()}/${name}?${query}`,
      method: 'PUT',
      headers: { 'Content-Type': request.contentType },
    };
  }

  signDownload(key: string, ttlSeconds: number, now: Date = new Date()): Promise<string> {
    const name = key.replace(/^images\//, '');
    const exp = Math.floor(now.getTime() / 1000) + ttlSeconds;
    const sig = this.signature({ method: 'GET', name, exp });
    return Promise.resolve(
      `${this.base()}/${name}?${new URLSearchParams({ exp: String(exp), sig })}`,
    );
  }

  async head(key: string): Promise<ObjectInfo | null> {
    const name = key.replace(/^images\//, '');
    try {
      const info = await stat(this.pathOf(name));
      return { size: info.size, contentType: CONTENT_TYPES[name.split('.').pop() ?? ''] ?? '' };
    } catch {
      return null;
    }
  }
}
