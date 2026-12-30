CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  active INTEGER NOT NULL DEFAULT 1,
  pass_hash TEXT,
  created_at INTEGER NOT NULL
);

-- Solo se guarda el hash de cada token
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE invites (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);

CREATE TABLE attempts (key TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX attempts_key ON attempts(key, at);

-- Borrar un proyecto solo lo marca: sus datos se conservan
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  deleted INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  updated_by INTEGER
);

CREATE TABLE history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  data TEXT NOT NULL,
  deleted INTEGER NOT NULL,
  at INTEGER NOT NULL,
  user_id INTEGER
);
CREATE INDEX history_project ON history(project_id, rev);

CREATE TABLE snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT UNIQUE,
  at INTEGER NOT NULL,
  reason TEXT NOT NULL,
  data TEXT NOT NULL
);

CREATE TABLE meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
INSERT INTO meta (key, value) VALUES ('version', 1);

-- Cada cambio queda en el historial y sube la versión global, de forma atómica
CREATE TRIGGER projects_insert AFTER INSERT ON projects BEGIN
  INSERT INTO history (project_id, rev, data, deleted, at, user_id) VALUES (new.id, new.rev, new.data, new.deleted, new.updated_at, new.updated_by);
  UPDATE meta SET value = value + 1 WHERE key = 'version';
END;
CREATE TRIGGER projects_update AFTER UPDATE ON projects BEGIN
  INSERT INTO history (project_id, rev, data, deleted, at, user_id) VALUES (new.id, new.rev, new.data, new.deleted, new.updated_at, new.updated_by);
  UPDATE meta SET value = value + 1 WHERE key = 'version';
END;
