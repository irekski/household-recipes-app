// Our Kitchen browser app. Plain JS, bundled by build.mjs. Layout patterns only (tabs, check-off, store/aisle
// grouping, deal badges, cook mode); all code and styling here are this app's own.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const view = $("#view");
const state = { recipes: null, tags: [], grocery: null, version: null, pending: 0, me: null, filter: { q: "", tags: [] }, gfilter: { toBuy: false, run: "" } };
const who = () => localStorage.getItem("who") || "";
const initials = (s) => String(s || "").replace(/\(bot\)/, "").trim().split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

async function api(method, path, body) {
  const write = method !== "GET";
  if (write) state.pending++;
  try {
    const r = await fetch(path, { method, headers: { "Content-Type": "application/json", "X-Requested-With": "recipes-app", "X-Who": who() }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status === 401) { location.reload(); throw new Error("Signed out"); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || "Something went wrong (" + r.status + ")"); e.data = j; e.status = r.status; throw e; }
    return j;
  } finally { if (write) state.pending--; }
}

// ---------- formatting ----------
const FR = [[0.125, "⅛"], [0.25, "¼"], [1 / 3, "⅓"], [0.5, "½"], [2 / 3, "⅔"], [0.75, "¾"]];
function fmtQty(q) {
  if (q === null || q === undefined || q === "") return "";
  const w = Math.floor(q), f = q - w;
  if (f < 0.02) return String(w);
  for (const [v, s] of FR) if (Math.abs(f - v) < 0.03) return (w ? w : "") + s;
  return String(Math.round(q * 100) / 100);
}
const amount = (i) => [fmtQty(i.qty), i.unit].filter(Boolean).join(" ");
const money = (n) => (n === null || n === undefined ? "" : "$" + Number(n).toFixed(2));
const mins = (n) => (!n ? "" : n < 60 ? n + " min" : Math.floor(n / 60) + " h" + (n % 60 ? " " + (n % 60) + " min" : ""));
const shortDate = (d) => (d ? new Date(d + "T12:00:00").toLocaleDateString("en-CA", { month: "short", day: "numeric" }) : "");
const hash = (s) => [...String(s)].reduce((a, c) => Math.imul(a ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);
function thumb(r, cls = "thumb") {
  if (r.has_photo) return `<div class="${cls}"><img alt="" loading="lazy" src="/api/recipes/${encodeURIComponent(r.id)}/photo?v=${encodeURIComponent(r.updated_at || "")}"></div>`;
  return `<div class="${cls} m${hash(r.name) % 6}" aria-hidden="true">${esc((r.name || "?").trim()[0].toUpperCase())}</div>`;
}

// ---------- toast + sheet ----------
let toastTimer;
function toast(msg, action, fn, ms = 6000) {
  const t = $("#toast");
  t.innerHTML = `<span>${esc(msg)}</span>` + (action ? `<button type="button">${esc(action)}</button>` : "");
  t.hidden = false;
  if (action) t.querySelector("button").onclick = () => { t.hidden = true; fn(); };
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), ms);
}
const sheet = $("#sheet");
function openSheet(html, onMount) {
  $("#sheet-body").innerHTML = `<div class="grab" aria-hidden="true"></div>` + html;
  if (!sheet.open) sheet.showModal();
  $$("[data-close]", sheet).forEach((b) => (b.onclick = () => sheet.close()));
  onMount && onMount($("#sheet-body"));
}
sheet.addEventListener("click", (e) => { if (e.target === sheet) sheet.close(); });
function confirmSheet({ title, body, ok, danger }) {
  return new Promise((res) => {
    openSheet(`<div class="sheet-h"><h2 id="sheet-title">${esc(title)}</h2></div><p>${body}</p>
      <div class="sheet-actions"><button class="btn" data-no>Cancel</button><button class="btn ${danger ? "danger solid" : "primary"}" data-yes>${esc(ok)}</button></div>`, (el) => {
      $("[data-no]", el).onclick = () => { sheet.close(); res(false); };
      $("[data-yes]", el).onclick = () => { sheet.close(); res(true); };
    });
    sheet.addEventListener("close", () => res(false), { once: true });
  });
}
function pickWho(force) {
  if (who() && !force) return;
  openSheet(`<div class="sheet-h"><h2 id="sheet-title">Who's using this phone?</h2></div>
    <p class="muted">Shown as initials on items you add. You can change it any time from the top right.</p>
    <div class="sheet-actions">${["Alex", "Sam"].map((n) => `<button class="btn primary" data-n="${n}">${n}</button>`).join("")}</div>`, (el) => {
    $$("[data-n]", el).forEach((b) => (b.onclick = () => { localStorage.setItem("who", b.dataset.n); sheet.close(); route(); }));
  });
}
const header = (title, { back, right = "" } = {}) => `<header class="ph">${back ? `<a class="btn ghost icon-btn back" href="${back}" aria-label="Back">&#8592;</a>` : `<img class="app-icon ph-icon" src="/icons/icon-192.png" width="32" height="32" alt="">`}<h1>${esc(title)}</h1>${right}<button class="who-chip" data-who title="Who's using this phone">${esc(initials(who()) || "?")}</button></header>`;
function wireHeader() { const b = $("[data-who]", view); if (b) b.onclick = () => pickWho(true); }

// ---------- data ----------
async function loadRecipes() { const j = await api("GET", "/api/recipes"); state.recipes = j.recipes; state.tags = j.tags; state.deletedCount = j.deleted_count; return j; }
async function loadGrocery() { const j = await api("GET", "/api/grocery"); state.grocery = j; state.version = j.version; return j; }

// ---------- router ----------
let current = "";
async function route() {
  const h = decodeURIComponent(location.hash.slice(1)) || "recipes";
  const [page, id, sub] = h.split("/");
  current = page;
  if (sheet.open) sheet.close();
  if (!$("#cook").hidden && page !== "cook") closeCook();
  $$(".tabbar a").forEach((a) => a.classList.toggle("on", a.dataset.tab === (["recipe", "new", "import", "deleted", "edit", "link", "history"].includes(page) ? "recipes" : page)));
  try {
    if (page === "recipes") await renderRecipes();
    else if (page === "recipe" && sub === "edit") await renderEdit(id);
    else if (page === "recipe" && sub === "history") await renderHistory(id);
    else if (page === "recipe") await renderRecipe(id);
    else if (page === "new") await renderEdit(null);
    else if (page === "link") renderLinkImport();
    else if (page === "import") renderJsonImport();
    else if (page === "deleted") await renderDeleted();
    else if (page === "grocery") await renderGrocery();
    else if (page === "plan") renderPlan();
    else location.hash = "#recipes";
  } catch (e) { view.innerHTML = header("Oops") + `<div class="banner bad">${esc(e.message)}</div><a class="btn" href="#recipes">Back to recipes</a>`; wireHeader(); }
  pickWho();
}
window.addEventListener("hashchange", () => { window.scrollTo(0, 0); route(); });

