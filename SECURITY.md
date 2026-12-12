# Política de seguridad

## Versiones soportadas

Se corrigen vulnerabilidades en la última versión estable (`master`) y en la rama `qa` vigente.

## Reportar una vulnerabilidad

No abras issues públicos con detalles de la vulnerabilidad. Usá **GitHub Security Advisories** del repositorio
(pestaña _Security_ > _Report a vulnerability_) o un issue privado dirigido al responsable.

Incluí: descripción, pasos de reproducción, impacto estimado y versión afectada.
Respondemos en un plazo objetivo de 5 días hábiles y coordinamos la divulgación una vez publicado el fix.

## Buenas prácticas del proyecto

- Sin secretos en el repositorio; se cargan como secrets de CI o variables de entorno.
- Dependencias actualizadas y auditadas (`pnpm audit`).
- Los tokens de sesión nunca llegan al navegador (patrón BFF + cookie httpOnly).

## Dependencias

El CI ejecuta `pnpm audit --audit-level=high --prod=false` y falla ante advisories altos. `effect` (transitiva de
`prisma`, GHSA-7589-6fvf-x4pw) se fuerza a `>=3.22.1 <4` con `overrides` en `pnpm-workspace.yaml`. Un advisory sin fix se
documenta aquí y se ignora con `auditConfig.ignoreGhsas` y justificación.
