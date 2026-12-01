// The pre-order page: live prices and counts from /api/preorder/info, the build trackers from
// /api/preorder/build, the signed first-generation disclosure (a <dialog> on this page), and the order
// status lookup.
import { hideDialog, loadDisclosure, showDialog } from "./sign.js";

document.documentElement.classList.replace("no-js", "js");

const $ = (id) => document.getElementById(id);
const form = $("preorder-form");
const status = $("status");
const money = (cents) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
let info = null;

function setStatus(el, msg, error = false) {
  el.textContent = msg;
  el.classList.toggle("is-error", error);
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

// ---- live prices -------------------------------------------------------------------------------

const product = (id) => info && info.products.find((p) => p.id === id);
const lightBundle = () => {
  const l = product("light");
  return l ? l.price - info.lightBundleOff : 12900;
};

function renderPrices() {
  if (!info) return;
  if (!info.open) {
    $("closed-note").hidden = false;
    form.hidden = true;
  }
  for (const p of info.products) {
    const card = document.querySelector(`.product[data-product="${p.id}"]`);
    if (card && p.interest) {
      // an interest list: just how many people want it
      card.querySelector("[data-reserved]").textContent = String(p.reserved);
      card.querySelector("[data-people]").textContent = p.reserved === 1 ? "person is" : "people are";
      card.querySelector(".interest-count").hidden = p.reserved < 1;
    } else if (card) {
      card.querySelector("[data-price]").textContent = money(p.price);
      const bundle = card.querySelector("[data-bundle]");
      if (bundle) bundle.textContent = `+ Nova Light ${money(lightBundle())} = ${money(p.price + lightBundle())}`;
      card.querySelector("[data-reserved]").textContent = String(p.reserved);
      card.querySelector("[data-goal]").textContent = String(p.goal);
      card.querySelector("[data-bar]").style.width = `${Math.min(100, (100 * p.reserved) / p.goal)}%`;
      const next = p.tiers.find(([from]) => from > p.reserved);
      card.querySelector("[data-next]").textContent = next
        ? `${next[0] - p.reserved} more and it drops to ${money(next[1])} for everyone`
        : "lowest price reached";
      const floor = p.tiers[p.tiers.length - 1];
      const floorLine = card.querySelector("[data-floor]");
      if (floorLine && floor && floor[1] < p.price) {
        floorLine.textContent = `${money(p.price)} today, ${money(floor[1])} for everyone if the batch reaches ${floor[0]}.`;
      }
      for (const el of document.querySelectorAll(`[data-floor-of="${p.id}"]`)) if (floor) el.textContent = money(floor[1]);
      card.querySelector("[data-tiers]").replaceChildren(...p.tiers.map(([from, cents], i) => {
        const to = p.tiers[i + 1] ? p.tiers[i + 1][0] - 1 : null;
        const li = document.createElement("li");
        li.textContent = `${from === 1 ? "1" : from}${to ? `–${to}` : "+"}: ${money(cents)}`;
        if (cents === p.price) li.className = "is-now";
        return li;
      }));
      card.querySelector(".progress").hidden = false;
    }
  }
  updateBundle();
}

/** The product choices: a Flare or Quasar shows its total with the Light it needs, unless they have one. */
function renderChips() {
  const own = $("p-has-light").checked;
  for (const el of document.querySelectorAll("[data-chip]")) {
    const id = el.dataset.chip;
    if (id === "assist") continue; // interest list: no price
    const p = product(id);
    const name = p ? p.name : el.textContent.split(" · ")[0].replace(" + Light", "");
    const price = p ? p.price : { light: 17900, supernova: 59900, flare: 47000, quasar: 50000 }[id];
    const needs = id === "flare" || id === "quasar";
    el.textContent = needs && !own
      ? `${name} + Light · ${money(price + lightBundle())}`
      : `${name} · ${money(price)}`;
  }
}

async function loadInfo() {
  try {
    const res = await fetch("/api/preorder/info", { credentials: "omit", cache: "no-store" });
    if (res.ok) {
      info = await res.json();
      renderPrices();
    }
  } catch {
    /* the page still works with the prices written in it */
  }
}

// ---- the form --------------------------------------------------------------------------------------

function picked() {
  return form.querySelector('input[name="product"]:checked')?.value || "";
}

function updateBundle() {
  renderChips();
  const id = picked();
  const p = product(id);
  const needs = id === "flare" || id === "quasar";
  form.querySelector('button[type="submit"]').textContent = isInterest(id) ? "Join the interest list (free)" : "Reserve (free)";
  $("light-row").hidden = !needs;
  if (!needs) return;
  const own = $("p-has-light").checked;
  const price = p ? p.price : id === "flare" ? 47000 : 50000;
  $("bundle-total").textContent = own
    ? `${money(price)} for the ${id === "flare" ? "Flare" : "Quasar"}, used with your own Nova Light.`
    : `${money(price)} + Nova Light ${money(lightBundle())} = ${money(price + lightBundle())} right now. The ${id === "flare" ? "Flare" : "Quasar"} needs a Light, so one is reserved with it.`;
}
form.addEventListener("change", updateBundle);

for (const b of document.querySelectorAll("[data-pick]")) {
  b.addEventListener("click", () => {
    const radio = form.querySelector(`input[name="product"][value="${b.dataset.pick}"]`);
    if (radio) radio.checked = true;
    updateBundle();
    $("reserve").scrollIntoView({ behavior: reduced ? "auto" : "smooth" });
    $("p-email").focus({ preventScroll: true });
  });
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!picked()) return setStatus(status, "Pick a product.", true);
  if (!$("p-email").value.trim() || !$("p-email").checkValidity()) {
    $("p-email").focus();
    return setStatus(status, "Enter a valid email address.", true);
  }
  setStatus(status, "");
  if (isInterest(picked())) return joinInterest();
  openDisclosure(true);
});

