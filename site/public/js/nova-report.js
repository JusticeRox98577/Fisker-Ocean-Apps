// The Driftwood report form (/driftwood/report). Sends a same-origin multipart POST to /api/nova/report, which
// src/worker.js (src/report.js) checks, stores privately and emails to the Ocean Live team. Native form
// submission is blocked by the CSP (form-action 'none'), so the form only works here.
// Every photo the browser can open is drawn again on a canvas before sending (createImageBitmap + canvas,
// so no blob: URLs, which the CSP's img-src 'self' would block): that makes large photos smaller, turns
// HEIC into JPEG, and leaves out the photo's hidden data (location, camera). The server removes that data
// again from whatever arrives. HEIC photos this browser can't open are refused, as the server would.

const API = "/api/nova/report";
const MAX_PHOTOS = 3;
const MAX_PHOTO = 5 * 1024 * 1024;
const MAX_TOTAL = 12 * 1024 * 1024;
const SMALL = 1.5 * 1024 * 1024; // PNG screenshots under this stay PNG (sharper text); others become JPEG
const MAX_SIDE = 2560;
const TIMEOUT_MS = 120 * 1000;
const TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];
const OFFLINE = "Couldn't reach oceanlive.org. Check your connection and try again. Your answers are still here.";
const SLOW = "Sending took too long, so it stopped. On a weak signal, try again with fewer or smaller photos. Your answers are still here.";

const mb = (n) => `${(n / 1024 / 1024).toFixed(n < 1024 * 1024 ? 2 : 1)} MB`;
const isHeic = (f) => /^image\/hei[cf]$/.test(f.type) || /\.hei[cf]$/i.test(f.name);
const newToken = () => (crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, "0")).join(""));

function say(el, text, kind) {
  el.textContent = text;
  el.classList.toggle("is-error", kind === "error");
  el.classList.toggle("is-ok", kind === "ok");
}

// The photo drawn again: {file}, or {file, error} when it can't be opened (HEIC in most browsers).
async function redraw(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file); // applies the photo's rotation, then forgets its metadata
  } catch {
    if (isHeic(file)) return { file, error: "this browser can't open HEIC photos. Send a screenshot, or the photo as a JPEG." };
    return { file }; // the server checks it, and removes its hidden data
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const png = file.type === "image/png" && file.size <= SMALL && scale === 1;
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, png ? "image/png" : "image/jpeg", 0.85));
  if (!blob) return { file };
  const name = file.name.replace(/\.[^.]*$/, "") + (png ? ".png" : ".jpg");
  return { file: new File([blob], name, { type: blob.type }) };
}

