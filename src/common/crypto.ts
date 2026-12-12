import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { EncryptionKey } from '../config/app-config.js';

export interface Sealed {
  /** `base64(iv).base64(tag).base64(ciphertext)` */
  payload: string;
  keyId: string;
}

export class EncryptionUnavailableError extends Error {
  constructor() {
    super('CONTENT_ENCRYPTION_KEYS no está configurada: no se puede usar contentPolicy=AUDIT');
    this.name = 'EncryptionUnavailableError';
  }
}

/** AES-256-GCM con rotación por `keyId`: la clave activa cifra, todas las configuradas descifran. */
export class ContentCipher {
  private readonly byId = new Map<string, Buffer>();
  private readonly active: EncryptionKey | undefined;

  constructor(keys: readonly EncryptionKey[], activeKeyId?: string) {
    for (const entry of keys) this.byId.set(entry.keyId, entry.key);
    this.active = activeKeyId ? keys.find((k) => k.keyId === activeKeyId) : keys[0];
  }

  get enabled(): boolean {
    return this.active !== undefined;
  }

  seal(plaintext: string): Sealed {
    if (!this.active) throw new EncryptionUnavailableError();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.active.key, iv);
    // keyId como AAD: un payload no se puede descifrar presentándolo con otro keyId.
    cipher.setAAD(Buffer.from(this.active.keyId));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const payload = [iv, cipher.getAuthTag(), ciphertext]
      .map((b) => b.toString('base64'))
      .join('.');
    return { payload, keyId: this.active.keyId };
  }

  open(sealed: Sealed): string {
    const key = this.byId.get(sealed.keyId);
    if (!key) throw new Error(`Clave de cifrado desconocida: ${sealed.keyId}`);
    const parts = sealed.payload.split('.');
    if (parts.length !== 3) throw new Error('Payload cifrado inválido');
    const [iv, tag, data] = parts.map((p) => Buffer.from(p, 'base64')) as [Buffer, Buffer, Buffer];
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(sealed.keyId));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  }
}

/** JSON con claves ordenadas (determinista) para hashear contenido. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Enmascara un destinatario para el ledger (`jo***@example.test`, `+59***21`). */
export function maskRecipient(value: string): string {
  const at = value.indexOf('@');
  if (at > 0) return `${value.slice(0, Math.min(2, at))}***${value.slice(at)}`;
  if (value.length <= 4) return '***';
  return `${value.slice(0, 3)}***${value.slice(-2)}`;
}
