-- Backyard-Push: Tabellen in Cloudflare D1
CREATE TABLE IF NOT EXISTS subs (
  endpoint TEXT PRIMARY KEY,
  team TEXT NOT NULL,
  role TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS subs_team ON subs(team, role);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT NOT NULL,
  team TEXT NOT NULL,
  role TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tag TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY (id, team)
);
CREATE INDEX IF NOT EXISTS jobs_at ON jobs(at);

CREATE TABLE IF NOT EXISTS races (
  team TEXT NOT NULL,
  rid TEXT NOT NULL,
  start INTEGER NOT NULL,
  end INTEGER,
  sent TEXT,
  PRIMARY KEY (team, rid)
);

CREATE TABLE IF NOT EXISTS last (
  team TEXT NOT NULL,
  role TEXT NOT NULL,
  title TEXT,
  body TEXT,
  tag TEXT,
  t INTEGER,
  PRIMARY KEY (team, role)
);