function init(form) {
  const done = document.querySelector("[data-report-done]");
  const number = document.querySelector("[data-report-number]");
  const status = form.querySelector(".list-status");
  const button = form.querySelector('button[type="submit"]');
  const input = form.elements.namedItem("photos");
  const list = form.querySelector(".report-files");
  let photos = []; // what will be sent: {file, error}
  let preparing = null;
  let sending = false;
  let token = newToken(); // one per report: a retry of the same report gets the same number

  function showPhotos() {
    list.replaceChildren(...photos.map((p) => {
      const li = document.createElement("li");
      li.textContent = p.error ? `${p.file.name}: ${p.error}` : `${p.file.name} (${mb(p.file.size)})`;
      if (p.error) li.className = "is-error";
      return li;
    }));
  }

  async function preparePhotos() {
    const chosen = [...input.files];
    photos = [];
    if (chosen.length > MAX_PHOTOS) {
      photos = [{ file: { name: `${chosen.length} pictures`, size: 0 }, error: `choose at most ${MAX_PHOTOS}.` }];
      showPhotos();
      return;
    }
    list.textContent = chosen.length ? "Getting the photos ready…" : "";
    for (const f of chosen) {
      if (!TYPES.includes(f.type) && !isHeic(f)) { photos.push({ file: f, error: "not a JPEG, PNG, WebP or HEIC picture." }); continue; }
      const out = await redraw(f);
      if (out.error) photos.push(out);
      else photos.push(out.file.size > MAX_PHOTO ? { file: out.file, error: "over 5 MB. Try a screenshot or a smaller photo." } : out);
    }
    const total = photos.reduce((n, p) => n + (p.error ? 0 : p.file.size), 0);
    if (total > MAX_TOTAL) photos.push({ file: { name: "Together", size: total }, error: "the photos are over 12 MB. Remove one." });
    showPhotos();
  }
  input.addEventListener("change", () => { clearError(input); preparing = preparePhotos(); });

  const fields = [...form.querySelectorAll("input:not([type=file]):not([name=hp_nr]), select, textarea")];
  for (const el of fields) el.addEventListener("input", () => clearError(el));

  // An error is shown right under its field (and read out with it), not only at the bottom of the form,
  // so it's on screen on a phone when the field is focused.
  function errorFor(el) {
    const id = `${el.id}-error`;
    let p = document.getElementById(id);
    if (!p) {
      p = document.createElement("p");
      p.className = "report-error";
      p.id = id;
      p.hidden = true;
      const after = el === input ? list : el;
      after.insertAdjacentElement("afterend", p);
      const ids = (el.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
      el.setAttribute("aria-describedby", [id, ...ids].join(" "));
    }
    return p;
  }
  function clearError(el) {
    el.removeAttribute("aria-invalid");
    const p = document.getElementById(`${el.id}-error`);
    if (p) { p.textContent = ""; p.hidden = true; }
  }
  function invalid(el, message) {
    el.setAttribute("aria-invalid", "true");
    const p = errorFor(el);
    p.textContent = message;
    p.hidden = false;
    say(status, "Please check the field marked in red above.", "error");
    el.focus({ preventScroll: true });
    // The whole field (label, box and message) in the middle of the screen, clear of the sticky header.
    (el.closest(".report-field") || el).scrollIntoView({ block: "center" });
  }
  function busy(on, text) {
    sending = on;
    button.disabled = on;
    if (on) button.setAttribute("aria-busy", "true");
    else button.removeAttribute("aria-busy");
    if (text !== undefined) say(status, text);
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    // Set before anything is awaited, so a second tap while photos are still being prepared does nothing.
    if (sending) return;
    busy(true, "");
    for (const el of fields) {
      if (!el.checkValidity()) {
        busy(false);
        const label = form.querySelector(`label[for="${el.id}"]`);
        const name = label ? label.firstChild.textContent.trim() : el.name;
        return invalid(el, el.validity.valueMissing ? `Please fill in "${name}".` : `Please check "${name}".`);
      }
    }
    if (preparing) {
      say(status, "Getting the photos ready…");
      await preparing;
    }
    if (photos.some((p) => p.error)) { busy(false); return invalid(input, "Please check the photos: see the note next to each one."); }

    const data = new FormData();
    for (const el of fields) if (el.value.trim()) data.append(el.name, el.value);
    const hp = form.elements.namedItem("hp_nr");
    if (hp && hp.value) data.append("hp_nr", hp.value);
    data.append("token", token);
    for (const p of photos) data.append("photos", p.file, p.file.name);

    busy(true, photos.length ? "Sending your report and photos… This can take a minute on a weak signal." : "Sending your report…");
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
    let res, body = null, timedOut = false;
    try {
      res = await fetch(API, { method: "POST", body: data, credentials: "omit", cache: "no-store", signal: stop.signal });
      try { body = await res.json(); } catch { /* not JSON */ }
    } catch {
      timedOut = stop.signal.aborted;
      res = null;
    }
    clearTimeout(timer);
    busy(false);
    if (!res) { say(status, timedOut ? SLOW : OFFLINE, "error"); status.focus(); return; }
    if (res.ok && body && body.ok && body.number) {
      number.textContent = body.number;
      form.hidden = true;
      done.hidden = false;
      done.focus();
      done.scrollIntoView({ block: "start" });
      return;
    }
    const message = body && typeof body.error === "string" && body.error
      ? body.error
      : res.status === 429 ? "Too many reports from your network. Please try again in an hour."
      : res.status === 413 ? "The photos are too large. Remove one, or use screenshots."
      : "Something went wrong. Please try again later.";
    const el = body && body.field ? form.elements.namedItem(body.field) : null;
    if (el && el.focus && el.id) invalid(el, message);
    else { say(status, message, "error"); status.focus(); }
  });

  const again = document.querySelector("[data-report-again]");
  if (again) again.addEventListener("click", (e) => {
    e.preventDefault();
    form.reset();
    for (const el of [...fields, input]) clearError(el);
    photos = [];
    preparing = null;
    token = newToken();
    showPhotos();
    say(status, "");
    done.hidden = true;
    form.hidden = false;
    form.elements.namedItem("discord").focus();
  });
}

const form = document.querySelector("[data-report]");
if (form) init(form);
