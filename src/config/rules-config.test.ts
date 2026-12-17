import { describe, expect, it } from 'vitest';
import { testEnv } from '../../test/support/env.js';
import { loadConfig } from './app-config.js';

describe('configuración del motor de reglas', () => {
  it('trae los valores por defecto documentados', () => {
    const { rules } = loadConfig(testEnv({ SEED_DEFAULT_RULES: 'true' })).messaging;
    expect(rules).toMatchObject({
      enabled: true,
      contextMaxBytes: 32768,
      syncMaxRecipients: 500,
      emissionRetentionDays: 90,
      maxPerEvent: 50,
      recipientSpecsMax: 20,
      queueCron: '* * * * *',
      seedDefaults: true,
    });
    expect(rules.sourceAliases.size).toBe(0);
  });

  it('lee las variables y los alias de source', () => {
    const { rules } = loadConfig(
      testEnv({
        RULES_ENGINE_ENABLED: 'false',
        EVENT_CONTEXT_MAX_BYTES: '1024',
        EVENT_SYNC_MAX_RECIPIENTS: '10',
        EVENT_EMISSION_RETENTION_DAYS: '7',
        RULES_MAX_PER_EVENT: '5',
        RULE_RECIPIENT_SPECS_MAX: '3',
        EVENT_SOURCE_ALIASES: 'crm-bff=crm, billing-bff=billing',
      }),
    ).messaging;
    expect(rules).toMatchObject({
      enabled: false,
      contextMaxBytes: 1024,
      syncMaxRecipients: 10,
      maxPerEvent: 5,
    });
    expect(rules.sourceAliases.get('crm-bff')).toBe('crm');
    expect(rules.sourceAliases.get('billing-bff')).toBe('billing');
  });

  it('rechaza valores inválidos', () => {
    expect(() => loadConfig(testEnv({ EVENT_SOURCE_ALIASES: 'solo-id' }))).toThrow(
      /EVENT_SOURCE_ALIASES/,
    );
    expect(() => loadConfig(testEnv({ EVENT_CONTEXT_MAX_BYTES: '10' }))).toThrow();
  });
});
