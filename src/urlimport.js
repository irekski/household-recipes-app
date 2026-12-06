// URL import: fetch a recipe page server-side and read its schema.org Recipe JSON-LD.
// The result is a DRAFT for the review screen; nothing is saved here.
import { parseQty, slugify } from "./lib.js";

const UNITS = ["cups", "cup", "c", "tablespoons", "tablespoon", "tbsp", "tbs", "tbsps", "teaspoons", "teaspoon", "tsp", "tsps", "grams", "gram", "g", "kilograms", "kilogram", "kg", "kilos", "kilo", "pounds", "pound", "lbs", "lb", "ounces", "ounce", "oz", "millilitres", "milliliters", "ml", "litres", "liters", "litre", "liter", "l", "cloves", "clove", "pieces", "piece", "pcs", "pc", "cans", "can", "bunches", "bunch", "thumbs", "thumb", "stalks", "stalk", "slices", "slice", "packs", "pack", "packets", "packet", "pinch", "dash", "sprigs", "sprig", "heads", "head", "inch", "inches", "whole", "large", "medium", "small"];
const UNIT_RE = new RegExp("^(" + UNITS.map((u) => u.replace(/\./g, "\\.")).join("|") + ")\\.?\\s+(?:of\\s+)?", "i");
const QTY_RE = /^((?:\d+\s+)?\d+\s*\/\s*\d+|\d+(?:\.\d+)?(?:\s*[¼½¾⅓⅔⅛])?|[¼½¾⅓⅔⅛])(?:\s*(?:-|–|to)\s*(?:\d+(?:\.\d+)?|\d+\s*\/\s*\d+))?\s*/;

const NAMED = { eacute: "é", egrave: "è", ecirc: "ê", aacute: "á", agrave: "à", ntilde: "ñ", ccedil: "ç", oacute: "ó", uacute: "ú", iacute: "í", deg: "°", frac12: "½", frac14: "¼", frac34: "¾", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", hellip: "…", times: "×" };
const decode = (s) => String(s ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;|&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&([a-z]+);/gi, (m, n) => NAMED[n] ?? m).replace(/\s+/g, " ").trim();

// "1 1/2 cups long grain rice, rinsed" -> {qty: 1.5, unit: "cups", item: "long grain rice", note: "rinsed"}
export function parseIngredientLine(line) {
  let s = decode(line);
  const out = { item: s, qty: null, unit: "" };
  const m = s.match(QTY_RE);
  if (m) {
    const q = parseQty(m[1].replace(/\s*\/\s*/g, "/"));
    if (!Number.isNaN(q) && q !== null) { out.qty = q; s = s.slice(m[0].length); }
  }
  const u = s.match(UNIT_RE);
  if (u && out.qty !== null) { out.unit = u[1]; s = s.slice(u[0].length); }
  const paren = s.match(/^\([^)]*\)\s*/); // "(400 ml) can coconut milk" style asides stay in the note
  let note = "";
  if (paren) { note = paren[0].trim().replace(/^\(|\)$/g, ""); s = s.slice(paren[0].length); }
  const comma = s.indexOf(",");
  if (comma > 0) { note = [note, s.slice(comma + 1).trim()].filter(Boolean).join("; "); s = s.slice(0, comma); }
  out.item = s.trim().slice(0, 120) || decode(line).slice(0, 120);
  if (note) out.note = note.slice(0, 120);
  return out;
}

// ISO 8601 duration ("PT1H15M") -> minutes, or null.
export function isoMinutes(d) {
  if (typeof d !== "string") return null;
  const m = d.match(/^P(?:(\d+)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+)S)?)?$/i);
  if (!m) return null;
  const n = (+m[1] || 0) * 1440 + (+m[2] || 0) * 60 + (+m[3] || 0) + Math.round((+m[4] || 0) / 60);
  return n > 0 ? Math.round(n) : null;
}

function typeIs(node, t) {
  const ty = node && node["@type"];
  return Array.isArray(ty) ? ty.some((x) => String(x).toLowerCase() === t) : String(ty || "").toLowerCase() === t;
}
function findRecipe(node, depth = 0) {
  if (!node || depth > 6) return null;
  if (Array.isArray(node)) { for (const n of node) { const r = findRecipe(n, depth + 1); if (r) return r; } return null; }
  if (typeof node !== "object") return null;
  if (typeIs(node, "recipe")) return node;
  for (const k of ["@graph", "mainEntity", "mainEntityOfPage", "itemListElement", "item"]) { const r = findRecipe(node[k], depth + 1); if (r) return r; }
  return null;
}
function flattenSteps(ins, out = []) {
  if (!ins) return out;
  if (typeof ins === "string") { decode(ins).split(/\n+|(?<=\.)\s+(?=\d+\.\s)/).map((x) => x.trim()).filter(Boolean).forEach((x) => out.push(x)); return out; }
  if (Array.isArray(ins)) { ins.forEach((x) => flattenSteps(x, out)); return out; }
  if (typeof ins === "object") {
    if (typeIs(ins, "howtosection")) { if (ins.name) out.push("— " + decode(ins.name) + " —"); return flattenSteps(ins.itemListElement, out); }
    const t = decode(ins.text || ins.name || "");
    if (t) out.push(t);
  }
  return out;
}
const asList = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : typeof v === "string" ? v.split(",") : [v]);
function imageUrl(img) {
  if (!img) return "";
  if (typeof img === "string") return img;
  if (Array.isArray(img)) return imageUrl(img[0]);
  return img.url || img.contentUrl || "";
}

