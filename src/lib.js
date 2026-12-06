// Pure helpers (no D1, no Worker APIs): recipe validation, import parsing, grocery merging, deal status.
// Unit tested in tests/validate.mjs and tests/grocery-logic.mjs.

export const STORES = ["Bulk Depot", "Harvest Co", "Green Basket", "Corner Mart", "Valley Foods", "MegaMart", "Other"];
export const RUNS = ["big", "weekly"];
export const MAX_IMPORT = 500;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const isoOk = (v) => typeof v === "string" && ISO.test(v) && !isNaN(Date.parse(v + "T00:00:00Z"));
const RECIPE_FIELDS = new Set(["id", "name", "region", "description", "servings", "time_min", "ingredients", "steps", "tags", "source_url", "serving_tip", "local_notes", "servings_note"]);

export function localToday(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function slugify(s) {
  return String(s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "recipe";
}

// "1.5", 2, "1/2", "1 1/2", "½" -> number. "" / null / undefined -> null. Anything else -> NaN.
const VULGAR = { "¼": 0.25, "½": 0.5, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3, "⅛": 0.125 };
export function parseQty(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? v : NaN;
  if (typeof v !== "string") return NaN;
  let s = v.trim();
  if (!s) return null;
  for (const [k, n] of Object.entries(VULGAR)) s = s.replace(new RegExp("(\\d)?\\s*" + k), (_, w) => (w ? w + " " : "") + n);
  let m;
  if ((m = s.match(/^(\d+(?:\.\d+)?)$/))) return +m[1];
  if ((m = s.match(/^(\d+)\s*\/\s*(\d+)$/))) return +m[2] ? +m[1] / +m[2] : NaN;
  if ((m = s.match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)$/))) return +m[3] ? +m[1] + +m[2] / +m[3] : NaN;
  if ((m = s.match(/^(\d+)\s+(0?\.\d+)$/))) return +m[1] + +m[2];
  return NaN;
}

function str(v, max) {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") v = String(v);
  if (typeof v !== "string") return undefined;
  return v.trim().slice(0, max);
}
function intOrNull(v, min, max) {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "string" ? Number(v.trim()) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) return undefined;
  return n;
}
export function urlOk(u) {
  if (!u) return true;
  try { const x = new URL(u); return x.protocol === "https:" || x.protocol === "http:"; } catch { return false; }
}

