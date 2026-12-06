-- household-recipes schema. Every data row carries household_id; the API only ever reads/writes the caller's household.
CREATE TABLE IF NOT EXISTS recipes (
  household_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  servings INTEGER,
  servings_note TEXT NOT NULL DEFAULT '',  -- free text like "4 (with leftovers)"
  time_min INTEGER,
  ingredients TEXT NOT NULL DEFAULT '[]',  -- JSON [{item, qty, unit, note}]
  steps TEXT NOT NULL DEFAULT '[]',        -- JSON [string]
  tags TEXT NOT NULL DEFAULT '[]',         -- JSON [string]
  source_url TEXT NOT NULL DEFAULT '',
  serving_tip TEXT NOT NULL DEFAULT '',
  local_notes TEXT NOT NULL DEFAULT '',    -- shopping tips (where to find things locally)
  has_photo INTEGER NOT NULL DEFAULT 0,
  origin TEXT NOT NULL DEFAULT 'app',       -- 'import' (bulk JSON), 'url' (URL import), 'app' (typed in)
  source_id TEXT,                           -- the import file's id for imported recipes (re-import matches on it)
  edited_by_user INTEGER NOT NULL DEFAULT 0, -- 1 once anyone edits it after import: re-import then skips it
  edited_at TEXT,
  deleted_at TEXT,                          -- soft delete: in "Recently deleted" for 30 days, then purged to a tombstone
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (household_id, id)
);
-- Optional photo: resized in the browser (max 800px, WebP/JPEG, <150 KB) and stored here as base64, one row per recipe.
CREATE TABLE IF NOT EXISTS recipe_photos (
  household_id TEXT NOT NULL,
  recipe_id TEXT NOT NULL,
  mime TEXT NOT NULL,
  data TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (household_id, recipe_id)
);
CREATE TABLE IF NOT EXISTS grocery_items (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  name TEXT NOT NULL,
  qty REAL,
  unit TEXT NOT NULL DEFAULT '',
  store TEXT NOT NULL DEFAULT 'Other',
  aisle TEXT NOT NULL DEFAULT '',
  run TEXT NOT NULL DEFAULT 'weekly',      -- 'big' (big run) | 'weekly' (weekly top-up)
  target_price REAL,
  note TEXT NOT NULL DEFAULT '',
  checked INTEGER NOT NULL DEFAULT 0,
  sources TEXT NOT NULL DEFAULT '[]',      -- JSON [{recipe_id, recipe_name, qty, unit}] when added from recipes (merge key)
  added_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS grocery_items_hh ON grocery_items (household_id, checked);
CREATE TABLE IF NOT EXISTS deal_findings (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  store TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  price REAL NOT NULL,
  regular_price REAL,
  sale_start TEXT,
  sale_end TEXT,
  url TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  found_by TEXT NOT NULL,
  found_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS deal_findings_item ON deal_findings (household_id, item_id);
CREATE TABLE IF NOT EXISTS log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  summary TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  fails INTEGER NOT NULL,
  window_start INTEGER NOT NULL,
  locked_until INTEGER NOT NULL DEFAULT 0
);
-- One row per household; bumped on every write so phones can poll a single cheap row for changes.
CREATE TABLE IF NOT EXISTS sync (
  household_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 0
);
-- Recipes deleted forever (or purged after 30 days in the bin). Import never re-creates these unless force_restore.
CREATE TABLE IF NOT EXISTS recipe_tombstones (
  household_id TEXT NOT NULL,
  id TEXT NOT NULL,
  source_id TEXT,
  name TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  PRIMARY KEY (household_id, id)
);
-- Autocomplete memory for the grocery add field: last store/aisle/unit used per item name.
CREATE TABLE IF NOT EXISTS item_history (
  household_id TEXT NOT NULL,
  name_key TEXT NOT NULL,
  name TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT '',
  store TEXT NOT NULL DEFAULT '',
  aisle TEXT NOT NULL DEFAULT '',
  uses INTEGER NOT NULL DEFAULT 1,
  last_used TEXT NOT NULL,
  PRIMARY KEY (household_id, name_key)
);
