import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import {
  type ChannelKey,
  type LayoutInput,
  type LayoutRecord,
  type MessageFilter,
  type MessageRecord,
  type MessageUpdate,
  type NewMessage,
  type TemplateInput,
  type TemplatePatch,
  type TemplateRecord,
} from './content.repository.js';
import { PrismaDeliveryRepository } from './prisma-delivery.repository.js';
import { before, channelToDb, toMessage, toTemplate } from './prisma-mappers.js';

@Injectable()
export class PrismaContentRepository extends PrismaDeliveryRepository {
  // ---- layouts ----
  listLayouts(): Promise<LayoutRecord[]> {
    return this.prisma.layout.findMany({ orderBy: { brandId: 'asc' } });
  }
  findLayoutByBrand(brandId: string): Promise<LayoutRecord | null> {
    return this.prisma.layout.findUnique({ where: { brandId } });
  }
  findLayout(id: string): Promise<LayoutRecord | null> {
    return this.prisma.layout.findUnique({ where: { id } });
  }
  async createLayout(input: LayoutInput): Promise<LayoutRecord | null> {
    try {
      return await this.prisma.layout.create({ data: input });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        return null;
      throw error;
    }
  }
  async updateLayout(
    id: string,
    patch: Partial<LayoutInput>,
    expectedVersion?: number,
  ): Promise<LayoutRecord | 'conflict' | null> {
    const { count } = await this.prisma.layout.updateMany({
      where: { id, ...(expectedVersion !== undefined ? { version: expectedVersion } : {}) },
      data: { ...patch, version: { increment: 1 } },
    });
    const current = await this.prisma.layout.findUnique({ where: { id } });
    if (count === 0) return current ? 'conflict' : null;
    return current;
  }
  async deleteLayout(id: string): Promise<boolean> {
    const { count } = await this.prisma.layout.deleteMany({ where: { id } });
    return count > 0;
  }

  // ---- templates ----
  async listTemplates(filter: { key?: string; channel?: ChannelKey }): Promise<TemplateRecord[]> {
    const rows = await this.prisma.template.findMany({
      where: {
        ...(filter.key ? { key: filter.key } : {}),
        ...(filter.channel ? { channel: channelToDb(filter.channel) } : {}),
      },
      orderBy: [{ key: 'asc' }, { channel: 'asc' }, { locale: 'asc' }, { version: 'desc' }],
    });
    return rows.map(toTemplate);
  }
  async findTemplate(id: string): Promise<TemplateRecord | null> {
    const row = await this.prisma.template.findUnique({ where: { id } });
    return row ? toTemplate(row) : null;
  }
  async findActiveTemplate(
    key: string,
    channel: ChannelKey,
    locale: string,
  ): Promise<TemplateRecord | null> {
    const row = await this.prisma.template.findFirst({
      where: { key, channel: channelToDb(channel), locale, active: true },
      orderBy: { version: 'desc' },
    });
    return row ? toTemplate(row) : null;
  }
  async createTemplate(input: TemplateInput): Promise<TemplateRecord> {
    const where = { key: input.key, channel: channelToDb(input.channel), locale: input.locale };
    const row = await this.prisma.$transaction(async (tx) => {
      const last = await tx.template.aggregate({ where, _max: { version: true } });
      return tx.template.create({
        data: {
          ...where,
          subject: input.subject ?? null,
          bodyHtml: input.bodyHtml ?? null,
          bodyText: input.bodyText,
          active: input.active ?? true,
          version: (last._max.version ?? 0) + 1,
        },
      });
    });
    return toTemplate(row);
  }
  async updateTemplate(id: string, patch: TemplatePatch): Promise<TemplateRecord | null> {
    try {
      return toTemplate(await this.prisma.template.update({ where: { id }, data: patch }));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025')
        return null;
      throw error;
    }
  }
  async deleteTemplate(id: string): Promise<boolean> {
    const { count } = await this.prisma.template.deleteMany({ where: { id } });
    return count > 0;
  }

  // ---- ledger ----
  async findMessageByKey(callerId: string, idempotencyKey: string): Promise<MessageRecord | null> {
    const row = await this.prisma.message.findUnique({
      where: { callerId_idempotencyKey: { callerId, idempotencyKey } },
    });
    return row ? toMessage(row) : null;
  }
  async createMessage(input: NewMessage): Promise<{ record: MessageRecord; created: boolean }> {
    try {
      const row = await this.prisma.message.create({
        data: { ...input, channel: channelToDb(input.channel) },
      });
      return { record: toMessage(row), created: true };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.findMessageByKey(input.callerId, input.idempotencyKey);
        if (existing) return { record: existing, created: false };
      }
      throw error;
    }
  }
  async updateMessage(id: string, patch: MessageUpdate): Promise<MessageRecord> {
    return toMessage(await this.prisma.message.update({ where: { id }, data: patch }));
  }
  async findMessage(id: string): Promise<MessageRecord | null> {
    const row = await this.prisma.message.findUnique({ where: { id } });
    return row ? toMessage(row) : null;
  }
  async listMessages(filter: MessageFilter): Promise<MessageRecord[]> {
    const rows = await this.prisma.message.findMany({
      where: {
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.channel ? { channel: channelToDb(filter.channel) } : {}),
        ...(filter.sourceService ? { sourceService: filter.sourceService } : {}),
        ...(filter.reference ? { userReference: filter.reference } : {}),
        ...(filter.from || filter.to
          ? {
              createdAt: {
                ...(filter.from ? { gte: filter.from } : {}),
                ...(filter.to ? { lte: filter.to } : {}),
              },
            }
          : {}),
        ...(filter.cursor ? before(filter.cursor) : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: filter.limit,
    });
    return rows.map(toMessage);
  }
  async purgeExpiredContent(now: Date): Promise<number> {
    const { count } = await this.prisma.message.updateMany({
      where: { contentExpiresAt: { lte: now }, contentEnc: { not: null } },
      data: { contentEnc: null, contentKeyId: null, contentExpiresAt: null },
    });
    return count;
  }
}
