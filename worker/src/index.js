/* API de Planner: usuarios con contraseña y proyectos compartidos en D1. */

const DAY = 864e5;
const SESSION_MS = 30 * DAY;
const INVITE_MS = 7 * DAY;
const COOKIE = 'planner_session';
const ITERATIONS = 100000; /* máximo que admite Workers */
const MAX_BODY = 1024 * 1024;
const PROJECT_STATUS = ['not_started', 'proposal', 'approved', 'running', 'paused', 'done', 'lost'];
const TASK_STATUS = ['pending', 'progress', 'done'];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers }
});

/* ---------- Criptografía ---------- */

const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const newToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));

async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}
async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(await derive(password, salt, ITERATIONS))}`;
}
async function checkPassword(password, stored) {
  /* Sin usuario se calcula igual, para no revelar por el tiempo si existe */
  const [, it, salt, hash] = (stored || `pbkdf2$${ITERATIONS}$${b64(new Uint8Array(16))}$${b64(new Uint8Array(32))}`).split('$');
  const got = await derive(password, unb64(salt), Number(it));
  const want = unb64(hash);
  let diff = got.length ^ want.length;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i];
  return diff === 0 && !!stored;
}

/* ---------- Validación ---------- */

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null);
const stamp = (v) => num(v, 0, 8e15) || 0;

function cleanProject(p, id) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) fail(400, 'Proyecto no válido.');
  const tasks = Array.isArray(p.tasks) ? p.tasks : [];
  if (tasks.length > 500) fail(400, 'Un proyecto admite hasta 500 tareas.');
  return {
    id,
    name: text(p.name, 300),
    client: text(p.client, 300),
    status: PROJECT_STATUS.includes(p.status) ? p.status : 'not_started',
    budget: num(p.budget, 0, 1e15),
    marginPct: num(p.marginPct, -1000, 1000),
    nextStep: text(p.nextStep, 5000),
    notes: text(p.notes, 50000),
    period: /^\d{4}-(0[1-9]|1[0-2])$/.test(p.period) ? p.period : null,
    tasks: tasks.filter((t) => t && ID.test(t.id)).map((t) => ({
      id: t.id,
      title: text(t.title, 1000),
      status: TASK_STATUS.includes(t.status) ? t.status : 'pending',
      dueDate: /^\d{4}-\d{2}-\d{2}$/.test(t.dueDate) ? t.dueDate : null,
      createdAt: stamp(t.createdAt)
    })),
    order: num(p.order, -1e9, 1e9) || 0,
    createdAt: stamp(p.createdAt),
    updatedAt: stamp(p.updatedAt)
  };
}

function cleanUsername(v) {
  const u = text(v, 100).trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._@+-]{2,79}$/.test(u)) fail(400, 'El usuario debe tener al menos 3 caracteres: letras sin tilde, números, punto, guion o un correo.');
  return u;
}
function cleanPassword(v) {
  if (typeof v !== 'string' || v.length < 10) fail(400, 'La contraseña debe tener al menos 10 caracteres.');
  if (v.length > 200) fail(400, 'La contraseña es demasiado larga.');
  return v;
}

/* ---------- Sesiones ---------- */

const cookieHeader = (value, maxAge) => `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

function readCookie(req) {
  const m = (req.headers.get('Cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`));
  return m ? m[1] : null;
}

async function currentUser(req, env) {
  const token = readCookie(req);
  if (!token) return null;
  return env.DB.prepare('SELECT u.id, u.username, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1')
    .bind(await sha256(token), Date.now()).first();
}

async function openSession(env, userId) {
  const token = newToken(), now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(await sha256(token), userId, now + SESSION_MS)
  ]);
  return cookieHeader(token, SESSION_MS / 1000);
}

const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role });

async function login(req, env, body) {
  const username = text(body.username, 100).trim().toLowerCase();
  const password = text(body.password, 200);
  const ip = req.headers.get('CF-Connecting-IP') || 'local';
  const since = Date.now() - 15 * 60e3;
  const keys = [[`ui:${username}|${ip}`, 8], [`ip:${ip}`, 40], [`u:${username}`, 60]];
  const counts = await env.DB.batch(keys.map(([k]) => env.DB.prepare('SELECT COUNT(*) AS n FROM attempts WHERE key = ? AND at > ?').bind(k, since)));
  if (counts.some((r, i) => r.results[0].n >= keys[i][1])) fail(429, 'Demasiados intentos. Espera 15 minutos o pide un enlace nuevo a un administrador.');

  const u = await env.DB.prepare('SELECT * FROM users WHERE username = ? AND active = 1').bind(username).first();
  if (!(await checkPassword(password, u && u.pass_hash))) {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM attempts WHERE at < ?').bind(since),
      ...keys.map(([k]) => env.DB.prepare('INSERT INTO attempts (key, at) VALUES (?, ?)').bind(k, now))
    ]);
    fail(401, 'Usuario o contraseña incorrectos.');
  }
  await env.DB.prepare('DELETE FROM attempts WHERE key = ?').bind(keys[0][0]).run();
  return json({ user: publicUser(u) }, 200, { 'Set-Cookie': await openSession(env, u.id) });
}

