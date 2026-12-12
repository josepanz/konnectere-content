# Seguridad

- Nunca commitear secretos, tokens, contraseñas reales ni hosts internos. Usar `.env.example` con valores falsos.
- El token de acceso jamás se expone al browser ni se guarda en localStorage.
- Validar toda entrada externa (zod en el borde). Consultas parametrizadas; sin SQL concatenado.
- Mutaciones protegidas con CSRF double-submit y permisos explícitos (`@RequirePermissions`).
- Los errores hacia el cliente no filtran trazas ni detalles internos.
- Contenedores non-root, filesystem de sólo lectura, límites de recursos en k8s.
- Dependencias: `pnpm audit` periódico; versiones fijadas en el lockfile.
