import { describe, expect, it } from 'vitest';
import { addEvent, addRule, addUsers } from '../../test/support/rules.js';
import { buildServices } from '../../test/support/services.js';
import { emitSchema } from './rule.dto.js';

const PAGE_SIZE = 100;
const crm = { id: 'crm' };
const ctx = (over: Record<string, unknown> = {}) => ({
  assignee: { id: 'u1' },
  deal: { name: 'Acme <b>' },
  ...over,
});

async function setup(env: Record<string, string> = {}) {
  const s = buildServices(env);
  await addUsers(s, [{ id: 'u1' }, { id: 'u2' }, { id: 'boss' }]);
  const emit = (
    over: Record<string, unknown> = {},
    key = 'k-0000001',
    service: { id: string } = crm,
  ) =>
    s.emissions.emit(
      emitSchema.parse({
        eventKey: 'crm.deal.assigned',
        actor: { id: 'boss', display: 'La Jefa' },
        resource: { type: 'deal', id: 'd 1/2' },
        context: ctx(),
        ...over,
      }),
      key,
      service,
      { requestId: 'req-12345678' },
    );
  const inbox = (userId: string) => s.repo.notifications.filter((n) => n.userId === userId);
  return { s, emit, inbox };
}

describe('emit: validaciones', () => {
  it('404 si el evento no existe o está inactivo', async () => {
    const { s, emit } = await setup();
    await expect(emit()).rejects.toMatchObject({ status: 404 });
    await addEvent(s, { active: false });
    await expect(emit()).rejects.toMatchObject({ status: 404 });
  });

  it('403 si el evento es de otro source o no tiene source', async () => {
    const { s, emit } = await setup();
    await addEvent(s, { source: 'billing' });
    await expect(emit()).rejects.toMatchObject({ status: 403 });
    await addEvent(s, { key: 'crm.deal.nosource', source: null });
    await expect(emit({ eventKey: 'crm.deal.nosource' }, 'k-0000002')).rejects.toMatchObject({
      status: 403,
    });
  });

  it('el source sale del id M2M o de su alias', async () => {
    const { s, emit } = await setup({ EVENT_SOURCE_ALIASES: 'crm-bff=crm' });
    await addEvent(s);
    await addRule(s);
    expect((await emit({}, 'k-0000003', { id: 'crm-bff' })).status).toBe('PROCESSED');
    expect(s.messaging.emissions[0]?.source).toBe('crm');
  });

  it('503 con el motor apagado', async () => {
    const { s, emit } = await setup({ RULES_ENGINE_ENABLED: 'false' });
    await addEvent(s);
    await expect(emit()).rejects.toMatchObject({ status: 503 });
  });

  it('413 si el contexto supera el tope y 422 si es demasiado profundo', async () => {
    const { s, emit } = await setup({ EVENT_CONTEXT_MAX_BYTES: '256' });
    await addEvent(s);
    await expect(emit({ context: { blob: 'x'.repeat(300) } })).rejects.toMatchObject({
      status: 413,
    });
    let deep: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 9; i += 1) deep = { d: deep };
    await expect(emit({ context: deep }, 'k-0000004')).rejects.toMatchObject({ status: 422 });
    expect(s.messaging.emissions).toHaveLength(0);
  });

  it('el cuerpo exige un contexto objeto y no admite destinatarios del productor', () => {
    expect(emitSchema.safeParse({ eventKey: 'a.b', context: [] }).success).toBe(false);
    expect(emitSchema.safeParse({ eventKey: 'a.b', userIds: ['u1'] }).success).toBe(false);
    expect(emitSchema.safeParse({ eventKey: 'a.b' }).success).toBe(true);
  });
});

