// Tiny local web server for the URL-import tests and screenshots (serves fixtures/ on 127.0.0.1:8799).
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
const PORT = +(process.env.FIXTURE_PORT || 8799);
// 64x48 PNG made on the fly (a plain colour block) so the photo path is exercised without any outside image.
import { deflateSync, crc32 } from "node:zlib";
function png(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = rgb[0] + (x % 16); raw[o + 1] = rgb[1] + (y % 16); raw[o + 2] = rgb[2]; }
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td) >>> 0); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
export function startFixtureServer() {
  const srv = createServer((req, res) => {
    const p = new URL(req.url, "http://x").pathname;
    if (p === "/fixture-photo.png") { res.writeHead(200, { "Content-Type": "image/png" }); return res.end(png(640, 480, [200, 120, 60])); }
    const f = new URL("../fixtures" + p, import.meta.url);
    if (!p.endsWith(".html") || !existsSync(f)) { res.writeHead(404); return res.end("nope"); }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(readFileSync(f));
  });
  return new Promise((r) => srv.listen(PORT, "127.0.0.1", () => r(srv)));
}
export const FIXTURE_BASE = `http://127.0.0.1:${PORT}`;
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) startFixtureServer().then(() => console.log("fixtures on " + FIXTURE_BASE));
