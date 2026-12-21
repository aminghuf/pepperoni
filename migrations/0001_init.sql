-- Settings: one JSON value per key.
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Interest profile: topics (positive), excludes (negative), seeds (example papers).
CREATE TABLE IF NOT EXISTS interests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('topic','exclude','seed')),
  label TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  weight REAL NOT NULL DEFAULT 1.0,
  embedding TEXT,            -- JSON float array; NULL = needs (re)embedding
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per daily run; the pipeline is a resumable state machine.
CREATE TABLE IF NOT EXISTS runs (
  run_date TEXT PRIMARY KEY,  -- YYYY-MM-DD in the configured timezone
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | running | done | skipped | failed
  stage TEXT NOT NULL DEFAULT 'fetch',     -- fetch | embed | rerank | summarize | weekly | deliver | done
  attempts INTEGER NOT NULL DEFAULT 0,
  stats TEXT NOT NULL DEFAULT '{}',
  log TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  tokens_cached INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  lease_until TEXT,          -- ISO time; one tick at a time
  started_at TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Today's raw candidates (transient, pruned after a few days).
CREATE TABLE IF NOT EXISTS candidates (
  run_date TEXT NOT NULL,
  id TEXT NOT NULL,           -- arXiv id without version, e.g. 2412.01234
  title TEXT NOT NULL,
  abstract TEXT NOT NULL,
  authors TEXT NOT NULL DEFAULT '[]',
  categories TEXT NOT NULL DEFAULT '[]',
  announce_type TEXT,
  hf_upvotes INTEGER NOT NULL DEFAULT 0,
  code_url TEXT,
  thumb_url TEXT,
  embedding TEXT,
  sim REAL,
  topic TEXT,
  PRIMARY KEY (run_date, id)
);
CREATE INDEX IF NOT EXISTS idx_candidates_sim ON candidates (run_date, sim DESC);

-- Featured papers: the public feed.
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,        -- arXiv id
  run_date TEXT NOT NULL,
  rank INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | ready | failed
  attempts INTEGER NOT NULL DEFAULT 0,
  deep INTEGER NOT NULL DEFAULT 0,         -- 1 = summarise from full text
  title TEXT NOT NULL,
  abstract TEXT NOT NULL,
  authors TEXT NOT NULL DEFAULT '[]',
  categories TEXT NOT NULL DEFAULT '[]',
  hf_upvotes INTEGER NOT NULL DEFAULT 0,
  code_url TEXT,
  thumb_url TEXT,
  score_sim REAL NOT NULL DEFAULT 0,
  score_llm REAL NOT NULL DEFAULT 0,
  score REAL NOT NULL DEFAULT 0,
  topic TEXT,                 -- best-matching interest label
  reason TEXT,                -- re-ranker's short reason (English)
  summary TEXT,               -- JSON: {en:{...}, fa:{...}, tags:[], glossary:[]}
  embedding TEXT,
  model TEXT,
  prompt_version TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_items_date ON items (run_date DESC, rank);

-- Owner feedback on featured papers (drives profile learning).
CREATE TABLE IF NOT EXISTS feedback (
  item_id TEXT PRIMARY KEY,
  signal INTEGER NOT NULL,    -- 1 like, -1 dislike, 2 saved
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Weekly trend write-ups.
CREATE TABLE IF NOT EXISTS weekly (
  week_end TEXT PRIMARY KEY,  -- YYYY-MM-DD (run date it was written on)
  content TEXT NOT NULL,      -- JSON {en:{title,body,themes[]}, fa:{...}}
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
