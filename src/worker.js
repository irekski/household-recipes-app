// household-recipes: the owner's private recipe book + grocery list. One Worker + one D1 (free tier, $0/month).
// Auth is the budget app's: one household password -> HttpOnly session cookie; bots use Bearer BOT_TOKEN + X-Bot-Name.
// Every row is scoped by household_id; the caller's household comes from its session or its token, never from input.
import { STORES, RUNS, AISLES, cleanRecipe, parseImport, formatErrors, scaleIngredients, planAddNames, annotateDeals, localToday, slugify, parseQty, urlOk, isoOk, normName, guessAisle } from "./lib.js";
import { importFromUrl } from "./urlimport.js";
import { APP_HTML, APP_JS, APP_CSS, LOGIN_HTML, LOGIN_JS, ICONS, MANIFEST } from "./generated/ui.js";

const COOKIE = "recipes_session";
const SESSION_DAYS = 30;
const BIN_DAYS = 30;
const IP_MAX_FAILS = 5, IP_WINDOW = 15 * 60e3, IP_LOCK = 15 * 60e3;
const GLOBAL_MAX_FAILS = 30, GLOBAL_WINDOW = 60 * 60e3, GLOBAL_LOCK = 15 * 60e3;
const PHOTO_MAX_BYTES = 150 * 1024;

const SEC_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

class HttpError extends Error { constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra; } }

const b64bytes = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
function respond(body, status = 200, type = "application/json; charset=utf-8", extra = {}) {
  const h = new Headers({ ...SEC_HEADERS, "Content-Type": type, ...extra });
  h.set("Strict-Transport-Security", "max-age=31536000");
  return new Response(typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body), { status, headers: h });
}
const json = (b, s = 200, extra) => respond(b, s, "application/json; charset=utf-8", extra);

