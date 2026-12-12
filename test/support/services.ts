import { vi } from 'vitest';
import { ChannelRegistry } from '../../src/channels/registry.js';
import type {
  DeliveryResult,
  EmailMessage,
  EmailProvider,
  ProviderCatalog,
  PushProvider,
  SmsProvider,
} from '../../src/channels/types.js';
import { loadConfig } from '../../src/config/app-config.js';
import { MessageService } from '../../src/messages/message.service.js';
import { NotificationService } from '../../src/notifications/notification.service.js';
import { LocalPubSub, StreamHub, type StreamEnvelope } from '../../src/notifications/stream.hub.js';
import { TemplateService } from '../../src/templates/template.service.js';
import { testEnv } from './env.js';
import { MemoryContentRepository } from './memory.repository.js';

export class FakeEmail implements EmailProvider {
  sent: EmailMessage[] = [];
  constructor(
    readonly id: string,
    public result: DeliveryResult = { outcome: 'accepted', providerMessageId: 'm-1' },
  ) {}
  send(message: EmailMessage): Promise<DeliveryResult> {
    this.sent.push(message);
    return Promise.resolve(this.result);
  }
}

export class FakeSms implements SmsProvider {
  sent: { to: string; text: string }[] = [];
  constructor(
    readonly id: string,
    public result: DeliveryResult = { outcome: 'accepted' },
  ) {}
  send(message: { to: string; text: string }): Promise<DeliveryResult> {
    this.sent.push(message);
    return Promise.resolve(this.result);
  }
}

export function fakePush(
  id: string,
  kinds: string[],
  outcome: 'accepted' | 'rejected' | 'unavailable' | 'gone',
) {
  const send = vi.fn((_payload: unknown, targets: readonly { id: string }[]) =>
    Promise.resolve(Object.fromEntries(targets.map((t) => [t.id, outcome]))),
  );
  const provider: PushProvider = {
    id,
    supports: (kind) => kinds.includes(kind),
    send: send as PushProvider['send'],
  };
  return { provider, send };
}

export function buildServices(
  extraEnv: Record<string, string> = {},
  catalogOverride?: Partial<ProviderCatalog>,
) {
  const config = loadConfig(testEnv(extraEnv));
  const repo = new MemoryContentRepository();
  const emailA = new FakeEmail('primary');
  const emailB = new FakeEmail('backup');
  const sms = new FakeSms('sms');
  const push = fakePush('push', ['webpush', 'fcm'], 'accepted');
  const catalog: ProviderCatalog = {
    email: { primary: () => emailA, backup: () => emailB },
    sms: { sms: () => sms },
    push: { push: () => push.provider },
    ...catalogOverride,
  };
  const cfg = loadConfig(
    testEnv({
      EMAIL_PROVIDERS: 'primary,backup',
      SMS_PROVIDERS: 'sms',
      PUSH_PROVIDERS: 'push',
      ...extraEnv,
    }),
  );
  const pubsub = new LocalPubSub();
  const hub = new StreamHub(pubsub, cfg);
  const events: StreamEnvelope[] = [];
  const registry = new ChannelRegistry(cfg, catalog);
  const templates = new TemplateService(repo, cfg);
  const notifications = new NotificationService(repo, hub);
  const messages = new MessageService(repo, templates, registry, notifications, cfg);
  return {
    config,
    cfg,
    repo,
    emailA,
    emailB,
    sms,
    push,
    hub,
    events,
    registry,
    templates,
    notifications,
    messages,
    pubsub,
  };
}
