import { createHash, createHmac } from 'node:crypto';
import type { MessagingConfig } from '../config/messaging-config.js';
import {
  CONTENT_TYPES,
  ImageStorage,
  type ObjectInfo,
  type SignedUpload,
  type UploadRequest,
} from './image-storage.js';

type S3Config = MessagingConfig['storage']['s3'];
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const hex = (data: string) => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string) =>
  createHmac('sha256', key).update(data).digest();
const rfc3986 = (v: string) =>
  encodeURIComponent(v).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

export interface PresignInput {
  method: 'GET' | 'PUT' | 'HEAD';
  /** Host (con puerto si no es el estándar) y ruta ya codificada. */
  host: string;
  path: string;
  /** Cabeceras firmadas (además de `host`), en minúsculas. */
  headers?: Record<string, string>;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  expiresSeconds: number;
  now: Date;
}

/** Firma AWS SigV4 por query string (`UNSIGNED-PAYLOAD`). Devuelve la query completa con la firma. */
export function presignQuery(input: PresignInput): string {
  const stamp = input.now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
  const date = stamp.slice(0, 8);
  const scope = `${date}/${input.region}/s3/aws4_request`;
  const headers: Record<string, string> = { host: input.host, ...input.headers };
  const names = Object.keys(headers).sort();
  const query: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${input.accessKeyId}/${scope}`,
    'X-Amz-Date': stamp,
    'X-Amz-Expires': String(input.expiresSeconds),
    'X-Amz-SignedHeaders': names.join(';'),
  };
  const canonicalQuery = Object.keys(query)
    .sort()
    .map((k) => `${rfc3986(k)}=${rfc3986(query[k] as string)}`)
    .join('&');
  const canonicalHeaders = names.map((n) => `${n}:${(headers[n] as string).trim()}\n`).join('');
  const canonical = [
    input.method,
    input.path,
    canonicalQuery,
    canonicalHeaders,
    names.join(';'),
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, hex(canonical)].join('\n');
  const kSigning = hmac(
    hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, date), input.region), 's3'),
    'aws4_request',
  );
  const signature = createHmac('sha256', kSigning).update(toSign).digest('hex');
  return `${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/** Adaptador S3/MinIO: URLs prefirmadas SigV4 sin SDK. Path-style por defecto (MinIO); virtual-hosted si se desactiva. */
export class S3ImageStorage extends ImageStorage {
  readonly driver = 's3' as const;

  constructor(
    private readonly config: S3Config,
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
  ) {
    super();
  }

  private target(key: string): { origin: string; host: string; path: string } {
    const endpoint = new URL(
      this.config.endpoint ?? `https://s3.${this.config.region}.amazonaws.com`,
    );
    const encodedKey = key.split('/').map(rfc3986).join('/');
    if (this.config.forcePathStyle) {
      return {
        origin: endpoint.origin,
        host: endpoint.host,
        path: `/${rfc3986(this.config.bucket ?? '')}/${encodedKey}`,
      };
    }
    const host = `${this.config.bucket}.${endpoint.host}`;
    return { origin: `${endpoint.protocol}//${host}`, host, path: `/${encodedKey}` };
  }

  private sign(request: {
    method: 'GET' | 'PUT' | 'HEAD';
    key: string;
    ttl: number;
    now: Date;
    headers?: Record<string, string>;
  }): string {
    const t = this.target(request.key);
    const query = presignQuery({
      method: request.method,
      host: t.host,
      path: t.path,
      ...(request.headers ? { headers: request.headers } : {}),
      accessKeyId: this.config.accessKeyId ?? '',
      secretAccessKey: this.config.secretAccessKey ?? '',
      region: this.config.region,
      expiresSeconds: request.ttl,
      now: request.now,
    });
    return `${t.origin}${t.path}?${query}`;
  }

  signUpload(request: UploadRequest): Promise<SignedUpload> {
    const headers = {
      'content-length': String(request.size),
      'content-type': request.contentType,
    };
    return Promise.resolve({
      url: this.sign({
        method: 'PUT',
        key: request.key,
        ttl: request.ttlSeconds,
        now: request.now ?? new Date(),
        headers,
      }),
      method: 'PUT',
      headers: { 'Content-Type': request.contentType },
    });
  }

  signDownload(key: string, ttlSeconds: number, now: Date = new Date()): Promise<string> {
    return Promise.resolve(this.sign({ method: 'GET', key, ttl: ttlSeconds, now }));
  }

  async head(key: string): Promise<ObjectInfo | null> {
    const response = await this.fetchImpl(
      this.sign({ method: 'HEAD', key, ttl: 60, now: new Date() }),
      {
        method: 'HEAD',
        signal: AbortSignal.timeout(5000),
      },
    );
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`S3 HEAD respondió HTTP ${response.status}`);
    const ext = key.split('.').pop() ?? '';
    return {
      size: Number(response.headers.get('content-length') ?? 0),
      contentType: response.headers.get('content-type') ?? CONTENT_TYPES[ext] ?? '',
    };
  }
}
