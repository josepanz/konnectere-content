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

## Auditoría de dependencias

El CI corre `pnpm audit --audit-level=high --prod=false` antes del build y falla ante vulnerabilidades altas o
críticas, también en `devDependencies`. Dependabot abre PRs semanales (ver `dependabot.yml`).

**Si hay fix**: actualizar la dependencia directa o, si el problema está en una transitiva, forzar la versión corregida
con `overrides` en `pnpm-workspace.yaml` (ej. `effect: '>=3.22.1 <4'` para GHSA-7589-6fvf-x4pw) y quitar el override
cuando la dependencia directa ya la incluya.

**Si NO hay fix**: se puede ignorar el advisory de forma explícita, nunca en silencio. En `pnpm-workspace.yaml`:

```yaml
auditConfig:
  ignoreGhsas:
    - GHSA-xxxx-xxxx-xxxx # por qué no aplica o no es explotable aquí, quién lo evaluó, fecha de revisión
```

Reglas: un comentario con la justificación y la fecha de revisión en la misma línea, un issue de seguimiento enlazado
en el PR, y retirar la entrada apenas exista el fix. Sólo se ignoran advisories sin versión corregida
(`pnpm audit --ignore-unfixable` lista cuáles son).