describe('emit: flujo', () => {
  it('NO_RULES sin reglas activas, y también cuando ninguna coincide', async () => {
    const { s, emit } = await setup();
    await addEvent(s);
    const none = await emit();
    expect(none).toMatchObject({ status: 'NO_RULES', rulesMatched: 0, recipients: 0 });
    expect(s.messaging.emissions[0]?.pendingInput).toBeNull();

    await addRule(s, { conditions: { path: 'deal.stage', op: 'eq', value: 'won' } });
    await addRule(s, { name: 'inactiva', active: false });
    const unmatched = await emit({}, 'k-0000002');
    expect(unmatched.status).toBe('NO_RULES');
    const detail = await s.emissions.get(unmatched.emissionId);
    expect(detail.evaluation).toHaveLength(1);
    expect(detail.evaluation[0]).toMatchObject({ matched: false });
    expect(detail.evaluation[0]?.conditionTrace).toMatchObject({ kind: 'leaf', matched: false });
  });

  it('entrega por inbox, escapa el texto y deja el ledger completo', async () => {
    const { s, emit, inbox } = await setup();
    await addEvent(s);
    await addRule(s, {
      action: { label: 'Ver deal', urlTemplate: '/crm/deals/{{resource.id}}' },
    });
    const res = await emit();
    expect(res).toMatchObject({
      status: 'PROCESSED',
      rulesMatched: 1,
      recipients: 1,
      deliveries: { inbox: { sent: 1, skipped: 0, failed: 0 } },
      replayed: false,
    });
    const [n] = inbox('u1');
    expect(n).toMatchObject({
      title: 'Deal Acme <b>',
      body: 'Te asignaron Acme <b>',
      actionLabel: 'Ver deal',
      actionUrl: '/crm/deals/d%201%2F2',
      category: 'crm',
      severity: 'info',
    });
    expect(n?.data).toMatchObject({ eventKey: 'crm.deal.assigned', emissionId: res.emissionId });
    expect(inbox('boss')).toHaveLength(0);
    const row = s.messaging.emissions[0];
    expect(row).toMatchObject({
      source: 'crm',
      actorId: 'boss',
      resourceType: 'deal',
      resourceId: 'd 1/2',
      traceId: 'req-12345678',
      pendingInput: null,
    });
    const detail = await s.emissions.get(res.emissionId);
    expect(detail.evaluation[0]).toMatchObject({
      matched: true,
      recipients: { count: 1, bySpec: [{ type: 'context', count: 1 }] },
    });
  });

  it('redacta el contexto en el ledger', async () => {
    const { s, emit } = await setup();
    await addEvent(s);
    await addRule(s);
    await emit({ context: ctx({ token: 'abc', contact: { email: 'x@y.z' } }) });
    expect(s.messaging.emissions[0]?.context).toMatchObject({
      token: '[redacted]',
      contact: '[redacted]',
      deal: { name: 'Acme <b>' },
    });
  });

  it('es idempotente por (source, Idempotency-Key)', async () => {
    const { s, emit, inbox } = await setup();
    await addEvent(s);
    await addEvent(s, { key: 'crm.other' });
    await addRule(s);
    const first = await emit();
    const second = await emit();
    expect(second).toMatchObject({
      emissionId: first.emissionId,
      status: 'PROCESSED',
      replayed: true,
    });
    expect(inbox('u1')).toHaveLength(1);
    expect(s.messaging.emissions).toHaveLength(1);
    await expect(emit({ eventKey: 'crm.other' })).rejects.toMatchObject({ status: 409 });
    // otra clave = otra emisión
    expect((await emit({}, 'k-0000009')).replayed).toBe(false);
    expect(inbox('u1')).toHaveLength(2);
  });

  it('la misma clave en otro source no choca', async () => {
    const { s, emit } = await setup({ EVENT_SOURCE_ALIASES: 'billing=billing' });
    await addEvent(s);
    await addEvent(s, { key: 'billing.invoice.paid', source: 'billing' });
    await emit();
    const other = await emit({ eventKey: 'billing.invoice.paid' }, 'k-0000001', { id: 'billing' });
    expect(other.replayed).toBe(false);
    expect(s.messaging.emissions).toHaveLength(2);
  });

  it('excluye al actor y a la lista fija', async () => {
    const { s, emit, inbox } = await setup();
    await addEvent(s);
    await addRule(s, {
      recipients: [{ type: 'users', userIds: ['u1', 'u2', 'boss'] }],
      excludeUserIds: ['u2'],
    });
    const res = await emit();
    expect(res.recipients).toBe(1);
    expect(inbox('u1')).toHaveLength(1);
    expect(inbox('u2')).toHaveLength(0);
    expect(inbox('boss')).toHaveLength(0);
  });

  it('une reglas: cada una entrega lo suyo y recipients cuenta usuarios únicos', async () => {
    const { s, emit, inbox } = await setup();
    await addEvent(s);
    await addRule(s, { name: 'a', priority: 2 });
    await addRule(s, {
      name: 'b',
      priority: 1,
      recipients: [{ type: 'users', userIds: ['u1', 'u2'] }],
      content: { subject: 'B', text: 'B' },
    });
    const res = await emit();
    expect(res).toMatchObject({ rulesMatched: 2, recipients: 2 });
    expect(res.deliveries.inbox).toEqual({ sent: 3, skipped: 0, failed: 0 });
    expect(
      inbox('u1')
        .map((n) => n.title)
        .sort(),
    ).toEqual(['B', 'Deal Acme <b>']);
    const detail = await s.emissions.get(res.emissionId);
    expect(detail.evaluation.map((e) => e.ruleName)).toEqual(['b', 'a']); // por prioridad
  });

  it('un valor faltante deja vacío y avisa, sin romper la entrega', async () => {
    const { s, emit, inbox } = await setup();
    await addEvent(s);
    await addRule(s, { content: { subject: 'Hola', text: 'Deal {{deal.nombre}} listo' } });
    const res = await emit();
    expect(res.status).toBe('PROCESSED');
    expect(inbox('u1')[0]?.body).toBe('Deal  listo');
    const detail = await s.emissions.get(res.emissionId);
    expect(detail.evaluation[0]?.warnings).toContain('missing:deal.nombre');
  });

  it('la acción con host no permitido se descarta con advertencia; con host permitido se mantiene', async () => {
    const { s, emit, inbox } = await setup({ ACTION_URL_ALLOWED_HOSTS: 'app.example.test' });
    await addEvent(s);
    await addRule(s, {
      action: { label: 'Abrir', urlTemplate: 'https://evil.example.test/{{resource.id}}' },
    });
    const bad = await emit();
    expect(inbox('u1')[0]?.actionUrl).toBeNull();
    expect((await s.emissions.get(bad.emissionId)).evaluation[0]?.warnings).toContain(
      'action_url_dropped',
    );
    await addRule(s, {
      name: 'ok',
      action: { label: 'Abrir', urlTemplate: 'https://app.example.test/d/{{resource.id}}' },
    });
    await emit({}, 'k-0000002');
    expect(inbox('u1').at(-1)?.actionUrl).toBe('https://app.example.test/d/d%201%2F2');
  });

  it('una variable de acción faltante descarta la acción', async () => {
    const { s, emit, inbox } = await setup();
    await addEvent(s);
    await addRule(s, { action: { label: 'Ver', urlTemplate: '/x/{{no.existe}}' } });
    await emit();
    expect(inbox('u1')[0]?.actionUrl).toBeNull();
  });
});