// An interest list (Drive Assist) has nothing to sign and never asks for money: send it straight away.
function isInterest(id) {
  const p = product(id);
  return p ? !!p.interest : id === "assist";
}

async function joinInterest() {
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  setStatus(status, "Sending…");
  const data = new FormData(form);
  const r = await postJson("/api/preorder", {
    product: picked(),
    email: String(data.get("email") || "").trim(),
    name: data.get("name"),
    region: data.get("region"),
    car: data.get("car"),
    notes: data.get("notes"),
    website: data.get("website"),
  });
  button.disabled = false;
  if (r.error) return setStatus(status, r.error, true);
  setStatus(status, "");
  $("thanks-line").textContent = "I've sent you a link to confirm you're on the interest list. It only counts once you've confirmed. There's nothing to pay.";
  form.hidden = true;
  $("thanks").hidden = false;
  $("thanks").focus();
  loadInfo();
}

$("again").addEventListener("click", () => {
  form.reset();
  $("thanks").hidden = true;
  form.hidden = false;
  updateBundle();
  $("p-email").focus();
});

// ---- the disclosure and signature (sign.js) ---------------------------------------------------------

let disclosure = null;
const disclosureReady = loadDisclosure({
  mode: "reserve",
  submitLabel: "Sign and reserve",
  onSign: async ({ signedName, signature }) => {
    const data = new FormData(form);
    const r = await postJson("/api/preorder", {
      product: picked(),
      email: String(data.get("email") || "").trim(),
      name: data.get("name"),
      region: data.get("region"),
      car: data.get("car"),
      notes: data.get("notes"),
      website: data.get("website"),
      hasLight: $("p-has-light").checked,
      consent: true,
      signedName,
      signature,
    });
    if (r.error) return r.error;
    $("thanks-line").textContent = "I've sent you a link to confirm your reservation. It only counts once you've confirmed. Nothing has been charged.";
    form.hidden = true;
    $("thanks").hidden = false;
    $("thanks").focus();
    loadInfo();
    return null;
  },
}).then((d) => (disclosure = d)).catch((e) => setStatus(status, e.message, true));

async function openDisclosure(signing) {
  await disclosureReady;
  if (disclosure) disclosure.open(signing, $("p-name").value);
}
$("read-disclosure").addEventListener("click", () => openDisclosure(false));

// ---- build trackers ----------------------------------------------------------------------------------

const tracker = $("tracker");
let builds = null;

async function openTracker(id) {
  $("t-title").textContent = `${product(id)?.name || "Nova"} build tracker`;
  $("t-list").replaceChildren();
  $("t-line").textContent = "Loading…";
  showDialog(tracker);
  if (!builds) {
    try {
      const res = await fetch("/api/preorder/build", { credentials: "omit", cache: "no-store" });
      builds = res.ok ? await res.json() : null;
    } catch {
      builds = null;
    }
  }
  const b = builds && builds.products.find((x) => x.id === id);
  if (!b) {
    $("t-line").textContent = "Couldn't load the tracker. Please try again later.";
    return;
  }
  $("t-line").textContent = b.batch
    ? `Batch ${b.batch}: ${b.units} ${b.units === 1 ? "unit" : "units"}. Each step is ticked off as it happens.`
    : "No batch has started yet. The first one starts when 10 people have reserved and paid, right before the parts are ordered. Here's what happens then:";
  $("t-list").replaceChildren(...b.steps.map((s) => {
    const li = document.createElement("li");
    li.className = s.doneAt ? "is-done" : "";
    li.append(Object.assign(document.createElement("span"), { className: "tick", textContent: s.doneAt ? "✓" : "" }));
    li.append(Object.assign(document.createElement("span"), { textContent: s.label }));
    if (s.doneAt) {
      li.append(Object.assign(document.createElement("span"), {
        className: "when", textContent: new Date(s.doneAt).toLocaleDateString(undefined, { day: "numeric", month: "short" }),
      }));
    }
    return li;
  }));
}
for (const card of document.querySelectorAll(".product[data-product]:not([data-interest])")) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "link-btn small";
  b.textContent = "Build tracker";
  b.addEventListener("click", () => openTracker(card.dataset.product));
  card.append(b);
}
$("t-close").addEventListener("click", () => hideDialog(tracker));
tracker.addEventListener("click", (e) => { if (e.target === tracker) hideDialog(tracker); });
tracker.addEventListener("close", () => document.documentElement.classList.remove("has-dialog"));

// ---- order status lookup -------------------------------------------------------------------------------

$("lookup-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("l-email");
  if (!input.value.trim() || !input.checkValidity()) return setStatus($("l-status"), "Enter the email address you reserved with.", true);
  const b = e.submitter || $("lookup-form").querySelector("button");
  b.disabled = true;
  setStatus($("l-status"), "Sending…");
  const r = await postJson("/api/preorder/lookup", { email: input.value.trim(), website: $("l-website").value });
  b.disabled = false;
  if (r.error) return setStatus($("l-status"), r.error, true);
  setStatus($("l-status"), "If that address has a reservation, a link to its status is on its way. Check your email.");
});

if (location.hash === "#disclosure") openDisclosure(false);
loadInfo();
