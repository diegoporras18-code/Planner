/* Planner — seguimiento de proyectos. Sin dependencias; datos en localStorage. */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Constantes                                                          */
  /* ------------------------------------------------------------------ */

  var STORE_KEY = 'planner.v1';
  var UI_KEY = 'planner.ui';
  var THEME_KEY = 'planner.theme';
  /* No cambiar estas claves: son las que conservan los datos entre actualizaciones */
  var BACKUP_KEY = 'planner.backups';
  var RESCUE_KEY = 'planner.rescue';
  var DATA_VERSION = 3;
  /* Con base de datos compartida, sync.js guarda en el servidor; sin ella, todo queda en este navegador */
  var sync = document.documentElement.dataset.mode === 'shared' ? window.PlannerSync : null;
  var MAX_BACKUPS = 20;

  var PROJECT_STATUSES = [
    { id: 'not_started', label: 'No ha empezado', tone: 'neutral' },
    { id: 'proposal', label: 'En propuesta', tone: 'blue' },
    { id: 'approved', label: 'Aprobado', tone: 'teal' },
    { id: 'running', label: 'En ejecución', tone: 'amber' },
    { id: 'paused', label: 'En pausa', tone: 'slate' },
    { id: 'done', label: 'Listo', tone: 'green' },
    { id: 'lost', label: 'Caído', tone: 'red' }
  ];

  /* Plata: aprobada (se ganó), por aprobar (en juego) o caída (no suma) */
  var WON = { approved: 1, running: 1, paused: 1, done: 1 };
  function bucketOf(p) { return p.status === 'lost' ? 'lost' : WON[p.status] ? 'won' : 'open'; }

  var TASK_STATUSES = [
    { id: 'pending', label: 'Pendiente', tone: 'neutral' },
    { id: 'progress', label: 'En desarrollo', tone: 'amber' },
    { id: 'done', label: 'Listo', tone: 'green' }
  ];

  var MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

  var SORTS = [
    { id: 'manual', label: 'Orden manual' },
    { id: 'name', label: 'Nombre (A–Z)' },
    { id: 'client', label: 'Cliente (A–Z)' },
    { id: 'budget', label: 'Valor del proyecto (mayor)' },
    { id: 'margin', label: 'Margen Fuse (mayor)' },
    { id: 'period', label: 'Mes del proyecto' },
    { id: 'updated', label: 'Última actualización' }
  ];

  /* ------------------------------------------------------------------ */
  /* Utilidades                                                          */
  /* ------------------------------------------------------------------ */

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var moneyFmt = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 });
  var numFmt = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 });
  var dateFmt = new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', year: 'numeric' });
  var longDateFmt = new Intl.DateTimeFormat('es-CO', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  var stampFmt = new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

  function money(n) { return n == null ? '' : moneyFmt.format(n); }

  function moneyShort(n) {
    if (n == null) return '';
    var abs = Math.abs(n);
    if (abs >= 1e9) return '$' + numFmt.format(n / 1e9) + ' mil M';
    if (abs >= 1e6) return '$' + numFmt.format(n / 1e6) + ' M';
    return money(n);
  }

  function pct(n) { return n == null ? '' : numFmt.format(n) + '%'; }

  /* Fechas: se guardan como 'AAAA-MM-DD' (hora local) */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function toISO(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function fromISO(iso) { var p = String(iso).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function todayISO() { return toISO(new Date()); }
  function addDays(iso, n) { var d = fromISO(iso); d.setDate(d.getDate() + n); return toISO(d); }
  function validISO(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(fromISO(s)); }
  function daysUntil(iso) { return Math.round((fromISO(iso) - fromISO(todayISO())) / 864e5); }

  var dayFmt = new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short' });
  var dayYearFmt = new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', year: 'numeric' });
  function fmtDay(iso) {
    if (!iso) return '';
    var d = fromISO(iso);
    return (d.getFullYear() === new Date().getFullYear() ? dayFmt : dayYearFmt).format(d).replace('.', '');
  }

  /* Estado relativo de una fecha: vencida, hoy, pronto */
  function dueState(iso, done) {
    if (!iso) return { cls: 'is-empty', text: 'Sin fecha' };
    var n = daysUntil(iso);
    if (done) return { cls: '', text: fmtDay(iso) };
    if (n < 0) return { cls: 'is-overdue', text: 'Hace ' + (-n) + (n === -1 ? ' día' : ' días') };
    if (n === 0) return { cls: 'is-today', text: 'Hoy' };
    if (n === 1) return { cls: 'is-soon', text: 'Mañana' };
    if (n <= 7) return { cls: 'is-soon', text: 'En ' + n + ' días' };
    return { cls: '', text: 'En ' + n + ' días' };
  }

  /* Mes del proyecto: se guarda como 'AAAA-MM' */
  function validPeriod(s) { return typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s); }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function fmtPeriod(per, short) {
    if (!validPeriod(per)) return '';
    var name = MONTHS[+per.slice(5, 7) - 1];
    return cap(short ? name.slice(0, 3) : name) + ' ' + per.slice(0, 4);
  }
  function thisPeriod() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1); }

  function periodFilterActive() { return ui.period.year !== 'all' || ui.period.month !== 'all'; }

  function periodMatch(p) {
    var f = ui.period;
    if (f.year === 'none') return !p.period;
    if (f.year === 'all' && f.month === 'all') return true;
    if (!p.period) return false;
    if (f.year !== 'all' && p.period.slice(0, 4) !== f.year) return false;
    if (f.month !== 'all' && p.period.slice(5, 7) !== f.month) return false;
    return true;
  }

  function periodFilterLabel() {
    var f = ui.period;
    if (f.year === 'none') return 'Sin mes asignado';
    var m = f.month !== 'all' ? cap(MONTHS[+f.month - 1]) : '';
    if (m && f.year !== 'all') return m + ' ' + f.year;
    if (m) return m + ' (todos los años)';
    if (f.year !== 'all') return 'Año ' + f.year;
    return 'Todos los meses';
  }

  function yearOptions() {
    var y = new Date().getFullYear(), set = {};
    set[y - 1] = 1; set[y] = 1; set[y + 1] = 1;
    state.projects.forEach(function (p) { if (p.period) set[p.period.slice(0, 4)] = 1; });
    if (ui.period.year !== 'all' && ui.period.year !== 'none') set[ui.period.year] = 1;
    return Object.keys(set).sort();
  }

  /* Acepta "190000000", "190.000.000", "$190.000.000", "190 millones", "190M", "1,5 mil millones", "500 mil". */
  function parseMoney(raw) {
    var s = String(raw == null ? '' : raw).trim().toLowerCase();
    if (!s) return null;
    var mult = 1;
    if (/mil\s*millones/.test(s)) mult = 1e9;
    else if (/(millones|millón|millon|\d\s*m\b|\d\s*m$)/.test(s)) mult = 1e6;
    else if (/(\bmil\b|\d\s*k\b|\d\s*k$)/.test(s)) mult = 1e3;
    var num = s.replace(/[^\d.,]/g, '');
    if (!num) return null;
    if (num.indexOf(',') !== -1) {
      num = num.replace(/\./g, '').replace(',', '.');
    } else if (mult > 1 && /^\d+\.\d{1,2}$/.test(num)) {
      /* "1.5 millones": punto decimal */
    } else {
      num = num.replace(/\./g, '');
    }
    var v = parseFloat(num);
    if (!isFinite(v) || v < 0) return null;
    return Math.round(v * mult);
  }

  function parsePct(raw) {
    var s = String(raw == null ? '' : raw).trim().replace('%', '').replace(',', '.');
    if (!s) return null;
    var v = parseFloat(s);
    if (!isFinite(v)) return null;
    return Math.min(100, Math.max(0, Math.round(v * 100) / 100));
  }

  function marginOf(p) {
    if (p.budget == null || p.marginPct == null) return null;
    return Math.round(p.budget * p.marginPct / 100);
  }

  function statusById(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return list[0];
  }

  function taskCounts(p) {
    var c = { pending: 0, progress: 0, done: 0, total: p.tasks.length };
    p.tasks.forEach(function (t) { c[t.status] = (c[t.status] || 0) + 1; });
    return c;
  }

  function normalize(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  }

  /* ------------------------------------------------------------------ */
  /* Iconos (SVG propios, trazo 1.75)                                    */
  /* ------------------------------------------------------------------ */

  var ICONS = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
    board: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    chevronRight: '<path d="m9 6 6 6-6 6"/>',
    chevronLeft: '<path d="m15 6-6 6 6 6"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    grip: '<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>',
    download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
    upload: '<path d="M12 20V9M7 14l5-5 5 5M5 4h14"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"/>',
    open: '<path d="M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    sort: '<path d="M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/>',
    check: '<path d="m5 12 5 5 9-10"/>',
    arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.2a6.5 6.5 0 0 1 3.5 5.8"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'
  };

  function icon(name, cls) {
    return '<svg class="icon ' + (cls || '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + '</svg>';
  }

  /* ------------------------------------------------------------------ */
  /* Estado                                                              */
  /* ------------------------------------------------------------------ */

  function makeProject(fields) {
    var now = Date.now();
    return {
      id: uid(),
      name: fields.name || '',
      client: fields.client || '',
      status: fields.status || 'not_started',
      budget: fields.budget == null ? null : fields.budget,
      marginPct: fields.marginPct == null ? null : fields.marginPct,
      nextStep: fields.nextStep || '',
      notes: fields.notes || '',
      period: fields.period || null,
      tasks: (fields.tasks || []).map(function (t) { return makeTask(t.title, t.status, t.dueDate); }),
      order: fields.order || 0,
      createdAt: now,
      updatedAt: now
    };
  }

  function makeTask(title, status, dueDate) {
    return { id: uid(), title: title || '', status: status || 'pending', dueDate: dueDate || null, createdAt: Date.now() };
  }

  function seed() {
    var list = [
      makeProject({
        name: 'Caravanas', client: 'Friko', status: 'running', period: '2026-12',
        nextStep: 'Ejecutar la última caravana, programada para el 5 de diciembre.',
        tasks: [{ title: 'Ejecutar la última caravana (5 de diciembre)', status: 'progress', dueDate: '2026-12-05' }]
      }),
      makeProject({
        name: 'Navidas', client: 'Friko', status: 'proposal', budget: 190000000,
        nextStep: 'Estamos cotizando con los medios para estructurar y presentar la propuesta.',
        tasks: [
          { title: 'Cotizar con los medios', status: 'progress' },
          { title: 'Estructurar y presentar la propuesta', status: 'pending' }
        ]
      }),
      makeProject({
        name: 'LCDLF', client: 'Ringo', status: 'proposal',
        nextStep: 'Reunirnos con el canal para estructurar una propuesta de cara al 2027.',
        tasks: [
          { title: 'Reunión con el canal', status: 'pending' },
          { title: 'Estructurar la propuesta 2027', status: 'pending' }
        ]
      })
    ];
    list.forEach(function (p, i) { p.order = i; });
    return { version: 3, projects: list };
  }

  /* Datos guardados con versiones anteriores: agrega campos nuevos sin perder nada */
  function migrate(s) {
    s.projects.forEach(function (p) {
      if ((s.version || 1) < 2 && p.name === 'Caravanas' && !p.dueDate && !p.period) p.dueDate = '2026-12-05';
      /* v3: la fecha exacta del proyecto pasa a ser un mes */
      if (!validPeriod(p.period)) p.period = validISO(p.dueDate) ? p.dueDate.slice(0, 7) : null;
      delete p.dueDate;
      if (!statusById(PROJECT_STATUSES, p.status) || statusById(PROJECT_STATUSES, p.status).id !== p.status) p.status = 'not_started';
      p.tasks.forEach(function (t) { if (!validISO(t.dueDate)) t.dueDate = null; });
    });
    s.version = 3;
    return s;
  }

  function validState(s) {
    return s && Array.isArray(s.projects) && s.projects.every(function (p) {
      return p && typeof p.id === 'string' && Array.isArray(p.tasks);
    });
  }

  function load() {
    if (sync) return { version: DATA_VERSION, projects: [] };
    var raw = null;
    try {
      raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        var s = JSON.parse(raw);
        if (validState(s)) {
          if ((s.version || 1) < DATA_VERSION) addBackup(raw, 'Antes de actualizar Planner');
          else if (!backedUpToday()) addBackup(raw, 'Copia diaria');
          return migrate(s);
        }
      }
    } catch (e) { /* almacenamiento no disponible o contenido dañado */ }
    /* Si había algo que no se pudo leer, se aparta para no sobrescribirlo */
    if (raw) { try { localStorage.setItem(RESCUE_KEY, raw); } catch (e) {} }
    return seed();
  }

  /* Copias automáticas en este navegador, de la más reciente a la más antigua */

  function readBackups() {
    try {
      var l = JSON.parse(localStorage.getItem(BACKUP_KEY));
      return Array.isArray(l) ? l.filter(function (b) { return b && typeof b.at === 'number' && typeof b.data === 'string'; }) : [];
    } catch (e) { return []; }
  }

  function writeBackups(list) {
    while (list.length) {
      try { localStorage.setItem(BACKUP_KEY, JSON.stringify(list)); return; }
      catch (e) { list = list.slice(0, -1); }
    }
  }

  function backedUpToday() {
    var l = readBackups();
    return !!l.length && toISO(new Date(l[0].at)) === todayISO();
  }

  function addBackup(data, reason) {
    var l = readBackups();
    if (l.length && l[0].data === data) return;
    l.unshift({ at: Date.now(), reason: reason, data: data });
    writeBackups(l.slice(0, MAX_BACKUPS));
  }

  function backupNow(reason) { if (!sync) addBackup(JSON.stringify(state), reason); }

  var storageOk = true;
  var askedPersist = false;
  function save() {
    if (sync) { sync.changed(); return; }
    /* Pide al navegador que no borre estos datos por su cuenta */
    if (!askedPersist && navigator.storage && navigator.storage.persist) {
      askedPersist = true;
      navigator.storage.persist().catch(function () {});
    }
    try {
      var data = JSON.stringify(state);
      try { localStorage.setItem(STORE_KEY, data); }
      catch (full) { /* sin espacio: los datos actuales van antes que las copias viejas */
        var l = readBackups();
        localStorage.removeItem(BACKUP_KEY);
        localStorage.setItem(STORE_KEY, data);
        writeBackups(l.slice(0, 3));
      }
      storageOk = true;
    } catch (e) {
      if (storageOk) toast('No se pudo guardar en este navegador. Exporta tus datos para no perderlos.');
      storageOk = false;
    }
  }

  function loadUi() {
    var d = { view: 'board', sort: 'manual', grouped: true, collapsed: {}, statusFilter: 'all', period: { year: 'all', month: 'all' } };
    try {
      var raw = localStorage.getItem(UI_KEY);
      if (raw) {
        var u = JSON.parse(raw);
        for (var k in d) if (u && u[k] !== undefined) d[k] = u[k];
      }
    } catch (e) {}
    return d;
  }

  function saveUi() {
    try {
      localStorage.setItem(UI_KEY, JSON.stringify({
        view: ui.view, sort: ui.sort, grouped: ui.grouped, collapsed: ui.collapsed, statusFilter: ui.statusFilter, period: ui.period
      }));
    } catch (e) {}
  }

  var state = load();
  var ui = loadUi();
  if (!ui.period || typeof ui.period.year !== 'string' || typeof ui.period.month !== 'string') ui.period = { year: 'all', month: 'all' };
  ui.query = '';
  ui.selectedId = null;
  ui.taskFilter = 'all';
  ui.focusNext = null;

  function getProject(id) {
    for (var i = 0; i < state.projects.length; i++) if (state.projects[i].id === id) return state.projects[i];
    return null;
  }

  function touch(p) { p.updatedAt = Date.now(); }

  function commit() { save(); render(); }

  /* ------------------------------------------------------------------ */
  /* Consultas                                                           */
  /* ------------------------------------------------------------------ */

  function visibleProjects() {
    var q = normalize(ui.query);
    var list = state.projects.filter(function (p) {
      if (ui.statusFilter !== 'all' && p.status !== ui.statusFilter) return false;
      if (!periodMatch(p)) return false;
      if (!q) return true;
      return normalize(p.name + ' ' + p.client + ' ' + p.nextStep).indexOf(q) !== -1;
    });
    var cmp = {
      manual: function (a, b) { return a.order - b.order; },
      name: function (a, b) { return a.name.localeCompare(b.name, 'es'); },
      client: function (a, b) { return a.client.localeCompare(b.client, 'es') || a.name.localeCompare(b.name, 'es'); },
      budget: function (a, b) { return (b.budget == null ? -1 : b.budget) - (a.budget == null ? -1 : a.budget); },
      margin: function (a, b) { var ma = marginOf(a), mb = marginOf(b); return (mb == null ? -1 : mb) - (ma == null ? -1 : ma); },
      updated: function (a, b) { return b.updatedAt - a.updatedAt; },
      period: function (a, b) { return (a.period || '9999') < (b.period || '9999') ? -1 : (a.period || '9999') > (b.period || '9999') ? 1 : a.order - b.order; }
    }[ui.sort] || function (a, b) { return a.order - b.order; };
    return list.slice().sort(cmp);
  }

  /* budget/margin no cuentan lo caído; raw* sí (para el total de cada grupo) */
  function totals(list) {
    var t = { count: list.length, budget: 0, margin: 0, budgetKnown: 0, marginKnown: 0, tasks: 0, tasksDone: 0, tasksProgress: 0,
      rawBudget: 0, rawBudgetKnown: 0, rawMargin: 0, rawMarginKnown: 0,
      won: 0, open: 0, lost: 0, wonMargin: 0, openMargin: 0, sown: 0,
      wonCount: 0, openCount: 0, lostCount: 0 };
    list.forEach(function (p) {
      var b = bucketOf(p), m = marginOf(p);
      t[b + 'Count']++;
      if (p.budget != null) {
        t.rawBudget += p.budget; t.rawBudgetKnown++; t.sown += p.budget; t[b] += p.budget;
        if (b !== 'lost') { t.budget += p.budget; t.budgetKnown++; }
      }
      if (m != null) {
        t.rawMargin += m; t.rawMarginKnown++;
        if (b === 'won') t.wonMargin += m;
        if (b === 'open') t.openMargin += m;
        if (b !== 'lost') { t.margin += m; t.marginKnown++; }
      }
      var c = taskCounts(p);
      t.tasks += c.total; t.tasksDone += c.done; t.tasksProgress += c.progress;
    });
    return t;
  }

  /* ------------------------------------------------------------------ */
  /* Piezas de interfaz                                                  */
  /* ------------------------------------------------------------------ */

  function statusPill(kind, statusId, attrs) {
    var list = kind === 'task' ? TASK_STATUSES : PROJECT_STATUSES;
    var s = statusById(list, statusId);
    return '<button type="button" class="pill tone-' + s.tone + '" data-action="status-menu" data-kind="' + kind + '" ' + (attrs || '') +
      ' aria-haspopup="menu" aria-label="Estado: ' + esc(s.label) + '. Cambiar estado">' + esc(s.label) + '</button>';
  }

  function taskBar(p, withLabel) {
    var c = taskCounts(p);
    if (!c.total) return '<span class="muted small">Sin tareas</span>';
    var seg = function (n, tone) { return n ? '<span class="seg tone-' + tone + '" style="flex:' + n + '"></span>' : ''; };
    var label = c.done + '/' + c.total + ' listas';
    return '<span class="taskbar" title="' + c.done + ' listas · ' + c.progress + ' en desarrollo · ' + c.pending + ' pendientes">' +
      '<span class="taskbar-track">' + seg(c.done, 'green') + seg(c.progress, 'amber') + seg(c.pending, 'neutral') + '</span>' +
      (withLabel === false ? '' : '<span class="taskbar-label">' + label + '</span>') + '</span>';
  }

  function sidebar() {
    var t = totals(state.projects);
    var q = normalize(ui.query);
    var recent = state.projects.slice().sort(function (a, b) { return a.order - b.order; });
    return '' +
      '<aside class="sidebar">' +
        '<div class="brand"><span class="wordmark">Planner</span><span class="brand-date">' + esc(shortDate()) + '</span></div>' +
        '<nav class="nav" aria-label="Vistas">' +
          navItem('board', 'board', 'Proyectos', t.count) +
          navItem('overview', 'chart', 'Resumen general') +
          (sync && sync.isAdmin() ? navItem('users', 'users', 'Usuarios') : '') +
        '</nav>' +
        '<button type="button" class="btn btn-primary btn-block" data-action="new-project">' + icon('plus') + 'Nuevo proyecto <kbd class="kbd">N</kbd></button>' +
        (t.count ? '<div class="side-pulse">' +
          '<div class="side-pulse-row"><span class="side-pulse-label">Aprobado</span><span class="side-pulse-value">' + (t.won ? esc(moneyShort(t.won)) : '—') + '</span></div>' +
          '<div class="side-pulse-row"><span class="side-pulse-label">Por aprobar</span><span class="side-pulse-value">' + (t.open ? esc(moneyShort(t.open)) : '—') + '</span></div>' +
          '<div class="side-pulse-row"><span class="side-pulse-label">Caído</span><span class="side-pulse-value is-lost">' + (t.lost ? esc(moneyShort(t.lost)) : '—') + '</span></div>' +
          statusDist(state.projects) +
        '</div>' : '') +
        '<div class="side-section">' +
          '<div class="side-heading">Proyectos</div>' +
          '<ul class="side-list">' +
            (recent.length ? recent.map(function (p) {
              var s = statusById(PROJECT_STATUSES, p.status);
              var hit = !q || normalize(p.name + ' ' + p.client).indexOf(q) !== -1;
              return '<li' + (hit ? '' : ' hidden') + '><button type="button" class="side-link' + (ui.selectedId === p.id ? ' is-active' : '') + '" data-action="open-project" data-id="' + p.id + '">' +
                '<span class="dot tone-' + s.tone + '" aria-hidden="true"></span>' +
                '<span class="side-link-text"><span class="truncate">' + esc(p.name || 'Sin nombre') + '</span><span class="side-client truncate">' + esc(p.client || 'Sin cliente') + '</span></span>' +
              '</button></li>';
            }).join('') : '<li class="muted small side-empty">Aún no hay proyectos.</li>') +
          '</ul>' +
        '</div>' +
        (sync ? sync.footer() : '') +
        '<div class="side-footer">' +
          '<button type="button" class="btn btn-ghost btn-sm side-backups" data-action="backups" aria-haspopup="dialog" aria-label="Copias automáticas" title="' + (sync ? 'Ver copias diarias de todos los proyectos' : 'Ver y restaurar copias guardadas en este navegador') + '">' + icon('history') + 'Copias automáticas</button>' +
          '<button type="button" class="btn btn-ghost btn-icon" data-action="theme" aria-label="Cambiar tema claro u oscuro">' + icon(isDark() ? 'sun' : 'moon') + '</button>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-action="export" title="Descargar una copia de tus datos">' + icon('download') + 'Exportar</button>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-action="import" title="Cargar datos desde un archivo">' + icon('upload') + 'Importar</button>' +
        '</div>' +
      '</aside>';
  }

  function shortDate() {
    return new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short' }).format(new Date()).replace('.', '');
  }

  function statusDist(list) {
    return '<div class="dist" role="img" aria-label="Proyectos por estado: ' + PROJECT_STATUSES.map(function (s) {
      return s.label + ' ' + list.filter(function (p) { return p.status === s.id; }).length;
    }).join(', ') + '">' + PROJECT_STATUSES.map(function (s) {
      var n = list.filter(function (p) { return p.status === s.id; }).length;
      return n ? '<span class="seg tone-' + s.tone + '" style="flex:' + n + '" title="' + esc(s.label) + ': ' + n + '"></span>' : '';
    }).join('') + '</div>';
  }

  function navItem(view, ic, label, count) {
    return '<button type="button" class="nav-item' + (ui.view === view ? ' is-active' : '') + '" data-action="view" data-view="' + view + '"' + (ui.view === view ? ' aria-current="page"' : '') + '>' +
      icon(ic) + '<span>' + label + '</span>' + (count != null ? '<span class="count">' + count + '</span>' : '') + '</button>';
  }

  /* ---------- Tablero ---------- */

  function boardView() {
    var list = visibleProjects();
    var head = '' +
      '<header class="page-head">' +
        '<div><h1>Proyectos</h1><p class="sub">' + boardSub(list) + '</p></div>' +
        '<button type="button" class="btn btn-primary" data-action="new-project">' + icon('plus') + 'Nuevo proyecto</button>' +
      '</header>' +
      '<div class="toolbar">' +
        '<label class="search">' + icon('search') +
          '<input type="search" data-key="search" data-field="query" placeholder="Buscar proyecto, cliente o próximo paso" value="' + esc(ui.query) + '" aria-label="Buscar proyectos">' +
        '</label>' +
        '<div class="chips" role="group" aria-label="Filtrar por estado">' +
          chip('all', 'Todos') + PROJECT_STATUSES.map(function (s) { return chip(s.id, s.label, s.tone); }).join('') +
        '</div>' +
        '<div class="toolbar-right">' +
          periodControl() +
          '<label class="select">' + icon('sort') +
            '<select data-field="sort" aria-label="Ordenar">' + SORTS.map(function (s) {
              return '<option value="' + s.id + '"' + (ui.sort === s.id ? ' selected' : '') + '>' + s.label + '</option>';
            }).join('') + '</select>' +
          '</label>' +
          '<button type="button" class="btn btn-ghost btn-sm' + (ui.grouped ? ' is-on' : '') + '" data-action="toggle-group" aria-pressed="' + ui.grouped + '">' + icon('layers') + 'Agrupar por estado</button>' +
        '</div>' +
      '</div>';

    if (!state.projects.length) {
      return head + '<div class="empty">' +
        '<h2>Tu tablero está vacío</h2>' +
        '<p>Crea un proyecto, asígnale un cliente y un valor, y Planner calculará el margen Fuse por ti.</p>' +
        '<button type="button" class="btn btn-primary" data-action="new-project">' + icon('plus') + 'Crear el primer proyecto</button>' +
      '</div>';
    }
    if (!list.length) {
      return head + '<div class="empty"><h2>Sin resultados</h2><p>Ningún proyecto coincide con la búsqueda o los filtros' + (periodFilterActive() ? ' (mes: ' + esc(periodFilterLabel().toLowerCase()) + ')' : '') + '.</p>' +
        '<button type="button" class="btn" data-action="clear-filters">Limpiar filtros</button></div>';
    }

    var body;
    if (ui.grouped) {
      body = PROJECT_STATUSES.map(function (s) {
        var items = list.filter(function (p) { return p.status === s.id; });
        if (!items.length && (ui.query || ui.statusFilter !== 'all' || periodFilterActive())) return '';
        return group(s, items);
      }).join('');
    } else {
      body = group(null, list);
    }
    return head + '<div class="board-scroll"><div class="board">' + colHeader() + body + '</div></div>';
  }

  function periodControl() {
    var f = ui.period;
    return '<div class="date-filter' + (periodFilterActive() ? ' is-on' : '') + '">' +
      '<label class="select">' + icon('calendar') +
        '<select data-field="periodYear" aria-label="Filtrar por año">' +
          '<option value="all"' + (f.year === 'all' ? ' selected' : '') + '>Todos los años</option>' +
          yearOptions().map(function (y) { return '<option value="' + y + '"' + (f.year === y ? ' selected' : '') + '>' + y + '</option>'; }).join('') +
          '<option value="none"' + (f.year === 'none' ? ' selected' : '') + '>Sin mes asignado</option>' +
        '</select>' +
      '</label>' +
      (f.year !== 'none' ? '<label class="select select-plain">' +
        '<select data-field="periodMonth" aria-label="Filtrar por mes">' +
          '<option value="all"' + (f.month === 'all' ? ' selected' : '') + '>Todos los meses</option>' +
          MONTHS.map(function (m, i) { var v = pad(i + 1); return '<option value="' + v + '"' + (f.month === v ? ' selected' : '') + '>' + cap(m) + '</option>'; }).join('') +
        '</select></label>' : '') +
      (periodFilterActive() ? '<button type="button" class="btn btn-ghost btn-icon btn-xs" data-action="clear-date" aria-label="Quitar filtro de mes">' + icon('x') + '</button>' : '') +
    '</div>';
  }

  /* Botón "Dic 2026" que abre el selector de mes */
  function periodPick(p, key, big) {
    var per = p.period;
    return '<span class="date-pick' + (per ? '' : ' is-empty') + (big ? ' is-field' : '') + '">' +
      '<button type="button" class="date-btn" data-action="period-menu" data-id="' + p.id + '" data-key="' + key + '" aria-haspopup="dialog" aria-label="Mes del proyecto: ' + esc(per ? fmtPeriod(per) : 'sin asignar') + '. Cambiar">' +
        icon('calendar') + '<span class="date-text">' + (per ? esc(fmtPeriod(per, !big)) : 'Sin mes') + '</span></button>' +
    '</span>';
  }

  /* Fecha legible ("5 dic") que abre el calendario nativo; el input real queda oculto debajo */
  function datePick(iso, done, attrs, label, key) {
    var st = dueState(iso, done);
    return '<span class="date-pick ' + st.cls + '">' +
      '<button type="button" class="date-btn" data-action="pick-date" data-key="' + key + '" aria-label="' + esc(label) + ': ' + esc(iso ? fmtDay(iso) : 'sin fecha') + '. Cambiar" title="' + esc(iso ? fmtDay(iso) + ' · ' + st.text : 'Asignar fecha') + '">' +
        icon('calendar') + '<span class="date-text">' + (iso ? esc(fmtDay(iso)) : 'Sin fecha') + '</span></button>' +
      '<input type="date" class="date-native" tabindex="-1" aria-hidden="true" ' + attrs + ' value="' + esc(iso || '') + '">' +
      (iso ? '<button type="button" class="date-clear" data-action="clear-field-date" aria-label="Quitar ' + esc(label.toLowerCase()) + '">' + icon('x') + '</button>' : '') +
    '</span>';
  }


  function boardSub(list) {
    var t = totals(list);
    var parts = [list.length + ' ' + (list.length === 1 ? 'proyecto' : 'proyectos') + (list.length !== state.projects.length ? ' de ' + state.projects.length : '')];
    if (t.won) parts.push('<span class="strong">' + money(t.won) + '</span> aprobado');
    if (t.open) parts.push('<span class="strong">' + money(t.open) + '</span> por aprobar');
    if (t.lost) parts.push('<span class="strong is-lost">' + money(t.lost) + '</span> caído (no suma)');
    if (!t.sown) parts.push('Haz clic en cualquier celda para editarla');
    return parts.join(' · ');
  }

  function chip(id, label, tone) {
    var on = ui.statusFilter === id;
    return '<button type="button" class="chip' + (on ? ' is-on' : '') + '" data-action="filter" data-status="' + id + '" aria-pressed="' + on + '">' +
      (tone ? '<span class="dot tone-' + tone + '" aria-hidden="true"></span>' : '') + label + '</button>';
  }

  function colHeader() {
    return '<div class="row row-head" role="row">' +
      '<span></span><span>Proyecto</span><span>Cliente</span><span>Estado</span><span>Mes</span><span class="num">Valor del proyecto</span>' +
      '<span class="num">% Margen</span><span class="num">Margen Fuse</span><span>Tareas</span><span>Próximo paso</span><span></span></div>';
  }

  function group(s, items) {
    var key = s ? s.id : 'all';
    var collapsed = !!ui.collapsed[key];
    var t = totals(items);
    var title = s ? s.label : 'Todos los proyectos';
    var tone = s ? s.tone : 'neutral';
    var out = '<section class="group tone-' + tone + (collapsed ? ' is-collapsed' : '') + '" data-group="' + key + '">' +
      '<button type="button" class="group-head" data-action="collapse" data-group="' + key + '" aria-expanded="' + !collapsed + '">' +
        icon(collapsed ? 'chevronRight' : 'chevronDown', 'chev') +
        '<span class="group-title">' + esc(title) + '</span>' +
        '<span class="group-count">' + items.length + ' ' + (items.length === 1 ? 'proyecto' : 'proyectos') + '</span>' +
        (collapsed && t.rawBudgetKnown ? '<span class="group-mini' + (key === 'lost' ? ' is-lost' : '') + '">' + money(s ? t.rawBudget : t.budget) + '</span>' : '') +
      '</button>';
    if (!collapsed) {
      out += '<div class="group-body" data-drop-group="' + key + '">' +
        items.map(row).join('') +
        '<div class="row row-add"><span></span><button type="button" class="add-inline" data-action="new-project" data-status="' + (s ? s.id : '') + '">' + icon('plus') + 'Agregar proyecto</button></div>' +
        (items.length ? (function () {
          /* Cada grupo suma lo suyo; la vista sin agrupar no cuenta lo caído */
          var gb = s ? t.rawBudget : t.budget, gbk = s ? t.rawBudgetKnown : t.budgetKnown;
          var gm = s ? t.rawMargin : t.margin, gmk = s ? t.rawMarginKnown : t.marginKnown;
          var lostRow = key === 'lost';
          return '<div class="row row-sum' + (lostRow ? ' is-lost' : '') + '" aria-label="Totales del grupo">' +
          '<span></span><span class="muted small">' + (lostRow ? 'Total caído · no suma' : (s ? 'Total' : 'Total (sin caídos)')) + '</span><span></span><span></span><span></span>' +
          '<span class="num strong">' + (gbk ? money(gb) : '<span class="muted">—</span>') + '</span>' +
          '<span class="num muted small">' + (gbk && gmk && gb ? pct(Math.round(gm / gb * 1000) / 10) : '') + '</span>' +
          '<span class="num strong">' + (gmk ? money(gm) : '<span class="muted">—</span>') + '</span>' +
          '<span class="muted small">' + (t.tasks ? t.tasksDone + '/' + t.tasks + ' listas' : '') + '</span><span></span><span></span>' +
        '</div>'; })() : '') +
      '</div>';
    }
    return out + '</section>';
  }

  function row(p) {
    var m = marginOf(p);
    var manual = ui.sort === 'manual';
    return '<div class="row row-item' + (ui.selectedId === p.id ? ' is-selected' : '') + (p.status === 'lost' ? ' is-lost-row' : '') + '" data-id="' + p.id + '" data-row>' +
      '<span class="cell-grip c-grip">' + (manual ? '<span class="grip" data-grip title="Arrastra para reordenar" aria-hidden="true">' + icon('grip') + '</span>' : '') + '</span>' +
      '<span class="cell-name c-name"><input class="cell-input strong" data-key="name-' + p.id + '" data-field="name" data-id="' + p.id + '" value="' + esc(p.name) + '" placeholder="Nombre del proyecto" aria-label="Nombre del proyecto">' +
        '<button type="button" class="open-btn" data-action="open-project" data-id="' + p.id + '" aria-label="Abrir ' + esc(p.name || 'proyecto') + '">' + icon('open') + '<span>Abrir</span></button></span>' +
      '<span class="c-client" data-label="Cliente"><input class="cell-input" data-key="client-' + p.id + '" data-field="client" data-id="' + p.id + '" value="' + esc(p.client) + '" placeholder="Cliente" aria-label="Cliente" list="client-list"></span>' +
      '<span class="cell-status c-status">' + statusPill('project', p.status, 'data-id="' + p.id + '"') + '</span>' +
      '<span class="c-due" data-label="Mes">' + periodPick(p, 'per-' + p.id) + '</span>' +
      '<span class="num c-budget" data-label="Valor del proyecto"><input class="cell-input num" data-key="budget-' + p.id + '" data-field="budget" data-id="' + p.id + '" value="' + esc(money(p.budget)) + '" placeholder="Por definir" aria-label="Valor del proyecto" inputmode="decimal"></span>' +
      '<span class="num c-pct" data-label="% Margen"><input class="cell-input num" data-key="pct-' + p.id + '" data-field="marginPct" data-id="' + p.id + '" value="' + esc(pct(p.marginPct)) + '" placeholder="—" aria-label="Porcentaje de margen" inputmode="decimal"></span>' +
      '<span class="num cell-margin c-margin" data-label="Margen Fuse">' + (m == null ? '<span class="muted">Por definir</span>' : '<span class="strong">' + money(m) + '</span>') + '</span>' +
      '<span class="c-tasks" data-label="Tareas">' + taskBar(p) + '</span>' +
      '<span class="c-next" data-label="Próximo paso"><input class="cell-input" data-key="next-' + p.id + '" data-field="nextStep" data-id="' + p.id + '" value="' + esc(p.nextStep) + '" placeholder="Definir próximo paso" aria-label="Próximo paso" title="' + esc(p.nextStep) + '"></span>' +
      '<span class="cell-actions c-actions"><button type="button" class="btn-icon btn-ghost btn danger-hover" data-action="delete-project" data-id="' + p.id + '" aria-label="Borrar ' + esc(p.name || 'proyecto') + '">' + icon('trash') + '</button></span>' +
    '</div>';
  }

  /* ---------- Resumen general ---------- */

  function overviewView() {
    var all = state.projects.filter(periodMatch);
    var t = totals(all);
    var decided = t.won + t.lost;
    var rate = decided ? Math.round(t.won / decided * 100) : null;
    var noValue = all.length - t.rawBudgetKnown;

    var head = '<header class="page-head"><div><h1>Resumen general</h1><p class="sub cap">' + esc(longDateFmt.format(new Date())) +
      (periodFilterActive() ? ' · Mostrando: ' + esc(periodFilterLabel().toLowerCase()) : '') + '</p></div>' + periodControl() + '</header>';

    if (state.projects.length && !all.length) {
      return head + '<div class="empty"><h2>Sin proyectos en ese mes</h2><p>Ningún proyecto está asignado a «' + esc(periodFilterLabel()) + '».</p>' +
        '<button type="button" class="btn" data-action="clear-date">Ver todos los meses</button></div>';
    }
    if (!all.length) {
      return head + '<div class="empty"><h2>Nada que resumir todavía</h2><p>Cuando crees proyectos, aquí verás lo sembrado, lo aprobado y lo caído.</p>' +
        '<button type="button" class="btn btn-primary" data-action="new-project">' + icon('plus') + 'Nuevo proyecto</button></div>';
    }

    var cnt = function (n) { return n + (n === 1 ? ' proyecto' : ' proyectos'); };
    var figures = '<div class="figures figures-5">' +
      figure('Sembrado', t.sown ? moneyShort(t.sown) : '$0', cnt(all.length) + (noValue ? ' · ' + noValue + ' sin valor' : ''), '') +
      figure('Aprobado', t.won ? moneyShort(t.won) : '$0', cnt(t.wonCount) + (rate != null ? ' · ' + rate + '% de lo decidido' : ''), 'won') +
      figure('Por aprobar', t.open ? moneyShort(t.open) : '$0', cnt(t.openCount) + ' en juego', 'open') +
      figure('Caído', t.lost ? moneyShort(t.lost) : '$0', cnt(t.lostCount) + ' · no suma en los totales', 'lost') +
      figure('Margen Fuse aprobado', t.wonMargin ? moneyShort(t.wonMargin) : '$0', t.openMargin ? '+ ' + moneyShort(t.openMargin) + ' si se aprueba lo pendiente' : 'Margen de lo aprobado', '') +
    '</div>';

    /* Embudo de plata: de lo sembrado, cuánto se aprobó, cuánto sigue en juego y cuánto se cayó */
    var seg = function (v, cls, label) {
      return v ? '<span class="funnel-seg ' + cls + '" style="flex:' + v + '" title="' + esc(label + ': ' + money(v)) + '"></span>' : '';
    };
    var pctOf = function (v) { return t.sown ? Math.round(v / t.sown * 100) + '%' : '—'; };
    var funnel = t.sown ? '<section class="panel panel-wide funnel">' +
      '<div class="funnel-head"><h2>¿Qué pasó con la plata sembrada?</h2><span class="muted small">' + esc(money(t.sown)) + ' en total</span></div>' +
      '<div class="funnel-bar" role="img" aria-label="Aprobado ' + pctOf(t.won) + ', por aprobar ' + pctOf(t.open) + ', caído ' + pctOf(t.lost) + '">' +
        seg(t.won, 'is-won', 'Aprobado') + seg(t.open, 'is-open', 'Por aprobar') + seg(t.lost, 'is-lost', 'Caído') +
      '</div>' +
      '<div class="funnel-legend">' +
        legend('is-won', 'Aprobado', t.won, pctOf(t.won)) + legend('is-open', 'Por aprobar', t.open, pctOf(t.open)) + legend('is-lost', 'Caído', t.lost, pctOf(t.lost)) +
      '</div></section>' : '';

    /* Por estado */
    var byStatus = PROJECT_STATUSES.map(function (s) {
      var items = all.filter(function (p) { return p.status === s.id; });
      return { s: s, items: items, t: totals(items) };
    });
    var dist = statusDist(all);
    var statusTable = '<table class="data"><thead><tr><th>Estado</th><th class="num">Proyectos</th><th class="num">Valor</th><th class="num">Margen Fuse</th></tr></thead><tbody>' +
      byStatus.map(function (g) {
        var lost = g.s.id === 'lost';
        return '<tr class="' + (g.items.length ? '' : 'is-zero') + (lost && g.items.length ? ' is-lost' : '') + '"><td><span class="dot tone-' + g.s.tone + '"></span>' + esc(g.s.label) + (lost ? ' <span class="muted small">(no suma)</span>' : '') + '</td>' +
          '<td class="num">' + g.items.length + '</td>' +
          '<td class="num">' + (g.t.rawBudgetKnown ? money(g.t.rawBudget) : '<span class="muted">—</span>') + '</td>' +
          '<td class="num">' + (g.t.rawMarginKnown ? money(g.t.rawMargin) : '<span class="muted">—</span>') + '</td></tr>';
      }).join('') + '</tbody></table>';

    /* Por cliente */
    var clients = {};
    all.forEach(function (p) {
      var k = p.client.trim() || 'Sin cliente';
      (clients[k] = clients[k] || []).push(p);
    });
    var mc = function (v) { return v ? money(v) : '<span class="muted">—</span>'; };
    var clientRows = Object.keys(clients).sort(function (a, b) { return a.localeCompare(b, 'es'); }).map(function (k) {
      var ct = totals(clients[k]);
      return '<tr><td class="strong">' + esc(k) + '</td>' +
        '<td class="num">' + mc(ct.won) + '</td><td class="num">' + mc(ct.open) + '</td><td class="num is-lost-cell">' + mc(ct.lost) + '</td><td class="num">' + mc(ct.wonMargin) + '</td></tr>';
    }).join('');
    var clientTable = '<table class="data"><thead><tr><th>Cliente</th><th class="num">Aprobado</th><th class="num">Por aprobar</th><th class="num">Caído</th><th class="num">Margen aprobado</th></tr></thead><tbody>' + clientRows +
      '</tbody><tfoot><tr><td>Total</td><td class="num">' + mc(t.won) + '</td><td class="num">' + mc(t.open) + '</td><td class="num is-lost-cell">' + mc(t.lost) + '</td><td class="num">' + mc(t.wonMargin) + '</td></tr></tfoot></table>';

    /* Por mes */
    var months = {};
    all.forEach(function (p) { var k = p.period || 'none'; (months[k] = months[k] || []).push(p); });
    var monthRows = Object.keys(months).sort().map(function (k) {
      var mt = totals(months[k]);
      return '<tr><td class="strong">' + (k === 'none' ? '<span class="muted">Sin mes</span>' : esc(fmtPeriod(k))) + '</td><td class="num">' + months[k].length + '</td>' +
        '<td class="num">' + mc(mt.won) + '</td><td class="num">' + mc(mt.open) + '</td><td class="num is-lost-cell">' + mc(mt.lost) + '</td></tr>';
    }).join('');
    var monthTable = '<table class="data"><thead><tr><th>Mes</th><th class="num">Proyectos</th><th class="num">Aprobado</th><th class="num">Por aprobar</th><th class="num">Caído</th></tr></thead><tbody>' + monthRows + '</tbody></table>';

    /* Próximos pasos */
    var steps = all.filter(function (p) { return p.status !== 'done' && p.status !== 'lost'; }).sort(function (a, b) {
      if (a.period && b.period) return a.period < b.period ? -1 : a.period > b.period ? 1 : a.order - b.order;
      if (a.period || b.period) return a.period ? -1 : 1;
      return a.order - b.order;
    });
    var stepList = steps.length ? '<ul class="steps">' + steps.map(function (p) {
      var s = statusById(PROJECT_STATUSES, p.status);
      return '<li><button type="button" class="step" data-action="open-project" data-id="' + p.id + '">' +
        '<span class="step-main"><span class="step-title"><span class="strong">' + esc(p.name || 'Sin nombre') + '</span><span class="muted"> · ' + esc(p.client || 'Sin cliente') + '</span></span>' +
        '<span class="step-text">' + (p.nextStep ? esc(p.nextStep) : '<span class="muted">Sin próximo paso definido</span>') + '</span></span>' +
        '<span class="step-due">' + (p.period ? icon('calendar') + '<span class="step-date">' + esc(fmtPeriod(p.period)) + '</span>' : '<span class="muted small">Sin mes</span>') + '</span>' +
        '<span class="tag tone-' + s.tone + '">' + esc(s.label) + '</span>' + icon('arrowRight', 'step-arrow') +
      '</button></li>';
    }).join('') + '</ul>' : '<p class="muted">No hay proyectos abiertos.</p>';

    return head + figures +
      '<div class="ov-grid">' + funnel +
        '<section class="panel"><h2>Por estado</h2>' + dist + statusTable + '</section>' +
        '<section class="panel"><h2>Por mes</h2>' + monthTable + '</section>' +
        '<section class="panel panel-wide"><h2>Por cliente</h2>' + clientTable + '</section>' +
        '<section class="panel panel-wide"><h2>Próximos pasos</h2>' + stepList + '</section>' +
      '</div>';
  }

  function legend(cls, label, v, p) {
    return '<div class="legend-item"><span class="legend-swatch ' + cls + '"></span><span class="legend-label">' + label + '</span>' +
      '<span class="legend-value">' + (v ? esc(money(v)) : '$0') + '</span><span class="legend-pct">' + p + '</span></div>';
  }

  function sumBudgetWithMargin(list) {
    return list.reduce(function (acc, p) { return acc + (marginOf(p) != null ? p.budget : 0); }, 0) || 1;
  }

  function figure(label, value, note, kind) {
    return '<div class="figure' + (kind ? ' is-' + kind : '') + '"><div class="figure-label">' + (kind ? '<span class="legend-swatch is-' + kind + '"></span>' : '') + label + '</div><div class="figure-value">' + esc(value) + '</div><div class="figure-note">' + esc(note) + '</div></div>';
  }

  /* ---------- Panel de proyecto ---------- */

  function projectPanel() {
    var p = getProject(ui.selectedId);
    if (!p) return '';
    var m = marginOf(p);
    var c = taskCounts(p);
    var s = statusById(PROJECT_STATUSES, p.status);
    var tasks = p.tasks.filter(function (t) { return ui.taskFilter === 'all' || t.status === ui.taskFilter; });

    var summary = [];
    summary.push('<strong>' + esc(p.name || 'Este proyecto') + '</strong>' + (p.client ? ' de <strong>' + esc(p.client) + '</strong>' : '') + ' ' + ({ not_started: 'aún <strong>no ha empezado</strong>', proposal: 'está <strong>en propuesta</strong>', approved: 'está <strong>aprobado</strong>', running: 'está <strong>en ejecución</strong>', paused: 'está <strong>en pausa</strong>', done: 'está <strong>listo</strong>', lost: '<strong>se cayó</strong>' }[p.status] || '') + '.');
    if (p.budget != null) {
      summary.push('Valor del proyecto de ' + money(p.budget) + (m != null ? ', con un margen Fuse de ' + money(m) + ' (' + pct(p.marginPct) + ').' : '; el margen está por definir.') +
        (p.status === 'lost' ? ' Como se cayó, no suma en los totales.' : ''));
    } else {
      summary.push('El valor del proyecto está por definir.');
    }
    if (p.period) summary.push('Es un proyecto de ' + esc(fmtPeriod(p.period).toLowerCase()) + '.');
    summary.push(c.total ? c.done + ' de ' + c.total + ' tareas listas' + (c.progress ? ', ' + c.progress + ' en desarrollo' : '') + '.' : 'Aún no tiene tareas.');

    return '<div class="scrim" data-action="close-panel"></div>' +
      '<aside class="drawer" role="dialog" aria-modal="false" aria-labelledby="panel-name">' +
        '<div class="drawer-top">' +
          '<span class="muted small">Actualizado ' + esc(dateFmt.format(new Date(p.updatedAt))) + '</span>' +
          '<div class="drawer-actions">' +
            '<button type="button" class="btn btn-ghost btn-sm danger-hover" data-action="delete-project" data-id="' + p.id + '">' + icon('trash') + 'Borrar</button>' +
            '<button type="button" class="btn btn-ghost btn-icon" data-action="close-panel" aria-label="Cerrar">' + icon('x') + '</button>' +
          '</div>' +
        '</div>' +
        '<div class="drawer-body">' +
          '<input id="panel-name" class="title-input" data-key="p-name" data-field="name" data-id="' + p.id + '" value="' + esc(p.name) + '" placeholder="Nombre del proyecto" aria-label="Nombre del proyecto">' +
          '<div class="meta-row">' +
            '<label class="meta"><span class="meta-label">Cliente</span><input class="field" data-key="p-client" data-field="client" data-id="' + p.id + '" value="' + esc(p.client) + '" placeholder="Ej. Friko" list="client-list"></label>' +
            '<div class="meta"><span class="meta-label">Mes del proyecto</span>' + periodPick(p, 'p-per', true) + '</div>' +
            '<div class="meta"><span class="meta-label">Estado</span>' + statusPill('project', p.status, 'data-id="' + p.id + '"') + '</div>' +
          '</div>' +

          '<p class="summary">' + summary.join(' ') + '</p>' +

          '<div class="money-grid">' +
            '<label class="money-cell"><span class="meta-label">Valor del proyecto</span><input class="field num" data-key="p-budget" data-field="budget" data-id="' + p.id + '" value="' + esc(money(p.budget)) + '" placeholder="Por definir" inputmode="decimal"><span class="hint">Ej. 190000000 o 190 millones</span></label>' +
            '<label class="money-cell"><span class="meta-label">% Margen</span><input class="field num" data-key="p-pct" data-field="marginPct" data-id="' + p.id + '" value="' + esc(pct(p.marginPct)) + '" placeholder="Ej. 15%" inputmode="decimal"><span class="hint">Entre 0 y 100</span></label>' +
            '<div class="money-cell money-result"><span class="meta-label">Margen Fuse</span><span class="result-value">' + (m == null ? 'Por definir' : money(m)) + '</span><span class="hint">' + (m == null ? 'Valor × % de margen' : 'Calculado automáticamente') + '</span></div>' +
          '</div>' +

          '<label class="block"><span class="meta-label">Próximo paso</span><textarea class="field" rows="2" data-key="p-next" data-field="nextStep" data-id="' + p.id + '" placeholder="¿Qué sigue en este proyecto?">' + esc(p.nextStep) + '</textarea></label>' +

          '<section class="tasks">' +
            '<div class="tasks-head"><h2>Tareas <span class="muted">' + c.total + '</span></h2>' + (c.total ? taskBar(p) : '') + '</div>' +
            '<form class="task-add" data-form="add-task" data-id="' + p.id + '">' + icon('plus') +
              '<input name="title" data-key="p-newtask" placeholder="Nueva tarea…" aria-label="Nueva tarea" autocomplete="off">' +
              '<input type="date" name="due" class="task-add-date" aria-label="Fecha de la nueva tarea (opcional)" title="Fecha de la tarea (opcional)">' +
              '<button type="submit" class="btn btn-sm">Agregar</button>' +
            '</form>' +
            (c.total ? '<div class="chips chips-sm" role="group" aria-label="Filtrar tareas">' +
              taskChip('all', 'Todas', c.total) + TASK_STATUSES.map(function (ts) { return taskChip(ts.id, ts.label, c[ts.id], ts.tone); }).join('') +
            '</div>' : '') +

            (c.total ? (tasks.length ? '<ul class="task-list">' + tasks.map(function (t) { return taskRow(p, t); }).join('') + '</ul>'
              : '<p class="muted small task-empty">No hay tareas con este estado.</p>')
              : '<p class="muted small task-empty">Divide el proyecto en tareas y marca cada una como pendiente, en desarrollo o lista.</p>') +
          '</section>' +

          '<label class="block"><span class="meta-label">Notas</span><textarea class="field" rows="3" data-key="p-notes" data-field="notes" data-id="' + p.id + '" placeholder="Contexto, contactos, acuerdos…">' + esc(p.notes) + '</textarea></label>' +
          '<p class="muted small created">Creado el ' + esc(dateFmt.format(new Date(p.createdAt))) + '</p>' +
        '</div>' +
      '</aside>';
  }

  function taskChip(id, label, n, tone) {
    var on = ui.taskFilter === id;
    return '<button type="button" class="chip' + (on ? ' is-on' : '') + '" data-action="task-filter" data-status="' + id + '" aria-pressed="' + on + '">' +
      (tone ? '<span class="dot tone-' + tone + '" aria-hidden="true"></span>' : '') + label + ' <span class="muted">' + (n || 0) + '</span></button>';
  }

  function taskRow(p, t) {
    return '<li class="task' + (t.status === 'done' ? ' is-done' : '') + '">' +
      '<button type="button" class="task-check" data-action="toggle-task" data-id="' + p.id + '" data-task="' + t.id + '" aria-label="' + (t.status === 'done' ? 'Marcar como pendiente' : 'Marcar como lista') + '">' + (t.status === 'done' ? icon('check') : '') + '</button>' +
      '<input class="cell-input task-title" data-key="t-' + t.id + '" data-field="taskTitle" data-id="' + p.id + '" data-task="' + t.id + '" value="' + esc(t.title) + '" aria-label="Título de la tarea">' +
      '<span class="task-date">' + datePick(t.dueDate, t.status === 'done', 'data-field="taskDue" data-id="' + p.id + '" data-task="' + t.id + '"', 'Fecha de la tarea', 'td-' + t.id) + '</span>' +
      statusPill('task', t.status, 'data-id="' + p.id + '" data-task="' + t.id + '"') +
      '<button type="button" class="btn btn-ghost btn-icon danger-hover" data-action="delete-task" data-id="' + p.id + '" data-task="' + t.id + '" aria-label="Borrar tarea">' + icon('trash') + '</button>' +
    '</li>';
  }

  /* ------------------------------------------------------------------ */
  /* Render                                                              */
  /* ------------------------------------------------------------------ */

  var appEl = document.getElementById('app');

  function render() {
    if (sync && !sync.isReady()) return;
    if (ui.selectedId && !getProject(ui.selectedId)) ui.selectedId = null;
    var active = document.activeElement;
    var key = active && active.dataset ? active.dataset.key : null;
    var selStart = null, selEnd = null;
    try { if (key) { selStart = active.selectionStart; selEnd = active.selectionEnd; } } catch (e) {}
    var drawerBody = appEl.querySelector('.drawer-body');
    var drawerScroll = drawerBody ? drawerBody.scrollTop : 0;
    var boardScroll = appEl.querySelector('.main');
    var mainScroll = boardScroll ? boardScroll.scrollTop : 0;

    var clients = Array.from(new Set(state.projects.map(function (p) { return p.client.trim(); }).filter(Boolean))).sort();

    appEl.innerHTML = sidebar() +
      '<main class="main">' + (ui.view === 'overview' ? overviewView() : ui.view === 'users' && sync && sync.isAdmin() ? sync.usersView() : boardView()) + '</main>' +
      projectPanel() +
      '<datalist id="client-list">' + clients.map(function (c) { return '<option value="' + esc(c) + '">'; }).join('') + '</datalist>';

    appEl.classList.toggle('has-panel', !!ui.selectedId);

    var nb = appEl.querySelector('.drawer-body');
    if (nb) nb.scrollTop = drawerScroll;
    var nm = appEl.querySelector('.main');
    if (nm) nm.scrollTop = mainScroll;

    var focusKey = ui.focusNext || key;
    ui.focusNext = null;
    if (focusKey) {
      var el = appEl.querySelector('[data-key="' + focusKey + '"]');
      if (el) {
        el.focus({ preventScroll: true });
        if (key === focusKey && selStart != null) { try { el.setSelectionRange(selStart, selEnd); } catch (e) {} }
        else if (el.select && focusKey.indexOf('name') !== -1) el.select();
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Acciones                                                            */
  /* ------------------------------------------------------------------ */

  function newProject(status) {
    var minOrder = state.projects.reduce(function (a, p) { return Math.min(a, p.order); }, 0);
    var p = makeProject({ status: status || (ui.statusFilter !== 'all' ? ui.statusFilter : 'not_started') });
    p.order = status ? maxOrder() + 1 : minOrder - 1;
    state.projects.push(p);
    ui.query = '';
    if (ui.view !== 'board') ui.view = 'board';
    ui.collapsed[ui.grouped ? p.status : 'all'] = false;
    ui.selectedId = p.id;
    ui.taskFilter = 'all';
    ui.focusNext = 'p-name';
    saveUi();
    commit();
  }

  function maxOrder() { return state.projects.reduce(function (a, p) { return Math.max(a, p.order); }, 0); }

  var lastDeleted = null;
  function deleteProject(id) {
    var idx = state.projects.findIndex(function (p) { return p.id === id; });
    if (idx === -1) return;
    var p = state.projects[idx];
    backupNow('Antes de eliminar un proyecto');
    state.projects.splice(idx, 1);
    lastDeleted = { type: 'project', item: p };
    if (ui.selectedId === id) ui.selectedId = null;
    commit();
    toast('Proyecto «' + (p.name || 'Sin nombre') + '» borrado.', 'Deshacer', function () {
      state.projects.push(lastDeleted.item);
      commit();
    });
  }

  function deleteTask(pid, tid) {
    var p = getProject(pid);
    if (!p) return;
    var idx = p.tasks.findIndex(function (t) { return t.id === tid; });
    if (idx === -1) return;
    var t = p.tasks.splice(idx, 1)[0];
    touch(p);
    commit();
    toast('Tarea borrada.', 'Deshacer', function () {
      var pp = getProject(pid);
      if (!pp) return;
      pp.tasks.splice(Math.min(idx, pp.tasks.length), 0, t);
      touch(pp);
      commit();
    });
  }

  function setField(el) {
    var id = el.dataset.id;
    var field = el.dataset.field;
    var p = getProject(id);
    if (!p) return;
    var v = el.value;
    if (field === 'budget') {
      var parsed = parseMoney(v);
      if (v.trim() && parsed == null) { toast('No entendí ese valor. Escribe un número, por ejemplo 190000000 o 190 millones.'); render(); return; }
      if (parsed === p.budget) { el.value = money(p.budget); return; }
      p.budget = parsed;
    } else if (field === 'marginPct') {
      var pc = parsePct(v);
      if (v.trim() && pc == null) { toast('El margen debe ser un número entre 0 y 100.'); render(); return; }
      if (pc === p.marginPct) { el.value = pct(p.marginPct); return; }
      p.marginPct = pc;
    } else if (field === 'taskDue') {
      var tk = p.tasks.find(function (x) { return x.id === el.dataset.task; });
      var tv = validISO(v) ? v : null;
      if (!tk || tk.dueDate === tv) return;
      tk.dueDate = tv;
    } else if (field === 'taskTitle') {
      var t = p.tasks.find(function (x) { return x.id === el.dataset.task; });
      if (!t) return;
      var title = v.trim();
      if (!title) { el.value = t.title; return; }
      if (title === t.title) return;
      t.title = title;
    } else {
      var nv = field === 'notes' || field === 'nextStep' ? v : v.trim();
      if (nv === p[field]) return;
      p[field] = nv;
    }
    touch(p);
    save();
    /* Render diferido: deja que el foco llegue al siguiente campo antes de redibujar */
    setTimeout(render, 0);
  }

  function setStatus(kind, pid, tid, statusId) {
    var p = getProject(pid);
    if (!p) return;
    if (kind === 'task') {
      var t = p.tasks.find(function (x) { return x.id === tid; });
      if (!t || t.status === statusId) return;
      t.status = statusId;
    } else {
      if (p.status === statusId) return;
      p.status = statusId;
    }
    touch(p);
    commit();
  }

  /* Exportar / importar */

  function exportData() {
    var blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'planner-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
    toast('Copia descargada.');
  }

  document.getElementById('import-file').addEventListener('change', function (e) {
    var file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var s = JSON.parse(reader.result);
        if (!validState(s)) throw new Error('formato');
        var prev = state;
        if (sync) { importShared(migrate(s)); return; }
        backupNow('Antes de importar');
        state = migrate(s);
        ui.selectedId = null;
        commit();
        toast(s.projects.length + ' proyectos importados.', 'Deshacer', function () { state = prev; commit(); });
      } catch (err) {
        toast('Ese archivo no es una exportación válida de Planner.');
      }
    };
    reader.readAsText(file);
  });

  /* En el tablero compartido, importar agrega proyectos: nunca reemplaza los de los demás */
  function importShared(s) {
    function content(p) {
      return JSON.stringify([p.name, p.client, p.status, p.budget, p.marginPct, p.nextStep, p.notes, p.period, p.tasks.map(function (t) { return [t.title, t.status, t.dueDate]; })]);
    }
    var known = {}, added = [], order = maxOrder();
    state.projects.forEach(function (p) { known[p.id] = 1; known[content(p)] = 1; });
    s.projects.forEach(function (p) {
      if (known[p.id] || known[content(p)]) return;
      var q = makeProject(p);
      q.id = p.id; q.tasks = p.tasks; q.order = ++order;
      q.createdAt = p.createdAt || q.createdAt;
      known[content(p)] = 1;
      state.projects.push(q); added.push(q.id);
    });
    commit();
    var skipped = s.projects.length - added.length;
    toast((added.length === 1 ? '1 proyecto agregado' : added.length + ' proyectos agregados') + (skipped ? '; ' + skipped + ' ya ' + (skipped === 1 ? 'estaba.' : 'estaban.') : '.'), added.length ? 'Deshacer' : null, function () {
      state.projects = state.projects.filter(function (p) { return added.indexOf(p.id) === -1; });
      commit();
    });
  }

  /* Tema */

  function isDark() {
    var t = document.documentElement.dataset.theme;
    if (t) return t === 'dark';
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function toggleTheme() {
    var next = isDark() ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
    render();
  }

  /* ------------------------------------------------------------------ */
  /* Popover de estados                                                  */
  /* ------------------------------------------------------------------ */

  var popRoot = document.getElementById('popover-root');
  var popAnchor = null;

  function openStatusMenu(btn) {
    closeMenu();
    var kind = btn.dataset.kind;
    var list = kind === 'task' ? TASK_STATUSES : PROJECT_STATUSES;
    var pid = btn.dataset.id, tid = btn.dataset.task;
    var p = getProject(pid);
    var current = kind === 'task' ? (p.tasks.find(function (t) { return t.id === tid; }) || {}).status : p.status;
    popRoot.innerHTML = '<div class="menu" role="menu">' + list.map(function (s) {
      return '<button type="button" role="menuitemradio" aria-checked="' + (s.id === current) + '" class="menu-item" data-status="' + s.id + '">' +
        '<span class="pill pill-static tone-' + s.tone + '">' + esc(s.label) + '</span>' + (s.id === current ? icon('check', 'menu-check') : '<span class="menu-check-space"></span>') + '</button>';
    }).join('') + '</div>';
    var menu = popRoot.firstChild;
    var r = btn.getBoundingClientRect();
    var mw = Math.max(r.width, 190);
    menu.style.minWidth = mw + 'px';
    var left = Math.min(r.left, window.innerWidth - mw - 12);
    var top = r.bottom + 6;
    var mh = menu.offsetHeight;
    if (top + mh > window.innerHeight - 12) top = Math.max(12, r.top - mh - 6);
    menu.style.left = Math.max(12, left) + 'px';
    menu.style.top = top + 'px';
    popAnchor = btn;
    btn.setAttribute('aria-expanded', 'true');
    var focusEl = menu.querySelector('[aria-checked="true"]') || menu.querySelector('.menu-item');
    focusEl.focus();

    menu.addEventListener('click', function (e) {
      var it = e.target.closest('.menu-item');
      if (!it) return;
      closeMenu();
      setStatus(kind, pid, tid, it.dataset.status);
    });
    menu.addEventListener('keydown', function (e) {
      var items = Array.from(menu.querySelectorAll('.menu-item'));
      var i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); var a = popAnchor; closeMenu(); if (a) a.focus(); }
      else if (e.key === 'Tab') { closeMenu(); }
    });
  }

  function openPeriodMenu(btn) {
    closeMenu();
    var p = getProject(btn.dataset.id);
    if (!p) return;
    var year = p.period ? +p.period.slice(0, 4) : new Date().getFullYear();
    popRoot.innerHTML = '<div class="menu period-menu" role="dialog" aria-label="Elegir mes del proyecto"></div>';
    var menu = popRoot.firstChild;
    var now = thisPeriod();
    function draw(focusSel) {
      menu.innerHTML = '<div class="pm-head">' +
          '<button type="button" class="pm-nav" data-y="-1" aria-label="Año anterior">' + icon('chevronLeft') + '</button>' +
          '<span class="pm-year">' + year + '</span>' +
          '<button type="button" class="pm-nav" data-y="1" aria-label="Año siguiente">' + icon('chevronRight') + '</button>' +
        '</div><div class="pm-grid">' +
        MONTHS.map(function (m, i) {
          var v = year + '-' + pad(i + 1);
          return '<button type="button" class="pm-month' + (p.period === v ? ' is-on' : '') + (now === v ? ' is-now' : '') + '" data-v="' + v + '" aria-pressed="' + (p.period === v) + '">' + cap(m.slice(0, 3)) + '</button>';
        }).join('') + '</div>' +
        (p.period ? '<button type="button" class="pm-clear" data-v="">Quitar mes</button>' : '');
      var f = menu.querySelector(focusSel || '.pm-month.is-on') || menu.querySelector('.pm-month');
      f.focus();
    }
    draw();
    var r = btn.getBoundingClientRect();
    var mw = 248;
    menu.style.width = mw + 'px';
    var top = r.bottom + 6, mh = menu.offsetHeight;
    if (top + mh > window.innerHeight - 12) top = Math.max(12, r.top - mh - 6);
    menu.style.left = Math.max(12, Math.min(r.left, window.innerWidth - mw - 12)) + 'px';
    menu.style.top = top + 'px';
    popAnchor = btn;
    btn.setAttribute('aria-expanded', 'true');

    menu.addEventListener('click', function (e) {
      var nav = e.target.closest('.pm-nav');
      if (nav) { year += +nav.dataset.y; draw('.pm-nav[data-y="' + nav.dataset.y + '"]'); return; }
      var it = e.target.closest('[data-v]');
      if (!it) return;
      var v = it.dataset.v || null;
      closeMenu();
      if (v === p.period) return;
      p.period = v;
      touch(p);
      commit();
    });
    menu.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); var a = popAnchor; closeMenu(); if (a) a.focus(); return; }
      var months = Array.from(menu.querySelectorAll('.pm-month'));
      var i = months.indexOf(document.activeElement);
      if (i === -1) return;
      var d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 4, ArrowUp: -4 }[e.key];
      if (d) { e.preventDefault(); var n = i + d; if (n >= 0 && n < 12) months[n].focus(); }
    });
  }

  function openBackupsMenu(btn) {
    closeMenu();
    if (!sync) { showBackups(btn, readBackups().map(function (b) {
      try { b.state = JSON.parse(b.data); } catch (e) {}
      return b;
    }).filter(function (b) { return validState(b.state); }).map(function (b) {
      b.count = b.state.projects.length;
      b.names = b.state.projects.map(function (p) { return p.name || 'Sin nombre'; }).join(', ');
      return b;
    })); return; }
    btn.disabled = true;
    sync.snapshots().then(function (list) {
      var now = appEl.querySelector('[data-action="backups"]');
      btn.disabled = false;
      if (now) { now.disabled = false; showBackups(now, list); }
    }, function (e) { btn.disabled = false; toast(e.message); });
  }

  function restoreShared(b) {
    if (!window.confirm('Todos verán los proyectos como estaban en esta copia (' + stampFmt.format(new Date(b.at)) + '). Antes se guarda una copia de cómo están ahora. ¿Restaurar?')) return;
    sync.snapshot(b.id).then(function (projects) {
      state = migrate({ version: DATA_VERSION, projects: projects });
      ui.selectedId = null;
      commit();
      toast('Copia restaurada: ' + projects.length + (projects.length === 1 ? ' proyecto.' : ' proyectos.'));
    }, function (e) { toast(e.message); });
  }

  function showBackups(btn, list) {
    var canRestore = !sync || sync.isAdmin();
    popRoot.innerHTML = '<div class="menu backups-menu" role="dialog" aria-label="Copias automáticas">' +
      '<p class="bk-note">' + (!sync ? 'Se guardan solas en este navegador. Para tener una fuera de él, usa Exportar.' :
        'Planner guarda una copia de todos los proyectos cada día que hay cambios.' + (canRestore ? '' : ' Un administrador puede restaurarlas.')) + '</p>' +
      (list.length ? '<ul class="bk-list">' + list.map(function (b, i) {
        var n = b.count;
        return '<li class="bk-row"><div class="bk-text"><span class="bk-when">' + esc(stampFmt.format(new Date(b.at))) + '</span>' +
          '<span class="bk-meta truncate" title="' + esc(b.names || '') + '">' + n + (n === 1 ? ' proyecto' : ' proyectos') + ' · ' + esc(b.reason) + '</span></div>' +
          (canRestore ? '<button type="button" class="btn btn-sm bk-restore" data-i="' + i + '">Restaurar</button>' : '') + '</li>';
      }).join('') + '</ul>' : '<p class="bk-empty">' + (sync ? 'Aún no hay copias. La primera se crea con los próximos cambios.' : 'Aún no hay copias. La primera se crea al volver a abrir Planner.') + '</p>') + '</div>';
    var menu = popRoot.firstChild;
    var r = btn.getBoundingClientRect();
    var mw = Math.min(340, window.innerWidth - 24);
    menu.style.width = mw + 'px';
    var mh = menu.offsetHeight, top = r.top - mh - 6;
    if (top < 12) top = Math.max(12, Math.min(r.bottom + 6, window.innerHeight - mh - 12));
    menu.style.left = Math.max(12, Math.min(r.left, window.innerWidth - mw - 12)) + 'px';
    menu.style.top = top + 'px';
    popAnchor = btn;
    btn.setAttribute('aria-expanded', 'true');
    menu.tabIndex = -1;
    (menu.querySelector('.bk-restore') || menu).focus();

    menu.addEventListener('click', function (e) {
      var it = e.target.closest('.bk-restore');
      if (!it) return;
      var b = list[+it.dataset.i], prev = state;
      closeMenu();
      if (sync) { restoreShared(b); return; }
      backupNow('Antes de restaurar');
      state = migrate(b.state);
      ui.selectedId = null;
      commit();
      toast('Copia restaurada: ' + state.projects.length + (state.projects.length === 1 ? ' proyecto.' : ' proyectos.'), 'Deshacer', function () { state = prev; commit(); });
    });
    menu.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); var a = popAnchor; closeMenu(); if (a) a.focus(); }
    });
  }

  function closeMenu() {
    if (popAnchor) popAnchor.removeAttribute('aria-expanded');
    popAnchor = null;
    popRoot.innerHTML = '';
  }

  document.addEventListener('mousedown', function (e) {
    if (popRoot.firstChild && !popRoot.contains(e.target) && !(popAnchor && popAnchor.contains(e.target))) closeMenu();
  });
  window.addEventListener('resize', closeMenu);
  document.addEventListener('scroll', function (e) { if (popRoot.firstChild && !popRoot.contains(e.target)) closeMenu(); }, true);

  /* ------------------------------------------------------------------ */
  /* Toast                                                               */
  /* ------------------------------------------------------------------ */

  var toastRoot = document.getElementById('toast-root');
  var toastTimer = null;

  function toast(msg, actionLabel, onAction) {
    clearTimeout(toastTimer);
    toastRoot.innerHTML = '<div class="toast" role="status"><span>' + esc(msg) + '</span>' +
      (actionLabel ? '<button type="button" class="toast-action">' + esc(actionLabel) + '</button>' : '') +
      '<button type="button" class="toast-close" aria-label="Cerrar aviso">' + icon('x') + '</button></div>';
    var el = toastRoot.firstChild;
    if (actionLabel) el.querySelector('.toast-action').addEventListener('click', function () { hideToast(); onAction(); });
    el.querySelector('.toast-close').addEventListener('click', hideToast);
    toastTimer = setTimeout(hideToast, actionLabel ? 7000 : 4000);
  }

  function hideToast() { clearTimeout(toastTimer); toastRoot.innerHTML = ''; }

  /* ------------------------------------------------------------------ */
  /* Eventos                                                             */
  /* ------------------------------------------------------------------ */

  appEl.addEventListener('click', function (e) {
    var a = e.target.closest('[data-action]');
    if (!a) {
      /* clic en una fila (fuera de controles) abre el proyecto */
      var r = e.target.closest('[data-row]');
      if (r && !e.target.closest('input,button,select,textarea,a')) openProject(r.dataset.id);
      return;
    }
    var act = a.dataset.action;
    if (sync && sync.onAction(a)) return;
    switch (act) {
      case 'view': ui.view = a.dataset.view; saveUi(); render(); appEl.querySelector('.main').scrollTop = 0; break;
      case 'new-project': newProject(a.dataset.status || null); break;
      case 'open-project': openProject(a.dataset.id); break;
      case 'close-panel': closePanel(); break;
      case 'delete-project': deleteProject(a.dataset.id); break;
      case 'status-menu': if (popAnchor === a) closeMenu(); else openStatusMenu(a); break;
      case 'filter': ui.statusFilter = a.dataset.status; saveUi(); render(); break;
      case 'clear-filters': ui.statusFilter = 'all'; ui.query = ''; ui.period = { year: 'all', month: 'all' }; saveUi(); render(); break;
      case 'pick-date': {
        var nat = a.parentNode.querySelector('.date-native');
        try { if (nat.showPicker) { nat.showPicker(); break; } } catch (err) {}
        nat.classList.add('is-fallback'); nat.focus(); nat.click();
        break;
      }
      case 'clear-field-date': {
        var n2 = a.parentNode.querySelector('.date-native');
        n2.value = ''; setField(n2);
        break;
      }
      case 'clear-date': ui.period = { year: 'all', month: 'all' }; saveUi(); render(); break;
      case 'period-menu': if (popAnchor === a) closeMenu(); else openPeriodMenu(a); break;
      case 'toggle-group': ui.grouped = !ui.grouped; saveUi(); render(); break;
      case 'collapse': ui.collapsed[a.dataset.group] = !ui.collapsed[a.dataset.group]; saveUi(); render(); break;
      case 'task-filter': ui.taskFilter = a.dataset.status; render(); break;
      case 'toggle-task': {
        var p = getProject(a.dataset.id);
        var t = p && p.tasks.find(function (x) { return x.id === a.dataset.task; });
        if (t) setStatus('task', p.id, t.id, t.status === 'done' ? 'pending' : 'done');
        break;
      }
      case 'delete-task': deleteTask(a.dataset.id, a.dataset.task); break;
      case 'backups': if (popAnchor === a) closeMenu(); else openBackupsMenu(a); break;
      case 'export': exportData(); break;
      case 'import': document.getElementById('import-file').click(); break;
      case 'theme': toggleTheme(); break;
    }
  });

  function openProject(id) {
    if (ui.selectedId === id) return;
    ui.selectedId = id;
    ui.taskFilter = 'all';
    render();
    var d = appEl.querySelector('.drawer-body');
    if (d) d.scrollTop = 0;
    var close = appEl.querySelector('.drawer [data-action="close-panel"].btn-icon');
    if (close && !ui.focusNext) close.focus({ preventScroll: true });
  }

  function closePanel() {
    var id = ui.selectedId;
    ui.selectedId = null;
    render();
    var back = appEl.querySelector('.open-btn[data-id="' + id + '"]');
    if (back) back.focus({ preventScroll: true });
  }

  appEl.addEventListener('change', function (e) {
    var el = e.target;
    if (el.dataset.field === 'sort') { ui.sort = el.value; saveUi(); render(); return; }
    if (el.dataset.field === 'periodYear') {
      ui.period = { year: el.value, month: el.value === 'none' ? 'all' : ui.period.month };
      saveUi(); render(); return;
    }
    if (el.dataset.field === 'periodMonth') { ui.period.month = el.value; saveUi(); render(); return; }
    if (el.dataset.id && el.dataset.field) setField(el);
  });

  appEl.addEventListener('input', function (e) {
    var el = e.target;
    if (el.dataset.field === 'query') { ui.query = el.value; render(); }
  });

  appEl.addEventListener('keydown', function (e) {
    var el = e.target;
    if (e.key === 'Enter' && el.matches('input.cell-input, input.field, input.title-input')) {
      e.preventDefault();
      el.blur();
    } else if (e.key === 'Escape' && el.matches('input.cell-input, input.field, input.title-input, textarea')) {
      /* Revertir edición en curso */
      var p = getProject(el.dataset.id);
      if (p && el.dataset.field !== 'query') {
        e.stopPropagation();
        var f = el.dataset.field;
        if (f === 'budget') el.value = money(p.budget);
        else if (f === 'marginPct') el.value = pct(p.marginPct);
        else if (f === 'taskTitle') { var t = p.tasks.find(function (x) { return x.id === el.dataset.task; }); el.value = t ? t.title : ''; }
        else el.value = p[f] || '';
        el.blur();
      }
    }
  });

  appEl.addEventListener('focusin', function (e) {
    var el = e.target;
    /* Al editar dinero, mostrar el número sin formato para escribir cómodo */
    if (el.dataset.field === 'budget') {
      var p = getProject(el.dataset.id);
      if (p && p.budget != null) el.value = String(p.budget);
    } else if (el.dataset.field === 'marginPct') {
      var q = getProject(el.dataset.id);
      if (q && q.marginPct != null) el.value = String(q.marginPct).replace('.', ',');
    }
  });

  appEl.addEventListener('focusout', function (e) {
    var el = e.target;
    if ((el.dataset.field === 'budget' || el.dataset.field === 'marginPct')) {
      var p = getProject(el.dataset.id);
      /* si no hubo cambio, restaurar formato */
      setTimeout(function () {
        if (!document.body.contains(el) || document.activeElement === el || !p) return;
        if (el.dataset.field === 'budget' && parseMoney(el.value) === p.budget) el.value = money(p.budget);
        if (el.dataset.field === 'marginPct' && parsePct(el.value) === p.marginPct) el.value = pct(p.marginPct);
      }, 0);
    }
  });

  appEl.addEventListener('submit', function (e) {
    var form = e.target;
    if (form.dataset.form !== 'add-task') return;
    e.preventDefault();
    var input = form.elements.title;
    var title = input.value.trim();
    if (!title) { input.focus(); return; }
    var p = getProject(form.dataset.id);
    if (!p) return;
    var due = form.elements.due && validISO(form.elements.due.value) ? form.elements.due.value : null;
    p.tasks.push(makeTask(title, 'pending', due));
    touch(p);
    if (ui.taskFilter !== 'all' && ui.taskFilter !== 'pending') ui.taskFilter = 'all';
    ui.focusNext = 'p-newtask';
    commit();
  });

  document.addEventListener('keydown', function (e) {
    if (sync && !sync.isReady()) return;
    var typing = e.target.closest && e.target.closest('input,textarea,select,[contenteditable]');
    if (e.key === 'Escape' && !popRoot.firstChild && ui.selectedId && !typing) { closePanel(); }
    else if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.key === 'n' || e.key === 'N') { e.preventDefault(); newProject(null); }
      else if (e.key === '/') { var s = appEl.querySelector('[data-key="search"]'); if (s) { e.preventDefault(); s.focus(); } }
    }
  });

  /* ------------------------------------------------------------------ */
  /* Arrastrar para reordenar                                            */
  /* ------------------------------------------------------------------ */

  var dragId = null;

  appEl.addEventListener('mousedown', function (e) {
    var g = e.target.closest('[data-grip]');
    if (g) { var r = g.closest('[data-row]'); if (r) r.setAttribute('draggable', 'true'); }
  });
  appEl.addEventListener('mouseup', function () {
    appEl.querySelectorAll('[draggable="true"]').forEach(function (r) { r.removeAttribute('draggable'); });
  });

  appEl.addEventListener('dragstart', function (e) {
    var r = e.target.closest('[data-row]');
    if (!r) return;
    dragId = r.dataset.id;
    r.classList.add('is-dragging');
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', dragId); } catch (err) {}
  });

  appEl.addEventListener('dragover', function (e) {
    if (!dragId) return;
    var r = e.target.closest('[data-row]');
    var gBody = e.target.closest('[data-drop-group]');
    if (!r && !gBody) return;
    e.preventDefault();
    clearDropMarks();
    if (r && r.dataset.id !== dragId) {
      var rect = r.getBoundingClientRect();
      r.classList.add(e.clientY < rect.top + rect.height / 2 ? 'drop-before' : 'drop-after');
    } else if (!r && gBody) {
      gBody.classList.add('drop-into');
    }
  });

  appEl.addEventListener('drop', function (e) {
    if (!dragId) return;
    e.preventDefault();
    var r = e.target.closest('[data-row]');
    var gBody = e.target.closest('[data-drop-group]');
    var moving = getProject(dragId);
    if (!moving) return endDrag();
    var ordered = state.projects.slice().sort(function (a, b) { return a.order - b.order; }).filter(function (p) { return p.id !== dragId; });
    var targetGroup = gBody ? gBody.dataset.dropGroup : null;
    if (r && r.dataset.id !== dragId) {
      var target = getProject(r.dataset.id);
      var rect = r.getBoundingClientRect();
      var after = e.clientY >= rect.top + rect.height / 2;
      var idx = ordered.indexOf(target) + (after ? 1 : 0);
      ordered.splice(idx, 0, moving);
    } else {
      ordered.push(moving);
    }
    ordered.forEach(function (p, i) { p.order = i; });
    if (ui.grouped && targetGroup && targetGroup !== 'all' && moving.status !== targetGroup) {
      moving.status = targetGroup;
      var s = statusById(PROJECT_STATUSES, targetGroup);
      toast('«' + (moving.name || 'Sin nombre') + '» pasó a ' + s.label + '.');
    }
    touch(moving);
    endDrag();
    commit();
  });

  appEl.addEventListener('dragend', endDrag);

  function clearDropMarks() {
    appEl.querySelectorAll('.drop-before,.drop-after,.drop-into').forEach(function (n) { n.classList.remove('drop-before', 'drop-after', 'drop-into'); });
  }
  function endDrag() {
    dragId = null;
    clearDropMarks();
    appEl.querySelectorAll('.is-dragging').forEach(function (n) { n.classList.remove('is-dragging'); });
    appEl.querySelectorAll('[draggable="true"]').forEach(function (n) { n.removeAttribute('draggable'); });
  }

  /* Sincronizar entre pestañas */
  window.addEventListener('storage', function (e) {
    if (!sync && e.key === STORE_KEY && e.newValue) {
      try { var s = JSON.parse(e.newValue); if (validState(s)) { state = migrate(s); if (ui.selectedId && !getProject(ui.selectedId)) ui.selectedId = null; render(); } } catch (err) {}
    }
  });

  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    if (mq.addEventListener) mq.addEventListener('change', function () { if (!document.documentElement.dataset.theme) render(); });
  }

  if (sync) {
    sync.start({
      root: appEl, esc: esc, toast: toast, render: render,
      projects: function () { return state.projects; },
      isBusy: function () { return !!popRoot.firstChild || !!dragId; },
      reset: function () { closeMenu(); hideToast(); ui.selectedId = null; if (ui.view === 'users') ui.view = 'board'; }
    });
    return;
  }
  save();
  render();
})();