describe('emit: obligatorio vs preferencias', () => {
  const disable = (s: Awaited<ReturnType<typeof setup>>['s']) =>
    s.messaging.setPreferences('u1', [
      { eventKey: 'crm.deal.assigned', channel: 'inbox', enabled: false },
    ]);

  it('respeta la preferencia del usuario en eventos normales', async () => {
    const { s, emit, inbox } = await setup();
    await addEvent(s);
    await addRule(s);
    await disable(s);
    const res = await emit();
    expect(res.deliveries.inbox).toEqual({ sent: 0, skipped: 1, failed: 0 });
    expect(inbox('u1')).toHaveLength(0);
    const detail = await s.emissions.get(res.emissionId);
    expect(detail.evaluation[0]?.skipReasons).toEqual({ preference_disabled: 1 });
    expect(res.status).toBe('PROCESSED');
  });

  it('un evento obligatorio ignora las preferencias', async () => {
    const { s, emit, inbox } = await setup();
    await addEvent(s, { mandatory: true });
    await addRule(s);
    await disable(s);
    const res = await emit();
    expect(res.deliveries.inbox).toEqual({ sent: 1, skipped: 0, failed: 0 });
    expect(inbox('u1')).toHaveLength(1);
  });

  it('la preferencia de otro canal no afecta al canal de la regla', async () => {
    const { s, emit, inbox } = await setup();
    await addEvent(s, { defaultChannels: ['inbox', 'email'] });
    await addRule(s, { channels: ['inbox'] });
    await s.messaging.setPreferences('u1', [
      { eventKey: 'crm.deal.assigned', channel: 'email', enabled: false },
    ]);
    await emit();
    expect(inbox('u1')).toHaveLength(1);
  });
});