// ---------- recipes library ----------
function recipeMatches(r) {
  const q = state.filter.q.trim().toLowerCase();
  if (state.filter.tags.length && !state.filter.tags.every((t) => r.tags.map((x) => x.toLowerCase()).includes(t))) return false;
  if (!q) return true;
  return [r.name, r.region, r.description, r.tags.join(" "), (r._ing || "")].join(" ").toLowerCase().includes(q);
}
async function renderRecipes() {
  if (!state.recipes) await loadRecipes();
  const ingText = await api("GET", "/api/recipes?full=1").then((j) => new Map(j.recipes.map((r) => [r.id, r.ingredients.map((i) => i.item).join(" ")]))).catch(() => new Map());
  state.recipes.forEach((r) => (r._ing = ingText.get(r.id) || ""));
  view.innerHTML = header("Recipes") + `
    <div class="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M16.5 16.5L21 21" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg><input type="search" id="q" placeholder="Search name, ingredient or tag" value="${esc(state.filter.q)}" aria-label="Search recipes"></div>
    <div class="chips" id="tagchips"></div>
    <div id="cards"></div>
    ${state.deletedCount ? `<a class="binlink" href="#deleted">Recently deleted (${state.deletedCount})</a>` : `<a class="binlink muted small" href="#deleted">Recently deleted</a>`}
    <button class="fab" id="fab" aria-label="Add recipe">+</button>`;
  wireHeader();
  const draw = () => {
    $("#tagchips").innerHTML = state.tags.slice(0, 30).map((t) => `<button class="chip ${state.filter.tags.includes(t.tag.toLowerCase()) ? "on" : ""}" data-tag="${esc(t.tag.toLowerCase())}">${esc(t.tag)} <span class="n">${t.count}</span></button>`).join("");
    const list = state.recipes.filter(recipeMatches);
    $("#cards").innerHTML = list.length ? `<div class="grid">${list.map((r) => `<a class="card" href="#recipe/${encodeURIComponent(r.id)}">${thumb(r)}<div class="body"><div class="title">${esc(r.name)}</div><div class="meta">${[mins(r.time_min), r.tags.slice(0, 2).join(" · ")].filter(Boolean).map(esc).join(" · ")}</div></div></a>`).join("")}</div>`
      : `<div class="empty">${state.recipes.length ? "No recipes match. Try another word or clear the tags." : "No recipes yet. Tap + to add one, paste a link, or import a JSON file."}</div>`;
    $$("[data-tag]").forEach((b) => (b.onclick = () => { const t = b.dataset.tag; state.filter.tags = state.filter.tags.includes(t) ? state.filter.tags.filter((x) => x !== t) : [...state.filter.tags, t]; draw(); }));
  };
  draw();
  $("#q").oninput = (e) => { state.filter.q = e.target.value; draw(); };
  $("#fab").onclick = () => openSheet(`<div class="sheet-h"><h2 id="sheet-title">Add a recipe</h2></div>
    <div style="display:grid;gap:10px">
      <a class="btn primary wide" href="#new">Type it in</a>
      <a class="btn wide" href="#link">From a web link</a>
      <a class="btn wide" href="#import">Import a JSON file</a>
    </div>`, (el) => $$("a", el).forEach((a) => a.addEventListener("click", () => sheet.close())));
}

