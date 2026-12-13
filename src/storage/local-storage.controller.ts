import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import {
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Put,
  Query,
  Req,
  Res,
  UnprocessableEntityException,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { CONTENT_TYPES, IMAGE_STORAGE, ImageStorage } from './image-storage.js';
import { LocalImageStorage } from './local-storage.js';

const NAME = /^[0-9a-f-]{36}\.(png|jpg|webp|gif)$/;

/**
 * Subida/lectura para el adaptador local (sólo desarrollo). No usa sesión: la autorización es la firma HMAC de
 * corta duración de la URL (método, nombre, vencimiento y, en PUT, tipo y tamaño exactos).
 */
@Controller('storage/local')
@SkipThrottle()
@ApiExcludeController()
export class LocalStorageController {
  constructor(
    @Inject(IMAGE_STORAGE) private readonly storage: ImageStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private local(name: string): LocalImageStorage {
    if (!(this.storage instanceof LocalImageStorage) || !NAME.test(name)) {
      throw new NotFoundException();
    }
    return this.storage;
  }

  @Put(':name')
  @HttpCode(204)
  async upload(
    @Param('name') name: string,
    @Query() query: Record<string, string | undefined>,
    @Req() req: Request,
  ): Promise<void> {
    const local = this.local(name);
    const type = query.ct ?? '';
    const len = Number(query.len);
    if (
      !local.verify(
        { method: 'PUT', name, exp: Number(query.exp), ct: type, len },
        query.sig ?? '',
      ) ||
      req.headers['content-type'] !== type ||
      type !== CONTENT_TYPES[name.split('.').pop() ?? '']
    ) {
      throw new ForbiddenException('Firma inválida o vencida');
    }
    await mkdir(local.root, { recursive: true });
    const target = local.pathOf(name);
    const temp = `${target}.${process.pid}.part`;
    let received = 0;
    const counter = new Transform({
      transform: (chunk: Buffer, _enc, done) => {
        received += chunk.length;
        done(received > len ? new Error('excede el tamaño firmado') : null, chunk);
      },
    });
    try {
      await pipeline(req, counter, createWriteStream(temp));
      if (received !== len) throw new Error('tamaño distinto del firmado');
      await rename(temp, target);
    } catch {
      await rm(temp, { force: true });
      throw new UnprocessableEntityException('El cuerpo no coincide con el tamaño firmado');
    }
  }

  @Get(':name')
  download(
    @Param('name') name: string,
    @Query() query: Record<string, string | undefined>,
    @Res() res: Response,
  ): void {
    const local = this.local(name);
    if (!local.verify({ method: 'GET', name, exp: Number(query.exp) }, query.sig ?? '')) {
      throw new ForbiddenException('Firma inválida o vencida');
    }
    const maxAge = this.config.messaging.storage.image.urlTtlSeconds;
    res.set({
      'Content-Type': CONTENT_TYPES[name.split('.').pop() ?? ''] ?? 'application/octet-stream',
      'Cache-Control': `private, max-age=${maxAge}`,
      'Content-Security-Policy': "default-src 'none'",
    });
    const stream = createReadStream(local.pathOf(name));
    stream.on('error', () => res.status(404).end());
    stream.pipe(res);
  }
}
