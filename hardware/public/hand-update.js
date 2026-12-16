// The hand update page: the visit details from /api/hand-update/info (the EDIT block in src/handupdate.ts),
// and the reservation form, sent to /api/hand-update.
document.documentElement.classList.replace("no-js", "js");

const $ = (id) => document.getElementById(id);
const form = $("hand-form");
const status = $("status");

function setStatus(msg, error = false) {
  status.textContent = msg;
  status.classList.toggle("is-error", error);
}

async function postJson(url, data) {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      cache: "no-store",
      body: JSON.stringify(data),
    });
    const body = await res.json().catch(() => null);
    if (res.ok && body && !body.error) return body;
    return { error: (body && body.error) || "Something went wrong. Please try again later." };
  } catch {
    return { error: "Couldn't reach the server. Check your connection and try again." };
  }
}

const item = (label, text, link) => {
  const li = document.createElement("li");
  const b = document.createElement("b");
  b.textContent = `${label} `;
  li.append(b, text);
  if (link && /^https:\/\//.test(link.href)) {
    const a = document.createElement("a");
    a.href = link.href;
    a.textContent = link.text;
    li.append(" ", a);
  }
  return li;
};

async function loadInfo() {
  let info = null;
  try {
    const res = await fetch("/api/hand-update/info", { credentials: "omit", cache: "no-store" });
    info = res.ok ? await res.json() : null;
  } catch { /* shown below */ }
  if (!info) {
    $("visit").replaceChildren(item("Couldn't load the details.", "You can still send the form; I'll tell you everything by email."));
    return;
  }
  const v = info.visit;
  $("visit").replaceChildren(
    item("Cost:", `${v.price}.`),
    item("How:", v.where),
    item("Where:", v.area),
    item("How long:", v.length),
    item("Have ready:", v.bring.join(" "), { href: v.shellLink, text: "What's a Driftwood Shell?" }),
  );
  if (!info.open) {
    $("closed-note").hidden = false;
    form.hidden = true;
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const data = new FormData(form);
  const need = form.querySelector('input[name="need"]:checked');
  const missing = [
    [$("h-name"), "Enter your name."],
    [$("h-email"), "Enter a valid email address."],
    [$("h-area"), "Tell me where you are."],
    [$("h-times"), "Tell me which days and times suit you."],
  ].find(([input]) => !input.value.trim() || !input.checkValidity());
  if (missing) {
    setStatus(missing[1], true);
    missing[0].setAttribute("aria-invalid", "true");
    missing[0].focus();
    return;
  }
  if (!need) {
    setStatus("Choose what you need.", true);
    form.querySelector('input[name="need"]').focus();
    return;
  }
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  setStatus("Sending…");
  const r = await postJson("/api/hand-update", {
    name: data.get("name"),
    email: String(data.get("email") || "").trim(),
    area: data.get("area"),
    times: data.get("times"),
    need: need.value,
    notes: data.get("notes"),
    version: data.get("version"),
    heard: data.get("heard"),
    website: data.get("website"),
  });
  button.disabled = false;
  if (r.error) {
    setStatus(r.error, true);
    status.focus();
    return;
  }
  setStatus("");
  $("thanks-line").textContent = r.emailed
    ? "I've sent you a short confirmation email. I'll write again soon to agree a day, a time and a place to meet."
    : "I'll email you soon to agree a day, a time and a place to meet. (The confirmation email didn't go out, but your request reached me.)";
  form.hidden = true;
  $("thanks").hidden = false;
  $("thanks").focus();
});

for (const input of form.querySelectorAll(".input")) {
  input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
}

$("again").addEventListener("click", () => {
  form.reset();
  $("thanks").hidden = true;
  form.hidden = false;
  $("h-name").focus();
});

loadInfo();