describe('emit: canales y contenido', () => {
  it('canales de la regla > canales por defecto del evento', async () => {
    const { s, emit } = await setup();
    await addEvent(s, { defaultChannels: ['inbox', 'email'] });
    await addRule(s, { channels: ['inbox'] });
    const res = await emit({ context: ctx({ contacts: { u1: { email: 'u1@example.test' } } }) });
    expect(Object.keys(res.deliveries)).toEqual(['inbox']);
    expect(s.emailA.sent).toHaveLength(0);
  });

  it('email: contacto por usuario, HTML escapado, y omite sin contacto o con contacto inválido', async () => {
    const { s, emit } = await setup();
    await addEvent(s, { defaultChannels: ['email'] });
    await addRule(s, {
      recipients: [{ type: 'users', userIds: ['u1', 'u2', 'boss'] }],
      excludeActor: false,
    });
    const res = await emit({
      context: ctx({
        contacts: { u1: { email: 'u1@example.test' }, boss: { email: 'no-es-email' } },
      }),
    });
    expect(res.deliveries.email).toEqual({ sent: 1, skipped: 2, failed: 0 });
    expect(s.emailA.sent).toHaveLength(1);
    expect(s.emailA.sent[0]).toMatchObject({
      to: 'u1@example.test',
      subject: 'Deal Acme <b>',
      text: 'Te asignaron Acme <b>',
      html: 'Te asignaron Acme &lt;b&gt;',
    });
    const detail = await s.emissions.get(res.emissionId);
    expect(detail.evaluation[0]?.skipReasons).toEqual({ no_contact: 1, invalid_contact: 1 });
  });

  it('con un único destinatario usa context.contact', async () => {
    const { s, emit } = await setup();
    await addEvent(s, { defaultChannels: ['email', 'sms'] });
    await addRule(s);
    const res = await emit({
      context: ctx({ contact: { email: 'u1@example.test', phone: '+595981000000' } }),
    });
    expect(res.deliveries).toEqual({
      email: { sent: 1, skipped: 0, failed: 0 },
      sms: { sent: 1, skipped: 0, failed: 0 },
    });
    expect(s.sms.sent[0]?.to).toBe('+595981000000');
  });

  it('prioridad: plantilla de la regla > plantilla del evento > contenido inline', async () => {
    const { s, emit, inbox } = await setup();
    await s.templates.seed();
    for (const key of ['tpl-rule', 'tpl-event']) {
      await s.repo.createTemplate({
        key,
        channel: 'inbox',
        locale: 'es',
        subject: `T ${key}`,
        bodyText: `cuerpo ${key} {{deal.name}}`,
      });
    }
    await addEvent(s, { templates: { inbox: 'tpl-event' } });
    const withOverride = await addRule(s, { templateOverrides: { inbox: 'tpl-rule' } });
    await emit();
    expect(inbox('u1')[0]).toMatchObject({ title: 'T tpl-rule', body: 'cuerpo tpl-rule Acme <b>' });

    await s.messaging.updateRule(withOverride.id, { active: false }, undefined, 'x');
    await addRule(s, { name: 'sin override' });
    await emit({}, 'k-0000002');
    expect(inbox('u1')[1]).toMatchObject({ title: 'T tpl-event' });

    const evt = s.messaging.events[0];
    if (evt) evt.templates = {};
    await emit({}, 'k-0000003');
    expect(inbox('u1')[2]).toMatchObject({ title: 'Deal Acme <b>' });
  });

  it('sin contenido para el canal: se omite con no_content', async () => {
    const { s, emit } = await setup();
    await addEvent(s);
    await addRule(s, { content: null });
    const res = await emit();
    expect(res.deliveries.inbox).toEqual({ sent: 0, skipped: 1, failed: 0 });
    expect((await s.emissions.get(res.emissionId)).evaluation[0]?.skipReasons).toEqual({
      no_content: 1,
    });
  });

  it('una plantilla inexistente cuenta como entrega fallida (FAILED)', async () => {
    const { s, emit } = await setup();
    await addEvent(s);
    await addRule(s, { templateOverrides: { inbox: 'no-existe' } });
    const res = await emit();
    expect(res.status).toBe('FAILED');
    expect(res.deliveries.inbox?.failed).toBe(1);
    const detail = await s.emissions.get(res.emissionId);
    expect(detail.evaluation[0]?.warnings.some((w) => w.startsWith('delivery_failed:'))).toBe(true);
  });
});

