# Planner compartido (Cloudflare Workers + D1)

La misma app de la raíz, con usuarios y base de datos. `build.mjs` copia la app a `dist/` en modo compartido y agrega `sync.js`.

- `npm run dev`: prueba local en http://localhost:8787
- `npm run deploy`: aplica migraciones y publica. Requiere `CLOUDFLARE_API_TOKEN` y el `database_id` de `planner-db` en `wrangler.jsonc`.

**Datos.** Cada cambio de un proyecto queda en `history`; borrar solo marca el proyecto. `snapshots` guarda una copia completa por día con cambios. Publicar una versión nueva de la app no toca la base: los cambios de estructura van en una migración nueva dentro de `migrations/`, nunca editando las existentes.

**Usuarios.** No hay registro abierto: un administrador crea la cuenta y envía un enlace de un solo uso para poner la contraseña. Contraseñas con PBKDF2; de sesiones y enlaces solo se guarda el hash.
