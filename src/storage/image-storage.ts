/** Petición firmada que el cliente ejecuta directamente contra el storage. */
export interface SignedUpload {
  url: string;
  method: 'PUT';
  /** Cabeceras que el cliente DEBE enviar tal cual (forman parte de la firma). */
  headers: Record<string, string>;
}

export interface UploadRequest {
  key: string;
  contentType: string;
  size: number;
  ttlSeconds: number;
  now?: Date;
}

export interface ObjectInfo {
  size: number;
  contentType: string;
}

/** Puerto de storage S3-compatible para imágenes adjuntas. Adaptadores: S3/MinIO, local (dev) y deshabilitado. */
export abstract class ImageStorage {
  abstract readonly driver: 'none' | 'local' | 's3';
  /** URL prefirmada de subida: ata clave, tipo y tamaño exactos. */
  abstract signUpload(request: UploadRequest): Promise<SignedUpload>;
  /** URL prefirmada de lectura de corta duración. */
  abstract signDownload(key: string, ttlSeconds: number, now?: Date): Promise<string>;
  /** `null` si el objeto no existe. */
  abstract head(key: string): Promise<ObjectInfo | null>;
}

export const IMAGE_STORAGE = Symbol('IMAGE_STORAGE');

/** Sin storage configurado: las funciones de imagen responden 503. */
export class DisabledImageStorage extends ImageStorage {
  readonly driver = 'none' as const;
  signUpload(): Promise<SignedUpload> {
    return Promise.reject(new Error('storage no configurado'));
  }
  signDownload(): Promise<string> {
    return Promise.reject(new Error('storage no configurado'));
  }
  head(): Promise<ObjectInfo | null> {
    return Promise.reject(new Error('storage no configurado'));
  }
}

export const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
export const CONTENT_TYPES: Record<string, string> = Object.fromEntries(
  Object.entries(EXTENSIONS).map(([type, ext]) => [ext, type]),
);

/** Clave emitida por este servicio: `images/<uuid>.<ext>`. Nada más se acepta (sin rutas ni `..`). */
export const IMAGE_KEY =
  /^images\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif)$/;
