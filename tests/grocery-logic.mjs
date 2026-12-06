// Unit tests: adding recipe ingredients to the list by name, deal status / best deal, scaling, aisle guesses.
import { planAddNames, itemKey, annotateDeals, scaleIngredients, guessAisle } from "../src/lib.js";
let pass = 0, fail = 0;
const ok = (n, c, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + n + (x ? "  (" + x + ")" : "")); };

const existing = [
  { id: "a", name: "Eggs", qty: 2, unit: "", checked: false, sources: [{ recipe_id: "r1", recipe_name: "Torta", qty: 2, unit: "" }] },
  { id: "b", name: "garlic", qty: 3, unit: "cloves", checked: false, sources: [] },
  { id: "c", name: "Rice", qty: 1, unit: "kg", checked: true, sources: [] },
  { id: "d", name: "tomatoes", qty: null, unit: "", checked: false, sources: [] },
];
const picked = [{ item: "egg", qty: 3, unit: "" }, { item: "Garlic, minced", qty: 2, unit: "cloves" }, { item: "rice", qty: 2, unit: "kg" }, { item: "onions", qty: 1, unit: "" }, { item: " Onion ", qty: 1, unit: "" }, { item: "tomato", qty: 2, unit: "" }, { item: "coconut milk", qty: 400, unit: "ml" }];
const p = planAddNames(existing, picked, { id: "r2", name: "Eggplant omelette" });
ok("unchecked eggs/egg skipped, not merged", p.skipped.some((x) => x.id === "a") && !p.inserts.some((i) => /egg/i.test(i.name)));
ok("garlic (prep note dropped) skipped", p.skipped.some((x) => x.id === "b"));
ok("tomato matches tomatoes on the list", p.skipped.some((x) => x.id === "d"));
ok("checked-off rice is un-checked, not duplicated", p.unchecked.length === 1 && p.unchecked[0].id === "c" && !p.inserts.some((i) => /rice/i.test(i.name)));
ok("un-checked item lists the recipe as a source", p.unchecked[0].sources.some((s) => s.recipe_id === "r2"));
ok("onions + Onion inside the pick collapse to one", p.inserts.filter((i) => /onion/i.test(i.name)).length === 1);
ok("inserts are names only", p.inserts.length === 2 && p.inserts.every((i) => !("qty" in i) && !("unit" in i)) && p.inserts.some((i) => i.name === "coconut milk"));
ok("counts: 2 added, 3 skipped, 1 back", p.inserts.length === 2 && p.skipped.length === 3 && p.unchecked.length === 1);
ok("simple plurals", itemKey("Onions") === itemKey("onion") && itemKey("tomatoes") === "tomato" && itemKey("berries") === "berry" && itemKey("green onions") === "green onion" && itemKey("dishes") === "dish");
ok("words ending in s that aren't plurals stay", itemKey("asparagus") === "asparagus" && itemKey("bok choy") === "bok choy" && itemKey("glass") === "glass");
ok("checked + unchecked copies -> skip (unchecked wins)", planAddNames([{ id: "x", name: "salt", checked: true }, { id: "y", name: "Salt", checked: false }], [{ item: "salt" }], null).skipped[0].id === "y");

const today = "2026-11-15";
const f = [
  { id: "1", store: "Harvest Co", price: 3.99, sale_start: "2026-11-13", sale_end: "2026-11-19", found_at: "x" },
  { id: "2", store: "Corner Mart", price: 2.99, sale_start: "2026-11-01", sale_end: "2026-11-10", found_at: "x" },
  { id: "3", store: "Valley Foods", price: 3.49, sale_start: null, sale_end: null, found_at: "x" },
  { id: "4", store: "MegaMart", price: 1.99, sale_start: "2026-11-20", sale_end: "2026-11-26", found_at: "x" },
];
const a = annotateDeals(f, 3.5, today);
ok("best = cheapest current (Valley Foods 3.49), not expired or upcoming", a.best.id === "3" && a.findings.find((x) => x.id === "3").best);
ok("beats target 3.50", a.best.beats_target === true && a.best.saves === 0.01);
ok("expired + upcoming flagged", a.findings.find((x) => x.id === "2").status === "expired" && a.findings.find((x) => x.id === "4").status === "upcoming");
ok("expired sorted last", a.findings[a.findings.length - 1].id === "2");
ok("no target -> beats_target null", annotateDeals(f, null, today).best.beats_target === null);
ok("sale ending today is still current", annotateDeals([{ id: "z", store: "X", price: 1, sale_end: today }], null, today).best.id === "z");
ok("over target -> false", annotateDeals(f, 3, today).best.beats_target === false);


const sc = scaleIngredients([{ item: "pork", qty: 500, unit: "g" }, { item: "salt", qty: null, unit: "to taste" }], 3, 6);
ok("scale 3 -> 6 doubles, null stays null", sc[0].qty === 1000 && sc[1].qty === null);
ok("scale to 1.5 servings", scaleIngredients([{ item: "x", qty: 1, unit: "" }], 3, 1.5)[0].qty === 0.5);
ok("aisle guesses", guessAisle("pork belly") === "Meat" && guessAisle("soy sauce") === "Sauces & condiments" && guessAisle("bok choy") === "Produce" && guessAisle("mystery") === "");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
