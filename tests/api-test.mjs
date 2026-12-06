// End-to-end checks against `wrangler dev --local` on a FRESH local D1 (see README). Reads secrets from .dev.vars;
// never prints them. Covers auth, bot scoping between households, import rules, recipes, grocery, deals, URL import.
import { readFileSync } from "node:fs";
import { startFixtureServer, FIXTURE_BASE } from "./fixture-server.mjs";
const BASE = process.env.BASE || "http://127.0.0.1:8788";
const dv = Object.fromEntries(readFileSync(new URL("../.dev.vars", import.meta.url), "utf8").trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const PW = dv.RECIPES_PASSWORD, TOKEN = dv.BOT_TOKEN, OTHER = (dv.EXTRA_BOT_TOKENS || "").split(":")[1];
const CEB = JSON.parse(readFileSync(process.env.DEMO_RECIPES_JSON || new URL("../fixtures/demo-recipes.json", import.meta.url), "utf8"));
let pass = 0, fail = 0;
const ok = (n, c, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (x ? "  (" + x + ")" : "")); };
const req = (p, o = {}) => fetch(BASE + p, { redirect: "manual", ...o });
const bot = (tok = TOKEN, name = "Helper") => async (method, p, body) => {
  const r = await req(p, { method, headers: { Authorization: "Bearer " + tok, "X-Bot-Name": name, "Content-Type": "application/json", "CF-Connecting-IP": "10.9.9.9" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, j: await r.json().catch(() => ({})) };
};
const B = bot(), O = bot(OTHER, "Other");
const fx = await startFixtureServer();

// 1. Nothing readable without auth
for (const p of ["/api/recipes", "/api/grocery", "/api/me", "/app.js"]) { const r = await req(p); ok(`GET ${p} without auth -> 401`, r.status === 401); }
let r = await req("/"); let html = await r.text();
ok("GET / without auth = login page only", r.status === 200 && html.includes("login-form") && !html.includes("/app.js"));
ok("noindex header + meta, robots disallow", r.headers.get("x-robots-tag")?.includes("noindex") && html.includes('content="noindex') && (await (await req("/robots.txt")).text()).includes("Disallow: /"));

// App icon + web manifest (public, so the login page and "Add to Home Screen" work before sign-in)
{
  const mr = await req("/manifest.webmanifest");
  const man = await mr.json();
  ok("manifest served (Recipes, standalone, palette colours)", mr.status === 200 && /manifest\+json/.test(mr.headers.get("content-type")) && man.name === "Recipes" && man.short_name === "Recipes" && man.display === "standalone" && man.theme_color === "#1f5e43" && man.background_color === "#fbf7f0");
  ok("manifest has 192, 512 and a maskable 512", ["192x192", "512x512"].every((z) => man.icons.some((i) => i.sizes === z && i.purpose === "any")) && man.icons.some((i) => i.purpose === "maskable" && i.sizes === "512x512"));
  const pngSize = (b) => [b.readUInt32BE(16), b.readUInt32BE(20)];
  const want = { "/icons/icon-192.png": 192, "/icons/icon-512.png": 512, "/icons/icon-maskable-512.png": 512, "/apple-touch-icon.png": 180, "/icons/favicon-32.png": 32, "/icons/favicon-16.png": 16, "/favicon.ico": 32 };
  let good = true;
  for (const [path, n] of Object.entries(want)) {
    const ir = await req(path); const b = Buffer.from(await ir.arrayBuffer());
    const [w, h] = b.length > 24 ? pngSize(b) : [0, 0];
    if (ir.status !== 200 || ir.headers.get("content-type") !== "image/png" || b.toString("ascii", 1, 4) !== "PNG" || w !== n || h !== n) { good = false; console.log("  icon problem:", path, ir.status, w, h); }
  }
  ok("icons served as real PNGs at the right sizes, no sign-in needed", good);
  ok("unknown icon -> 404", (await req("/icons/nope.png")).status === 404);
  const csp = (await req("/")).headers.get("content-security-policy");
  ok("CSP allows the manifest, still default-src 'none'", /manifest-src 'self'/.test(csp) && /default-src 'none'/.test(csp) && /img-src 'self'/.test(csp));
  const lh = await (await req("/")).text();
  ok("login page links manifest, icons and apple-touch-icon", lh.includes('rel="manifest"') && lh.includes('rel="apple-touch-icon"') && lh.includes("/icons/favicon-32.png") && lh.includes('class="app-icon lg"'));
}
ok("CSP + no-store on pages", (r.headers.get("content-security-policy") || "").includes("default-src 'none'") && r.headers.get("cache-control") === "no-store");

// 2. Login (same rules as the budget app)
const ip = { "CF-Connecting-IP": "10.0.0.1", "Content-Type": "application/json" };
r = await req("/api/login", { method: "POST", headers: ip, body: JSON.stringify({ password: "nope" }) });
ok("wrong password -> 401", r.status === 401);
r = await req("/api/login", { method: "POST", headers: ip, body: JSON.stringify({ password: PW }) });
const sc = r.headers.get("set-cookie") || "";
ok("right password -> session cookie (HttpOnly, SameSite=Strict, 30 days)", r.status === 200 && /recipes_session=/.test(sc) && /HttpOnly/i.test(sc) && /SameSite=Strict/i.test(sc) && /Max-Age=2592000/.test(sc));
const cookie = sc.split(";")[0];
const S = async (method, p, body, extra = {}) => {
  const r = await req(p, { method, headers: { Cookie: cookie, "Content-Type": "application/json", "X-Requested-With": "recipes-app", "X-Who": "Alex", ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, j: await r.json().catch(() => ({})) };
};
r = await req("/", { headers: { Cookie: cookie } }); html = await r.text();
ok("signed in: app shell served", html.includes("/app.js") && html.includes("tabbar"));
r = await req("/api/recipes", { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: "{}" });
ok("session write without X-Requested-With -> 403", r.status === 403);
r = await req("/api/recipes", { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json", "X-Requested-With": "recipes-app", Origin: "https://evil.example" }, body: "{}" });
ok("session write from another origin -> 403", r.status === 403);
const lk = { "CF-Connecting-IP": "10.0.0.77", "Content-Type": "application/json" };
for (let i = 0; i < 5; i++) await req("/api/login", { method: "POST", headers: lk, body: JSON.stringify({ password: "x" + i }) });
r = await req("/api/login", { method: "POST", headers: lk, body: JSON.stringify({ password: PW }) });
ok("5 wrong passwords lock that IP (even the right one gets 429)", r.status === 429);

// 3. Bot auth
r = await req("/api/recipes", { headers: { Authorization: "Bearer wrong", "X-Bot-Name": "x", "CF-Connecting-IP": "10.0.0.5" } });
ok("bad bot token -> 401", r.status === 401);
r = await req("/api/recipes", { headers: { Authorization: "Bearer " + TOKEN } });
ok("bot without X-Bot-Name -> 400", r.status === 400);
let x = await B("GET", "/api/me");
ok("bot sees household home, actor Helper (bot)", x.j.household === "home" && x.j.actor === "Helper (bot)");

// 4. Import Helper's file
x = await B("POST", "/api/recipes/import?dry_run=1", CEB);
ok("dry run: 14 would be created, nothing saved", x.j.counts?.created === 14 && (await B("GET", "/api/recipes")).j.total === 0);
x = await B("POST", "/api/recipes/import", CEB);
ok("import demo-recipes.json: 14 created, 0 errors", x.status === 200 && x.j.counts.created === 14, JSON.stringify(x.j.counts));
x = await B("GET", "/api/recipes");
ok("14 recipes listed with tag counts", x.j.total === 14 && x.j.tags.some((t) => t.tag === "quick"));
x = await B("GET", "/api/recipes/squash-coconut-stew");
ok("local_notes + servings_note returned", x.j.recipe.local_notes.includes("Harvest Co") && x.j.recipe.servings_note.startsWith("4 (with"));
x = await B("GET", "/api/recipes/squash-coconut-stew?servings=6");
ok("scaled to 6 servings: 500 g squash (base 4) -> 750 g", x.j.recipe.ingredients[0].qty === 750 && x.j.recipe.scaled_to === 6);
x = await B("GET", "/api/recipes?tag=fish&q=vinegar");
ok("search + tag filter", x.j.recipes.length >= 1 && x.j.recipes.every((r) => r.tags.includes("fish")));
x = await B("POST", "/api/recipes/import", CEB);
ok("re-import untouched: 14 updated, 0 created", x.j.counts.updated === 14 && x.j.counts.created === 0);

// 5. Import rules: edits, soft delete, tombstones
x = await S("PATCH", "/api/recipes/braised-pork", { description: "the owner's version: less sugar." });
ok("Alex edits braised pork -> edited_by_user", x.status === 200 && x.j.recipe.edited_by_user === true);
x = await S("DELETE", "/api/recipes/citrus-fish-salad");
ok("delete citrus-fish-salad -> soft delete", x.status === 200 && (await S("GET", "/api/recipes/citrus-fish-salad")).status === 404);
x = await S("GET", "/api/recipes/deleted");
ok("citrus-fish-salad is in Recently deleted with a purge date", x.j.recipes.length === 1 && x.j.recipes[0].id === "citrus-fish-salad" && x.j.recipes[0].purge_after);
x = await B("POST", "/api/recipes/import", CEB);
ok("re-import skips deleted + edited", x.j.skipped_deleted.join() === "citrus-fish-salad" && x.j.skipped_edited.join() === "braised-pork" && x.j.counts.updated === 12, JSON.stringify(x.j.counts));
ok("the owner's edit survived", (await B("GET", "/api/recipes/braised-pork")).j.recipe.description.startsWith("the owner's version"));
ok("citrus-fish-salad still deleted", (await B("GET", "/api/recipes/citrus-fish-salad")).status === 404);
x = await S("POST", "/api/recipes/citrus-fish-salad/restore");
ok("restore (undo) brings citrus-fish-salad back", x.status === 200 && (await S("GET", "/api/recipes/citrus-fish-salad")).status === 200);
await S("DELETE", "/api/recipes/citrus-fish-salad");
x = await S("DELETE", "/api/recipes/citrus-fish-salad/forever");
ok("delete forever", x.status === 200 && (await S("GET", "/api/recipes/deleted")).j.recipes.length === 0);
x = await B("POST", "/api/recipes/import", CEB);
ok("tombstone: re-import still skips citrus-fish-salad", x.j.skipped_deleted.join() === "citrus-fish-salad");
x = await B("POST", "/api/recipes/import?force_restore=1", CEB);
ok("force_restore brings it back (and still skips edited)", x.j.restored.join() === "citrus-fish-salad" && x.j.skipped_edited.join() === "braised-pork");
x = await B("POST", "/api/recipes/import", { recipes: CEB.recipes, overwrite_edits: true });
ok("overwrite_edits replaces the owner's edit and clears the flag", x.j.overwritten.join() === "braised-pork" && !(await B("GET", "/api/recipes/braised-pork")).j.recipe.edited_by_user);
x = await S("POST", "/api/recipes", { id: "app-made", name: "App made", ingredients: [] });
x = await B("POST", "/api/recipes/import", [{ id: "app-made", name: "From file", ingredients: [] }]);
ok("import never overwrites a recipe typed in the app", x.j.skipped_edited.join() === "app-made");
await S("DELETE", "/api/recipes/app-made");
x = await B("POST", "/api/recipes/import", [{ id: "new-one", name: "New", ingredients: [] }, { name: "no id", ingredients: [] }]);
ok("invalid file -> 400, clear message, nothing imported", x.status === 400 && /Recipe #1: id is required/.test(x.j.error) && Array.isArray(x.j.errors) && (await B("GET", "/api/recipes/new-one")).status === 404);

// 6. Recipe CRUD + photo
x = await S("POST", "/api/recipes", { name: "Eggplant Omelette", servings: 2, ingredients: [{ item: "eggplant", qty: 2, unit: "" }, { item: "eggs", qty: 3, unit: "" }], steps: ["Grill", "Dip", "Fry"], tags: ["Homestyle"] });
ok("create in app -> id from name", x.status === 201 && x.j.recipe.id === "eggplant-omelette" && x.j.recipe.origin === "app");
x = await S("POST", "/api/recipes", { name: "Eggplant Omelette", ingredients: [] });
ok("same name again gets a new id", x.j.recipe.id === "eggplant-omelette-2");
await S("DELETE", "/api/recipes/eggplant-omelette-2");
const small = "data:image/webp;base64," + Buffer.alloc(3000, 7).toString("base64");
x = await S("PUT", "/api/recipes/eggplant-omelette/photo", { data: small });
ok("photo upload (small WebP) ok", x.status === 200 && (await S("GET", "/api/recipes/eggplant-omelette")).j.recipe.has_photo);
r = await req("/api/recipes/eggplant-omelette/photo", { headers: { Cookie: cookie } });
ok("photo served as image/webp", r.status === 200 && r.headers.get("content-type") === "image/webp" && (await r.arrayBuffer()).byteLength === 3000);
x = await S("PUT", "/api/recipes/eggplant-omelette/photo", { data: "data:image/jpeg;base64," + Buffer.alloc(160 * 1024).toString("base64") });
ok("photo over 150 KB refused", x.status === 413);
x = await S("PUT", "/api/recipes/eggplant-omelette/photo", { data: "data:image/svg+xml;base64,PHN2Zz4=" });
ok("non-JPEG/WebP photo refused", x.status === 400);

// 7. URL import (server-side fetch of a local fixture page)
x = await S("POST", "/api/recipes/from-url", { url: FIXTURE_BASE + "/recipe-page.html" });
ok("URL import returns a draft (not saved)", x.status === 200 && x.j.draft.name === "Ginger Chicken Soup (test page)" && x.j.draft.ingredients.length === 10 && (await S("GET", "/api/recipes/ginger-chicken-soup-test-page")).status === 404);
ok("URL import fetched the photo as data", (x.j.image_data || "").startsWith("data:image/png;base64,"));
x = await S("POST", "/api/recipes/from-url", { url: FIXTURE_BASE + "/no-recipe.html" });
ok("page without a recipe -> 422 with a clear error", x.status === 422 && /no recipe in it/.test(x.j.error));
x = await S("POST", "/api/recipes/from-url", { url: "not a link" });
ok("bad link -> 422", x.status === 422 && /isn't a link/.test(x.j.error));

// 8. Grocery
x = await S("POST", "/api/grocery", { name: "eggs", qty: 2, unit: "", store: "Bulk Depot" });
const eggs = x.j.item;
ok("manual add", x.status === 201 && eggs.store === "Bulk Depot" && eggs.added_by === "Alex" && eggs.aisle === "Dairy & eggs");
x = await S("GET", "/api/recipes/eggplant-omelette");
const tIngs = x.j.recipe.ingredients;
x = await S("POST", "/api/grocery/from-recipe", { recipe_id: "eggplant-omelette", pick: [0, 1], store: "Harvest Co" });
const eggAfter = x.j.grocery.items.find((i) => i.id === eggs.id);
ok("from recipe: eggplant added by name only, eggs skipped (qty untouched)", x.j.added === 1 && x.j.skipped === 1 && eggAfter.qty === 2 && x.j.summary === "Added 1, skipped 1 already on list", x.j.summary);
const eggplant = x.j.grocery.items.find((i) => i.id === x.j.created[0]);
ok("added item has no qty/unit, lists its recipe", eggplant.qty === null && eggplant.unit === "" && eggplant.sources[0]?.recipe_id === "eggplant-omelette" && eggplant.name === tIngs[0].item.split(",")[0].trim());
x = await S("POST", "/api/grocery/from-recipe", { recipe_id: "eggplant-omelette", pick: [0, 1] });
ok("adding again skips both, no duplicates", x.j.added === 0 && x.j.skipped === 2 && x.j.grocery.items.filter((i) => i.name === eggplant.name).length === 1);
await S("PATCH", "/api/grocery/" + eggplant.id, { checked: true });
x = await S("POST", "/api/grocery/from-recipe", { recipe_id: "eggplant-omelette", pick: [0] });
ok("checked-off item is un-checked, not duplicated", x.j.unchecked === 1 && x.j.added === 0 && x.j.grocery.items.find((i) => i.id === eggplant.id).checked === false && x.j.grocery.items.filter((i) => i.name === eggplant.name).length === 1 && /1 back on list/.test(x.j.summary));
x = await S("POST", "/api/grocery/from-recipe", { recipe_id: "eggplant-omelette", pick: [9] });
ok("bad pick index -> 400", x.status === 400);
x = await B("POST", "/api/grocery/from-recipe", { recipe_id: "squash-coconut-stew", servings: 6, store: "Green Basket", run: "big" });
ok("bot adds a recipe by names only (squash, no 1000 g)", x.status === 200 && x.j.grocery.items.some((i) => i.name.includes("squash") && i.qty === null && i.unit === "" && i.run === "big"));
x = await S("POST", "/api/grocery", { name: "x", store: "Nowhere Market" });
ok("unknown store -> 400 listing stores", x.status === 400 && /Bulk Depot/.test(x.j.error));
x = await S("PATCH", "/api/grocery/" + eggs.id, { target_price: 6.5, aisle: "Dairy & eggs", run: "big" });
ok("set target price + run", x.j.item.target_price === 6.5 && x.j.item.run === "big");
x = await S("GET", "/api/grocery/suggest?q=egg");
ok("autocomplete remembers store/aisle", x.j.suggestions[0]?.name === "eggs" && x.j.suggestions[0].aisle === "Dairy & eggs");

// 9. Deals (bot)
x = await B("POST", `/api/grocery/${eggs.id}/deals`, { store: "Corner Mart", location: "Glassmere (Main St)", price: 5.99, regular_price: 7.49, start: "2026-11-13", end: "2099-12-31", url: "https://example.com/flyer", note: "30 pack" });
const d1 = x.j.finding;
ok("bot adds a deal; best + beats target", x.status === 201 && x.j.best.id === d1.id && x.j.best.beats_target === true && d1.found_by === "Helper (bot)");
x = await B("POST", `/api/grocery/${eggs.id}/deals`, { store: "Valley Foods", price: 4.99, start: "2020-01-01", end: "2020-01-07" });
ok("expired deal stored but not best", x.j.finding.status === "expired" && x.j.best.id === d1.id);
x = await B("POST", `/api/grocery/${eggs.id}/deals`, { store: "Valley Foods", price: "abc" });
ok("bad price -> 400", x.status === 400);
x = await B("POST", `/api/grocery/${eggs.id}/deals`, { store: "Valley Foods", price: 3, start: "2026-11-20", end: "2026-11-10" });
ok("end before start -> 400", x.status === 400);
x = await B("GET", "/api/grocery");
const ge = x.j.items.find((i) => i.id === eggs.id);
ok("GET grocery: findings + best on the item", ge.findings.length === 2 && ge.best.store === "Corner Mart");

// 10. Household scoping: the other household's token sees nothing of home
x = await O("GET", "/api/recipes");
ok("other household: 0 recipes", x.status === 200 && x.j.total === 0);
ok("other household: can't read home's recipe", (await O("GET", "/api/recipes/squash-coconut-stew")).status === 404);
ok("other household: grocery list empty", (await O("GET", "/api/grocery")).j.items.length === 0);
ok("other household: can't add a deal to home's item", (await O("POST", `/api/grocery/${eggs.id}/deals`, { store: "X", price: 1 })).status === 404);
ok("other household: can't delete home's deal", (await O("DELETE", "/api/deals/" + d1.id)).status === 404);
ok("other household: can't delete home's recipe", (await O("DELETE", "/api/recipes/squash-coconut-stew")).status === 404);
x = await O("POST", "/api/recipes/import", [{ id: "squash-coconut-stew", name: "Other's squash-coconut-stew", ingredients: [] }]);
ok("same recipe id in another household is separate", x.j.counts.created === 1 && (await B("GET", "/api/recipes/squash-coconut-stew")).j.recipe.name === "Squash and Coconut Stew");
ok("home sync version untouched by the other household", (await O("GET", "/api/sync")).j.version !== (await B("GET", "/api/sync")).j.version);

// 11. Check off, clear, delete deal, sync
const v0 = (await S("GET", "/api/sync")).j.version;
x = await S("PATCH", "/api/grocery/" + eggs.id, { checked: true });
ok("check off + sync version bumps", x.j.item.checked && (await S("GET", "/api/sync")).j.version === v0 + 1);
x = await B("DELETE", "/api/deals/" + d1.id);
ok("bot deletes a finding", x.status === 200);
x = await S("POST", "/api/deals/clear-expired");
ok("clear expired deals", x.j.cleared === 1);
x = await S("POST", "/api/grocery/clear-checked");
ok("clear checked", x.j.cleared === 1 && !(await S("GET", "/api/grocery")).j.items.some((i) => i.id === eggs.id));
x = await S("GET", "/api/log?limit=5");
ok("activity log records who", x.j.log.length === 5 && x.j.log.some((l) => l.actor === "Alex"));

// 12. Logout
await req("/api/logout", { method: "POST", headers: { Cookie: cookie } });
ok("logout ends the session", (await req("/api/recipes", { headers: { Cookie: cookie } })).status === 401);

fx.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