/* ---------- Enlaces para crear la contraseña ---------- */

async function findInvite(env, token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) fail(404, 'Este enlace no es válido.');
  const hash = await sha256(token);
  const u = await env.DB.prepare('SELECT u.* FROM invites i JOIN users u ON u.id = i.user_id WHERE i.token_hash = ? AND i.expires_at > ? AND u.active = 1').bind(hash, Date.now()).first();
  if (!u) fail(404, 'Este enlace ya se usó o venció. Pide uno nuevo a un administrador.');
  return { hash, u };
}

async function acceptInvite(env, body) {
  const { hash, u } = await findInvite(env, body.token);
  const pass = await hashPassword(cleanPassword(body.password));
  /* El DELETE con RETURNING garantiza que el enlace se use una sola vez */
  const used = await env.DB.prepare('DELETE FROM invites WHERE token_hash = ? RETURNING user_id').bind(hash).first();
  if (!used) fail(404, 'Este enlace ya se usó.');
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').bind(pass, u.id),
    env.DB.prepare('DELETE FROM invites WHERE user_id = ?').bind(u.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id)
  ]);
  return json({ user: publicUser(u) }, 200, { 'Set-Cookie': await openSession(env, u.id) });
}

async function makeInvite(env, userId) {
  const token = newToken();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM invites WHERE user_id = ?').bind(userId),
    env.DB.prepare('INSERT INTO invites (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(await sha256(token), userId, Date.now() + INVITE_MS)
  ]);
  return token;
}

/* ---------- Usuarios (solo administradores) ---------- */

async function usersApi(req, env, me, path, body) {
  if (me.role !== 'admin') fail(403, 'Solo un administrador puede gestionar usuarios.');
  if (path === '/api/users' && req.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, username, name, role, active, pass_hash IS NOT NULL AS ready FROM users ORDER BY active DESC, name COLLATE NOCASE').all();
    return json({ users: results.map((u) => ({ ...u, active: !!u.active, ready: !!u.ready })) });
  }
  if (path === '/api/users' && req.method === 'POST') {
    const username = cleanUsername(body.username);
    const name = text(body.name, 100).trim();
    if (!name) fail(400, 'Escribe el nombre de la persona.');
    const row = await env.DB.prepare('INSERT INTO users (username, name, role, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (username) DO NOTHING RETURNING id')
      .bind(username, name, body.role === 'admin' ? 'admin' : 'member', Date.now()).first();
    if (!row) fail(409, 'Ya existe ese usuario.');
    return json({ id: row.id, token: await makeInvite(env, row.id) }, 201);
  }
  const m = path.match(/^\/api\/users\/(\d+)(\/link)?$/);
  if (!m || req.method !== 'POST') fail(404, 'No encontrado.');
  const id = Number(m[1]);
  const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
  if (!target) fail(404, 'Ese usuario no existe.');
  if (m[2]) {
    if (!target.active) fail(400, 'Activa primero a este usuario.');
    return json({ token: await makeInvite(env, id) });
  }
  if (id === me.id) fail(400, 'No puedes quitarte a ti el acceso ni el rol de administrador.');
  const role = ['admin', 'member'].includes(body.role) ? body.role : target.role;
  const active = typeof body.active === 'boolean' ? Number(body.active) : target.active;
  const ops = [env.DB.prepare('UPDATE users SET role = ?, active = ? WHERE id = ?').bind(role, active, id)];
  if (!active) ops.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id), env.DB.prepare('DELETE FROM invites WHERE user_id = ?').bind(id));
  await env.DB.batch(ops);
  return json({ ok: true });
}

/* ---------- Proyectos ---------- */

async function getState(env, url) {
  const known = Number(url.searchParams.get('v')) || 0;
  /* La versión se lee antes que los datos: si algo cambia en medio, se vuelve a pedir */
  const { value: version } = await env.DB.prepare("SELECT value FROM meta WHERE key = 'version'").first();
  if (known === version) return json({ version, same: true });
  const { results } = await env.DB.prepare('SELECT id, rev, data FROM projects WHERE deleted = 0').all();
  return json({ version, projects: results.map((r) => ({ id: r.id, rev: r.rev, data: JSON.parse(r.data) })) });
}

const SNAP = "SELECT ?1, ?2, ?3, json_group_array(json(data)) FROM projects WHERE deleted = 0";

async function dailySnapshot(env) {
  /* La primera edición del día guarda cómo estaba todo antes */
  const now = Date.now();
  const day = new Date(now - 5 * 36e5).toISOString().slice(0, 10); /* día en Colombia */
  if (await env.DB.prepare('SELECT 1 FROM snapshots WHERE day = ?').bind(day).first()) return;
  await env.DB.prepare(`INSERT INTO snapshots (day, at, reason, data) ${SNAP} HAVING COUNT(*) > 0 ON CONFLICT (day) DO NOTHING`).bind(day, now, 'Copia diaria').run();
}

