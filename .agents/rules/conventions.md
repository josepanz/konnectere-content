# Convenciones

- Identificadores, nombres de archivos y de ramas en inglés; comentarios y documentación en español.
- Archivos en kebab-case; componentes React en PascalCase; hooks `useXxx`.
- Imports ESM con extensión `.js` en librerías NodeNext. Imports de tipos con `import type`.
- Sin exports por defecto salvo el manifest del módulo y configuraciones de herramientas.
- Errores de dominio como excepciones tipadas; en HTTP se mapean a problem+json.
- Formato con Prettier (`@josepanz/konnectere-prettier-config`); lint con `@josepanz/konnectere-eslint-config`.
- Comentarios sólo para explicar el porqué, no el qué.