const enc = new TextEncoder();
async function sha256Hex(s) {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !b) return false;
  const [x, y] = await Promise.all([sha256Hex("cmp:" + a), sha256Hex("cmp:" + b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}
function randomToken(bytes = 32) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const newId = (p) => p + "-" + randomToken(9).toLowerCase().replace(/[^a-z0-9]/g, "x");
function clientIp(req) { return req.headers.get("CF-Connecting-IP") || "local"; }
function getCookie(req, name) {
  const c = req.headers.get("Cookie") || "";
  for (const part of c.split(";")) { const [k, ...v] = part.trim().split("="); if (k === name) return v.join("="); }
  return null;
}
const nowIso = () => new Date().toISOString();

// ---------- rate limiting (same as the budget app) ----------
async function getAttempt(db, key) {
  return (await db.prepare("SELECT fails, window_start, locked_until FROM login_attempts WHERE key=?").bind(key).first()) || { fails: 0, window_start: 0, locked_until: 0 };
}
async function lockedFor(db, keys) {
  const now = Date.now(); let until = 0;
  for (const k of keys) { const a = await getAttempt(db, k); if (a.locked_until > now) until = Math.max(until, a.locked_until); }
  return until;
}
async function recordFail(db, key, max, windowMs, lockMs) {
  const now = Date.now();
  const a = await getAttempt(db, key);
  let fails = a.window_start + windowMs < now ? 1 : a.fails + 1;
  let ws = a.window_start + windowMs < now ? now : a.window_start;
  let locked = a.locked_until;
  if (fails >= max) { locked = now + lockMs; fails = 0; ws = now; }
  await db.prepare("INSERT INTO login_attempts (key, fails, window_start, locked_until) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET fails=excluded.fails, window_start=excluded.window_start, locked_until=excluded.locked_until").bind(key, fails, ws, locked).run();
}
function tooMany(until) {
  const secs = Math.max(1, Math.ceil((until - Date.now()) / 1000));
  return json({ error: "Too many failed attempts. Try again in " + Math.ceil(secs / 60) + " minutes." }, 429, { "Retry-After": String(secs) });
}

// ---------- auth ----------
const appHousehold = (env) => env.HOUSEHOLD_ID || "home";
// BOT_TOKEN belongs to the app's household. EXTRA_BOT_TOKENS ("household:token,household2:token2") is optional and
// only used for other households (and by the tests to prove one household's token can't see another's data).
function botTokens(env) {
  const list = [];
  if (env.BOT_TOKEN) list.push({ household: appHousehold(env), token: env.BOT_TOKEN });
  for (const part of String(env.EXTRA_BOT_TOKENS || "").split(",")) {
    const i = part.indexOf(":");
    if (i > 0) list.push({ household: part.slice(0, i).trim(), token: part.slice(i + 1).trim() });
  }
  return list;
}
async function sessionHousehold(req, env) {
  const tok = getCookie(req, COOKIE);
  if (!tok) return null;
  const row = await env.DB.prepare("SELECT household_id, expires_at FROM sessions WHERE token_hash=?").bind(await sha256Hex(tok)).first();
  return row && row.expires_at > Date.now() ? row.household_id : null;
}
// Returns { hh, actor, via } or a Response.
async function authenticate(req, env) {
  const authz = req.headers.get("Authorization") || "";
  if (authz.startsWith("Bearer ")) {
    const ipKey = "bot:" + clientIp(req);
    const until = await lockedFor(env.DB, [ipKey]);
    if (until) return tooMany(until);
    const given = authz.slice(7).trim();
    let hh = null;
    for (const t of botTokens(env)) if (await safeEqual(given, t.token)) hh = t.household;
    if (!hh) { await recordFail(env.DB, ipKey, IP_MAX_FAILS, IP_WINDOW, IP_LOCK); return json({ error: "Invalid bot token" }, 401); }
    const name = (req.headers.get("X-Bot-Name") || "").replace(/[^\w .()&'-]/g, "").trim().slice(0, 40);
    if (!name) return json({ error: "Send your bot name in the X-Bot-Name header" }, 400);
    return { hh, actor: name + " (bot)", via: "bot" };
  }
  const hh = await sessionHousehold(req, env);
  if (hh) {
    if (!["GET", "HEAD"].includes(req.method)) {
      const origin = req.headers.get("Origin");
      if (origin && origin !== new URL(req.url).origin) return json({ error: "Bad origin" }, 403);
      if (req.headers.get("X-Requested-With") !== "recipes-app") return json({ error: "Missing X-Requested-With" }, 403);
    }
    const who = (req.headers.get("X-Who") || "").replace(/[^\p{L}\p{N} .'-]/gu, "").trim().slice(0, 24);
    return { hh, actor: who || "App", via: "session" };
  }
  return json({ error: "Not signed in" }, 401);
}
async function login(req, env) {
  const ip = clientIp(req);
  const until = await lockedFor(env.DB, ["ip:" + ip, "global"]);
  if (until) return tooMany(until);
  const ct = req.headers.get("Content-Type") || "";
  const pw = ct.includes("application/json") ? (await req.json().catch(() => ({}))).password || "" : (await req.formData().catch(() => new FormData())).get("password") || "";
  if (!env.RECIPES_PASSWORD || !(await safeEqual(String(pw), env.RECIPES_PASSWORD))) {
    await recordFail(env.DB, "ip:" + ip, IP_MAX_FAILS, IP_WINDOW, IP_LOCK);
    await recordFail(env.DB, "global", GLOBAL_MAX_FAILS, GLOBAL_WINDOW, GLOBAL_LOCK);
    await new Promise((r) => setTimeout(r, 400));
    return json({ error: "Wrong password" }, 401);
  }
  await env.DB.prepare("DELETE FROM login_attempts WHERE key=?").bind("ip:" + ip).run();
  const tok = randomToken();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("INSERT INTO sessions (token_hash, household_id, created_at, expires_at) VALUES (?,?,?,?)").bind(await sha256Hex(tok), appHousehold(env), now, now + SESSION_DAYS * 86400e3),
  ]);
  const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return json({ ok: true }, 200, { "Set-Cookie": `${COOKIE}=${tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}` });
}
async function logout(req, env) {
  const tok = getCookie(req, COOKIE);
  if (tok) await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await sha256Hex(tok)).run();
  return json({ ok: true }, 200, { "Set-Cookie": `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` });
}

// ---------- helpers ----------
async function readBody(req, max = 2_000_000) {
  const t = await req.text();
  if (t.length > max) throw new HttpError(413, "Request too large");
  if (!t.trim()) return {};
  try { return JSON.parse(t); } catch { throw new HttpError(400, "Body must be JSON"); }
}
// Every write batch ends with these two: an activity log line and a sync bump (phones poll the version).
function tail(env, who, action, summary) {
  return [
    env.DB.prepare("INSERT INTO log (household_id, ts, actor, action, summary) VALUES (?,?,?,?,?)").bind(who.hh, nowIso(), who.actor, action, summary.slice(0, 500)),
    env.DB.prepare("INSERT INTO sync (household_id, version) VALUES (?, 1) ON CONFLICT(household_id) DO UPDATE SET version = version + 1").bind(who.hh),
  ];
}
const flag = (v) => v === true || v === 1 || v === "1" || v === "true" || v === "yes";
const J = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

// ---------- recipes ----------
function rowToRecipe(r, full = true) {
  const out = {
    id: r.id, name: r.name, region: r.region, description: r.description, servings: r.servings, servings_note: r.servings_note,
    time_min: r.time_min, tags: J(r.tags, []), has_photo: !!r.has_photo, origin: r.origin, source_id: r.source_id,
    edited_by_user: !!r.edited_by_user, edited_at: r.edited_at, deleted_at: r.deleted_at, created_at: r.created_at, updated_at: r.updated_at, updated_by: r.updated_by,
  };
  if (full) Object.assign(out, { ingredients: J(r.ingredients, []), steps: J(r.steps, []), source_url: r.source_url, serving_tip: r.serving_tip, local_notes: r.local_notes });
  else out.ingredient_count = J(r.ingredients, []).length;
  return out;
}
const getRecipeRow = (env, hh, id) => env.DB.prepare("SELECT * FROM recipes WHERE household_id=? AND id=?").bind(hh, id).first();
async function liveRecipe(env, hh, id) {
  const r = await getRecipeRow(env, hh, id);
  if (!r || r.deleted_at) throw new HttpError(404, "Recipe not found");
  return r;
}
const RECIPE_COLS = ["name", "region", "description", "servings", "servings_note", "time_min", "ingredients", "steps", "tags", "source_url", "serving_tip", "local_notes"];
const recipeVals = (r) => RECIPE_COLS.map((c) => (["ingredients", "steps", "tags"].includes(c) ? JSON.stringify(r[c] || []) : r[c] ?? (c === "servings" || c === "time_min" ? null : "")));
function insertRecipe(env, hh, r, { origin, source_id, actor, now }) {
  return env.DB.prepare(`INSERT INTO recipes (household_id, id, ${RECIPE_COLS.join(", ")}, origin, source_id, edited_by_user, created_at, updated_at, updated_by) VALUES (?,?,${RECIPE_COLS.map(() => "?").join(",")},?,?,0,?,?,?)`)
    .bind(hh, r.id, ...recipeVals(r), origin, source_id ?? null, now, now, actor);
}
function updateRecipe(env, hh, r, { actor, now, edited }) {
  const extra = edited === true ? ", edited_by_user=1, edited_at=?" : edited === "reset" ? ", edited_by_user=0, edited_at=NULL" : "";
  const binds = [...recipeVals(r), now, actor];
  if (edited === true) binds.push(now);
  return env.DB.prepare(`UPDATE recipes SET ${RECIPE_COLS.map((c) => c + "=?").join(", ")}, updated_at=?, updated_by=?${extra}, deleted_at=NULL WHERE household_id=? AND id=?`).bind(...binds, hh, r.id);
}
// Recipes more than 30 days in the bin become tombstones (content gone, id remembered so import won't revive them).
async function purgeBin(env, hh) {
  const cutoff = new Date(Date.now() - BIN_DAYS * 86400e3).toISOString();
  const old = (await env.DB.prepare("SELECT id, source_id, name, deleted_at FROM recipes WHERE household_id=? AND deleted_at IS NOT NULL AND deleted_at < ?").bind(hh, cutoff).all()).results;
  if (!old.length) return 0;
  const stmts = [];
  for (const r of old) stmts.push(...foreverStmts(env, hh, r));
  await env.DB.batch(stmts);
  return old.length;
}
function foreverStmts(env, hh, r) {
  return [
    env.DB.prepare("INSERT OR REPLACE INTO recipe_tombstones (household_id, id, source_id, name, deleted_at) VALUES (?,?,?,?,?)").bind(hh, r.id, r.source_id ?? null, r.name, r.deleted_at || nowIso()),
    env.DB.prepare("DELETE FROM recipes WHERE household_id=? AND id=?").bind(hh, r.id),
    env.DB.prepare("DELETE FROM recipe_photos WHERE household_id=? AND recipe_id=?").bind(hh, r.id),
  ];
}
async function uniqueId(env, hh, base) {
  let id = base.slice(0, 70) || "recipe";
  for (let i = 2; i < 100; i++) {
    const a = await env.DB.prepare("SELECT 1 FROM recipes WHERE household_id=? AND id=? UNION ALL SELECT 1 FROM recipe_tombstones WHERE household_id=? AND id=?").bind(hh, id, hh, id).first();
    if (!a) return id;
    id = base.slice(0, 70) + "-" + i;
  }
  return base.slice(0, 60) + "-" + randomToken(4).toLowerCase().replace(/[^a-z0-9]/g, "x");
}

// Import (JSON schema). Default: create new ids, update untouched imported ones, skip deleted (bin or tombstone)
// and user-edited ones. force_restore brings deleted ones back; overwrite_edits replaces user edits.
async function runImport(env, who, body, opts) {
  const { recipes, errors, warnings } = parseImport(body);
  if (errors.length) throw new HttpError(400, "Import has errors; nothing was imported.\n" + formatErrors(errors), { errors, warnings });
  const now = nowIso();
  const existing = new Map(), tomb = new Map();
  for (let i = 0; i < recipes.length; i += 50) {
    const ids = recipes.slice(i, i + 50).map((r) => r.id);
    const q = ids.map(() => "?").join(",");
    for (const r of (await env.DB.prepare(`SELECT id, origin, edited_by_user, deleted_at FROM recipes WHERE household_id=? AND id IN (${q})`).bind(who.hh, ...ids).all()).results) existing.set(r.id, r);
    for (const r of (await env.DB.prepare(`SELECT id FROM recipe_tombstones WHERE household_id=? AND id IN (${q})`).bind(who.hh, ...ids).all()).results) tomb.set(r.id, r);
  }
  const result = { created: [], updated: [], restored: [], overwritten: [], unchanged: [], skipped_deleted: [], skipped_edited: [] };
  const stmts = [];
  for (const r of recipes) {
    const ex = existing.get(r.id);
    if (!ex) {
      if (tomb.has(r.id) && !opts.force_restore) { result.skipped_deleted.push(r.id); continue; }
      if (tomb.has(r.id)) { stmts.push(env.DB.prepare("DELETE FROM recipe_tombstones WHERE household_id=? AND id=?").bind(who.hh, r.id)); result.restored.push(r.id); }
      else result.created.push(r.id);
      stmts.push(insertRecipe(env, who.hh, r, { origin: "import", source_id: r.id, actor: who.actor, now }));
      continue;
    }
    if (ex.deleted_at && !opts.force_restore) { result.skipped_deleted.push(r.id); continue; }
    const edited = ex.edited_by_user || ex.origin !== "import";
    if (edited && !opts.overwrite_edits) { result.skipped_edited.push(r.id); continue; }
    if (ex.deleted_at) result.restored.push(r.id);
    else if (edited) result.overwritten.push(r.id);
    else result.updated.push(r.id);
    stmts.push(updateRecipe(env, who.hh, r, { actor: who.actor, now, edited: "reset" }));
    stmts.push(env.DB.prepare("UPDATE recipes SET origin='import', source_id=? WHERE household_id=? AND id=?").bind(r.id, who.hh, r.id));
  }
  const counts = Object.fromEntries(Object.entries(result).map(([k, v]) => [k, v.length]));
  const summary = `Imported recipes: ${counts.created} new, ${counts.updated + counts.overwritten} updated, ${counts.restored} restored, ${counts.skipped_deleted} skipped (deleted), ${counts.skipped_edited} skipped (edited)`;
  if (!opts.dry_run && stmts.length) {
    stmts.push(...tail(env, who, "import", summary));
    for (let i = 0; i < stmts.length; i += 90) await env.DB.batch(stmts.slice(i, i + 90));
  }
  return { ok: true, dry_run: !!opts.dry_run, counts, ...result, warnings, summary };
}

// ---------- grocery ----------
function rowToItem(r) {
  return { id: r.id, name: r.name, qty: r.qty, unit: r.unit, store: r.store, aisle: r.aisle, run: r.run, target_price: r.target_price, note: r.note, checked: !!r.checked, sources: J(r.sources, []), added_by: r.added_by, created_at: r.created_at, updated_at: r.updated_at };
}
const cleanStore = (v) => { if (v === undefined || v === null || v === "") return "Other"; const s = STORES.find((x) => x.toLowerCase() === String(v).trim().toLowerCase() || (x === "Harvest Co" && /^t\s*(&|and|n)\s*t$/i.test(String(v).trim()))); if (!s) throw new HttpError(400, "store must be one of: " + STORES.join(", ")); return s; };
const cleanRun = (v) => { if (v === undefined || v === null || v === "") return "weekly"; const s = String(v).toLowerCase().replace(/[^a-z]/g, ""); if (s === "big" || s === "bigrun") return "big"; if (s === "weekly" || s === "topup" || s === "weeklytopup") return "weekly"; throw new HttpError(400, "run must be big or weekly"); };
const cleanAisle = (v) => String(v ?? "").trim().slice(0, 40);
function money(v, name) {
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "string" ? Number(v.replace(/[$,\s]/g, "")) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 100000) throw new HttpError(400, name + " must be a price like 4.99");
  return Math.round(n * 100) / 100;
}
function qtyOf(v) { const q = parseQty(v); if (Number.isNaN(q)) throw new HttpError(400, "qty must be a number like 2 or 1/2"); return q; }
function historyStmt(env, hh, it, now) {
  return env.DB.prepare("INSERT INTO item_history (household_id, name_key, name, unit, store, aisle, uses, last_used) VALUES (?,?,?,?,?,?,1,?) ON CONFLICT(household_id, name_key) DO UPDATE SET name=excluded.name, unit=excluded.unit, store=excluded.store, aisle=CASE WHEN excluded.aisle<>'' THEN excluded.aisle ELSE item_history.aisle END, uses=item_history.uses+1, last_used=excluded.last_used")
    .bind(hh, normName(it.name), it.name, it.unit || "", it.store || "", it.aisle || "", now);
}
async function loadGrocery(env, hh) {
  const items = (await env.DB.prepare("SELECT * FROM grocery_items WHERE household_id=? ORDER BY checked, created_at").bind(hh).all()).results.map(rowToItem);
  const deals = (await env.DB.prepare("SELECT * FROM deal_findings WHERE household_id=? ORDER BY found_at DESC").bind(hh).all()).results;
  const today = localToday();
  const byItem = new Map();
  for (const d of deals) { if (!byItem.has(d.item_id)) byItem.set(d.item_id, []); byItem.get(d.item_id).push(d); }
  for (const it of items) Object.assign(it, annotateDeals(byItem.get(it.id) || [], it.target_price, today));
  const v = await env.DB.prepare("SELECT version FROM sync WHERE household_id=?").bind(hh).first();
  return { today, version: v ? v.version : 0, stores: STORES, aisles: AISLES, items };
}
async function getItem(env, hh, id) {
  const r = await env.DB.prepare("SELECT * FROM grocery_items WHERE household_id=? AND id=?").bind(hh, id).first();
  if (!r) throw new HttpError(404, "Grocery item not found");
  return rowToItem(r);
}
function cleanDeal(b) {
  const store = String(b.store ?? "").trim().slice(0, 40);
  if (!store) throw new HttpError(400, "store is required (e.g. Harvest Co)");
  const price = money(b.price, "price");
  if (price === null) throw new HttpError(400, "price is required");
  const d = { store, location: String(b.location ?? "").trim().slice(0, 80), price, regular_price: money(b.regular_price ?? b.regular, "regular_price"), sale_start: b.sale_start || b.start || null, sale_end: b.sale_end || b.end || null, url: String(b.url ?? b.source_url ?? "").trim().slice(0, 500), note: String(b.note ?? "").trim().slice(0, 300) };
  for (const k of ["sale_start", "sale_end"]) if (d[k] !== null && !isoOk(d[k])) throw new HttpError(400, k + " must be YYYY-MM-DD");
  if (d.sale_start && d.sale_end && d.sale_end < d.sale_start) throw new HttpError(400, "sale_end is before sale_start");
  if (!urlOk(d.url)) throw new HttpError(400, "url must be an http(s) link");
  return d;
}
const describeItem = (it) => [it.qty ?? "", it.unit, it.name].filter((x) => x !== "" && x !== null).join(" ");

// ---------- Recipe history (revisions) ----------
// Earlier versions of a recipe are kept in recipe_revisions. Restoring one saves the current version first.
const contentOf = (r) => Object.fromEntries(["name", "region", "description", "servings", "servings_note", "time_min", "ingredients", "steps", "tags", "source_url", "serving_tip", "local_notes"].map((k) => [k, r[k]]));
const peopleOnly = (who, what) => { if (who.via !== "session") throw new HttpError(403, `Only a signed-in household member can ${what} (in the app).`); };
function revisionStmt(env, hh, recipeRow, reason, actor) {
  return env.DB.prepare("INSERT INTO recipe_revisions (id, household_id, recipe_id, data, reason, created_by, created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(newId("rev"), hh, recipeRow.id, JSON.stringify(contentOf(rowToRecipe(recipeRow))), reason, actor, nowIso());
}

async function revisionsApi(req, env, url, who, seg) {
  const m = req.method, hh = who.hh;
  // Revisions (history) of a recipe
  if (seg[1] === "recipes" && seg[3] === "revisions") {
    const r = await liveRecipe(env, hh, seg[2]);
    if (seg.length === 4 && m === "GET") {
      const rows = (await env.DB.prepare("SELECT * FROM recipe_revisions WHERE household_id=? AND recipe_id=? ORDER BY created_at DESC").bind(hh, r.id).all()).results;
      return json({ revisions: rows.map((v) => ({ id: v.id, reason: v.reason, created_by: v.created_by, created_at: v.created_at, recipe: J(v.data, {}) })) });
    }
    if (seg.length === 6 && seg[5] === "restore" && m === "POST") {
      peopleOnly(who, "restore an earlier version");
      const v = await env.DB.prepare("SELECT * FROM recipe_revisions WHERE household_id=? AND recipe_id=? AND id=?").bind(hh, r.id, seg[4]).first();
      if (!v) throw new HttpError(404, "Revision not found");
      const { recipe, errors } = cleanRecipe({ ...J(v.data, {}), id: r.id }, { requireId: true });
      if (!recipe) throw new HttpError(400, formatErrors(errors));
      await env.DB.batch([revisionStmt(env, hh, r, "Before restoring an earlier version", who.actor), updateRecipe(env, hh, recipe, { actor: who.actor, now: nowIso(), edited: true }), ...tail(env, who, "restore-version", "Restored an earlier version of " + r.name)]);
      return json({ ok: true, recipe: rowToRecipe(await getRecipeRow(env, hh, r.id)) });
    }
  }
  return null;
}

// ---------- router ----------
async function api(req, env, url, who) {
  const p = url.pathname, m = req.method;
  const seg = p.split("/").filter(Boolean).map(decodeURIComponent); // ["api", ...]
  const hh = who.hh;
  const gr = await revisionsApi(req, env, url, who, seg);
  if (gr) return gr;

  if (p === "/api/me" && m === "GET") return json({ household: hh, actor: who.actor, via: who.via, stores: STORES, aisles: AISLES, runs: RUNS, today: localToday() });
  if (p === "/api/sync" && m === "GET") { const v = await env.DB.prepare("SELECT version FROM sync WHERE household_id=?").bind(hh).first(); return json({ version: v ? v.version : 0 }); }
  if (p === "/api/log" && m === "GET") {
    const limit = Math.min(200, Math.max(1, +url.searchParams.get("limit") || 30));
    return json({ log: (await env.DB.prepare("SELECT ts, actor, action, summary FROM log WHERE household_id=? ORDER BY id DESC LIMIT ?").bind(hh, limit).all()).results });
  }

  // ----- recipes -----
  if (p === "/api/recipes" && m === "GET") {
    await purgeBin(env, hh);
    const rows = (await env.DB.prepare("SELECT * FROM recipes WHERE household_id=? AND deleted_at IS NULL ORDER BY name COLLATE NOCASE").bind(hh).all()).results;
    let list = rows;
    const q = (url.searchParams.get("q") || "").trim().toLowerCase();
    const tags = (url.searchParams.getAll("tag").join(",")).split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
    if (q) list = list.filter((r) => [r.name, r.region, r.description, r.tags, r.ingredients].join(" ").toLowerCase().includes(q));
    if (tags.length) list = list.filter((r) => { const t = J(r.tags, []).map((x) => x.toLowerCase()); return tags.every((x) => t.includes(x)); });
    const counts = new Map();
    for (const r of rows) for (const t of J(r.tags, [])) { const k = t.toLowerCase(); const c = counts.get(k) || { tag: t, count: 0 }; c.count++; counts.set(k, c); }
    const binCount = (await env.DB.prepare("SELECT COUNT(*) AS n FROM recipes WHERE household_id=? AND deleted_at IS NOT NULL").bind(hh).first()).n;
    return json({ recipes: list.map((r) => rowToRecipe(r, url.searchParams.get("full") === "1")), tags: [...counts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)), total: rows.length, deleted_count: binCount });
  }
  if (p === "/api/recipes/deleted" && m === "GET") {
    await purgeBin(env, hh);
    const rows = (await env.DB.prepare("SELECT * FROM recipes WHERE household_id=? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC").bind(hh).all()).results;
    return json({ recipes: rows.map((r) => ({ ...rowToRecipe(r, false), purge_after: new Date(Date.parse(r.deleted_at) + BIN_DAYS * 86400e3).toISOString() })), bin_days: BIN_DAYS });
  }
  if (p === "/api/recipes/import" && m === "POST") {
    const body = await readBody(req, 5_000_000);
    const sp = url.searchParams;
    const opts = {
      force_restore: flag(sp.get("force_restore")) || flag(body && !Array.isArray(body) && body.force_restore),
      overwrite_edits: flag(sp.get("overwrite_edits")) || flag(body && !Array.isArray(body) && body.overwrite_edits),
      dry_run: flag(sp.get("dry_run")) || flag(body && !Array.isArray(body) && body.dry_run),
    };
    return json(await runImport(env, who, body, opts));
  }
  if (p === "/api/recipes/from-url" && m === "POST") {
    const b = await readBody(req);
    try {
      const out = await importFromUrl(b.url, { allowLocal: env.ALLOW_LOCAL_FETCH === "1" });
      const { recipe } = cleanRecipe(out.draft, { requireId: false });
      return json({ ok: true, draft: recipe || out.draft, image_data: out.image_data, warnings: out.warnings });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      return json({ ok: false, error: e.message, source_url: String(b.url || "") }, 422);
    }
  }
  if (p === "/api/recipes" && m === "POST") {
    const b = await readBody(req);
    const { recipe, errors } = cleanRecipe(b, { requireId: false });
    if (!recipe) throw new HttpError(400, formatErrors(errors), { errors });
    if (b.id) { if (await getRecipeRow(env, hh, recipe.id)) throw new HttpError(409, "A recipe with id " + recipe.id + " already exists"); }
    else recipe.id = await uniqueId(env, hh, slugify(recipe.name));
    const now = nowIso();
    const origin = b.origin === "url" ? "url" : "app";
    await env.DB.batch([insertRecipe(env, hh, recipe, { origin, source_id: null, actor: who.actor, now }), ...tail(env, who, "add", "Added recipe " + recipe.name)]);
    return json({ ok: true, recipe: rowToRecipe(await getRecipeRow(env, hh, recipe.id)) }, 201);
  }
  if (seg[0] === "api" && seg[1] === "recipes" && seg[2] && seg.length <= 4) {
    const id = seg[2], sub = seg[3];
    if (!sub && m === "GET") {
      const r = rowToRecipe(await liveRecipe(env, hh, id));
      const to = +url.searchParams.get("servings");
      if (to > 0 && r.servings) { r.scaled_to = to; r.ingredients = scaleIngredients(r.ingredients, r.servings, to); }
      return json({ recipe: r });
    }
    if (!sub && (m === "PUT" || m === "PATCH")) {
      const cur = rowToRecipe(await liveRecipe(env, hh, id));
      const b = await readBody(req);
      const merged = m === "PATCH" ? { ...cur, ...b, id } : { ...b, id };
      const { recipe, errors } = cleanRecipe(merged, { requireId: true });
      if (!recipe) throw new HttpError(400, formatErrors(errors), { errors });
      const now = nowIso();
      await env.DB.batch([updateRecipe(env, hh, recipe, { actor: who.actor, now, edited: true }), ...tail(env, who, "edit", "Edited recipe " + recipe.name)]);
      return json({ ok: true, recipe: rowToRecipe(await getRecipeRow(env, hh, id)) });
    }
    if (!sub && m === "DELETE") {
      const r = await liveRecipe(env, hh, id);
      await env.DB.batch([env.DB.prepare("UPDATE recipes SET deleted_at=?, updated_by=? WHERE household_id=? AND id=?").bind(nowIso(), who.actor, hh, id), ...tail(env, who, "delete", `Moved recipe ${r.name} to Recently deleted`)]);
      return json({ ok: true, deleted: id, restore: `/api/recipes/${encodeURIComponent(id)}/restore`, bin_days: BIN_DAYS });
    }
    if (sub === "restore" && m === "POST") {
      const r = await getRecipeRow(env, hh, id);
      if (!r || !r.deleted_at) throw new HttpError(404, "That recipe isn't in Recently deleted");
      await env.DB.batch([env.DB.prepare("UPDATE recipes SET deleted_at=NULL, updated_by=? WHERE household_id=? AND id=?").bind(who.actor, hh, id), ...tail(env, who, "restore", "Restored recipe " + r.name)]);
      return json({ ok: true, recipe: rowToRecipe(await getRecipeRow(env, hh, id)) });
    }
    if (sub === "forever" && m === "DELETE") {
      const r = await getRecipeRow(env, hh, id);
      if (!r || !r.deleted_at) throw new HttpError(404, "Only recipes in Recently deleted can be deleted forever");
      await env.DB.batch([...foreverStmts(env, hh, r), ...tail(env, who, "delete-forever", "Deleted recipe " + r.name + " forever")]);
      return json({ ok: true, deleted_forever: id });
    }
    if (sub === "photo") {
      if (m === "GET") {
        const ph = await env.DB.prepare("SELECT mime, data FROM recipe_photos WHERE household_id=? AND recipe_id=?").bind(hh, id).first();
        if (!ph) throw new HttpError(404, "No photo");
        const bin = atob(ph.data); const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return respond(bytes, 200, ph.mime, { "Cache-Control": "private, max-age=300" });
      }
      const r = await liveRecipe(env, hh, id);
      if (m === "PUT" || m === "POST") {
        const b = await readBody(req, 400_000);
        const mt = String(b.data || "").match(/^data:(image\/(?:jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
        if (!mt) throw new HttpError(400, "data must be a data:image/jpeg or data:image/webp base64 URL (the app resizes photos before upload)");
        const bytes = Math.floor(mt[2].length * 3 / 4) - (mt[2].endsWith("==") ? 2 : mt[2].endsWith("=") ? 1 : 0);
        if (bytes > PHOTO_MAX_BYTES) throw new HttpError(413, `Photo is ${Math.round(bytes / 1024)} KB; the limit is 150 KB (resize to 800 px first)`);
        const now = nowIso();
        await env.DB.batch([
          env.DB.prepare("INSERT OR REPLACE INTO recipe_photos (household_id, recipe_id, mime, data, bytes, updated_at) VALUES (?,?,?,?,?,?)").bind(hh, id, mt[1], mt[2], bytes, now),
          env.DB.prepare("UPDATE recipes SET has_photo=1, updated_at=? WHERE household_id=? AND id=?").bind(now, hh, id),
          ...tail(env, who, "photo", "Set the photo for " + r.name),
        ]);
        return json({ ok: true, bytes });
      }
      if (m === "DELETE") {
        await env.DB.batch([
          env.DB.prepare("DELETE FROM recipe_photos WHERE household_id=? AND recipe_id=?").bind(hh, id),
          env.DB.prepare("UPDATE recipes SET has_photo=0 WHERE household_id=? AND id=?").bind(hh, id),
          ...tail(env, who, "photo", "Removed the photo from " + r.name),
        ]);
        return json({ ok: true });
      }
    }
  }

  // ----- grocery -----
  if (p === "/api/grocery" && m === "GET") return json(await loadGrocery(env, hh));
  if (p === "/api/grocery/suggest" && m === "GET") {
    const q = normName(url.searchParams.get("q") || "");
    const rows = (await env.DB.prepare("SELECT name, unit, store, aisle, uses FROM item_history WHERE household_id=? AND name_key LIKE ? ORDER BY uses DESC, last_used DESC LIMIT 8").bind(hh, "%" + q.replace(/[%_]/g, "") + "%").all()).results;
    return json({ suggestions: rows, guess_aisle: q ? guessAisle(q) : "" });
  }
  if (p === "/api/grocery" && m === "POST") {
    const b = await readBody(req);
    const name = String(b.name ?? b.item ?? "").trim().slice(0, 200);
    if (!name) throw new HttpError(400, "name is required");
    const now = nowIso();
    const hist = await env.DB.prepare("SELECT store, aisle, unit FROM item_history WHERE household_id=? AND name_key=?").bind(hh, normName(name)).first();
    const it = {
      id: newId("g"), name, qty: qtyOf(b.qty), unit: String(b.unit ?? "").trim().slice(0, 60),
      store: cleanStore(b.store ?? hist?.store), aisle: cleanAisle(b.aisle ?? (hist?.aisle || guessAisle(name))), run: cleanRun(b.run),
      target_price: money(b.target_price ?? b.target, "target_price"), note: String(b.note ?? "").trim().slice(0, 300),
    };
    await env.DB.batch([
      env.DB.prepare("INSERT INTO grocery_items (id, household_id, name, qty, unit, store, aisle, run, target_price, note, checked, sources, added_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,0,'[]',?,?,?)")
        .bind(it.id, hh, it.name, it.qty, it.unit, it.store, it.aisle, it.run, it.target_price, it.note, who.actor, now, now),
      historyStmt(env, hh, it, now),
      ...tail(env, who, "grocery-add", "Added " + describeItem(it) + " (" + it.store + ")"),
    ]);
    return json({ ok: true, item: await getItem(env, hh, it.id) }, 201);
  }
  if (p === "/api/grocery/from-recipe" && m === "POST") {
    // Names only: no qty/unit. Unchecked match -> skipped; checked-off match -> un-checked (needed again).
    const b = await readBody(req);
    const r = rowToRecipe(await liveRecipe(env, hh, String(b.recipe_id || "")));
    const ings = r.ingredients;
    let picked = ings;
    if (Array.isArray(b.pick)) {
      for (const i of b.pick) if (!Number.isInteger(i) || i < 0 || i >= ings.length) throw new HttpError(400, `pick has ${JSON.stringify(i)}; use ingredient positions 0-${ings.length - 1}`);
      picked = [...new Set(b.pick)].map((i) => ings[i]);
    }
    if (!picked.length) throw new HttpError(400, "No ingredients picked");
    const existing = (await env.DB.prepare("SELECT * FROM grocery_items WHERE household_id=?").bind(hh).all()).results.map(rowToItem);
    const plan = planAddNames(existing, picked, { id: r.id, name: r.name });
    const now = nowIso();
    const store = b.store ? cleanStore(b.store) : null, run = cleanRun(b.run);
    const stmts = [];
    for (const u of plan.unchecked) stmts.push(env.DB.prepare("UPDATE grocery_items SET checked=0, sources=?, updated_at=? WHERE household_id=? AND id=?").bind(JSON.stringify(u.sources), now, hh, u.id));
    const created = [];
    for (const n of plan.inserts) {
      const hist = await env.DB.prepare("SELECT store, aisle FROM item_history WHERE household_id=? AND name_key=?").bind(hh, normName(n.name)).first();
      const it = { id: newId("g"), name: n.name, qty: null, unit: "", store: store || (hist?.store ? cleanStore(hist.store) : "Other"), aisle: hist?.aisle || guessAisle(n.name), run };
      created.push(it.id);
      stmts.push(env.DB.prepare("INSERT INTO grocery_items (id, household_id, name, qty, unit, store, aisle, run, target_price, note, checked, sources, added_by, created_at, updated_at) VALUES (?,?,?,NULL,'',?,?,?,NULL,'',0,?,?,?,?)")
        .bind(it.id, hh, it.name, it.store, it.aisle, it.run, JSON.stringify(n.sources), who.actor, now, now));
      stmts.push(historyStmt(env, hh, it, now));
    }
    const summary = `Added ${created.length}, skipped ${plan.skipped.length} already on list` + (plan.unchecked.length ? `, ${plan.unchecked.length} back on list` : "");
    stmts.push(...tail(env, who, "grocery-add", `From ${r.name}: ${summary}`));
    await env.DB.batch(stmts);
    return json({ ok: true, added: created.length, skipped: plan.skipped.length, unchecked: plan.unchecked.length, summary, created,
      skipped_items: plan.skipped, unchecked_items: plan.unchecked.map((u) => ({ id: u.id, name: u.name })), grocery: await loadGrocery(env, hh) });
  }
  if (p === "/api/grocery/clear-checked" && m === "POST") {
    const ids = (await env.DB.prepare("SELECT id FROM grocery_items WHERE household_id=? AND checked=1").bind(hh).all()).results.map((r) => r.id);
    const stmts = [];
    for (const id of ids) stmts.push(env.DB.prepare("DELETE FROM deal_findings WHERE household_id=? AND item_id=?").bind(hh, id));
    stmts.push(env.DB.prepare("DELETE FROM grocery_items WHERE household_id=? AND checked=1").bind(hh), ...tail(env, who, "grocery-clear", `Cleared ${ids.length} checked item(s)`));
    await env.DB.batch(stmts);
    return json({ ok: true, cleared: ids.length });
  }
  if (p === "/api/deals/clear-expired" && m === "POST") {
    const today = localToday();
    const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM deal_findings WHERE household_id=? AND sale_end IS NOT NULL AND sale_end < ?").bind(hh, today).first();
    await env.DB.batch([env.DB.prepare("DELETE FROM deal_findings WHERE household_id=? AND sale_end IS NOT NULL AND sale_end < ?").bind(hh, today), ...tail(env, who, "deal-clear", `Cleared ${r.n} expired deal(s)`)]);
    return json({ ok: true, cleared: r.n });
  }
  if (seg[0] === "api" && seg[1] === "deals" && seg[2] && seg.length === 3 && m === "DELETE") {
    const d = await env.DB.prepare("SELECT * FROM deal_findings WHERE household_id=? AND id=?").bind(hh, seg[2]).first();
    if (!d) throw new HttpError(404, "Deal finding not found");
    await env.DB.batch([env.DB.prepare("DELETE FROM deal_findings WHERE household_id=? AND id=?").bind(hh, d.id), ...tail(env, who, "deal-delete", `Removed deal ${d.store} $${d.price}`)]);
    return json({ ok: true, deleted: d.id });
  }
  if (seg[0] === "api" && seg[1] === "grocery" && seg[2] && seg.length <= 4) {
    const it = await getItem(env, hh, seg[2]);
    const sub = seg[3];
    if (!sub && m === "GET") return json({ item: (await loadGrocery(env, hh)).items.find((x) => x.id === it.id) });
    if (!sub && (m === "PATCH" || m === "PUT")) {
      const b = await readBody(req);
      const n = { ...it };
      if (b.name !== undefined) { n.name = String(b.name).trim().slice(0, 200); if (!n.name) throw new HttpError(400, "name can't be empty"); }
      if (b.qty !== undefined) n.qty = qtyOf(b.qty);
      if (b.unit !== undefined) n.unit = String(b.unit ?? "").trim().slice(0, 60);
      if (b.store !== undefined) n.store = cleanStore(b.store);
      if (b.aisle !== undefined) n.aisle = cleanAisle(b.aisle);
      if (b.run !== undefined) n.run = cleanRun(b.run);
      if (b.target_price !== undefined || b.target !== undefined) n.target_price = money(b.target_price ?? b.target, "target_price");
      if (b.note !== undefined) n.note = String(b.note ?? "").trim().slice(0, 300);
      if (b.checked !== undefined) n.checked = flag(b.checked);
      const now = nowIso();
      const what = b.checked !== undefined && Object.keys(b).length === 1 ? (n.checked ? "Checked off " : "Unchecked ") + n.name : "Updated " + describeItem(n);
      const stmts = [env.DB.prepare("UPDATE grocery_items SET name=?, qty=?, unit=?, store=?, aisle=?, run=?, target_price=?, note=?, checked=?, updated_at=? WHERE household_id=? AND id=?")
        .bind(n.name, n.qty, n.unit, n.store, n.aisle, n.run, n.target_price, n.note, n.checked ? 1 : 0, now, hh, it.id), ...tail(env, who, b.checked !== undefined ? "grocery-check" : "grocery-edit", what)];
      if (b.store !== undefined || b.aisle !== undefined) stmts.push(historyStmt(env, hh, n, now));
      await env.DB.batch(stmts);
      return json({ ok: true, item: await getItem(env, hh, it.id) });
    }
    if (!sub && m === "DELETE") {
      await env.DB.batch([env.DB.prepare("DELETE FROM deal_findings WHERE household_id=? AND item_id=?").bind(hh, it.id), env.DB.prepare("DELETE FROM grocery_items WHERE household_id=? AND id=?").bind(hh, it.id), ...tail(env, who, "grocery-delete", "Removed " + it.name)]);
      return json({ ok: true, deleted: it.id });
    }
    if (sub === "deals" && m === "GET") return json({ item: it.id, ...annotateDeals((await env.DB.prepare("SELECT * FROM deal_findings WHERE household_id=? AND item_id=?").bind(hh, it.id).all()).results, it.target_price, localToday()) });
    if (sub === "deals" && m === "POST") {
      const d = cleanDeal(await readBody(req));
      const id = newId("d"), now = nowIso();
      await env.DB.batch([
        env.DB.prepare("INSERT INTO deal_findings (id, household_id, item_id, store, location, price, regular_price, sale_start, sale_end, url, note, found_by, found_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .bind(id, hh, it.id, d.store, d.location, d.price, d.regular_price, d.sale_start, d.sale_end, d.url, d.note, who.actor, now),
        ...tail(env, who, "deal-add", `Deal for ${it.name}: ${d.store}${d.location ? " " + d.location : ""} $${d.price.toFixed(2)}`),
      ]);
      const all = annotateDeals((await env.DB.prepare("SELECT * FROM deal_findings WHERE household_id=? AND item_id=?").bind(hh, it.id).all()).results, it.target_price, localToday());
      return json({ ok: true, finding: all.findings.find((f) => f.id === id), best: all.best }, 201);
    }
  }
  throw new HttpError(404, "Unknown endpoint");
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (req.method === "GET" || req.method === "HEAD") {
        // Public app icons + manifest (needed before sign-in for the login page and "Add to Home Screen").
        const iconName = url.pathname === "/apple-touch-icon.png" || url.pathname === "/apple-touch-icon-precomposed.png" ? "apple-touch-icon.png"
          : url.pathname === "/favicon.ico" ? "favicon-32.png" : url.pathname.startsWith("/icons/") ? url.pathname.slice(7) : null;
        if (iconName && Object.hasOwn(ICONS, iconName)) return respond(b64bytes(ICONS[iconName]), 200, "image/png", { "Cache-Control": "public, max-age=86400" });
        if (url.pathname === "/manifest.webmanifest") return respond(MANIFEST, 200, "application/manifest+json", { "Cache-Control": "public, max-age=3600" });
      }
      if (url.pathname === "/robots.txt") return respond("User-agent: *\nDisallow: /\n", 200, "text/plain; charset=utf-8");
      if (url.pathname === "/api/login" && req.method === "POST") return await login(req, env);
      if (url.pathname === "/api/logout" && req.method === "POST") return await logout(req, env);
      if (url.pathname.startsWith("/api/")) {
        const who = await authenticate(req, env);
        if (who instanceof Response) return who;
        return await api(req, env, url, who);
      }
      const signedIn = !!(await sessionHousehold(req, env));
      if (url.pathname === "/" || url.pathname === "/index.html") return respond(signedIn ? APP_HTML : LOGIN_HTML, 200, "text/html; charset=utf-8");
      if (url.pathname === "/login.js") return respond(LOGIN_JS, 200, "text/javascript; charset=utf-8");
      if (url.pathname === "/login.css") return respond(APP_CSS, 200, "text/css; charset=utf-8");
      if (url.pathname === "/app.js" || url.pathname === "/app.css") {
        if (!signedIn) return json({ error: "Not signed in" }, 401);
        return url.pathname === "/app.js" ? respond(APP_JS, 200, "text/javascript; charset=utf-8") : respond(APP_CSS, 200, "text/css; charset=utf-8");
      }
      return json({ error: "Not found" }, 404);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, ...(e.extra || {}) }, e.status);
      console.error(e);
      return json({ error: "Server error" }, 500);
    }
  },
};
