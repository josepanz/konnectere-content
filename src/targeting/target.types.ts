export type { Selector, TargetSpec, TargetType } from '../repository/messaging.repository.js';

/** Datos del usuario que se comparan contra un destino. */
export interface UserSelectorLike {
  userId: string;
  tenantId: string | null;
  groupId: string | null;
  unitId: string | null;
}