async function postChanges(env, me, body) {
  const list = Array.isArray(body.changes) ? body.changes : [];
  if (!list.length || list.length > 15) fail(400, 'Cantidad de cambios no válida.');
  const now = Date.now();
  const changes = list.map((c) => {
    if (!c || typeof c.id !== 'string' || !ID.test(c.id)) fail(400, 'Identificador no válido.');
    return { id: c.id, rev: Number.isInteger(c.rev) && c.rev > 0 ? c.rev : 0, data: c.data === null ? null : JSON.stringify(cleanProject(c.data, c.id)) };
  });
  try { await dailySnapshot(env); } catch (e) { console.error('copia diaria', e); }

  const done = await env.DB.batch(changes.map((c) => c.rev
    ? env.DB.prepare('UPDATE projects SET data = COALESCE(?1, data), deleted = ?2, rev = rev + 1, updated_at = ?3, updated_by = ?4 WHERE id = ?5 AND rev = ?6 RETURNING rev')
      .bind(c.data, c.data === null ? 1 : 0, now, me.id, c.id, c.rev)
    : env.DB.prepare('INSERT INTO projects (id, data, updated_at, updated_by) SELECT ?1, ?2, ?3, ?4 WHERE ?2 IS NOT NULL ON CONFLICT (id) DO NOTHING RETURNING rev')
      .bind(c.id, c.data, now, me.id)));

  const results = [];
  for (let i = 0; i < changes.length; i++) {
    const row = done[i].results[0];
    if (row) { results.push({ id: changes[i].id, ok: true, rev: row.rev }); continue; }
    const cur = await env.DB.prepare('SELECT rev, data, deleted FROM projects WHERE id = ?').bind(changes[i].id).first();
    results.push({ id: changes[i].id, ok: false, rev: cur ? cur.rev : 0, data: cur && !cur.deleted ? JSON.parse(cur.data) : null });
  }
  return json({ results });
}

async function snapshotsApi(req, env, me, path) {
  if (path === '/api/snapshots' && req.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, at, reason, json_array_length(data) AS count FROM snapshots ORDER BY at DESC LIMIT 60').all();
    return json({ snapshots: results });
  }
  if (path === '/api/snapshots' && req.method === 'POST') {
    if (me.role !== 'admin') fail(403, 'Solo un administrador puede restaurar copias.');
    await env.DB.prepare(`INSERT INTO snapshots (day, at, reason, data) ${SNAP}`).bind(null, Date.now(), 'Antes de restaurar').run();
    return json({ ok: true }, 201);
  }
  const m = path.match(/^\/api\/snapshots\/(\d+)$/);
  const row = m && req.method === 'GET' && await env.DB.prepare('SELECT data FROM snapshots WHERE id = ?').bind(Number(m[1])).first();
  if (!row) fail(404, 'Esa copia no existe.');
  return json({ projects: JSON.parse(row.data) });
}

/* ---------- Rutas ---------- */

async function readBody(req, url) {
  /* Protección CSRF, además de la cookie SameSite=Strict */
  if (req.headers.get('Origin') !== url.origin) fail(403, 'Origen no permitido.');
  if (!(req.headers.get('Content-Type') || '').startsWith('application/json')) fail(415, 'Formato no válido.');
  const raw = await req.text();
  if (raw.length > MAX_BODY) fail(413, 'Los datos son demasiado grandes.');
  let body;
  try { body = JSON.parse(raw); } catch { fail(400, 'Formato no válido.'); }
  if (!body || typeof body !== 'object') fail(400, 'Formato no válido.');
  return body;
}

async function route(req, env) {
  const url = new URL(req.url);
  const path = url.pathname;
  if (!['GET', 'POST'].includes(req.method)) fail(405, 'Método no permitido.');
  const body = req.method === 'POST' ? await readBody(req, url) : null;

  if (body && path === '/api/login') return login(req, env, body);
  if (body && path === '/api/invite/check') { const { u } = await findInvite(env, body.token); return json({ name: u.name, username: u.username }); }
  if (body && path === '/api/invite/accept') return acceptInvite(env, body);
  if (body && path === '/api/logout') {
    const token = readCookie(req);
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
    return json({ ok: true }, 200, { 'Set-Cookie': cookieHeader('', 0) });
  }

  const me = await currentUser(req, env);
  if (!me) fail(401, 'Inicia sesión para continuar.');
  if (path === '/api/me' && !body) return json({ user: me });
  if (path === '/api/state' && !body) return getState(env, url);
  if (path === '/api/changes' && body) return postChanges(env, me, body);
  if (path.startsWith('/api/snapshots')) return snapshotsApi(req, env, me, path);
  if (path.startsWith('/api/users')) return usersApi(req, env, me, path, body);
  fail(404, 'No encontrado.');
}

export default {
  async fetch(req, env) {
    try {
      return await route(req, env);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Algo falló en el servidor. Intenta de nuevo.' }, 500);
    }
  }
};
