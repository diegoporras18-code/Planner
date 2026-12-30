/* Planner compartido: inicio de sesión, sincronización con el servidor y usuarios.
   Solo se carga en la versión con base de datos (ver worker/build.mjs). */
(function () {
  'use strict';

  var POLL_MS = 6000;
  var FIELDS = ['name', 'client', 'status', 'budget', 'marginPct', 'nextStep', 'notes', 'period', 'tasks', 'order', 'createdAt', 'updatedAt'];
  var TASK_FIELDS = ['id', 'title', 'status', 'dueDate', 'createdAt'];

  var app = null;          /* funciones que presta app.js */
  var me = null;
  var ready = false;
  var version = 0;
  var base = {};           /* id -> { rev, json } tal como está en el servidor; json null = borrado o inexistente */
  var busy = false, flushTimer = null, pollTimer = null, retryMs = 0;
  var status = 'saved';
  var renderWaiting = false;
  var hadPending = false;

  /* ---------- Servidor ---------- */

  function api(path, body) {
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, 20000);
    return fetch('/api' + path, body === undefined ? { signal: ctl.signal } : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.ok) return d;
        var e = new Error(d.error || 'El servidor no respondió bien. Intenta de nuevo.');
        e.status = r.status;
        throw e;
      });
    }, function () {
      var e = new Error('No hay conexión con Planner. Revisa tu internet e intenta de nuevo.');
      e.status = 0;
      throw e;
    }).finally(function () { clearTimeout(timer); });
  }

  /* ---------- Comparar y combinar ---------- */

  function pick(o, fields) {
    var r = {};
    fields.forEach(function (f) { r[f] = o[f] === undefined ? null : o[f]; });
    return r;
  }
  function canon(p) {
    var r = pick(p, FIELDS);
    r.tasks = (p.tasks || []).map(function (t) { return pick(t, TASK_FIELDS); });
    return JSON.stringify(r);
  }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function byId(list) { var m = {}; list.forEach(function (x) { m[x.id] = x; }); return m; }

  function mergeFields(b, l, r, fields) {
    var out = {};
    fields.forEach(function (f) { out[f] = same(l[f], b[f]) ? r[f] : l[f]; });
    return out;
  }

  /* Combina campo por campo: gana lo que yo cambié; lo demás viene del servidor */
  function merge(b, l, r) {
    var out = mergeFields(b, l, r, FIELDS);
    out.updatedAt = Math.max(l.updatedAt || 0, r.updatedAt || 0);
    var bt = byId(b.tasks), lt = byId(l.tasks), rt = byId(r.tasks);
    var tasks = [];
    r.tasks.forEach(function (t) {
      if (lt[t.id]) tasks.push(bt[t.id] ? mergeFields(bt[t.id], lt[t.id], t, TASK_FIELDS) : t);
      else if (!bt[t.id] || !same(bt[t.id], t)) tasks.push(t);   /* nueva, o alguien la editó mientras yo la borraba */
    });
    l.tasks.forEach(function (t) {
      if (!rt[t.id] && (!bt[t.id] || !same(bt[t.id], t))) tasks.push(t);
    });
    out.tasks = tasks;
    return out;
  }

  /* ---------- Cambios locales ---------- */

  function projects() { return app.projects(); }

  function dirty() {
    var out = [], local = {};
    projects().forEach(function (p) {
      var j = canon(p);
      local[p.id] = 1;
      if (!base[p.id] || base[p.id].json !== j) out.push({ id: p.id, json: j });
    });
    Object.keys(base).forEach(function (id) {
      if (base[id].json !== null && !local[id]) out.push({ id: id, json: null });
    });
    return out;
  }

  function pendingKey() { return 'planner.pending.' + me.id; }

  /* Lo que aún no llega al servidor se guarda aquí, por si se cierra la pestaña sin conexión */
  function storePending(list) {
    if (!list.length && !hadPending) return;
    try {
      if (!list.length) { localStorage.removeItem(pendingKey()); hadPending = false; return; }
      localStorage.setItem(pendingKey(), JSON.stringify(list.map(function (d) {
        return { id: d.id, json: d.json, base: base[d.id] || null };
      })));
      hadPending = true;
    } catch (e) {}
  }

  function loadPending() {
    try {
      var l = JSON.parse(localStorage.getItem(pendingKey()));
      if (!Array.isArray(l) || !l.length) return;
      hadPending = true;
      l.forEach(function (d) {
        if (d.base) base[d.id] = d.base;
        if (d.json) projects().push(Object.assign({ id: d.id }, JSON.parse(d.json)));
      });
    } catch (e) {}
  }

  function changed() {
    if (!ready) return;
    var d = dirty();
    storePending(d);
    if (!d.length) return;
    setStatus('saving');
    clearTimeout(flushTimer);
    flushTimer = setTimeout(cycle, 250);
  }

  /* ---------- Ciclo: primero enviar, después recibir ---------- */

  function cycle() {
    if (busy || !me) return;
    busy = true;
    clearTimeout(flushTimer); clearTimeout(pollTimer);
    push(0).then(pull).then(function () {
      if (!me) return;
      busy = false; retryMs = 0;
      var left = dirty();
      storePending(left);
      setStatus(left.length ? 'saving' : 'saved');
      schedule(left.length ? 50 : POLL_MS);
    }, function (e) {
      if (!me) return;
      busy = false;
      if (e.status === 401) { signedOut('Tu sesión terminó. Entra de nuevo; tus cambios pendientes se conservan en este navegador.'); return; }
      setStatus(e.status === 0 || e.status >= 500 ? 'offline' : 'error', e.message);
      retryMs = Math.min(60000, (retryMs || 2500) * 2);
      schedule(retryMs);
    });
  }

  function schedule(ms) { clearTimeout(pollTimer); pollTimer = setTimeout(cycle, document.hidden && status === 'saved' ? Math.max(ms, 60000) : ms); }

  function push(round) {
    if (!ready) return Promise.resolve();
    var all = dirty();
    if (!all.length || round > 60) return Promise.resolve();
    /* Lotes de hasta 15 proyectos y unos 600 KB */
    var batch = [], size = 0;
    for (var i = 0; i < all.length && batch.length < 15; i++) {
      size += (all[i].json || '').length * 2;
      if (batch.length && size > 600000) break;
      batch.push(all[i]);
    }
    return api('/changes', { changes: batch.map(function (d) {
      return { id: d.id, rev: base[d.id] ? base[d.id].rev : 0, data: d.json === null ? null : JSON.parse(d.json) };
    }) }).then(function (res) {
      var sent = byId(batch), redraw = false;
      res.results.forEach(function (r) {
        var s = sent[r.id];
        if (r.ok) { base[r.id] = { rev: r.rev, json: s.json }; return; }
        redraw = conflict(r) || redraw;
      });
      if (redraw) requestRender();
      return push(round + 1);
    });
  }

  /* Alguien guardó antes que yo. Devuelve true si cambió algo en pantalla */
  function conflict(r) {
    var local = byId(projects())[r.id];
    var old = base[r.id];
    if (!r.data) {
      if (!local && !r.rev) { delete base[r.id]; return false; }
      base[r.id] = { rev: r.rev, json: null };       /* lo borraron y yo lo edité: se conserva mi versión */
      return false;
    }
    var remote = JSON.parse(canon(r.data));
    base[r.id] = { rev: r.rev, json: canon(r.data) };
    if (!local) {
      projects().push(Object.assign({ id: r.id }, remote));
      app.toast('«' + (remote.name || 'Sin nombre') + '» no se borró: otra persona lo acababa de editar.');
      return true;
    }
    if (old && old.json) remote = merge(JSON.parse(old.json), JSON.parse(canon(local)), remote);
    else remote = JSON.parse(canon(local));
    Object.assign(local, remote);
    return true;
  }

  function pull() {
    return api('/state?v=' + version).then(function (s) {
      if (!s.same) {
        var redraw = false, seen = {}, local = byId(projects());
        s.projects.forEach(function (r) {
          seen[r.id] = 1;
          var b = base[r.id], l = local[r.id], j = canon(r.data);
          if (b && b.rev >= r.rev) return;
          if (!l) {
            if (b && b.json !== null) return;        /* borrado aquí, aún sin enviar: lo resuelve el servidor */
            projects().push(Object.assign({ id: r.id }, JSON.parse(j)));
          } else {
            var lj = canon(l);
            var next = !b || b.json === null ? JSON.parse(lj) : lj === b.json ? JSON.parse(j) : merge(JSON.parse(b.json), JSON.parse(lj), JSON.parse(j));
            Object.assign(l, next);
          }
          base[r.id] = { rev: r.rev, json: j };
          redraw = true;
        });
        Object.keys(base).forEach(function (id) {
          if (seen[id] || base[id].json === null) return;
          var l = local[id];
          if (l && canon(l) !== base[id].json) { base[id] = { rev: 0, json: null }; return; }
          if (l) projects().splice(projects().indexOf(l), 1);
          delete base[id];
          redraw = true;
        });
        version = s.version;
        if (redraw && ready) requestRender();
      }
    });
  }

  /* No redibujar mientras alguien escribe, elige en un menú o arrastra */
  function editing() {
    var a = document.activeElement;
    return app.isBusy() || (a && app.root.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
  }
  function requestRender() {
    if (!editing()) { renderWaiting = false; app.render(); return; }
    renderWaiting = true;
  }
  setInterval(function () { if (renderWaiting && ready && !editing()) { renderWaiting = false; app.render(); } }, 400);

  /* ---------- Estado de guardado ---------- */

  var LABELS = { saved: 'Todo guardado', saving: 'Guardando…', offline: 'Sin conexión. Reintentando…', error: 'No se pudo guardar' };

  function setStatus(s, detail) {
    var isNew = s !== status;
    status = s;
    var el = document.getElementById('sync-status');
    if (el) { el.textContent = LABELS[s]; el.className = 'sync-status is-' + s; el.title = detail || ''; }
    if (isNew && s === 'error') app.toast(detail);
  }

  function footer() {
    return '<div class="account">' +
        '<div class="account-text"><span class="truncate account-name">' + app.esc(me.name) + '</span>' +
        '<span id="sync-status" class="sync-status is-' + status + '" role="status">' + LABELS[status] + '</span></div>' +
        '<button type="button" class="btn btn-ghost btn-sm account-out" data-action="logout">Salir</button>' +
      '</div>';
  }

  window.addEventListener('beforeunload', function (e) {
    if (me && ready && dirty().length) { storePending(dirty()); e.preventDefault(); e.returnValue = ''; }
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && me) cycle(); });
  window.addEventListener('online', function () { if (me) cycle(); });

  /* ---------- Entrar y salir ---------- */

  function gate(inner) {
    app.root.classList.remove('has-panel');
    app.root.innerHTML = '<main class="gate"><div class="gate-box"><span class="wordmark gate-mark">Planner</span>' + inner + '</div></main>';
  }

  function submitForm(form, run) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = form.querySelector('[type=submit]'), err = form.querySelector('.form-error');
      if (btn.disabled) return;
      var label = btn.textContent;
      err.hidden = true;
      btn.disabled = true; btn.textContent = 'Un momento…';
      Promise.resolve().then(run).catch(function (x) {
        err.textContent = x.message; err.hidden = false;
        btn.disabled = false; btn.textContent = label;
      });
    });
  }

  function loginView(note) {
    gate('<h1>Entra a tu cuenta</h1>' + (note ? '<p class="gate-note">' + app.esc(note) + '</p>' : '') +
      '<form class="gate-form">' +
        '<label class="form-field"><span>Usuario</span><input class="field" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>' +
        '<label class="form-field"><span>Contraseña</span><input class="field" type="password" name="password" autocomplete="current-password" required></label>' +
        '<p class="form-error" role="alert" hidden></p>' +
        '<button type="submit" class="btn btn-primary btn-block">Entrar</button>' +
      '</form><p class="gate-help">¿Sin cuenta u olvidaste la contraseña? Pide un enlace a un administrador de Planner.</p>');
    var f = app.root.querySelector('form');
    f.username.focus();
    submitForm(f, function () {
      return api('/login', { username: f.username.value, password: f.password.value }).then(function (d) { return enter(d.user); });
    });
  }

  function inviteView(token) {
    gate('<p class="gate-note">Abriendo tu enlace…</p>');
    api('/invite/check', { token: token }).then(function (inv) {
      gate('<h1>Hola, ' + app.esc(inv.name) + '</h1><p class="gate-note">Crea tu contraseña para entrar. Tu usuario es <strong>' + app.esc(inv.username) + '</strong>.</p>' +
        '<form class="gate-form"><input type="text" name="username" autocomplete="username" value="' + app.esc(inv.username) + '" hidden>' +
          '<label class="form-field"><span>Contraseña nueva</span><input class="field" type="password" name="password" autocomplete="new-password" minlength="10" aria-describedby="pw-hint" required><span class="hint" id="pw-hint">Mínimo 10 caracteres</span></label>' +
          '<label class="form-field"><span>Repite la contraseña</span><input class="field" type="password" name="again" autocomplete="new-password" required></label>' +
          '<p class="form-error" role="alert" hidden></p>' +
          '<button type="submit" class="btn btn-primary btn-block">Guardar y entrar</button></form>');
      var f = app.root.querySelector('form');
      f.password.focus();
      submitForm(f, function () {
        if (f.password.value !== f.again.value) throw new Error('Las contraseñas no coinciden.');
        return api('/invite/accept', { token: token, password: f.password.value }).then(function (d) { return enter(d.user); });
      });
    }, function (e) { loginView(e.message); });
  }

  function enter(user) {
    me = user;
    projects().length = 0; base = {}; version = 0; ready = false; hadPending = false;
    loadPending();
    gate('<p class="gate-note" role="status">Cargando proyectos…</p>');
    return pull().then(function () {
      ready = true;
      app.render();
      cycle();
    }, function (e) {
      if (e.status === 401) { me = null; loginView(); return; }
      gate('<h1>No se pudo cargar</h1><p class="gate-note">' + app.esc(e.message) + '</p><button type="button" class="btn btn-primary">Reintentar</button>');
      app.root.querySelector('button').addEventListener('click', function () { enter(user); });
    });
  }

  function signedOut(note) {
    me = null; ready = false; busy = false;
    clearTimeout(pollTimer); clearTimeout(flushTimer);
    projects().length = 0;
    users = null; lastLink = null;
    app.reset();
    loginView(note);
  }

  function logout() {
    if (dirty().length && !window.confirm('Hay cambios que aún no se han guardado en el servidor. Quedarán en este navegador hasta que vuelvas a entrar. ¿Salir de todos modos?')) return;
    api('/logout', {}).then(function () { signedOut(); }, function (e) { app.toast(e.message); });
  }

  /* ---------- Usuarios ---------- */

  var users = null, usersError = '', lastLink = null;
  var draft = { name: '', username: '', role: 'member' };

  function loadUsers() {
    return api('/users').then(function (d) { users = d.users; usersError = ''; }, function (e) { usersError = e.message; })
      .then(function () { if (ready) app.render(); });
  }

  function linkFor(token) { return location.origin + '/#invitacion=' + token; }

  function usersView() {
    if (!users && !usersError) { users = []; loadUsers(); }
    return '<header class="page-head"><div><h1>Usuarios</h1><p class="sub">Todos ven y editan los mismos proyectos. Los administradores además gestionan usuarios y restauran copias.</p></div></header>' +
      (lastLink ? '<section class="link-box" aria-label="Enlace de acceso"><p><strong>Envía este enlace a ' + app.esc(lastLink.name) + '</strong> por un medio privado. Sirve una sola vez y vence en 7 días.</p>' +
        '<div class="link-row"><input class="field" readonly data-key="invite-link" aria-label="Enlace de acceso" value="' + app.esc(linkFor(lastLink.token)) + '"><button type="button" class="btn btn-primary" data-action="copy-link">Copiar enlace</button></div></section>' : '') +
      '<form class="user-form" data-user-form>' +
        '<label class="form-field"><span>Nombre</span><input class="field" name="name" data-key="u-name" data-draft="name" value="' + app.esc(draft.name) + '" autocomplete="off" required></label>' +
        '<label class="form-field"><span>Usuario o correo</span><input class="field" name="username" data-key="u-user" data-draft="username" value="' + app.esc(draft.username) + '" autocomplete="off" autocapitalize="none" spellcheck="false" required></label>' +
        '<label class="form-field"><span>Rol</span><select class="field" data-key="u-role" data-draft="role"><option value="member">Miembro</option><option value="admin"' + (draft.role === 'admin' ? ' selected' : '') + '>Administrador</option></select></label>' +
        '<button type="submit" class="btn btn-primary">Crear usuario</button>' +
      '</form>' +
      (usersError ? '<p class="form-error" role="alert">' + app.esc(usersError) + '</p>' : '') +
      '<ul class="user-list">' + (users || []).map(function (u) {
        var state = !u.active ? 'Sin acceso' : u.ready ? '' : 'Aún no crea su contraseña';
        return '<li class="user-row' + (u.active ? '' : ' is-off') + '"><div class="user-text"><span class="user-name">' + app.esc(u.name) + (u.id === me.id ? ' (tú)' : '') + '</span>' +
          '<span class="user-meta">' + app.esc(u.username) + ' · ' + (u.role === 'admin' ? 'Administrador' : 'Miembro') + (state ? ' · ' + state : '') + '</span></div>' +
          '<div class="user-actions">' +
          (u.active ? '<button type="button" class="btn btn-sm" data-action="user-link" data-id="' + u.id + '">' + (u.ready ? 'Cambiar contraseña' : 'Nuevo enlace') + '</button>' : '') +
          (u.id === me.id ? '' :
            (u.active ? '<button type="button" class="btn btn-sm" data-action="user-role" data-id="' + u.id + '">' + (u.role === 'admin' ? 'Hacer miembro' : 'Hacer administrador') + '</button>' : '') +
            '<button type="button" class="btn btn-sm' + (u.active ? ' danger-hover' : '') + '" data-action="user-active" data-id="' + u.id + '">' + (u.active ? 'Quitar acceso' : 'Dar acceso') + '</button>') +
          '</div></li>';
      }).join('') + '</ul>';
  }

  function onAction(a) {
    var u = (users || []).find(function (x) { return String(x.id) === a.dataset.id; });
    var bad = function (e) { app.toast(e.message); };
    switch (a.dataset.action) {
      case 'logout': logout(); return true;
      case 'copy-link': {
        var input = app.root.querySelector('[data-key="invite-link"]');
        input.select();
        (navigator.clipboard ? navigator.clipboard.writeText(input.value) : Promise.reject()).then(function () { app.toast('Enlace copiado.'); }, function () { app.toast('Copia el enlace seleccionado con Ctrl + C.'); });
        return true;
      }
      case 'user-link':
        api('/users/' + u.id + '/link', {}).then(function (d) { lastLink = { name: u.name, token: d.token }; app.render(); app.root.querySelector('.main').scrollTop = 0; }, bad);
        return true;
      case 'user-role':
        api('/users/' + u.id, { role: u.role === 'admin' ? 'member' : 'admin' }).then(loadUsers, bad);
        return true;
      case 'user-active':
        api('/users/' + u.id, { active: !u.active }).then(function () {
          app.toast(u.name + (u.active ? ' ya no puede entrar.' : ' puede entrar de nuevo.'));
          return loadUsers();
        }, bad);
        return true;
    }
    return false;
  }

  document.addEventListener('input', function (e) { if (e.target.dataset && e.target.dataset.draft) draft[e.target.dataset.draft] = e.target.value; });
  document.addEventListener('submit', function (e) {
    if (!e.target.matches('[data-user-form]')) return;
    e.preventDefault();
    var btn = e.target.querySelector('[type=submit]');
    btn.disabled = true;
    var d = { name: draft.name, username: draft.username, role: draft.role };
    api('/users', d).then(function (r) {
      lastLink = { name: d.name, token: r.token };
      draft = { name: '', username: '', role: 'member' };
      if (document.activeElement) document.activeElement.blur();
      return loadUsers();
    }).catch(function (x) { btn.disabled = false; app.toast(x.message); });
  });

  /* ---------- Copias del servidor ---------- */

  function snapshots() { return api('/snapshots').then(function (d) { return d.snapshots; }); }
  function snapshot(id) {
    return api('/snapshots', {}).then(function () { return api('/snapshots/' + id); }).then(function (d) { return d.projects; });
  }

  /* ---------- Inicio ---------- */

  window.PlannerSync = {
    start: function (host) {
      app = host;
      var m = location.hash.match(/^#invitacion=([a-f0-9]{64})$/);
      if (m) { history.replaceState(null, '', location.pathname); inviteView(m[1]); return; }
      gate('<p class="gate-note" role="status">Cargando…</p>');
      api('/me').then(function (d) { return enter(d.user); }, function (e) { loginView(e.status === 401 ? '' : e.message); });
    },
    changed: changed,
    footer: footer,
    usersView: usersView,
    onAction: onAction,
    snapshots: snapshots,
    snapshot: snapshot,
    isReady: function () { return ready; },
    isAdmin: function () { return !!me && me.role === 'admin'; }
  };
})();