// Validate and normalise one recipe. Returns { recipe, errors: [{field, message}], warnings: [] }.
// opts.requireId: import needs an id; the app's "new recipe" form doesn't (it's made from the name).
export function cleanRecipe(input, { requireId = true } = {}) {
  const errors = [], warnings = [];
  const err = (field, message) => errors.push({ field, message });
  if (!input || typeof input !== "object" || Array.isArray(input)) return { recipe: null, errors: [{ field: "", message: "must be an object like {\"id\": ..., \"name\": ...}" }], warnings };
  for (const k of Object.keys(input)) if (!RECIPE_FIELDS.has(k) && !["photo", "photo_bytes", "has_photo", "created_at", "updated_at", "updated_by"].includes(k)) warnings.push(`unknown field "${k}" ignored`);
  const r = {};
  let id = input.id;
  if (typeof id === "number") id = String(id);
  if (id === undefined || id === null || id === "") {
    if (requireId) err("id", "is required (a short stable id like \"ginger-chicken-soup\"; used to update the same recipe on re-import)");
    else id = slugify(input.name);
  }
  if (id !== undefined && id !== null && id !== "") {
    if (typeof id !== "string" || !ID_RE.test(id)) err("id", "must be 1-80 letters, digits, - or _, starting with a letter or digit (got " + JSON.stringify(id).slice(0, 60) + ")");
    else r.id = id;
  }
  const name = str(input.name, 120);
  if (name === undefined) err("name", "must be text");
  else if (!name) err("name", "is required");
  else r.name = name;
  for (const [f, max] of [["region", 120], ["description", 2000], ["serving_tip", 1000], ["local_notes", 3000], ["servings_note", 120]]) {
    const v = str(input[f], max);
    if (v === undefined) err(f, "must be text"); else r[f] = v;
  }
  // servings: a whole number, or text like "4 (with leftovers)". Text keeps its leading number as servings
  // (used for scaling) and the full text as servings_note. Text with no number ("As many as you like") -> null + note.
  if (typeof input.servings === "string" && !/^\s*\d+\s*$/.test(input.servings)) {
    const t = input.servings.trim().slice(0, 120), m = t.match(/^(\d+)\b/);
    if (m && (+m[1] < 1 || +m[1] > 100)) err("servings", "must start with a number from 1 to 100");
    else { r.servings = m ? +m[1] : null; if (!r.servings_note) r.servings_note = t; }
  } else {
    const servings = intOrNull(input.servings, 1, 100);
    if (servings === undefined) err("servings", "must be a whole number from 1 to 100, text like \"4 (with leftovers)\", or null"); else r.servings = servings;
  }
  const time = intOrNull(input.time_min, 0, 2880);
  if (time === undefined) err("time_min", "must be whole minutes from 0 to 2880 (or null)"); else r.time_min = time;
  const su = str(input.source_url, 500);
  if (su === undefined || !urlOk(su)) err("source_url", "must be an http(s) link or empty"); else r.source_url = su;

  if (!Array.isArray(input.ingredients)) err("ingredients", "must be a list like [{\"item\": \"chicken thighs\", \"qty\": 1, \"unit\": \"kg\"}]");
  else if (input.ingredients.length > 100) err("ingredients", "has more than 100 entries");
  else {
    r.ingredients = [];
    input.ingredients.forEach((ing, i) => {
      const f = `ingredients[${i}]`;
      if (typeof ing === "string") { if (ing.trim()) r.ingredients.push({ item: ing.trim().slice(0, 200), qty: null, unit: "" }); return; }
      if (!ing || typeof ing !== "object") return err(f, "must be {item, qty, unit}");
      const item = str(ing.item, 200);
      if (!item) return err(f + ".item", "is required");
      const qty = parseQty(ing.qty);
      if (Number.isNaN(qty)) return err(f + ".qty", `must be a number like 1.5 or "1/2", or null (got ${JSON.stringify(ing.qty)}); put words like "to taste" in "unit" or "note"`);
      const unit = str(ing.unit, 60);
      if (unit === undefined) return err(f + ".unit", "must be text");
      const note = str(ing.note, 200);
      const out = { item, qty, unit };
      if (note) out.note = note;
      r.ingredients.push(out);
    });
  }
  if (input.steps === undefined || input.steps === null) r.steps = [];
  else if (!Array.isArray(input.steps)) err("steps", "must be a list of strings");
  else if (input.steps.length > 100) err("steps", "has more than 100 entries");
  else {
    r.steps = [];
    input.steps.forEach((s, i) => { const v = str(s, 2000); if (v === undefined) err(`steps[${i}]`, "must be text"); else if (v) r.steps.push(v); });
  }
  if (input.tags === undefined || input.tags === null) r.tags = [];
  else if (!Array.isArray(input.tags)) err("tags", "must be a list of strings like [\"Demo\", \"chicken\"]");
  else {
    const seen = new Set(); r.tags = [];
    input.tags.forEach((t, i) => {
      const v = str(t, 40);
      if (v === undefined) return err(`tags[${i}]`, "must be text");
      if (v && !seen.has(v.toLowerCase())) { seen.add(v.toLowerCase()); r.tags.push(v); }
    });
    if (r.tags.length > 30) err("tags", "has more than 30 tags");
  }
  return { recipe: errors.length ? null : r, errors, warnings };
}