// ---------- recipe detail ----------
const scaleState = {}; // per recipe id: servings shown (not saved to the recipe)
function scaled(r, to) {
  if (!r.servings || !to || to === r.servings) return r.ingredients;
  return r.ingredients.map((i) => ({ ...i, qty: i.qty === null ? null : Math.round(i.qty * to / r.servings * 100) / 100 }));
}
async function renderRecipe(id) {
  const { recipe: r } = await api("GET", "/api/recipes/" + encodeURIComponent(id));
  const to = scaleState[r.id] || r.servings || null;
  const ings = scaled(r, to);
  view.innerHTML = header("", { back: "#recipes" }) + `
    ${r.has_photo ? thumb(r, "hero thumb") : ""}
    <h1 class="rd-title">${esc(r.name)}</h1>
    <div class="rd-meta">${r.region ? `<span>${esc(r.region)}</span>` : ""}${r.time_min ? `<span>&#9201; ${mins(r.time_min)}</span>` : ""}${r.servings_note || r.servings ? `<span>&#127869; ${esc(r.servings_note || r.servings + " servings")}</span>` : ""}</div>
    ${r.description ? `<p>${esc(r.description)}</p>` : ""}
    <div>${r.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>
    <div class="actions">
      <button class="btn primary" id="cookbtn">&#9654; Start cooking</button>
      <button class="btn" id="addlist">+ Add to list</button>
      <a class="btn" href="#recipe/${encodeURIComponent(r.id)}/edit" id="editbtn">&#9998; Edit</a>
    </div>
    <div class="manage"><button class="btn danger" id="delbtn">&#128465; Delete recipe</button><a class="btn" href="#recipe/${encodeURIComponent(r.id)}/history">History</a></div>
    ${r.origin === "import" && !r.edited_by_user ? `<p class="muted small">Imported. Editing it here keeps your version safe from later re-imports.</p>` : r.edited_by_user ? `<p class="muted small">Edited ${r.edited_at ? new Date(r.edited_at).toLocaleDateString("en-CA", { month: "short", day: "numeric" }) : ""}; re-imports won't overwrite it.</p>` : ""}
    <nav class="jump" aria-label="Jump to"><a href="#" data-jump="s-ing">Ingredients</a><a href="#" data-jump="s-steps">Steps</a>${r.serving_tip || r.local_notes ? `<a href="#" data-jump="s-notes">Notes</a>` : ""}</nav>
    <div class="two-col">
      <section class="section" id="s-ing">
        <h2>Ingredients <span class="muted small">(${ings.length})</span></h2>
        ${r.servings ? `<div class="scaler"><div class="stepper"><button aria-label="Fewer servings" data-s="-1">&minus;</button><output id="srv">${fmtQty(to)}</output><button aria-label="More servings" data-s="1">+</button></div>
          ${[0.5, 1, 2].map((f) => `<button class="preset ${Math.abs(to - r.servings * f) < 0.01 ? "on" : ""}" data-f="${f}">${f === 0.5 ? "½" : f}×</button>`).join("")}
          <span class="muted small">servings</span></div>` : ""}
        <ul class="ing">${ings.map((i) => `<li><span class="amt">${esc(amount(i))}</span><span>${esc(i.item)}${i.note ? ` <span class="note">${esc(i.note)}</span>` : ""}</span></li>`).join("")}</ul>
      </section>
      <section class="section" id="s-steps">
        <h2>Steps</h2>
        <ol class="steps">${r.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
      </section>
    </div>
    ${r.serving_tip || r.local_notes ? `<section class="section" id="s-notes"><h2>Notes</h2>
      ${r.serving_tip ? `<div class="note-box"><strong>Serving tip:</strong> ${esc(r.serving_tip)}</div>` : ""}
      ${r.local_notes ? `<h3 style="margin-top:14px">Shopping tips</h3><div class="note-box tips">${esc(r.local_notes)}</div>` : ""}</section>` : ""}
    ${r.source_url ? `<p class="small muted">Source: <a href="${esc(r.source_url)}" target="_blank" rel="noopener noreferrer">${esc(r.source_url.replace(/^https?:\/\/(www\.)?/, "").slice(0, 60))}</a></p>` : ""}`;
  wireHeader();
  const set = (v) => { scaleState[r.id] = Math.max(0.5, Math.round(v * 2) / 2); renderRecipe(id).then(() => $("#s-ing").scrollIntoView({ block: "start" })); };
  $$("[data-s]").forEach((b) => (b.onclick = () => set(to + +b.dataset.s)));
  $$("[data-f]").forEach((b) => (b.onclick = () => set(r.servings * +b.dataset.f)));
  $$("[data-jump]").forEach((a) => (a.onclick = (e) => { e.preventDefault(); $("#" + a.dataset.jump).scrollIntoView({ behavior: "smooth", block: "start" }); }));
  $("#cookbtn").onclick = () => openCook(r.id);
  $("#addlist").onclick = () => addFromRecipe(r, to);
  $("#delbtn").onclick = () => deleteRecipe(r);
}
async function deleteRecipe(r) {
  const yes = await confirmSheet({ title: "Delete this recipe?", body: `<strong>${esc(r.name)}</strong> goes to <em>Recently deleted</em> for 30 days. You can restore it from there, and re-imports won't bring it back.`, ok: "Delete", danger: true });
  if (!yes) return;
  await api("DELETE", "/api/recipes/" + encodeURIComponent(r.id));
  state.recipes = null;
  location.hash = "#recipes";
  toast(`Deleted ${r.name}`, "Undo", async () => { await api("POST", `/api/recipes/${encodeURIComponent(r.id)}/restore`); state.recipes = null; location.hash = "#recipe/" + encodeURIComponent(r.id); toast("Restored"); });
}

// ---------- add from recipe (ingredient picker + merge) ----------
function addFromRecipe(r, to) {
  const ings = scaled(r, to);
  const stores = state.me?.stores || ["Bulk Depot", "Harvest Co", "Green Basket", "Corner Mart", "Valley Foods", "MegaMart", "Other"];
  openSheet(`<div class="sheet-h"><h2 id="sheet-title">Add to grocery list</h2><button class="btn ghost" data-close>Close</button></div>
    <p class="muted small">${esc(r.name)}. Untick what you already have. Only the names go on the list; anything already on it is skipped, and checked-off items come back.</p>
    <div class="toolbar" style="margin:4px 0"><button class="btn sm" data-all>All</button><button class="btn sm" data-none>None</button></div>
    <ul class="pick">${ings.map((i, n) => `<li><label class="checkline"><input type="checkbox" data-i="${n}" checked> <span>${esc(i.item)}${amount(i) ? ` <span class="muted small">${esc(amount(i))}</span>` : ""}</span></label></li>`).join("")}</ul>
    <div class="row2"><div><label for="pk-store">New items go to</label><select id="pk-store"><option value="">Last store used (else Other)</option>${stores.map((s) => `<option>${esc(s)}</option>`).join("")}</select></div>
      <div><label for="pk-run">Run</label><select id="pk-run"><option value="weekly">Weekly top-up</option><option value="big">Big run</option></select></div></div>
    <div class="sheet-actions"><button class="btn primary" id="pk-go">Add to list</button></div>`, (el) => {
    const count = () => { const n = $$("[data-i]:checked", el).length; $("#pk-go", el).textContent = n ? `Add ${n} item${n === 1 ? "" : "s"}` : "Pick at least one"; $("#pk-go", el).disabled = !n; };
    $$("[data-i]", el).forEach((c) => (c.onchange = count)); count();
    $("[data-all]", el).onclick = () => { $$("[data-i]", el).forEach((c) => (c.checked = true)); count(); };
    $("[data-none]", el).onclick = () => { $$("[data-i]", el).forEach((c) => (c.checked = false)); count(); };
    $("#pk-go", el).onclick = async () => {
      const pick = $$("[data-i]:checked", el).map((c) => +c.dataset.i);
      const j = await api("POST", "/api/grocery/from-recipe", { recipe_id: r.id, pick, store: $("#pk-store", el).value || undefined, run: $("#pk-run", el).value });
      sheet.close(); state.grocery = j.grocery; state.version = j.grocery.version;
      toast(j.summary, "View list", () => (location.hash = "#grocery"));
    };
  });
}

// ---------- add / edit recipe (also the URL-import review screen) ----------
const blank = { name: "", region: "", description: "", servings: 4, servings_note: "", time_min: null, ingredients: [{ item: "", qty: null, unit: "" }], steps: [], tags: [], source_url: "", serving_tip: "", local_notes: "" };
async function renderEdit(id, draft, opts = {}) {
  const r = id ? (await api("GET", "/api/recipes/" + encodeURIComponent(id))).recipe : { ...blank, ...(draft || {}) };
  const title = id ? "Edit recipe" : opts.review ? "Review import" : "New recipe";
  let photo = null; // {data} once picked
  view.innerHTML = header(title, { back: id ? "#recipe/" + encodeURIComponent(id) : "#recipes" }) + `
    ${opts.review ? `<div class="banner">Imported from <strong>${esc((r.source_url || "").replace(/^https?:\/\/(www\.)?/, "").split("/")[0])}</strong>. Check the title, amounts and steps, fix anything odd, then save. Nothing is saved yet.${opts.warnings?.length ? `<br><span class="small">${opts.warnings.map(esc).join(" ")}</span>` : ""}</div>` : ""}
    ${opts.manualFromLink ? `<div class="banner bad">${esc(opts.manualFromLink)}</div>` : ""}
    <form id="rf" class="form-card" novalidate>
      <label for="f-name">Name</label><input type="text" id="f-name" required value="${esc(r.name)}">
      <div class="photo-pick" style="margin-top:12px"><div id="f-photo-prev">${thumb({ ...r, name: r.name || "?" }, "thumb")}</div>
        <div><label class="btn sm" for="f-photo" style="margin:0">${r.has_photo ? "Change photo" : "Add photo"}</label><input type="file" id="f-photo" accept="image/*" hidden>
        ${r.has_photo ? `<button type="button" class="btn ghost sm" id="f-photo-del">Remove</button>` : ""}<div class="muted small">Shrunk on this phone to 800 px before upload.</div></div></div>
      <div class="row2"><div><label for="f-servings">Servings</label><input type="number" id="f-servings" min="1" max="100" inputmode="numeric" value="${r.servings ?? ""}"></div>
        <div><label for="f-time">Time (min)</label><input type="number" id="f-time" min="0" max="2880" inputmode="numeric" value="${r.time_min ?? ""}"></div></div>
      <label for="f-snote">Serving note <span class="muted small">(optional)</span></label><input type="text" id="f-snote" value="${esc(r.servings_note)}" placeholder="4 (with leftovers)">
      <label for="f-region">Region</label><input type="text" id="f-region" value="${esc(r.region)}" placeholder="e.g. Mediterranean">
      <label for="f-desc">Description</label><textarea id="f-desc" rows="3">${esc(r.description)}</textarea>
      <label>Ingredients <span class="muted small">(amount · unit · item)</span></label>
      <div id="f-ings"></div>
      <button type="button" class="btn sm" id="f-addi">+ Ingredient</button>
      <label for="f-steps">Steps <span class="muted small">(one per line)</span></label><textarea id="f-steps" rows="8">${esc(r.steps.join("\n"))}</textarea>
      <label for="f-tags">Tags <span class="muted small">(comma separated)</span></label><input type="text" id="f-tags" value="${esc(r.tags.join(", "))}" placeholder="Demo, soup, quick">
      <label for="f-tip">Serving tip</label><textarea id="f-tip" rows="2">${esc(r.serving_tip)}</textarea>
      <label for="f-local">Shopping tips</label><textarea id="f-local" rows="3">${esc(r.local_notes)}</textarea>
      <label for="f-src">Source link</label><input type="url" id="f-src" value="${esc(r.source_url)}" placeholder="https://">
      <p id="f-err" class="error" role="alert" hidden></p>
      <div class="sticky-save"><a class="btn" href="${id ? "#recipe/" + encodeURIComponent(id) : "#recipes"}">Cancel</a><button class="btn primary" type="submit">${opts.review ? "Save recipe" : "Save"}</button></div>
    </form>`;
  wireHeader();
  const ingBox = $("#f-ings");
  const addRow = (i = { item: "", qty: null, unit: "" }) => {
    const d = document.createElement("div"); d.className = "ing-row";
    d.innerHTML = `<input type="text" inputmode="decimal" placeholder="1½" aria-label="Amount" value="${esc(fmtQty(i.qty))}"><input type="text" placeholder="unit" aria-label="Unit" value="${esc(i.unit)}"><input type="text" placeholder="item" aria-label="Item" value="${esc(i.item + (i.note ? ", " + i.note : ""))}"><button type="button" class="btn ghost icon-btn" aria-label="Remove ingredient">&times;</button>`;
    d.querySelector("button").onclick = () => d.remove();
    ingBox.appendChild(d);
  };
  (r.ingredients.length ? r.ingredients : [blank.ingredients[0]]).forEach(addRow);
  $("#f-addi").onclick = () => addRow();
  if (opts.imageData) { photo = await resizeImage(opts.imageData).catch(() => null); if (photo) $("#f-photo-prev").innerHTML = `<div class="thumb"><img alt="" src="${photo.data}"></div>`; }
  $("#f-photo").onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { photo = await resizeImage(URL.createObjectURL(f)); $("#f-photo-prev").innerHTML = `<div class="thumb"><img alt="" src="${photo.data}"></div>`; }
    catch (err) { toast(err.message); }
  };
  if ($("#f-photo-del")) $("#f-photo-del").onclick = async () => { await api("DELETE", `/api/recipes/${encodeURIComponent(id)}/photo`); toast("Photo removed"); renderEdit(id); };
  $("#rf").onsubmit = async (e) => {
    e.preventDefault();
    const unfr = (s) => s.replace(/(\d)?\s*([¼½¾⅓⅔⅛])/g, (_, w, f) => (w ? w + " " : "") + { "¼": "1/4", "½": "1/2", "¾": "3/4", "⅓": "1/3", "⅔": "2/3", "⅛": "1/8" }[f]);
    const body = {
      name: $("#f-name").value, region: $("#f-region").value, description: $("#f-desc").value,
      servings: $("#f-servings").value === "" ? null : +$("#f-servings").value, servings_note: $("#f-snote").value,
      time_min: $("#f-time").value === "" ? null : +$("#f-time").value,
      ingredients: $$(".ing-row", ingBox).map((d) => { const [q, u, it] = $$("input", d).map((x) => x.value.trim()); return { qty: unfr(q) || null, unit: u, item: it }; }).filter((i) => i.item),
      steps: $("#f-steps").value.split("\n").map((s) => s.trim()).filter(Boolean),
      tags: $("#f-tags").value.split(",").map((s) => s.trim()).filter(Boolean),
      serving_tip: $("#f-tip").value, local_notes: $("#f-local").value, source_url: $("#f-src").value.trim(),
    };
    if (opts.review) body.origin = "url";
    const err = $("#f-err"); err.hidden = true;
    try {
      const j = id ? await api("PUT", "/api/recipes/" + encodeURIComponent(id), body) : await api("POST", "/api/recipes", body);
      if (photo) await api("PUT", `/api/recipes/${encodeURIComponent(j.recipe.id)}/photo`, { data: photo.data }).catch((x) => toast("Saved, but the photo failed: " + x.message));
      state.recipes = null;
      location.hash = "#recipe/" + encodeURIComponent(j.recipe.id);
      toast(id ? "Saved" : "Recipe added");
    } catch (x) { err.textContent = x.message; err.hidden = false; err.scrollIntoView({ block: "center" }); }
  };
}
// Client-side resize: max 800 px, WebP (JPEG fallback), stepping quality down until under 150 KB.
async function resizeImage(src) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("That image couldn't be read")); i.src = src; });
  const s = Math.min(1, 800 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas"); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  for (const type of ["image/webp", "image/jpeg"]) {
    for (const q of [0.8, 0.7, 0.6, 0.5, 0.4]) {
      const data = c.toDataURL(type, q);
      if (!data.startsWith("data:" + type)) break;
      if (data.length * 0.75 < 150 * 1024) return { data };
    }
  }
  throw new Error("Photo is still too big after shrinking; try another one");
}

