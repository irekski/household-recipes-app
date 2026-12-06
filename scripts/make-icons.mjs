// Generates the generic app icons into src/ui/icons/ using headless Chrome (puppeteer-core).
// Usage: CHROME_PATH=/usr/bin/google-chrome node scripts/make-icons.mjs
import puppeteer from "puppeteer-core";
import { mkdirSync, writeFileSync } from "node:fs";
const svg = (pad) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="#1f5e43"/>
<g transform="translate(${pad} ${pad}) scale(${(512 - 2 * pad) / 512})" fill="none" stroke="#fbf7f0" stroke-width="22" stroke-linecap="round" stroke-linejoin="round">
<path d="M120 240h272v70a90 90 0 0 1-90 90H210a90 90 0 0 1-90-90z"/><path d="M96 240h320"/><path d="M60 270h60M392 270h60"/>
<path d="M220 200c-20-30 20-40 0-70M292 200c-20-30 20-40 0-70"/></g></svg>`;
const sizes = [["icon-192.png", 192, 0], ["icon-512.png", 512, 0], ["icon-maskable-512.png", 512, 70], ["apple-touch-icon.png", 180, 0], ["favicon-32.png", 32, 0], ["favicon-16.png", 16, 0]];
mkdirSync("src/ui/icons", { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage();
for (const [name, px, pad] of sizes) {
  await page.setViewport({ width: px, height: px });
  await page.setContent(`<body style="margin:0">${svg(pad).replace("<svg ", `<svg width="${px}" height="${px}" `)}</body>`);
  writeFileSync("src/ui/icons/" + name, await page.screenshot({ type: "png", clip: { x: 0, y: 0, width: px, height: px } }));
}
await browser.close();