describe('emit: throttle', () => {
  it('no repite el aviso al mismo destinatario dentro de la ventana', async () => {
    const { s, emit, inbox } = await setup();
    await addEvent(s);
    await addRule(s, { throttle: { windowSeconds: 3600, key: 'recipient' } });
    expect((await emit({}, 'k-0000001')).deliveries.inbox?.sent).toBe(1);
    const second = await emit({}, 'k-0000002');
    expect(second.deliveries.inbox).toEqual({ sent: 0, skipped: 1, failed: 0 });
    expect((await s.emissions.get(second.emissionId)).evaluation[0]?.skipReasons).toEqual({
      throttled: 1,
    });
    expect(inbox('u1')).toHaveLength(1);
    // otro destinatario no está limitado
    await emit({ context: ctx({ assignee: { id: 'u2' } }) }, 'k-0000003');
    expect(inbox('u2')).toHaveLength(1);
  });

  it('recipient+resource distingue recursos', async () => {
    const { s, emit, inbox } = await setup();
    await addEvent(s);
    await addRule(s, { throttle: { windowSeconds: 3600, key: 'recipient+resource' } });
    await emit({}, 'k-0000001');
    await emit({}, 'k-0000002');
    await emit({ resource: { type: 'deal', id: 'otro' } }, 'k-0000003');
    expect(inbox('u1')).toHaveLength(2);
  });

  it('vuelve a avisar cuando vence la ventana', async () => {
    const { s, emit, inbox } = await setup();
    await addEvent(s);
    const rule = await addRule(s, { throttle: { windowSeconds: 60, key: 'recipient' } });
    await emit({}, 'k-0000001');
    for (const k of s.messaging.throttles.keys()) {
      if (k.startsWith(rule.id)) s.messaging.throttles.set(k, new Date(Date.now() - 1000));
    }
    await emit({}, 'k-0000002');
    expect(inbox('u1')).toHaveLength(2);
  });
});

