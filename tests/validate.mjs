// Unit tests: import validation (Helper's schema), qty parsing, URL-import parsing. No server needed.
import { readFileSync } from "node:fs";
import { parseImport, cleanRecipe, parseQty, formatErrors } from "../src/lib.js";
import { recipeFromHtml, parseIngredientLine, isoMinutes, checkFetchUrl } from "../src/urlimport.js";
let pass = 0, fail = 0;
const ok = (n, c, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (x ? "  (" + x + ")" : "")); };
const FILE = process.env.DEMO_RECIPES_JSON || new URL("../fixtures/demo-recipes.json", import.meta.url);
const ceb = JSON.parse(readFileSync(FILE, "utf8"));

// Helper's real file: {meta, recipes:[14]}
let r = parseImport(ceb);
ok("demo-recipes.json: 14 recipes, 0 errors", r.recipes.length === 14 && r.errors.length === 0, `${r.recipes.length} ok, ${r.errors.length} errors`);
ok("meta object ignored (no warnings about it)", !r.warnings.some((w) => w.includes("meta")));
ok("local_notes kept", r.recipes.every((x) => typeof x.local_notes === "string") && r.recipes[0].local_notes.length > 20);
ok("servings text -> number + servings_note", r.recipes[0].servings === 4 && r.recipes[0].servings_note.startsWith("4 (with leftovers)"));
ok("servings with no number -> null + note (sticky rice)", (() => { const p = r.recipes.find((x) => x.id === "sticky-rice-packets"); return p.servings === null && /packets/.test(p.servings_note); })());
ok("null qty + 'to taste' unit accepted", r.recipes[0].ingredients.some((i) => i.qty === null && i.unit === "to taste"));
ok("bare array accepted", parseImport(ceb.recipes).recipes.length === 14);

// Errors are clear and all-or-nothing
const bad = [
  { id: "ok-one", name: "Fine", ingredients: [], steps: [] },
  { name: "No id", ingredients: [] },
  { id: "bad id!", name: "x", ingredients: [] },
  { id: "q", name: "Q", ingredients: [{ item: "rice", qty: "lots" }] },
  { id: "s", name: "S", servings: 0, ingredients: [] },
  { id: "u", name: "U", ingredients: [], source_url: "javascript:alert(1)" },
  { id: "ok-one", name: "Dup", ingredients: [] },
  { id: "t", name: "", ingredients: "rice" },
];
r = parseImport(bad);
const msg = formatErrors(r.errors);
ok("missing id reported", /#1: id is required/.test(msg), msg.split("\n")[0]);
ok("bad id reported", /#2 \(bad id!\): id must be/.test(msg));
ok("bad qty reported with hint", /ingredients\[0\]\.qty must be a number/.test(msg) && /to taste/.test(msg));
ok("servings 0 reported", /servings must be/.test(msg));
ok("javascript: link refused", /source_url must be an http/.test(msg));
ok("duplicate id reported", /duplicate id/.test(msg));
ok("empty name + non-list ingredients reported", /#7 \(t\): name is required/.test(msg) && /ingredients must be a list/.test(msg));
ok("not a list -> clear error", /JSON array/.test(formatErrors(parseImport({ foo: 1 }).errors)));
ok("over 500 refused", /at most 500/.test(formatErrors(parseImport(Array.from({ length: 501 }, (_, i) => ({ id: "r" + i, name: "x", ingredients: [] }))).errors)));
ok("unknown field is a warning, not an error", (() => { const x = parseImport([{ id: "w", name: "W", ingredients: [], colour: "red" }]); return x.errors.length === 0 && x.warnings[0].includes("colour"); })());

// qty
ok("parseQty fractions", parseQty("1/2") === 0.5 && parseQty("1 1/2") === 1.5 && parseQty("½") === 0.5 && parseQty("1½") === 1.5 && parseQty(2) === 2 && parseQty("") === null && Number.isNaN(parseQty("some")));
ok("cleanRecipe without id makes one from the name", cleanRecipe({ name: "Chicken Stew!", ingredients: [] }, { requireId: false }).recipe.id === "chicken-stew");

// URL import parsing
const page = readFileSync(new URL("../fixtures/recipe-page.html", import.meta.url), "utf8");
const u = recipeFromHtml(page, "https://example.test/ginger-soup");
ok("JSON-LD @graph Recipe found", u.draft.name === "Ginger Chicken Soup (test page)");
ok("yield, time, tags", u.draft.servings === 4 && u.draft.time_min === 45 && u.draft.tags.includes("Homestyle") && u.draft.tags.includes("ginger"));
ok("ingredients parsed", u.draft.ingredients.length === 10 && u.draft.ingredients[0].qty === 1 && u.draft.ingredients[0].unit === "kg" && u.draft.ingredients[0].item === "chicken thighs" && u.draft.ingredients[0].note === "bone-in");
ok("1 1/2 L water", (() => { const w = u.draft.ingredients[6]; return w.qty === 1.5 && w.unit === "L" && w.item === "water"; })());
ok("HowToSection steps flattened, entities decoded", u.draft.steps.length === 6 && u.draft.steps[1].includes("sauté"));
ok("image made absolute", u.image_url === "https://example.test/fixture-photo.png");
let e1 = ""; try { recipeFromHtml(readFileSync(new URL("../fixtures/no-recipe.html", import.meta.url), "utf8"), "https://x.test"); } catch (e) { e1 = e.message; }
ok("page without Recipe -> clear error", /no recipe in it/.test(e1), e1);
let e2 = ""; try { recipeFromHtml("<html><body>hi</body></html>", "https://x.test"); } catch (e) { e2 = e.message; }
ok("page without JSON-LD -> clear error", /no recipe data/.test(e2));
ok("ingredient line without amount", parseIngredientLine("salt and pepper to taste").qty === null);
ok("isoMinutes", isoMinutes("PT1H15M") === 75 && isoMinutes("P0DT45M") === 45 && isoMinutes("nope") === null);
const blocked = ["http://localhost/x", "http://127.0.0.1/", "http://10.1.2.3/", "http://192.168.0.5/", "ftp://example.com/", "http://user:pw@example.com/", "http://intranet/"].filter((x) => { try { checkFetchUrl(x); return false; } catch { return true; } });
ok("private/odd URLs refused", blocked.length === 7, blocked.length + "/7");
ok("public URL allowed", (() => { try { checkFetchUrl("https://www.example.com/recipe"); return true; } catch { return false; } })());

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
