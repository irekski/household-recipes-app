# `recipes` CLI

A zero-dependency Node CLI for scripts and bots that use the recipe app's bot-token API.

- Token: a file with a `BOT_TOKEN=...` line (default `~/.config/household-recipes/token`, override with `RECIPES_SECRET_FILE`). Keep it `chmod 600` and never commit it.
- Base URL: `recipes.config.json` next to the script (see `recipes.config.example.json`), or `RECIPES_URL`.
- Name yourself with `--bot "<name>"` or `RECIPES_BOT`. It is recorded in the activity log.

```sh
recipes recipes list [--tag fish] [--q vinegar] [--json]
recipes recipes get <id> [--servings 6] [--json]
recipes recipes import fixtures/demo-recipes.json --dry-run
recipes recipes import fixtures/demo-recipes.json

recipes grocery list [--store "Harvest Co"] [--run big|weekly] [--json]
recipes grocery add "pork belly" --qty 1.5 --unit kg --store "Harvest Co" --aisle Meat --run big --target 6.49
recipes grocery from-recipe braised-pork --pick 0,1,2 --store "Harvest Co"   # names only
recipes grocery deal <itemId> --store "Harvest Co" --price 5.99 --regular 7.99 --end 2026-11-19
recipes grocery check <itemId>
```

`recipes help` lists every command. Import files are a JSON array or `{"recipes": [...]}` where each recipe is
`{id, name, region, description, servings, time_min, ingredients: [{item, qty, unit}], steps, tags, source_url, serving_tip, local_notes}`.
Re-imports never overwrite recipes that were edited or deleted in the app unless you pass `--overwrite-edits` / `--force-restore`.

The stores in the examples are fictional.