// Parse a page's HTML. Returns { draft, image_url } or throws Error with a user-facing message.
export function recipeFromHtml(html, pageUrl) {
  const blocks = [...String(html).matchAll(/<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  let rec = null;
  for (const b of blocks) {
    let j;
    try { j = JSON.parse(b.trim()); } catch { try { j = JSON.parse(b.trim().replace(/[\u0000-\u001f]+/g, " ")); } catch { continue; } }
    rec = findRecipe(j);
    if (rec) break;
  }
  if (!rec) throw new Error(blocks.length ? "This page has structured data, but no recipe in it. Add the recipe by hand; the link is kept as the source." : "This page has no recipe data we can read (no schema.org Recipe). Add it by hand; the link is kept as the source.");
  const name = decode(rec.name || rec.headline || "").slice(0, 120);
  const yieldRaw = Array.isArray(rec.recipeYield) ? rec.recipeYield.find((y) => /\d/.test(String(y))) ?? rec.recipeYield[0] : rec.recipeYield;
  const servings = (() => { const m = String(yieldRaw ?? "").match(/\d+/); const n = m ? +m[0] : null; return n && n <= 100 ? n : null; })();
  const time = isoMinutes(rec.totalTime) ?? (((isoMinutes(rec.prepTime) || 0) + (isoMinutes(rec.cookTime) || 0)) || null);
  const tags = [...asList(rec.recipeCuisine), ...asList(rec.recipeCategory), ...asList(rec.keywords)].map((t) => decode(t).slice(0, 40)).filter(Boolean);
  const seen = new Set();
  const draft = {
    id: slugify(name),
    name,
    region: decode(asList(rec.recipeCuisine)[0] || "").slice(0, 60),
    description: decode(rec.description || "").slice(0, 2000),
    servings,
    time_min: time && time <= 2880 ? time : null,
    ingredients: asList(rec.recipeIngredient || rec.ingredients).map(parseIngredientLine).filter((i) => i.item).slice(0, 100),
    steps: flattenSteps(rec.recipeInstructions).map((s) => s.slice(0, 2000)).slice(0, 100),
    tags: tags.filter((t) => !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase())).slice(0, 12),
    source_url: pageUrl,
    serving_tip: "",
  };
  const warnings = [];
  if (!draft.name) warnings.push("No title found.");
  if (!draft.ingredients.length) warnings.push("No ingredients found.");
  if (!draft.steps.length) warnings.push("No steps found.");
  let img = imageUrl(rec.image);
  try { img = img ? new URL(img, pageUrl).toString() : ""; } catch { img = ""; }
  return { draft, image_url: img, warnings };
}

// Block obvious internal targets. (Workers can't reach private networks anyway; this is belt and braces.)
export function checkFetchUrl(raw, allowLocal = false) {
  let u;
  try { u = new URL(String(raw || "").trim()); } catch { throw new Error("That isn't a link. Paste the full address, starting with https://"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Only http(s) links can be imported.");
  if (u.username || u.password) throw new Error("Links with a username or password can't be imported.");
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const local = h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h === "::1" || /^f[cd]/.test(h) || /^fe80/.test(h) || !h.includes(".") && !h.includes(":");
  if (local && !allowLocal) throw new Error("That address is on a private network and can't be imported.");
  return u;
}

async function readCapped(res, max) {
  const reader = res.body.getReader();
  const chunks = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel(); throw new Error("too-big"); }
    chunks.push(value);
  }
  const out = new Uint8Array(n); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
}

export async function importFromUrl(raw, { allowLocal = false } = {}) {
  const u = checkFetchUrl(raw, allowLocal);
  let res;
  try {
    res = await fetch(u.toString(), { redirect: "follow", headers: { "User-Agent": "household-recipes/1.0 (private recipe box; recipe import)", Accept: "text/html,application/xhtml+xml" }, signal: AbortSignal.timeout(10000) });
  } catch (e) { throw new Error("Couldn't reach that page (" + (e.name === "TimeoutError" ? "it took too long" : "network error") + "). Check the link or add the recipe by hand."); }
  if (!res.ok) throw new Error(`The page answered ${res.status}. Check the link or add the recipe by hand.`);
  if (res.url) checkFetchUrl(res.url, allowLocal);
  const ct = res.headers.get("content-type") || "";
  if (ct && !/html|xml/i.test(ct)) throw new Error("That link isn't a web page (it's " + ct.split(";")[0] + ").");
  let html;
  try { html = new TextDecoder().decode(await readCapped(res, 3 * 1024 * 1024)); } catch { throw new Error("That page is too big to read (over 3 MB)."); }
  const out = recipeFromHtml(html, res.url || u.toString());
  // Photo: fetched here (the app's CSP only shows same-origin/data images) and resized in the browser before saving.
  out.image_data = null;
  if (out.image_url) {
    try {
      const iu = checkFetchUrl(out.image_url, allowLocal);
      const ir = await fetch(iu.toString(), { signal: AbortSignal.timeout(8000), headers: { Accept: "image/*" } });
      const it = (ir.headers.get("content-type") || "").split(";")[0];
      if (ir.ok && /^image\/(jpeg|png|webp|gif)$/.test(it)) {
        const bytes = await readCapped(ir, 4 * 1024 * 1024);
        let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        out.image_data = `data:${it};base64,${btoa(bin)}`;
      }
    } catch { out.warnings.push("The photo couldn't be loaded; add one by hand if you like."); }
  }
  return out;
}
