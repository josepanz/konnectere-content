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
import { AnnouncementService } from '../../src/announcements/announcement.service.js';
import { BroadcastService } from '../../src/broadcasts/broadcast.service.js';
import { DeviceService } from '../../src/devices/device.service.js';
import { EventService } from '../../src/events/event.service.js';
import { PreferencesService } from '../../src/events/preferences.service.js';
import { SmsStatusService } from '../../src/jobs/sms-status.service.js';
import { JobsService } from '../../src/jobs/jobs.service.js';
import { PushTopicService } from '../../src/push/topic.service.js';
import { DisabledImageStorage, type ImageStorage } from '../../src/storage/image-storage.js';
import { ImageService } from '../../src/storage/image.service.js';
import { ClaimsRecipientResolver } from '../../src/targeting/recipient-resolver.js';
import { EmissionService } from '../../src/rules/emission.service.js';
import { EventDeclarationService } from '../../src/rules/event-declaration.service.js';
import { RuleRecipients } from '../../src/rules/recipients.js';
import { RuleDelivery } from '../../src/rules/rule-delivery.js';
import { RuleRenderer } from '../../src/rules/rule-render.js';
import { RuleEngine } from '../../src/rules/rule-engine.js';
import { RuleSeeder } from '../../src/rules/rule-seeder.service.js';
import { RuleService } from '../../src/rules/rule.service.js';
import { SchedulerRegistry } from '@nestjs/schedule';
import { MemoryMessagingRepository } from './memory.messaging.js';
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
  storage: ImageStorage = new DisabledImageStorage(),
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
  const images = new ImageService(storage, cfg);
  const notifications = new NotificationService(repo, hub, images);
  const messages = new MessageService(repo, templates, registry, notifications, cfg);
  const messaging = new MemoryMessagingRepository();
  const resolver = new ClaimsRecipientResolver(repo, cfg);
  const broadcasts = new BroadcastService(repo, messaging, notifications, images, resolver, cfg);
  const announcements = new AnnouncementService(repo, messaging, images, cfg);
  const eventService = new EventService(messaging, messages);
  const preferences = new PreferencesService(messaging);
  const devices = new DeviceService(messaging, eventService, cfg);
  const topics = new PushTopicService(repo, registry);
  const smsStatus = new SmsStatusService(repo, registry, cfg);
  const ruleRecipients = new RuleRecipients(repo, resolver, cfg);
  const renderer = new RuleRenderer(templates, cfg);
  const delivery = new RuleDelivery(messaging, messages, renderer);
  const engine = new RuleEngine(ruleRecipients, renderer, delivery);
  const rules = new RuleService(messaging, engine, ruleRecipients, messages, cfg);
  const emissions = new EmissionService(messaging, engine, cfg);
  const seeder = new RuleSeeder(messaging, repo, cfg);
  const declarations = new EventDeclarationService(messaging, seeder, cfg);
  const jobs = new JobsService(
    repo,
    broadcasts,
    smsStatus,
    emissions,
    new SchedulerRegistry(),
    cfg,
  );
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
    images,
    messaging,
    resolver,
    broadcasts,
    announcements,
    preferences,
    eventService,
    devices,
    topics,
    smsStatus,
    ruleRecipients,
    engine,
    rules,
    emissions,
    seeder,
    declarations,
    jobs,
  };
}
