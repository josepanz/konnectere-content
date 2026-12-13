import { describe, expect, it, vi } from 'vitest';
import { HttpSmsProvider, classifySmsStatus } from '../channels/sms.providers.js';
import type { ProviderCatalog, SmsProvider } from '../channels/types.js';
import { buildServices } from '../../test/support/services.js';

function smsProvider(statuses: Record<string, 'delivered' | 'failed' | 'pending' | 'unknown'>) {
  const status = vi.fn((id: string) => Promise.resolve(statuses[id] ?? 'unknown'));
  let n = 0;
  const provider: SmsProvider = {
    id: 'sms',
    send: () => Promise.resolve({ outcome: 'accepted', providerMessageId: `pm-${(n += 1)}` }),
    status,
  };
  return { provider, status };
}

const send = (s: ReturnType<typeof buildServices>, key: string) =>
  s.messages.send({ channel: 'sms', to: '+595981000000', text: 'hola' }, key, {
    callerId: 'crm',
    sourceService: 'crm',
  });

describe('estado de entrega de SMS', () => {
  it('guarda el id del proveedor y deja la entrega en PENDING', async () => {
    const { provider } = smsProvider({});
    const s = buildServices({}, { sms: { sms: () => provider } } as Partial<ProviderCatalog>);
    const { result } = await send(s, 'sms-key-0001');
    expect(result.status).toBe('ACCEPTED');
    expect(s.repo.messages[0]).toMatchObject({
      providerMessageId: 'pm-1',
      deliveryState: 'PENDING',
    });
    expect(s.messages.summary(s.repo.messages[0] as never)).toMatchObject({
      deliveryState: 'PENDING',
      deliveredAt: null,
    });
  });

  it('el proveedor log no genera seguimiento (no sale a nadie)', async () => {
    const s = buildServices({ SMS_PROVIDERS: 'log' }, {
      sms: {
        log: () => ({
          id: 'log',
          send: () => Promise.resolve({ outcome: 'accepted', providerMessageId: 'log-1' }),
        }),
      },
    } as Partial<ProviderCatalog>);
    await send(s, 'sms-key-0002');
    expect(s.repo.messages[0]?.deliveryState).toBeNull();
  });

  it('poll: entregado, fallido y pendiente; respeta el intervalo y no pisa estados finales', async () => {
    const { provider, status } = smsProvider({
      'pm-1': 'delivered',
      'pm-2': 'failed',
      'pm-3': 'pending',
    });
    const s = buildServices({}, { sms: { sms: () => provider } } as Partial<ProviderCatalog>);
    for (const k of ['a-key-0001', 'b-key-0002', 'c-key-0003']) await send(s, k);
    const now = new Date(Date.now() + 10 * 60_000);
    expect(await s.smsStatus.poll(now)).toEqual({ ran: true, checked: 3, updated: 2 });
    const states = s.repo.messages.map((m) => m.deliveryState);
    expect(states).toEqual(['DELIVERED', 'FAILED', 'PENDING']);
    expect(s.repo.messages[0]?.deliveredAt).toEqual(now);
    expect(s.repo.messages[1]?.error).toMatch(/entrega fallida/);
    // dentro del intervalo mínimo sólo se reconsulta lo pendiente cuando venza
    expect(await s.smsStatus.poll(new Date(now.getTime() + 1000))).toMatchObject({ checked: 0 });
    expect(await s.smsStatus.poll(new Date(now.getTime() + 120_000))).toMatchObject({ checked: 1 });
    expect(status).toHaveBeenCalledTimes(4);
  });

  it('poll respeta el advisory lock y la antigüedad máxima', async () => {
    const { provider } = smsProvider({ 'pm-1': 'delivered' });
    const s = buildServices({ SMS_STATUS_MAX_AGE_HOURS: '1' }, {
      sms: { sms: () => provider },
    } as Partial<ProviderCatalog>);
    await send(s, 'a-key-0001');
    s.repo.lockHeld = true;
    expect(await s.smsStatus.poll()).toMatchObject({ ran: false });
    s.repo.lockHeld = false;
    expect(await s.smsStatus.poll(new Date(Date.now() + 2 * 3_600_000))).toMatchObject({
      checked: 0,
    });
  });

  it('webhook: clasifica el estado crudo del proveedor y 404 si el id no existe', async () => {
    const { provider } = smsProvider({});
    const s = buildServices({}, { sms: { sms: () => provider } } as Partial<ProviderCatalog>);
    await send(s, 'a-key-0001');
    expect(await s.smsStatus.webhook('pm-1', 'ENVIANDO')).toMatchObject({
      deliveryState: 'PENDING',
    });
    expect(await s.smsStatus.webhook('pm-1', 'DELIVRD')).toMatchObject({
      deliveryState: 'DELIVERED',
    });
    // final: no se pisa
    expect(await s.smsStatus.webhook('pm-1', 'failed')).toMatchObject({
      deliveryState: 'DELIVERED',
    });
    await expect(s.smsStatus.webhook('nope', 'delivered')).rejects.toThrow(/no encontrado/);
  });
});

describe('HttpSmsProvider.status', () => {
  const cfg = {
    url: 'http://sms.example.test/send',
    method: 'POST' as const,
    headers: { authorization: 'x' },
    bodyTemplate: {},
    idPath: 'id',
    timeoutMs: 1000,
  };
  const statusCfg = {
    url: 'http://sms.example.test/status/{id}',
    path: 'data.state',
    delivered: ['OK'],
    failed: ['KO'],
  };
  const reply = (body: unknown, status = 200) =>
    vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(new Response(JSON.stringify(body), { status })),
    );

  it('consulta la URL con el id codificado y clasifica por ruta configurable', async () => {
    const fetchImpl = reply({ data: { state: 'OK' } });
    const provider = new HttpSmsProvider(cfg, fetchImpl, statusCfg);
    expect(await provider.status('a/b c')).toBe('delivered');
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://sms.example.test/status/a%2Fb%20c');
    expect(
      await new HttpSmsProvider(cfg, reply({ data: { state: 'KO' } }), statusCfg).status('1'),
    ).toBe('failed');
    expect(
      await new HttpSmsProvider(cfg, reply({ data: { state: 'QUEUED' } }), statusCfg).status('1'),
    ).toBe('pending');
    expect(await new HttpSmsProvider(cfg, reply({}), statusCfg).status('1')).toBe('unknown');
    expect(await new HttpSmsProvider(cfg, reply({}, 500), statusCfg).status('1')).toBe('unknown');
    expect(
      await new HttpSmsProvider(cfg, () => Promise.reject(new Error('x')), statusCfg).status('1'),
    ).toBe('unknown');
    expect(
      await new HttpSmsProvider(cfg, reply({}), { ...statusCfg, url: undefined as never }).status(
        '1',
      ),
    ).toBe('unknown');
  });
  it('classifySmsStatus', () => {
    expect(classifySmsStatus(3, { delivered: ['3'], failed: [] })).toBe('delivered');
    expect(classifySmsStatus(null, { delivered: [], failed: [] })).toBe('unknown');
  });
});