// ---------- URL import ----------
function renderLinkImport(prefill = "") {
  view.innerHTML = header("From a web link", { back: "#recipes" }) + `
    <div class="form-card"><label for="u">Recipe page link</label><input type="url" id="u" placeholder="https://…" value="${esc(prefill)}" inputmode="url">
    <p class="muted small">We read the recipe data the page publishes (title, photo, ingredients, steps) and show it to you to check before anything is saved.</p>
    <p id="u-err" class="error" role="alert" hidden></p>
    <div class="sheet-actions"><button class="btn primary" id="u-go">Fetch recipe</button></div>
    <div id="u-manual" hidden><button class="btn wide" id="u-hand" style="margin-top:8px">Add it by hand (keep this link as the source)</button></div></div>`;
  wireHeader();
  $("#u-go").onclick = async () => {
    const url = $("#u").value.trim(); const b = $("#u-go"); b.disabled = true; b.textContent = "Reading the page…"; $("#u-err").hidden = true;
    try {
      const j = await api("POST", "/api/recipes/from-url", { url });
      await renderEdit(null, j.draft, { review: true, warnings: j.warnings, imageData: j.image_data });
    } catch (e) {
      $("#u-err").textContent = e.message; $("#u-err").hidden = false; $("#u-manual").hidden = false;
      $("#u-hand").onclick = () => renderEdit(null, { source_url: url }, { manualFromLink: e.message });
      b.disabled = false; b.textContent = "Fetch recipe";
    }
  };
}