describe('emit: fallos y estados', () => {
  it('una regla que falla y otra que entrega dan PARTIAL', async () => {
    const { s, emit, inbox } = await setup({ RECIPIENT_MAX: '2' });
    await addEvent(s);
    await addRule(s, { name: 'rota', recipients: [{ type: 'users', userIds: ['a', 'b', 'c'] }] });
    await addRule(s, { name: 'buena' });
    const res = await emit();
    expect(res.status).toBe('PARTIAL');
    expect(inbox('u1')).toHaveLength(1);
    const detail = await s.emissions.get(res.emissionId);
    expect(detail.evaluation.find((e) => e.ruleName === 'rota')?.error).toMatch(/RECIPIENT_MAX/);
  });

  it('todas las reglas con error dan FAILED', async () => {
    const { s, emit } = await setup({ RECIPIENT_MAX: '2' });
    await addEvent(s);
    await addRule(s, { recipients: [{ type: 'users', userIds: ['a', 'b', 'c'] }] });
    expect((await emit()).status).toBe('FAILED');
  });

  it('una caída inesperada deja la emisión FAILED con el motivo', async () => {
    const { s, emit } = await setup();
    await addEvent(s);
    await addRule(s);
    s.messaging.listDisabledChannels = () => Promise.reject(new Error('db caída'));
    const res = await emit();
    expect(res).toMatchObject({ status: 'FAILED' });
    expect(s.messaging.emissions[0]).toMatchObject({ status: 'FAILED', pendingInput: null });
  });

  it('una regla sin destinatarios resueltos es PROCESSED con 0', async () => {
    const { s, emit } = await setup();
    await addEvent(s);
    await addRule(s, { recipients: [{ type: 'context', path: 'nadie' }] });
    const res = await emit();
    expect(res).toMatchObject({ status: 'PROCESSED', rulesMatched: 1, recipients: 0 });
  });
});

describe('emit: cola para volúmenes grandes', () => {
  async function queued() {
    const t = await setup({ EVENT_SYNC_MAX_RECIPIENTS: '2' });
    await addEvent(t.s);
    await addRule(t.s, { recipients: [{ type: 'users', userIds: ['u1', 'u2', 'u3'] }] });
    const res = await t.emit();
    return { ...t, res };
  }

  it('por encima del tope en línea responde QUEUED y no entrega todavía', async () => {
    const { s, res, inbox } = await queued();
    expect(res).toMatchObject({ status: 'QUEUED', rulesMatched: 1, recipients: 3 });
    expect(s.messaging.emissions[0]).toMatchObject({ status: 'QUEUED' });
    expect(s.messaging.emissions[0]?.pendingInput).not.toBeNull();
    expect(inbox('u1')).toHaveLength(0);
  });

  it('el job procesa la cola, entrega a todos y cierra la emisión', async () => {
    const { s, res, inbox } = await queued();
    expect(await s.emissions.runQueue()).toEqual({ processed: 1, requeued: 0 });
    for (const u of ['u1', 'u2', 'u3']) expect(inbox(u)).toHaveLength(1);
    const detail = await s.emissions.get(res.emissionId);
    expect(detail).toMatchObject({
      status: 'PROCESSED',
      recipients: 3,
      deliveries: { inbox: { sent: 3, skipped: 0, failed: 0 } },
    });
    expect(s.messaging.emissions[0]?.pendingInput).toBeNull();
    expect(await s.emissions.runQueue()).toEqual({ processed: 0, requeued: 0 });
  });

  it('el reclamo condicional evita que dos réplicas procesen la misma emisión', async () => {
    const { s, inbox } = await queued();
    const [a, b] = await Promise.all([s.emissions.runQueue(), s.emissions.runQueue()]);
    expect(a.processed + b.processed).toBe(1);
    expect(inbox('u1')).toHaveLength(1);
  });

  it('reencola una emisión colgada en PROCESSING y la termina sin duplicar', async () => {
    const { s, res, inbox } = await queued();
    await s.emissions.runQueue();
    const row = s.messaging.emissions[0];
    if (!row) throw new Error('sin emisión');
    // Simula una caída justo antes de cerrar: vuelve a PROCESSING con la entrada pendiente.
    Object.assign(row, {
      status: 'PROCESSING',
      updatedAt: new Date(Date.now() - 3_600_000),
      pendingInput: { context: ctx(), occurredAt: new Date().toISOString() },
    });
    expect((await s.emissions.runQueue()).requeued).toBe(1);
    expect((await s.emissions.get(res.emissionId)).status).toBe('PROCESSED');
    expect(inbox('u1')).toHaveLength(1); // los mensajes son idempotentes por emisión + regla + canal
  });

  it('una emisión en cola cuyo evento desapareció queda FAILED', async () => {
    const { s, res } = await queued();
    s.messaging.events = [];
    await s.emissions.runQueue();
    expect(await s.emissions.get(res.emissionId)).toMatchObject({
      status: 'FAILED',
      error: 'El evento ya no existe',
    });
  });

  it('el job corre bajo advisory lock', async () => {
    const { s } = await queued();
    s.repo.lockHeld = true;
    expect(await s.jobs.runEmissions()).toEqual({ ran: false, processed: 0, requeued: 0 });
    s.repo.lockHeld = false;
    expect(await s.jobs.runEmissions()).toMatchObject({ ran: true, processed: 1 });
  });

  it('la réplica de una emisión en cola devuelve QUEUED sin duplicar', async () => {
    const { s, emit } = await queued();
    const again = await emit();
    expect(again).toMatchObject({ status: 'QUEUED', replayed: true });
    expect(s.messaging.emissions).toHaveLength(1);
  });
});