// Accepts a JSON array or {recipes: [...]}. Returns { recipes, errors: [{index, id, field, message}], warnings }.
// All-or-nothing: the caller imports only when errors is empty.
export function parseImport(body) {
  const list = Array.isArray(body) ? body : body && Array.isArray(body.recipes) ? body.recipes : null;
  if (!list) return { recipes: [], errors: [{ index: null, id: null, field: "", message: "Send a JSON array of recipes, or {\"recipes\": [...]}" }], warnings: [] };
  if (!list.length) return { recipes: [], errors: [{ index: null, id: null, field: "", message: "No recipes in the file" }], warnings: [] };
  if (list.length > MAX_IMPORT) return { recipes: [], errors: [{ index: null, id: null, field: "", message: `Too many recipes (${list.length}); import at most ${MAX_IMPORT} at a time` }], warnings: [] };
  const recipes = [], errors = [], warnings = [], ids = new Map();
  list.forEach((raw, index) => {
    const id = raw && typeof raw === "object" ? raw.id ?? null : null;
    const { recipe, errors: e, warnings: w } = cleanRecipe(raw, { requireId: true });
    e.forEach((x) => errors.push({ index, id, ...x }));
    w.forEach((x) => warnings.push(`#${index}${id ? " (" + id + ")" : ""}: ${x}`));
    if (recipe) {
      if (ids.has(recipe.id)) errors.push({ index, id, field: "id", message: `duplicate id; also used by recipe #${ids.get(recipe.id)}` });
      else { ids.set(recipe.id, index); recipes.push(recipe); }
    }
  });
  return { recipes, errors, warnings };
}
export function formatErrors(errors, max = 20) {
  const lines = errors.slice(0, max).map((e) => (e.index === null || e.index === undefined ? "" : `Recipe #${e.index}${e.id ? " (" + e.id + ")" : ""}: `) + (e.field ? e.field + " " : "") + e.message);
  if (errors.length > max) lines.push(`…and ${errors.length - max} more`);
  return lines.join("\n");
}

// Scale ingredient quantities from the recipe's servings to `to` servings.
export function scaleIngredients(ings, from, to) {
  if (!from || !to || from === to) return ings.map((i) => ({ ...i }));
  const f = to / from;
  return ings.map((i) => ({ ...i, qty: i.qty === null || i.qty === undefined ? null : roundQty(i.qty * f) }));
}
export const roundQty = (n) => Math.round(n * 100) / 100;

export const normName = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
export const normUnit = (s) => {
  const u = String(s || "").trim().toLowerCase().replace(/\.$/, "");
  const MAP = { tbsp: "tbsp", tablespoon: "tbsp", tablespoons: "tbsp", tsp: "tsp", teaspoon: "tsp", teaspoons: "tsp", cups: "cup", cup: "cup", g: "g", gram: "g", grams: "g", kg: "kg", kilo: "kg", kilos: "kg", lb: "lb", lbs: "lb", pound: "lb", pounds: "lb", pc: "pc", pcs: "pc", piece: "pc", pieces: "pc", clove: "clove", cloves: "clove", ml: "ml", l: "l", litre: "l", liter: "l", oz: "oz" };
  return MAP[u] ?? u;
};
export const mergeKey = (name, unit) => normName(name) + "|" + normUnit(unit);
export function addQty(a, b) {
  if (a === null || a === undefined) return b ?? null;
  if (b === null || b === undefined) return a;
  return roundQty(a + b);
}

