import { EmissionService } from './emission.service.js';
import { EventDeclarationService } from './event-declaration.service.js';
import { RuleRecipients } from './recipients.js';
import { RuleDelivery } from './rule-delivery.js';
import { RuleEngine } from './rule-engine.js';
import { RuleRenderer } from './rule-render.js';
import { RuleSeeder } from './rule-seeder.service.js';
import { RuleService } from './rule.service.js';
import {
  AdminDirectoryController,
  AdminEmissionsController,
  AdminRulesController,
  InternalEventsController,
} from './rules.controllers.js';

/** Controladores del motor de reglas de notificación (admin y M2M). */
export const rulesControllers = [
  AdminRulesController,
  AdminEmissionsController,
  AdminDirectoryController,
  InternalEventsController,
];

/** Proveedores del motor: destinatarios, render, entrega, reglas, emisiones, declaración de eventos y semilla. */
export const rulesProviders = [
  RuleRecipients,
  RuleRenderer,
  RuleDelivery,
  RuleEngine,
  RuleService,
  EmissionService,
  EventDeclarationService,
  RuleSeeder,
];
