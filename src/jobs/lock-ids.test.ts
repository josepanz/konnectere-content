import { describe, expect, it } from 'vitest';
import { BROADCAST_LOCK_ID } from '../broadcasts/broadcast.service.js';
import { PURGE_LOCK_ID } from '../purge/purge.service.js';
import { EMISSION_LOCK_ID } from '../rules/emission.service.js';
import { SEED_LOCK_ID } from '../rules/rule-seeder.service.js';
import { SMS_STATUS_LOCK_ID } from './sms-status.service.js';

describe('advisory locks de content', () => {
  it('son todos distintos (dos tareas no se excluyen entre sí)', () => {
    const ids = [
      PURGE_LOCK_ID,
      BROADCAST_LOCK_ID,
      EMISSION_LOCK_ID,
      SEED_LOCK_ID,
      SMS_STATUS_LOCK_ID,
    ];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('viven en el rango 7_340_1xx reservado para content (crm usa 73xx; admin usa hashtext)', () => {
    for (const id of [
      PURGE_LOCK_ID,
      BROADCAST_LOCK_ID,
      EMISSION_LOCK_ID,
      SEED_LOCK_ID,
      SMS_STATUS_LOCK_ID,
    ]) {
      expect(id).toBeGreaterThanOrEqual(7_340_100);
      expect(id).toBeLessThan(7_340_200);
    }
  });
});
