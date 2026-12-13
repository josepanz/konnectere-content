import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { EXTENSIONS, IMAGE_KEY, IMAGE_STORAGE, ImageStorage } from './image-storage.js';

export interface UploadTicket {
  key: string;
  uploadUrl: string;
  method: 'PUT';
  headers: Record<string, string>;
  expiresAt: string;
  maxBytes: number;
}

@Injectable()
export class ImageService {
  constructor(
    @Inject(IMAGE_STORAGE) private readonly storage: ImageStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  get enabled(): boolean {
    return this.storage.driver !== 'none';
  }

  private requireStorage(): void {
    if (!this.enabled) throw new ServiceUnavailableException('Storage de imágenes no configurado');
  }

  /** Valida tipo y tamaño y devuelve una URL prefirmada de subida de un solo objeto. */
  async createUpload(contentType: string, size: number, now = new Date()): Promise<UploadTicket> {
    this.requireStorage();
    const { image } = this.config.messaging.storage;
    if (!image.allowedTypes.includes(contentType) || !(contentType in EXTENSIONS)) {
      throw new UnprocessableEntityException(
        `Tipo de imagen no permitido (permitidos: ${image.allowedTypes.join(', ')})`,
      );
    }
    if (size < 1 || size > image.maxBytes) {
      throw new UnprocessableEntityException(`Tamaño inválido (máximo ${image.maxBytes} bytes)`);
    }
    const key = `images/${randomUUID()}.${EXTENSIONS[contentType]}`;
    const signed = await this.storage.signUpload({
      key,
      contentType,
      size,
      ttlSeconds: image.uploadUrlTtlSeconds,
      now,
    });
    return {
      key,
      uploadUrl: signed.url,
      method: signed.method,
      headers: signed.headers,
      expiresAt: new Date(now.getTime() + image.uploadUrlTtlSeconds * 1000).toISOString(),
      maxBytes: image.maxBytes,
    };
  }

  /** La clave debe ser una de las emitidas por este servicio y el objeto debe existir, con tipo y tamaño válidos. */
  async assertUploaded(key: string): Promise<void> {
    this.requireStorage();
    if (!IMAGE_KEY.test(key)) throw new UnprocessableEntityException('imageKey inválida');
    const info = await this.storage.head(key);
    const { image } = this.config.messaging.storage;
    if (!info) throw new UnprocessableEntityException('La imagen todavía no fue subida');
    if (info.size > image.maxBytes || !image.allowedTypes.includes(info.contentType)) {
      throw new UnprocessableEntityException(
        'La imagen subida excede el tamaño o el tipo permitidos',
      );
    }
  }

  /** URL firmada de lectura de corta duración; `undefined` si no hay imagen o no hay storage. */
  async urlFor(key: string | null | undefined): Promise<string | undefined> {
    if (!key || !this.enabled || !IMAGE_KEY.test(key)) return undefined;
    return this.storage.signDownload(key, this.config.messaging.storage.image.urlTtlSeconds);
  }
}
