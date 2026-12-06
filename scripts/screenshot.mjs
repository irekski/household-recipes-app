// Seeds the demo recipes + a sample grocery list into a LOCAL dev server and takes docs/*.png (sample data only).
// Usage: bash tests/fresh-dev.sh && CHROME_PATH=/usr/bin/google-chrome node scripts/screenshot.mjs
import puppeteer from "puppeteer-core";
import { readFileSync, mkdirSync } from "node:fs";
const BASE = process.env.BASE || "http://127.0.0.1:8788";
const dv = Object.fromEntries(readFileSync(new URL("../.dev.vars", import.meta.url), "utf8").trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const demo = JSON.parse(readFileSync(new URL("../fixtures/demo-recipes.json", import.meta.url), "utf8"));
const B = async (method, p, body) => {
  const r = await fetch(BASE + p, { method, headers: { Authorization: "Bearer " + dv.BOT_TOKEN, "X-Bot-Name": "Demo", "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw new Error(p + ": " + j.error); return j;
};
await B("POST", "/api/recipes/import", demo);
const add = (b) => B("POST", "/api/grocery", b).then((j) => j.item);
await B("POST", "/api/grocery/from-recipe", { recipe_id: "squash-coconut-stew", store: "Green Basket", pick: [0, 1, 2, 3] });
await B("POST", "/api/grocery/from-recipe", { recipe_id: "braised-pork", store: "Harvest Co", run: "big" });
const eggs = await add({ name: "eggs", qty: 30, unit: "", store: "Bulk Depot", run: "big", target_price: 9.99 });
await add({ name: "whole milk", qty: 4, unit: "L", store: "Bulk Depot", run: "big" });
const bananas = await add({ name: "bananas", qty: 1, unit: "bunch", store: "Corner Mart" });
await add({ name: "paper towels", qty: 1, unit: "pack", store: "MegaMart", run: "big", target_price: 19.97 });
await B("POST", `/api/grocery/${eggs.id}/deals`, { store: "Bulk Depot", location: "Ashmead (North)", price: 8.79, regular_price: 9.49, sale_start: "2026-11-10", sale_end: "2099-11-23", note: "30 pack" });
await B("PATCH", "/api/grocery/" + bananas.id, { checked: true });
mkdirSync("docs", { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await page.evaluateOnNewDocument(() => localStorage.setItem("who", "Alex"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await page.goto(BASE + "/", { waitUntil: "networkidle0" });
await page.type("#password", dv.RECIPES_PASSWORD);
await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0" }), page.click("#login-form button")]);
await page.goto(BASE + "/#recipes", { waitUntil: "networkidle0" }); await page.waitForSelector(".card"); await sleep(600);
await page.screenshot({ path: "docs/screenshot-recipes.png" });
await page.goto(BASE + "/#recipe/squash-coconut-stew", { waitUntil: "networkidle0" }); await page.waitForSelector("#delbtn"); await sleep(600);
await page.screenshot({ path: "docs/screenshot-recipe.png" });
await page.goto(BASE + "/#grocery", { waitUntil: "networkidle0" }); await sleep(900);
await page.screenshot({ path: "docs/screenshot-grocery.png" });
await browser.close();
