import { HttpException } from '@nestjs/common';

/** 428: falta la versión esperada (`If-Match` o campo `version`). */
export class PreconditionRequiredException extends HttpException {
  constructor() {
    super('Falta la versión esperada: enviar `If-Match` o el campo `version`', 428);
  }
}