// ---------- JSON import ----------
function renderJsonImport() {
  view.innerHTML = header("Import JSON", { back: "#recipes" }) + `
    <div class="form-card">
      <label for="jf">Pick a .json file</label><input type="file" id="jf" accept=".json,application/json">
      <label for="jt">…or paste it</label><textarea id="jt" rows="8" placeholder='[{"id": "ginger-chicken-soup", "name": "Ginger chicken soup", "ingredients": [...], "steps": [...]}]'></textarea>
      <label class="checkline"><input type="checkbox" id="o-restore"> <span>Bring back recipes I deleted <span class="muted small">(normally skipped)</span></span></label>
      <label class="checkline"><input type="checkbox" id="o-over"> <span>Overwrite recipes I edited <span class="muted small">(normally skipped)</span></span></label>
      <div class="sheet-actions"><button class="btn" id="j-check">Check file</button></div>
      <div id="j-out"></div>
    </div>`;
  wireHeader();
  $("#jf").onchange = async (e) => { const f = e.target.files[0]; if (f) $("#jt").value = await f.text(); };
  const run = async (dry) => {
    let body; const out = $("#j-out");
    try { body = JSON.parse($("#jt").value); } catch { out.innerHTML = `<div class="banner bad">That isn't valid JSON.</div>`; return; }
    const qs = new URLSearchParams({ dry_run: dry ? "1" : "0", force_restore: $("#o-restore").checked ? "1" : "0", overwrite_edits: $("#o-over").checked ? "1" : "0" });
    try {
      const j = await api("POST", "/api/recipes/import?" + qs, body);
      const c = j.counts;
      out.innerHTML = `<div class="banner ${dry ? "" : "ok"}"><strong>${dry ? "Ready to import:" : "Imported."}</strong> ${c.created} new · ${c.updated + c.overwritten} updated · ${c.restored} restored · ${c.skipped_deleted} skipped (deleted) · ${c.skipped_edited} skipped (you edited them)
        ${j.skipped_deleted.length ? `<div class="small muted">Deleted, skipped: ${j.skipped_deleted.map(esc).join(", ")}</div>` : ""}
        ${j.skipped_edited.length ? `<div class="small muted">Edited, skipped: ${j.skipped_edited.map(esc).join(", ")}</div>` : ""}
        ${j.warnings.length ? `<div class="small muted">${j.warnings.slice(0, 5).map(esc).join("<br>")}</div>` : ""}</div>
        ${dry ? `<button class="btn primary wide" id="j-go">Import now</button>` : `<a class="btn wide" href="#recipes">See recipes</a>`}`;
      if (dry) $("#j-go").onclick = () => run(false);
      else state.recipes = null;
    } catch (e) { out.innerHTML = `<div class="banner bad">${esc(e.message)}</div>`; }
  };
  $("#j-check").onclick = () => run(true);
}

// ---------- recently deleted ----------
async function renderDeleted() {
  const j = await api("GET", "/api/recipes/deleted");
  view.innerHTML = header("Recently deleted", { back: "#recipes" }) + `<p class="muted small">Kept for ${j.bin_days} days, then removed for good. Re-imports never bring these back unless you ask.</p>
    ${j.recipes.length ? `<div class="list">${j.recipes.map((r) => `<div class="gi" style="align-items:center;padding:6px 10px"><div style="flex:1"><div class="nm">${esc(r.name)}</div><div class="small muted">Deleted ${new Date(r.deleted_at).toLocaleDateString("en-CA", { month: "short", day: "numeric" })} · gone after ${new Date(r.purge_after).toLocaleDateString("en-CA", { month: "short", day: "numeric" })}</div></div>
      <button class="btn sm" data-restore="${esc(r.id)}">Restore</button><button class="btn sm danger" data-forever="${esc(r.id)}" data-name="${esc(r.name)}">Delete forever</button></div>`).join("")}</div>` : `<div class="empty">Nothing here.</div>`}`;
  wireHeader();
  $$("[data-restore]").forEach((b) => (b.onclick = async () => { await api("POST", `/api/recipes/${encodeURIComponent(b.dataset.restore)}/restore`); state.recipes = null; toast("Restored"); renderDeleted(); }));
  $$("[data-forever]").forEach((b) => (b.onclick = async () => {
    if (!(await confirmSheet({ title: "Delete forever?", body: `<strong>${esc(b.dataset.name)}</strong> will be gone for good. This can't be undone.`, ok: "Delete forever", danger: true }))) return;
    await api("DELETE", `/api/recipes/${encodeURIComponent(b.dataset.forever)}/forever`); toast("Deleted for good"); renderDeleted();
  }));
}

// ---------- cook mode ----------
let wakeLock = null;
async function keepAwake() {
  const el = $("#awake");
  try {
    if (!("wakeLock" in navigator)) throw new Error("unsupported");
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => { if (el) { el.classList.remove("on"); el.textContent = "Screen may dim"; } });
    if (el) { el.classList.add("on"); el.textContent = "Screen stays on"; }
  } catch { if (el) { el.classList.remove("on"); el.textContent = "This browser can't keep the screen on; tap the screen now and then"; } }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && !$("#cook").hidden) keepAwake(); });