// Name-only matching for "add from recipe": case-insensitive, trimmed, simple plurals (onion/onions,
// tomato/tomatoes, chilies/chili(y), dishes/dish). Only the last word is singularised ("green onions").
export function singular(w) {
  if (w.length > 4 && /ies$/.test(w)) return w.slice(0, -3) + "y";
  if (w.length > 4 && /(oes|ches|shes|sses|xes|zes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && /s$/.test(w) && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}
export const itemKey = (name) => { const n = normName(shopName(name)); const ws = n.split(" "); ws[ws.length - 1] = singular(ws[ws.length - 1]); return ws.join(" "); };

// Add picked ingredients to the list by name only (no qty/unit). Already on the list and unchecked -> skip.
// On the list but checked off -> un-check it (needed again), no duplicate. Otherwise insert a name-only line.
// Duplicates inside the pick collapse. Returns { inserts:[{name, sources}], skipped:[{id,name}], unchecked:[{id,name,sources}] }.
export function planAddNames(existing, picked, recipe) {
  const src = recipe ? [{ recipe_id: recipe.id, recipe_name: recipe.name, qty: null, unit: "" }] : [];
  const open = new Map(), done = new Map();
  for (const e of existing) { const k = itemKey(e.name); if (!e.checked) { if (!open.has(k)) open.set(k, e); } else if (!done.has(k)) done.set(k, e); }
  const seen = new Set(), inserts = [], skipped = [], unchecked = [];
  for (const raw of picked) {
    const name = shopName(raw.item), k = itemKey(name);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    if (open.has(k)) skipped.push({ id: open.get(k).id, name: open.get(k).name });
    else if (done.has(k)) {
      const e = done.get(k), base = Array.isArray(e.sources) ? e.sources.map((s) => ({ ...s })) : [];
      if (recipe && !base.some((s) => s.recipe_id === recipe.id)) base.push(...src);
      unchecked.push({ id: e.id, name: e.name, sources: base });
    } else inserts.push({ name, sources: src.map((s) => ({ ...s })) });
  }
  return { inserts, skipped, unchecked };
}

export const shopName = (s) => String(s || "").split(",")[0].trim() || String(s || "").trim();

// Default aisles (order = walking order inside a store) and a light keyword guess for new items.
export const AISLES = ["Produce", "Meat", "Seafood", "Dairy & eggs", "Bakery", "Frozen", "Pantry", "Sauces & condiments", "Rice, pasta & noodles", "Snacks", "Drinks", "Household", "Other"];
const AISLE_WORDS = [
  ["Produce", /\b(onion|garlic|ginger|tomato|potato|carrot|cabbage|bok choy|kale|chard|zucchini|squash|apple|banana|lemon|lime|orange|mango|avocado|eggplant|green beans?|okra|spinach|lettuce|cilantro|parsley|basil|scallion|green onion|chili|chilies|pepper(?!corn)|leeks?|celery|cucumber|broccoli|cauliflower|mushroom|lemongrass|herbs?|fruit|vegetables?)s?\b/i],
  ["Meat", /\b(chicken|pork|beef|lamb|turkey|belly|ribs?|ground|sausage|chorizo|bacon|ham|liver|oxtail|shank|bones?)\b/i],
  ["Seafood", /\b(fish|tilapia|salmon|tuna|cod|shrimp|prawns?|squid|clams?|mussels?|crab|anchov(y|ies))\b/i],
  ["Dairy & eggs", /\b(milk|eggs?|cheese|butter|yogurt|yoghurt|cream|evaporated|condensed)\b/i],
  ["Bakery", /\b(bread|buns?|rolls?|tortillas?|loaf|bagels?)\b/i],
  ["Frozen", /\b(frozen|ice cream|spring roll wrappers?)\b/i],
  ["Sauces & condiments", /\b(soy sauce|fish sauce|oyster sauce|vinegar|hoisin|sesame oil|sriracha|ketchup|mustard|mayo|mayonnaise|hot sauce|salsa|worcestershire)\b/i],
  ["Rice, pasta & noodles", /\b(rice|noodles?|vermicelli|pasta|spaghetti|couscous|macaroni)\b/i],
  ["Pantry", /\b(salt|sugar|flour|oil|peppercorns?|bay lea(f|ves)|broth|stock|bouillon|cornstarch|coconut milk|canned|beans|lentils|spices?|paprika|cumin|vanilla|baking|oats)\b/i],
  ["Drinks", /\b(juice|coffee|tea|water|pop|soda)\b/i],
  ["Household", /\b(paper towels?|toilet paper|detergent|soap|dish|garbage bags?|foil|wrap)\b/i],
];
export function guessAisle(name) {
  for (const [a, re] of AISLE_WORDS) if (re.test(name || "")) return a;
  return "";
}

// Deal status on a given day: "expired" (ended before today), "upcoming" (starts after today), else "current".
export function dealStatus(d, today) {
  if (d.sale_end && d.sale_end < today) return "expired";
  if (d.sale_start && d.sale_start > today) return "upcoming";
  return "current";
}
// Annotate findings; the best one is the cheapest current finding. beats_target when price <= the item's target.
export function annotateDeals(findings, target, today) {
  const out = findings.map((d) => ({ ...d, status: dealStatus(d, today), best: false }));
  const cur = out.filter((d) => d.status === "current").sort((a, b) => a.price - b.price || (b.found_at || "").localeCompare(a.found_at || ""));
  const best = cur[0] || null;
  if (best) best.best = true;
  const order = { current: 0, upcoming: 1, expired: 2 };
  out.sort((a, b) => order[a.status] - order[b.status] || a.price - b.price);
  return {
    findings: out,
    best: best ? { id: best.id, store: best.store, price: best.price, beats_target: target !== null && target !== undefined ? best.price <= target : null, saves: target !== null && target !== undefined ? roundQty(target - best.price) : null } : null,
  };
}
