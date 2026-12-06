-- Recipe history: earlier versions of a recipe, restorable from the recipe page.
CREATE TABLE IF NOT EXISTS recipe_revisions (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  recipe_id TEXT NOT NULL,
  data TEXT NOT NULL,                       -- JSON snapshot of the recipe's content fields
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS recipe_revisions_recipe ON recipe_revisions (household_id, recipe_id);
