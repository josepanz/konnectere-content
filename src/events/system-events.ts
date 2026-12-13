import type { NewEvent } from '../repository/messaging.repository.js';

/** Eventos de sistema sembrados al arrancar: obligatorios (el usuario no puede desactivarlos) y no borrables. */
export const SYSTEM_EVENTS: NewEvent[] = [
  {
    key: 'security.new-device',
    name: 'Acceso desde un dispositivo nuevo',
    description: 'Se detectó un inicio de sesión desde un dispositivo que no se había visto antes.',
    category: 'security',
    severity: 'warning',
    mandatory: true,
    system: true,
    defaultChannels: ['email', 'inbox'],
    templates: {},
    active: true,
    createdBy: 'system',
  },
  {
    key: 'security.password-changed',
    name: 'Contraseña modificada',
    description: 'La contraseña de la cuenta fue cambiada.',
    category: 'security',
    severity: 'warning',
    mandatory: true,
    system: true,
    defaultChannels: ['email', 'inbox'],
    templates: {},
    active: true,
    createdBy: 'system',
  },
];
