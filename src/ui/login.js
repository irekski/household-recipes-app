const form = document.getElementById("login-form");
const err = document.getElementById("login-error");
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  err.hidden = true;
  const btn = form.querySelector("button");
  btn.disabled = true; btn.textContent = "Signing in…";
  try {
    const r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: form.password.value }) });
    if (r.ok) { location.reload(); return; }
    const j = await r.json().catch(() => ({}));
    err.textContent = j.error || "Couldn't sign in"; err.hidden = false;
  } catch { err.textContent = "Network problem. Try again."; err.hidden = false; }
  btn.disabled = false; btn.textContent = "Sign in";
});
