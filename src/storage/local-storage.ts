import { createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, type ReadStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { basename, resolve, sep } from 'node:path';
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

  /** Ruta del objeto dentro de la raíz del storage; lanza si el nombre intenta salir de ella. */
  pathOf(name: string): string {
    const full = resolve(this.root, basename(name));
    if (!full.startsWith(this.root + sep)) throw new Error('ruta fuera del storage');
    return full;
  }

  /** Guarda el cuerpo con exactamente `len` bytes (escribe a un temporal y renombra). Lanza si no coincide. */
  async save(name: string, body: Readable, len: number): Promise<void> {
    await mkdir(this.root, { recursive: true });
    const target = this.pathOf(name);
    const temp = `${target}.${process.pid}.part`;
    let received = 0;
    const counter = new Transform({
      transform: (chunk: Buffer, _enc, done) => {
        received += chunk.length;
        done(received > len ? new Error('excede el tamaño firmado') : null, chunk);
      },
    });
    try {
      await pipeline(body, counter, createWriteStream(temp));
      if (received !== len) throw new Error('tamaño distinto del firmado');
      await rename(temp, target);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  open(name: string): ReadStream {
    return createReadStream(this.pathOf(name));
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