const cookKey = (id) => "cook:" + id;
const cookState = (id) => { try { return JSON.parse(localStorage.getItem(cookKey(id))) || {}; } catch { return {}; } };
const saveCook = (id, s) => { localStorage.setItem(cookKey(id), JSON.stringify({ ...s, t: Date.now() })); };
function activeCooks() {
  return Object.keys(localStorage).filter((k) => k.startsWith("cook:")).map((k) => ({ id: k.slice(5), ...JSON.parse(localStorage.getItem(k) || "{}") })).filter((s) => Date.now() - (s.t || 0) < 12 * 3600e3).sort((a, b) => b.t - a.t).slice(0, 4);
}
// Put the scaled amount next to an ingredient's name when a step mentions it.
function inlineAmounts(step, ings) {
  let html = esc(step);
  const done = new Set();
  for (const i of ings) {
    if (!i.qty && !i.unit) continue;
    const base = i.item.split(/[,(]/)[0].trim().toLowerCase();
    const words = [base, base.split(" ").slice(-1)[0]].filter((w) => w.length > 2);
    for (const w of words) {
      if (done.has(w)) continue;
      const re = new RegExp("\\b(" + w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")\\b", "i");
      if (re.test(html)) { html = html.replace(re, `$1 <span class="amtchip">${esc(amount(i))}</span>`); done.add(w); break; }
    }
  }
  return html;
}
async function openCook(id) {
  const { recipe: r } = await api("GET", "/api/recipes/" + encodeURIComponent(id));
  const st = { step: 0, checked: [], servings: scaleState[r.id] || r.servings, name: r.name, ...cookState(r.id) };
  saveCook(r.id, st);
  const box = $("#cook"); box.hidden = false; document.body.style.overflow = "hidden";
  const draw = () => {
    const ings = scaled(r, st.servings);
    const others = activeCooks().filter((c) => c.id !== r.id);
    box.innerHTML = `<div class="cook-h"><button class="btn ghost icon-btn" id="ck-x" aria-label="Leave cook mode">&times;</button><h2>${esc(r.name)}</h2>
        ${r.servings ? `<div class="stepper"><button data-s="-1" aria-label="Fewer servings">&minus;</button><output>${fmtQty(st.servings)}</output><button data-s="1" aria-label="More servings">+</button></div>` : ""}</div>
      <div class="cook-sub"><span id="awake" class="awake">Keeping the screen on…</span>${others.length ? `<span class="switcher">Also cooking: ${others.map((o) => `<button class="chip" data-sw="${esc(o.id)}">${esc(o.name || o.id)}</button>`).join("")}</span>` : ""}</div>
      <div class="cook-body">
        <details ${st.step === 0 ? "open" : ""}><summary>Ingredients · ${st.checked.length}/${ings.length} ready</summary>
          <ul class="ingchk">${ings.map((i, n) => `<li><label><input type="checkbox" data-c="${n}" ${st.checked.includes(n) ? "checked" : ""}><span><strong>${esc(amount(i))}</strong> ${esc(i.item)}</span></label></li>`).join("")}</ul></details>
        ${r.steps.map((s, n) => `<div class="cstep ${n === st.step ? "cur" : n < st.step ? "past" : ""}" data-step="${n}"><span class="n">${n + 1}</span><div>${inlineAmounts(s, ings)}</div></div>`).join("")}
        ${r.serving_tip ? `<div class="note-box"><strong>Serving tip:</strong> ${esc(r.serving_tip)}</div>` : ""}
      </div>
      <div class="cook-nav"><button class="btn" id="ck-prev" ${st.step === 0 ? "disabled" : ""}>&#8592; Back</button><button class="btn primary" id="ck-next">${st.step >= r.steps.length - 1 ? "Done" : "Next step &#8594;"}</button></div>`;
    keepAwake();
    $("#ck-x").onclick = closeCook;
    $$("[data-s]", box).forEach((b) => (b.onclick = () => { st.servings = Math.max(0.5, st.servings + +b.dataset.s); saveCook(r.id, st); draw(); }));
    $$("[data-c]", box).forEach((c) => (c.onchange = () => { const n = +c.dataset.c; st.checked = c.checked ? [...st.checked, n] : st.checked.filter((x) => x !== n); saveCook(r.id, st); $("summary", box).textContent = `Ingredients · ${st.checked.length}/${ings.length} ready`; }));
    $$("[data-step]", box).forEach((d) => (d.onclick = () => { st.step = +d.dataset.step; saveCook(r.id, st); draw(); focusStep(); }));
    $$("[data-sw]", box).forEach((b) => (b.onclick = () => openCook(b.dataset.sw)));
    $("#ck-prev").onclick = () => { st.step = Math.max(0, st.step - 1); saveCook(r.id, st); draw(); focusStep(); };
    $("#ck-next").onclick = () => {
      if (st.step >= r.steps.length - 1) { localStorage.removeItem(cookKey(r.id)); closeCook(); toast("Enjoy! Cook progress cleared."); return; }
      st.step++; saveCook(r.id, st); draw(); focusStep();
    };
  };
  const focusStep = () => { const c = $(".cstep.cur", box); if (c) c.scrollIntoView({ behavior: "smooth", block: "center" }); };
  draw(); if (st.step) focusStep();
}
function closeCook() { $("#cook").hidden = true; document.body.style.overflow = ""; if (wakeLock) wakeLock.release().catch(() => {}); wakeLock = null; }

// ---------- grocery ----------
const AISLE_ORDER = (a) => { const L = state.grocery?.aisles || []; const i = L.indexOf(a); return i < 0 ? (a ? L.length - 1 : L.length) : i; };
function dealBadge(it) {
  if (!it.best) { const up = it.findings?.find((f) => f.status === "upcoming"); return up ? `<span class="deal"><span class="price">${money(up.price)}</span><span>${esc(up.store)} from ${shortDate(up.sale_start)}</span></span>` : ""; }
  const b = it.findings.find((f) => f.id === it.best.id);
  const tgt = it.best.beats_target === true ? `<span class="ok">&#10003; under ${money(it.target_price)}</span>` : it.best.beats_target === false ? `<span class="ok">target ${money(it.target_price)}</span>` : "";
  return `<span class="deal ${it.best.beats_target === false ? "over" : ""}"><span class="price">${money(b.price)}</span>${b.regular_price ? `<span class="reg">${money(b.regular_price)}</span>` : ""}<span>${esc(b.store)}${b.location ? " " + esc(b.location) : ""}${b.sale_end ? " · to " + shortDate(b.sale_end) : ""}</span>${tgt}</span>`;
}
function itemRow(it) {
  const comb = it.sources.filter((s) => s.recipe_id).length;
  return `<div class="gi ${it.checked ? "done" : ""}" data-id="${esc(it.id)}">
    <button class="cb" data-check="${esc(it.id)}" aria-label="${it.checked ? "Uncheck" : "Check off"} ${esc(it.name)}" aria-pressed="${it.checked}"><span>${it.checked ? "&#10003;" : ""}</span></button>
    <button class="main" data-open="${esc(it.id)}"><span class="nm">${it.qty !== null ? `<span class="qty">${esc(amount(it))}</span>` : ""}${esc(it.name)}</span>
      <span class="sub">${it.run === "big" ? `<span class="pill big">Big run</span>` : ""}${comb > 1 || (comb && it.sources.length > 1) ? `<span class="pill comb">&#8853; ${it.sources.length} combined</span>` : comb ? `<span class="pill">${esc(it.sources[0].recipe_name)}</span>` : ""}${it.note ? `<span>${esc(it.note)}</span>` : ""}${it.added_by ? `<span class="initials" title="Added by ${esc(it.added_by)}">${esc(initials(it.added_by))}</span>` : ""}</span>
      ${dealBadge(it)}</button></div>`;
}
async function renderGrocery() {
  if (!state.grocery) await loadGrocery();
  const g = state.grocery;
  const f = state.gfilter;
  let items = g.items.filter((it) => (!f.toBuy || !it.checked) && (!f.run || it.run === f.run));
  const checkedCount = g.items.filter((i) => i.checked).length;
  const expired = g.items.reduce((n, i) => n + i.findings.filter((x) => x.status === "expired").length, 0);
  const byStore = g.stores.map((s) => ({ store: s, items: items.filter((i) => i.store === s) })).filter((s) => s.items.length);
  const scrollY = window.scrollY;
  view.innerHTML = header("Grocery", { right: `<span class="muted small">${g.items.length - checkedCount} to buy</span>` }) + `
    <div class="addbar"><form id="addf" autocomplete="off"><input type="text" id="addi" placeholder="Add item (e.g. 2 kg pork belly)" aria-label="Add item" enterkeyhint="done"><button class="btn primary" aria-label="Add">+</button></form><div class="suggest" id="sugg" hidden></div></div>
    <div class="filters">
      <button class="chip ${!f.toBuy ? "on" : ""}" data-f="all">All</button><button class="chip ${f.toBuy ? "on" : ""}" data-f="tobuy">To buy only</button>
      <button class="chip ${f.run === "big" ? "on" : ""}" data-run="big">Big run</button><button class="chip ${f.run === "weekly" ? "on" : ""}" data-run="weekly">Weekly top-up</button>
    </div>
    ${byStore.length ? byStore.map((s) => {
      const aisles = [...new Set(s.items.map((i) => i.aisle || ""))].sort((a, b) => AISLE_ORDER(a) - AISLE_ORDER(b));
      return `<section class="store"><div class="store-h"><h2>${esc(s.store)}</h2><span class="count">${s.items.filter((i) => !i.checked).length} to buy</span></div><div class="list">
        ${aisles.map((a) => { const list = s.items.filter((i) => (i.aisle || "") === a).sort((x, y) => x.checked - y.checked); return `<div class="aisle-h">${esc(a || "Other")}</div>${list.map(itemRow).join("")}`; }).join("")}</div></section>`;
    }).join("") : `<div class="empty">${g.items.length ? "Nothing matches this filter." : "The list is empty. Add an item above or add a recipe's ingredients."}</div>`}
    <div class="toolbar">${checkedCount ? `<button class="btn sm" id="clr">Clear ${checkedCount} checked</button>` : ""}${expired ? `<button class="btn sm" id="clrx">Clear ${expired} expired deal${expired === 1 ? "" : "s"}</button>` : ""}</div>`;
  wireHeader();
  window.scrollTo(0, scrollY);
  $$("[data-f]").forEach((b) => (b.onclick = () => { f.toBuy = b.dataset.f === "tobuy"; renderGrocery(); }));
  $$("[data-run]").forEach((b) => (b.onclick = () => { f.run = f.run === b.dataset.run ? "" : b.dataset.run; renderGrocery(); }));
  $$("[data-check]").forEach((b) => (b.onclick = () => toggleItem(b.dataset.check)));
  $$("[data-open]").forEach((b) => (b.onclick = () => openItem(b.dataset.open)));
  if ($("#clr")) $("#clr").onclick = async () => { const j = await api("POST", "/api/grocery/clear-checked"); await loadGrocery(); renderGrocery(); toast(`Cleared ${j.cleared} checked item${j.cleared === 1 ? "" : "s"}`); };
  if ($("#clrx")) $("#clrx").onclick = async () => { const j = await api("POST", "/api/deals/clear-expired"); await loadGrocery(); renderGrocery(); toast(`Cleared ${j.cleared} expired deal${j.cleared === 1 ? "" : "s"}`); };
  wireAdd();
}
// "2 kg pork belly" -> {qty: "2", unit: "kg", name: "pork belly"}
function parseAdd(s) {
  const m = s.trim().match(/^(\d+(?:[.,]\d+)?(?:\s+\d+\/\d+)?|\d+\/\d+|[¼½¾])\s*(kg|g|lb|lbs|l|ml|pc|pcs|pack|packs|bag|bags|box|boxes|can|cans|dozen|bunch|bottle|bottles|tray|trays)?\b\s*(.*)$/i);
  if (!m || !m[3]) return { name: s.trim() };
  return { qty: m[1].replace(",", "."), unit: m[2] || "", name: m[3] };
}
function wireAdd() {
  const inp = $("#addi"), sug = $("#sugg");
  let t, chosen = null;
  inp.oninput = () => {
    clearTimeout(t); chosen = null;
    const q = parseAdd(inp.value).name;
    if (q.length < 2) { sug.hidden = true; return; }
    t = setTimeout(async () => {
      const j = await api("GET", "/api/grocery/suggest?q=" + encodeURIComponent(q));
      const rows = j.suggestions.slice(0, 5);
      if (!rows.length && !j.guess_aisle) { sug.hidden = true; return; }
      sug.innerHTML = rows.map((r, n) => `<button type="button" data-n="${n}"><span>${esc(r.name)}</span><span class="muted small">${esc([r.store, r.aisle].filter(Boolean).join(" · "))}</span></button>`).join("") + (j.guess_aisle && !rows.length ? `<button type="button" disabled><span class="muted small">New item · aisle: ${esc(j.guess_aisle)}</span></button>` : "");
      sug.hidden = false;
      $$("[data-n]", sug).forEach((b) => (b.onclick = () => { const r = rows[+b.dataset.n]; const p = parseAdd(inp.value); inp.value = [p.qty, p.unit, r.name].filter(Boolean).join(" "); chosen = r; sug.hidden = true; inp.focus(); }));
    }, 150);
  };
  inp.onblur = () => setTimeout(() => (sug.hidden = true), 200);
  $("#addf").onsubmit = async (e) => {
    e.preventDefault();
    const p = parseAdd(inp.value); if (!p.name) return;
    inp.value = ""; sug.hidden = true;
    // optimistic: show it right away under its store, then replace with the server's copy
    const temp = { id: "tmp-" + Date.now(), name: p.name, qty: p.qty ? +p.qty : null, unit: p.unit || "", store: chosen?.store || "Other", aisle: chosen?.aisle || "", run: "weekly", checked: false, sources: [], findings: [], best: null, added_by: who(), note: "" };
    state.grocery.items.push(temp); renderGrocery(); $("#addi").focus();
    try { await api("POST", "/api/grocery", { name: p.name, qty: p.qty, unit: p.unit }); await loadGrocery(); renderGrocery(); $("#addi").focus(); }
    catch (x) { state.grocery.items = state.grocery.items.filter((i) => i !== temp); renderGrocery(); toast(x.message); }
  };
}
async function toggleItem(id) {
  const it = state.grocery.items.find((i) => i.id === id); if (!it) return;
  it.checked = !it.checked; renderGrocery(); // optimistic
  try { await api("PATCH", "/api/grocery/" + encodeURIComponent(id), { checked: it.checked }); }
  catch (e) { it.checked = !it.checked; renderGrocery(); toast("Couldn't save: " + e.message); }
}
function openItem(id) {
  const it = state.grocery.items.find((i) => i.id === id); if (!it || id.startsWith("tmp-")) return;
  const g = state.grocery;
  openSheet(`<div class="sheet-h"><h2 id="sheet-title">${esc(it.name)}</h2><button class="btn ghost" data-close>Close</button></div>
    <form id="itf">
      <label for="i-name">Item</label><input type="text" id="i-name" value="${esc(it.name)}">
      <div class="row2"><div><label for="i-qty">Amount</label><input type="text" id="i-qty" inputmode="decimal" value="${esc(fmtQty(it.qty))}"></div><div><label for="i-unit">Unit</label><input type="text" id="i-unit" value="${esc(it.unit)}"></div></div>
      <div class="row2"><div><label for="i-store">Store</label><select id="i-store">${g.stores.map((s) => `<option ${s === it.store ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></div>
        <div><label for="i-aisle">Aisle</label><select id="i-aisle"><option value="">—</option>${g.aisles.map((a) => `<option ${a === it.aisle ? "selected" : ""}>${esc(a)}</option>`).join("")}${it.aisle && !g.aisles.includes(it.aisle) ? `<option selected>${esc(it.aisle)}</option>` : ""}</select></div></div>
      <div class="row2"><div><label for="i-run">Run</label><select id="i-run"><option value="weekly" ${it.run === "weekly" ? "selected" : ""}>Weekly top-up</option><option value="big" ${it.run === "big" ? "selected" : ""}>Big run</option></select></div>
        <div><label for="i-target">Target price</label><input type="text" id="i-target" inputmode="decimal" placeholder="$" value="${it.target_price ?? ""}"></div></div>
      <label for="i-note">Note</label><input type="text" id="i-note" value="${esc(it.note)}">
      ${it.sources.length ? `<label>From</label><ul class="sources">${it.sources.map((s) => `<li>${s.recipe_id ? `<a href="#recipe/${encodeURIComponent(s.recipe_id)}" data-close>${esc(s.recipe_name)}</a>` : esc(s.recipe_name)}${amount(s) ? ": " + esc(amount(s)) : ""}</li>`).join("")}</ul>` : ""}
      <label>Deals${it.findings.length ? ` (${it.findings.length})` : ""}</label>
      ${it.findings.length ? it.findings.map((d) => `<div class="finding ${d.best ? "best" : ""} ${d.status}">
          <div>${d.best ? `<div class="badge">Best current${it.best?.beats_target ? " · under target" : ""}</div>` : d.status === "expired" ? `<div class="badge" style="color:var(--muted)">Expired</div>` : d.status === "upcoming" ? `<div class="badge">Starts ${shortDate(d.sale_start)}</div>` : ""}
            <strong>${esc(d.store)}</strong>${d.location ? ` · ${esc(d.location)}` : ""}<div class="small muted">${d.sale_start || d.sale_end ? `${shortDate(d.sale_start) || "…"} – ${shortDate(d.sale_end) || "…"}` : "No dates"} · found by ${esc(d.found_by)}</div>
            ${d.note ? `<div class="small">${esc(d.note)}</div>` : ""}${d.url ? `<a class="small" href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">Source</a>` : ""}</div>
          <div style="text-align:right"><div class="price">${money(d.price)}</div>${d.regular_price ? `<div class="small muted" style="text-decoration:line-through">${money(d.regular_price)}</div>` : ""}<button type="button" class="btn ghost sm" data-deldeal="${esc(d.id)}">Remove</button></div></div>`).join("") : `<p class="muted small">No deals yet. Add deals from a grocery flyer or by hand.</p>`}
      <div class="sheet-actions"><button type="button" class="btn danger" id="i-del">Delete item</button><button class="btn primary">Save</button></div>
    </form>`, (el) => {
    $("#itf", el).onsubmit = async (e) => {
      e.preventDefault();
      const q = $("#i-qty", el).value.trim().replace(/(\d)?\s*([¼½¾])/g, (_, w, f) => (w ? w + " " : "") + { "¼": "1/4", "½": "1/2", "¾": "3/4" }[f]);
      try {
        await api("PATCH", "/api/grocery/" + encodeURIComponent(id), { name: $("#i-name", el).value, qty: q || null, unit: $("#i-unit", el).value, store: $("#i-store", el).value, aisle: $("#i-aisle", el).value, run: $("#i-run", el).value, target_price: $("#i-target", el).value.trim() || null, note: $("#i-note", el).value });
        sheet.close(); await loadGrocery(); renderGrocery();
      } catch (x) { toast(x.message); }
    };
    $("#i-del", el).onclick = async () => { await api("DELETE", "/api/grocery/" + encodeURIComponent(id)); sheet.close(); await loadGrocery(); renderGrocery(); toast("Removed " + it.name); };
    $$("[data-deldeal]", el).forEach((b) => (b.onclick = async () => { await api("DELETE", "/api/deals/" + encodeURIComponent(b.dataset.deldeal)); await loadGrocery(); renderGrocery(); openItem(id); }));
    $$("a[data-close]", el).forEach((a) => a.addEventListener("click", () => sheet.close()));
  });
}

// ---------- History ----------
const fmtRecipeBlock = (r, other) => {
  const ch = (k) => other && JSON.stringify(r[k] ?? "") !== JSON.stringify(other[k] ?? "") ? ` <span class="pill comb chg">changed</span>` : "";
  return `<h2 class="rv-title">${esc(r.name)}${ch("name")}</h2>
    <div class="rd-meta">${r.region ? `<span>${esc(r.region)}</span>` : ""}${r.time_min ? `<span>&#9201; ${mins(r.time_min)}</span>` : ""}${r.servings_note || r.servings ? `<span>&#127869; ${esc(r.servings_note || r.servings + " servings")}</span>` : ""}${ch("servings") || ch("time_min")}</div>
    ${r.description ? `<p>${esc(r.description)}${ch("description")}</p>` : ""}
    <div>${(r.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}${ch("tags")}</div>
    <h3 class="rv-h">Ingredients${ch("ingredients")}</h3><ul class="ing">${(r.ingredients || []).map((i) => `<li><span class="amt">${esc(amount(i))}</span><span>${esc(i.item)}${i.note ? ` <span class="note">${esc(i.note)}</span>` : ""}</span></li>`).join("")}</ul>
    <h3 class="rv-h">Steps${ch("steps")}</h3><ol class="steps">${(r.steps || []).map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
    ${r.serving_tip ? `<div class="note-box"><strong>Serving tip:</strong> ${esc(r.serving_tip)}${ch("serving_tip")}</div>` : ch("serving_tip") ? `<p class="muted small">No serving tip${ch("serving_tip")}</p>` : ""}
    ${r.local_notes ? `<div class="note-box tips"><strong>Shopping tips:</strong> ${esc(r.local_notes)}${ch("local_notes")}</div>` : ""}`;
};
async function renderHistory(id) {
  const [{ recipe: r }, { revisions }] = await Promise.all([api("GET", "/api/recipes/" + encodeURIComponent(id)), api("GET", `/api/recipes/${encodeURIComponent(id)}/revisions`)]);
  view.innerHTML = header("History", { back: "#recipe/" + encodeURIComponent(id) }) + `<p class="muted small">Earlier versions of <strong>${esc(r.name)}</strong>. Restoring one saves the current version here first.</p>
    ${revisions.length ? revisions.map((v) => `<details class="section"><summary><strong>${esc(v.reason)}</strong><br><span class="small muted">${new Date(v.created_at).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · ${esc(v.created_by)}</span></summary>
      ${fmtRecipeBlock(v.recipe)}<button class="btn wide" data-rev="${v.id}">Restore this version</button></details>`).join("") : `<div class="empty">No earlier versions yet.</div>`}`;
  wireHeader();
  $$("[data-rev]").forEach((b) => (b.onclick = async () => {
    if (!(await confirmSheet({ title: "Restore this version?", body: "The current version is saved in History first.", ok: "Restore" }))) return;
    await api("POST", `/api/recipes/${encodeURIComponent(id)}/revisions/${b.dataset.rev}/restore`); state.recipes = null; location.hash = "#recipe/" + encodeURIComponent(id); toast("Restored");
  }));
}

// ---------- plan (placeholder) ----------
function renderPlan() {
  view.innerHTML = header("Plan") + `<div class="plan-ph"><h2>Meal plan is coming later</h2>
    <div class="week">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => `<div>${d}</div>`).join("")}</div>
    <p class="muted">A simple week view to pick what to cook each day, and add the week's ingredients to the grocery list without resetting what's checked. For now, add recipes to the list from each recipe page.</p>
    <a class="btn primary" href="#recipes">Browse recipes</a></div>`;
  wireHeader();
}

// ---------- live sync: poll a one-row version every ~5 s while visible; refresh on focus ----------
async function syncCheck() {
  if (document.visibilityState !== "visible" || state.pending || sheet.open) return;
  try {
    const { version } = await api("GET", "/api/sync");
    if (state.version !== null && version === state.version) return;
    state.version = version;
    if (current === "grocery") { await loadGrocery(); if (!state.pending && !sheet.open && current === "grocery") renderGrocery(); }
    else state.grocery = null;
    if (current === "recipes") { await loadRecipes(); if (current === "recipes" && document.activeElement?.id !== "q") renderRecipes(); }
    else state.recipes = null;
  } catch {}
}
setInterval(syncCheck, 5000);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncCheck(); });
window.addEventListener("focus", syncCheck);

api("GET", "/api/me").then((me) => (state.me = me)).catch(() => {});
route();
