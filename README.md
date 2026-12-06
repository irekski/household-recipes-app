# Household Recipes ("Our Kitchen")

A private recipe book and shared grocery list for a household, as a phone-friendly web app. One Cloudflare Worker with
one D1 database. One household password gives a 30-day HttpOnly session cookie, and there is a bot-token API plus a
`recipes` CLI for scripts. Everything is noindex.

| Recipes | Recipe | Grocery |
|---|---|---|
| ![Recipes tab](docs/screenshot-recipes.png) | ![Recipe page](docs/screenshot-recipe.png) | ![Grocery list](docs/screenshot-grocery.png) |

All recipes, stores and prices here are **invented sample data** (`fixtures/demo-recipes.json`).

## Features

- **Recipes**: search by name, ingredient or tag; tag chips; cards with a photo or coloured monogram; recently deleted bin (30 days); per-recipe history with restore.
- **Recipe page**: servings scaler (not saved), ingredient amounts in their own column, numbered steps, serving tip, shopping tips, source link.
- **Cook mode**: full-screen large type, current step highlighted, scaled amounts inside steps, ingredient check-off, Screen Wake Lock so the phone stays on.
- **URL import**: the Worker fetches a page and reads its schema.org `Recipe` JSON-LD; you review a draft before anything is saved. Private network addresses are refused.
- **JSON import** with safe re-import rules: edited and deleted recipes are skipped unless you force them.
- **Grocery list**: grouped by store then aisle; quick add ("2 kg pork belly" works) with autocomplete that remembers each item's last store and aisle; filters for big run and weekly top-up; target prices and deal findings per item.
- **Add from recipe**: pick ingredients and add only their names to the list; items already on the list are skipped.
- **Live sync**: phones poll one D1 row every 5 seconds and reload only when the version changed. No WebSockets.
- **Home-screen app**: web manifest, generic icons, works offline-ish as a PWA shell.
- **Safety**: login lockout, strict CSP, household scoping on every row.

## Stack

Cloudflare Workers, D1 (SQLite), vanilla JavaScript UI bundled with esbuild. Node 24 for tooling. Fits the free tiers.

## Layout

| Path | What |
|---|---|
| `src/worker.js` | Worker: auth, household scoping, API routes, serves the UI |
| `src/lib.js` | Pure logic: validation, import parsing, list adds, deals, scaling, aisles (unit tested) |
| `src/urlimport.js` | URL import: safe fetch and JSON-LD parsing |
| `src/ui/` | Browser app; `build.mjs` bundles it into `src/generated/ui.js` (git-ignored) |
| `migrations/` | D1 schema |
| `cli/` | `recipes` CLI and usage doc |
| `fixtures/` | Demo recipes and URL-import test pages |
| `scripts/` | `make-icons.mjs` (generic app icons), `screenshot.mjs` (docs screenshots) |
| `tests/` | Unit tests, API test, `fresh-dev.sh` |
| `docs/ci-example.yml` | Example GitHub Actions workflow (copy to `.github/workflows/ci.yml`) |

## Run locally

```sh
npm ci
npm run build
# .dev.vars is git-ignored. Local test values only:
printf 'RECIPES_PASSWORD=local-test\nBOT_TOKEN=local-test-token\nEXTRA_BOT_TOKENS=other:local-other-token\nALLOW_LOCAL_FETCH=1\n' > .dev.vars
bash tests/fresh-dev.sh        # fresh local D1 + migrations + wrangler dev on http://127.0.0.1:8788
```

The app starts empty. Load the demo recipes with the CLI or the screenshot script:

```sh
node scripts/screenshot.mjs    # imports the demo recipes + a sample grocery list, then takes docs/*.png
```

## Tests

```sh
node tests/validate.mjs        # import validation, URL-import parsing
node tests/grocery-logic.mjs   # names-only add, deals, scaling, aisles
node tests/api-test.mjs        # against a fresh local dev server (bash tests/fresh-dev.sh first)
```

## Deploy to your own Cloudflare account

1. `npx wrangler login`
2. `npx wrangler d1 create recipes`, then paste the printed `database_id` into `wrangler.toml` (it ships with a placeholder).
3. `npx wrangler d1 migrations apply recipes --remote`
4. `npx wrangler secret put RECIPES_PASSWORD` and `npx wrangler secret put BOT_TOKEN`
5. `npx wrangler deploy`

Never set `ALLOW_LOCAL_FETCH` or `EXTRA_BOT_TOKENS` on a deployed Worker. They exist only for tests.

## Auth and household scoping

- People: one household password (`RECIPES_PASSWORD`) gives a 30-day session. 5 wrong tries per IP in 15 minutes locks that IP for 15 minutes. App writes need `X-Requested-With: recipes-app` and a same-origin `Origin`.
- Bots: `Authorization: Bearer <BOT_TOKEN>` plus `X-Bot-Name`.
- Every table row has `household_id`, taken from the session or the token, never from the request.
- Headers: CSP `default-src 'none'`, no-store, DENY framing, noindex, HSTS.

## Licence

MIT. See [LICENSE](LICENSE).