describe('retención y consultas', () => {
  it('purga emisiones terminadas viejas, no las en cola, y ventanas vencidas', async () => {
    const { s, emit } = await setup({ EVENT_EMISSION_RETENTION_DAYS: '30' });
    await addEvent(s);
    await addRule(s, { throttle: { windowSeconds: 60, key: 'recipient' } });
    await emit({}, 'k-0000001');
    await emit({}, 'k-0000002');
    const [old, fresh] = s.messaging.emissions;
    if (!old || !fresh) throw new Error('faltan emisiones');
    old.receivedAt = new Date(Date.now() - 40 * 86_400_000);
    const queuedOld = { ...old, id: 'q', idempotencyKey: 'q', status: 'QUEUED' as const };
    s.messaging.emissions.push(queuedOld);
    const now = new Date(Date.now() + 120_000);
    expect(await s.emissions.purge(now)).toEqual({ emissions: 1, throttles: 1 });
    expect(s.messaging.emissions.map((e) => e.id).sort()).toEqual([fresh.id, 'q'].sort());
  });

  it('lista con filtros y cursor, y 404 / 422 en el detalle', async () => {
    const { s, emit } = await setup();
    await addEvent(s);
    await addEvent(s, { key: 'crm.deal.lost' });
    await addRule(s);
    for (let i = 1; i <= 3; i += 1) await emit({}, `k-000000${i}`);
    await emit({ eventKey: 'crm.deal.lost' }, 'k-0000009');
    const page1 = await s.emissions.list({ limit: 2, eventKey: 'crm.deal.assigned' });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await s.emissions.list({
      limit: 2,
      eventKey: 'crm.deal.assigned',
      ...(page1.nextCursor ? { cursor: page1.nextCursor } : {}),
    });
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();
    expect(
      (await s.emissions.list({ limit: PAGE_SIZE, status: 'NO_RULES' })).items.map(
        (i) => i.eventKey,
      ),
    ).toEqual(['crm.deal.lost']);
    expect((await s.emissions.list({ limit: PAGE_SIZE, resourceId: 'd 1/2' })).items).toHaveLength(
      4,
    );
    expect((await s.emissions.list({ limit: PAGE_SIZE, source: 'otro' })).items).toHaveLength(0);
    await expect(s.emissions.list({ limit: 1, cursor: '!!' })).rejects.toMatchObject({
      status: 422,
    });
    await expect(s.emissions.get('nope')).rejects.toMatchObject({ status: 404 });
  });
});
