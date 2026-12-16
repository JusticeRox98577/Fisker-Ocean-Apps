// Driftwood beta admin. Sign-in is a one-time link emailed to the admin address; the session is an
// HttpOnly cookie, so this script never sees it. Feature and product names come from the sign-up
// page itself, so editing index.html updates them here too.
document.documentElement.classList.replace("no-js", "js");

const $ = (id) => document.getElementById(id);
let data = { responses: [], boards: 4 };
let labels = { features: {}, products: {}, car: {}, phone: {}, install: {} };

function say(el, text, kind) {
  el.textContent = text;
  el.classList.toggle("is-error", kind === "error");
  el.classList.toggle("is-ok", kind === "ok");
}

async function call(url, body) {
  try {
    const res = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
    });
    const out = await res.json().catch(() => null);
    if (res.status === 401 && url !== "/api/admin/session") return { signedOut: true };
    if (res.ok && out) return out;
    return { error: (out && out.error) || `Something went wrong (${res.status}).` };
  } catch {
    return { error: "Couldn't reach the server. Check your connection." };
  }
}

/** Names for the ids, read from the sign-up page. */
async function loadLabels() {
  try {
    const html = await (await fetch("/", { cache: "no-store" })).text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    for (const box of doc.querySelectorAll('input[name="features"]')) {
      labels.features[box.value] = box.closest(".feature")?.querySelector("b")?.textContent || box.value;
    }
    for (const name of ["products", "install"]) {
      for (const box of doc.querySelectorAll(`input[name="${name}"]`)) {
        labels[name][box.value] = box.parentElement?.querySelector("span")?.textContent || box.value;
      }
    }
    for (const [name, id] of [["car", "f-car"], ["phone", "f-phone"]]) {
      for (const o of doc.querySelectorAll(`#${id} option`)) if (o.value) labels[name][o.value] = o.textContent;
    }
  } catch { /* ids are shown instead */ }
}
// Features taken off the sign-up page: earlier answers still show a readable name.
const RETIRED = {
  features: { carplay: "CarPlay / Android Auto (no longer offered)" },
  products: { flare: "Driftwood Flare (no longer offered)", quasar: "Driftwood Quasar (no longer offered)" },
};
const label = (kind, id) => labels[kind][id] || RETIRED[kind]?.[id] || id;

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const date = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
const PICK_TEXT = { invited: "Invited, no answer yet", accepted: "Said yes", declined: "Said no" };
const active = () => data.responses.filter((r) => r.pick === "invited" || r.pick === "accepted");

function renderSlots() {
  const list = $("slots");
  const taken = active().sort((a, b) => (a.pickedAt < b.pickedAt ? -1 : 1));
  list.replaceChildren(
    ...Array.from({ length: data.boards }, (_, i) => {
      const r = taken[i];
      const li = el("li", `slot${r ? ` is-${r.pick}` : ""}`);
      li.append(el("span", "slot-n", `Board ${i + 1}`));
      if (r) {
        li.append(el("b", "", r.name || r.email), el("span", "slot-state", PICK_TEXT[r.pick]));
      } else {
        li.append(el("b", "", "Free"), el("span", "slot-state", "Pick someone below"));
      }
      return li;
    }),
  );
}

function tally() {
  const byFeature = new Map();
  const interest = {};
  for (const r of data.responses) {
    r.features.slice(0, 5).forEach((f, i) => {
      const t = byFeature.get(f) || { f, points: 0, picks: 0, first: 0 };
      t.points += 5 - i;
      t.picks += 1;
      if (i === 0) t.first += 1;
      byFeature.set(f, t);
    });
    for (const p of r.products) interest[p] = (interest[p] || 0) + 1;
  }
  return { features: [...byFeature.values()].sort((a, b) => b.points - a.points || b.first - a.first), interest };
}

function renderStats() {
  const { features, interest } = tally();
  const max = features[0]?.points || 1;
  $("ranking").replaceChildren(
    ...(features.length
      ? features.map((t) => {
          const li = el("li");
          const top = el("div", "rank-top");
          top.append(el("span", "rank-name", label("features", t.f)), el("span", "rank-pts", `${t.points} pts · ${t.picks} ${t.picks === 1 ? "pick" : "picks"} · ${t.first}× #1`));
          const bar = el("div", "bar");
          const fill = el("i");
          fill.style.width = `${Math.max(4, (t.points / max) * 100)}%`;
          bar.append(fill);
          li.append(top, bar);
          return li;
        })
      : [el("li", "muted", "No answers yet.")]),
  );
  const products = Object.entries(interest).sort((a, b) => b[1] - a[1]);
  $("interest").replaceChildren(
    ...(products.length
      ? products.map(([p, n]) => {
          const li = el("li");
          li.append(el("span", "", label("products", p)), el("b", "", String(n)));
          return li;
        })
      : [el("li", "muted", "No answers yet.")]),
  );
}

function matches(r, q, f) {
  if (f === "none" && r.pick) return false;
  if (f === "picked" && !(r.pick === "invited" || r.pick === "accepted")) return false;
  if (f === "declined" && r.pick !== "declined") return false;
  if (!q) return true;
  const hay = [r.email, r.name, r.region, r.car, label("car", r.car), r.notes, r.otherFeature, ...r.features.map((x) => label("features", x))]
    .join(" ")
    .toLowerCase();
  return hay.includes(q);
}

function renderPeople() {
  const q = $("search").value.trim().toLowerCase();
  const f = $("filter").value;
  const full = active().length >= data.boards;
  const rows = data.responses.filter((r) => matches(r, q, f)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  $("people-n").textContent = String(data.responses.length);
  $("people").replaceChildren(
    ...(rows.length
      ? rows.map((r) => {
          const li = el("li", "person panel");
          const head = el("div", "person-head");
          const who = el("div");
          who.append(el("h3", "", r.name || r.email));
          const mail = el("a", "small", r.email);
          mail.href = `mailto:${r.email}`;
          who.append(mail);
          head.append(who);
          if (r.pick) head.append(el("span", `pill is-${r.pick}`, PICK_TEXT[r.pick]));
          li.append(head);

          const facts = [
            r.car && label("car", r.car),
            r.region,
            r.phone && label("phone", r.phone),
            r.install && `Install: ${label("install", r.install)}`,
            `Signed up ${date(r.createdAt)}`,
          ].filter(Boolean);
          li.append(el("p", "facts", facts.join(" · ")));
          if (r.products.length) li.append(el("p", "small muted", `Wants to test: ${r.products.map((p) => label("products", p)).join(", ")}`));
          if (r.signedName) {
            const sig = el("p", "facts", `Signed the disclosure (v${r.signedVersion}) as "${r.signedName}", ${date(r.signedAt)} · `);
            const a = el("a", "", "see signature");
            a.href = `/api/admin/tester-signature?email=${encodeURIComponent(r.email)}`;
            a.target = "_blank";
            a.rel = "noopener";
            sig.append(a);
            li.append(sig);
          }

          const ol = el("ol", "top5");
          for (const x of r.features) ol.append(el("li", "", label("features", x)));
          if (r.features.length) li.append(ol);
          if (r.otherFeature) li.append(el("p", "small", `Also wants: ${r.otherFeature}`));
          if (r.notes) li.append(el("p", "notes", r.notes));

          const actions = el("div", "actions");
          const btn = (text, cls, fn, disabled = false) => {
            const b = el("button", `btn btn-small ${cls}`, text);
            b.type = "button";
            b.disabled = disabled;
            b.addEventListener("click", () => fn(b));
            actions.append(b);
          };
          if (!r.pick || r.pick === "declined") {
            btn(full ? "All boards taken" : "Pick as tester", full ? "btn-ghost" : "btn-primary", (b) => act(b, "pick", r, `Email ${r.email} that they've been picked?`), full);
          }
          if (r.pick === "invited") btn("Re-send invitation", "btn-ghost", (b) => act(b, "pick", r, `Send ${r.email} a new invitation link? The old link stops working.`));
          if (r.pick === "invited" || r.pick === "accepted") btn("Un-pick", "btn-ghost", (b) => act(b, "unpick", r, `Free ${r.name || r.email}'s board? Their link stops working. No email is sent.`));
          const frees = r.pick === "invited" || r.pick === "accepted" ? " This also frees their board, and no email is sent." : "";
          btn("Delete", "btn-ghost btn-danger", (b) => act(b, "delete", r, `Delete ${r.email}'s answer for good?${frees}`));
          li.append(actions);
          return li;
        })
      : [el("li", "muted", data.responses.length ? "Nobody matches." : "No sign-ups yet.")]),
  );
}

function render() {
  renderSlots();
  renderStats();
  renderPeople();
}

async function act(button, what, r, question) {
  if (!confirm(question)) return;
  button.disabled = true;
  say($("dash-status"), what === "pick" ? "Sending the email…" : "Saving…");
  const out = await call(`/api/admin/${what}`, { email: r.email });
  if (out.signedOut) return showSignIn();
  if (out.error) {
    button.disabled = false;
    say($("dash-status"), out.error, "error");
    $("dash-status").focus();
    return;
  }
  const done = { pick: out.resent ? `New invitation sent to ${r.email}.` : `${r.email} is picked and has been emailed.`, unpick: "Board freed.", delete: "Deleted." };
  await load();
  say($("dash-status"), done[what], "ok");
}

// ---- Driftwood boxes (Driftwood Harbor and Driftwood Buoy) ---------------------------------------------------------------------------

const TX = ["sent", "not parked", "12 V low", "not set up for this car yet", "gate not raised", "not a Driftwood Harbor"];
async function loadBoxes() {
  const out = await call("/api/admin/boxes");
  if (out.signedOut || out.error) return;
  $("box-n").textContent = String(out.boxes.length);
  $("boxes").replaceChildren(...(out.boxes.length ? out.boxes.map((b) => {
    const li = el("li", "person panel");
    const light = b.kind === "light";
    li.append(el("h3", "", `${light ? "Driftwood Buoy" : "Driftwood Harbor"} ${b.uid}`));
    li.append(el("p", "facts", [
      `Last seen ${when(b.last_seen)}`,
      `firmware ${ver(b.fw)}`,
      b.v12 ? `12 V ${(b.v12 / 1000).toFixed(1)} V` : "12 V not measured",
      b.rsrp ? `signal ${b.rsrp} dBm` : "",
      ...(light ? [
        ["starting", "parked", "car awake", "self-protect (12 V low)"][b.state] || "",
        `${b.budget_kb} kB of data this month`,
        b.alerts ? "12 V alert open" : "",
      ] : [
        `${b.phones} paired phone${b.phones === 1 ? "" : "s"}`,
        `${b.commands} remote commands`,
        b.last_cmd_action ? `last: ${b.last_cmd_result >= 128 ? "refused by the car" : TX[b.last_cmd_result] || b.last_cmd_result}` : "",
      ]),
    ].filter(Boolean).join(" · ")));
    if (light) {
      // the research build is for the owner's own board only (the Research tab)
      const actions = el("div", "actions");
      if (b.research) {
        actions.append(el("span", "small muted", "Research board: see the Research tab."));
      } else {
        const mark = el("button", "btn btn-small btn-ghost", "Mark as research board");
        mark.type = "button";
        mark.addEventListener("click", () => {
          if (confirm(`Mark ${b.uid} as a research board? Only for your own board with the research build: its check-ins then get bit rates and capture requests.`)) markResearch(b.uid, true);
        });
        actions.append(mark);
      }
      // the dev TX build is for the owner's own test board only (the Transmit tab)
      if (b.dev_tx) {
        actions.append(el("span", "small muted", "Dev TX board: see the Transmit tab."));
      } else {
        const tx = el("button", "btn btn-small btn-ghost", "Mark as dev TX");
        tx.type = "button";
        tx.addEventListener("click", () => {
          const pub = (txKey && txKey.pub) || (prompt("The dev command public key built into this board's firmware (64 hex digits):") || "").trim().toLowerCase();
          if (!pub) return;
          if (confirm(`Mark ${b.uid} as a dev TX board? Only for your own test board with the dev TX build: it then gets signed transmit commands and follows the dev release channel only.`)) markDevTx(b.uid, true, pub);
        });
        actions.append(tx);
      }
      li.append(actions);
    }
    return li;
  }) : [el("li", "muted", "No Driftwood box has checked in yet.")]));
}

// ---- pre-orders ---------------------------------------------------------------------------------

const PRE_STATUS = { unconfirmed: "not confirmed yet", confirmed: "reserved", deposit_requested: "deposit asked",
  deposit_paid: "deposit paid", balance_requested: "rest asked", paid: "paid in full", cancelled: "cancelled" };
const usd = (c) => `$${(c / 100).toFixed(c % 100 ? 2 : 0)}`;
/** Whether payments go through Stripe (people pay on their reservation page; no link to paste). */
let stripeOn = false;

/** A payment link box and button: kind "deposit" (to everyone reserved) or "balance" (to everyone whose deposit is paid). */
function payBox(p, kind, n) {
  const wrap = el("div", "actions");
  const link = el("input", "input");
  link.hidden = stripeOn;
  link.placeholder = kind === "deposit" ? "Deposit payment link ($100, https://…)" : "Payment link for the rest (https://…)";
  link.setAttribute("aria-label", `${p.name} ${kind} payment link`);
  const send = el("button", "btn btn-small btn-primary",
    kind === "deposit" ? `Ask ${n} for the deposit` : `Ask ${n} for the rest (closes the batch)`);
  send.type = "button";
  send.addEventListener("click", async () => {
    const q = stripeOn
      ? (kind === "deposit"
        ? `Email ${n} people to pay the ${p.name} deposit on their reservation page (Stripe)?`
        : `Email ${n} people to pay the rest of the ${p.name} price on their reservation page (Stripe)? This closes the batch at today's price and starts its build tracker.`)
      : kind === "deposit"
      ? `Email the ${p.name} deposit link to ${n} people?`
      : `Email ${n} people for the rest of the ${p.name} price? This closes the batch at today's price and starts its build tracker. Each email states that person's amount, so use a payment link where they enter it (or one link per amount).`;
    if (!window.confirm(q)) return;
    send.disabled = true;
    const r = await call("/api/admin/preorders/request", { product: p.id, link: link.value.trim(), kind });
    send.disabled = false;
    if (r.error) return say($("dash-status"), r.error, "error");
    const missed = r.failed.length ? ` Not sent to: ${r.failed.join(", ")}.` : "";
    say($("dash-status"), `Sent to ${r.sent}.${r.batch ? ` This is batch ${r.batch}.` : ""}${missed}`, missed ? "error" : "ok");
    loadPreorders();
  });
  wrap.append(link, send);
  return wrap;
}

function buildBox(p, b) {
  const box = el("details", "panel");
  const done = b.steps.filter((s) => s.doneAt).length;
  box.append(el("summary", "", b.batch ? `Batch ${b.batch} build (${done} of ${b.steps.length} done)` : "Build tracker: starts when a batch is asked for the rest"));
  if (!b.batch) return box;
  const list = el("ol", "checklist");
  for (const s of b.steps) {
    const li = el("li", s.doneAt ? "is-done" : "");
    const label = el("label");
    const tick = el("input");
    tick.type = "checkbox";
    tick.checked = !!s.doneAt;
    tick.addEventListener("change", async () => {
      tick.disabled = true;
      const r = await call("/api/admin/preorders/step", { product: p.id, batch: b.batch, step: s.id, done: tick.checked });
      tick.disabled = false;
      if (r.error) {
        tick.checked = !tick.checked;
        return say($("dash-status"), r.error, "error");
      }
      li.className = tick.checked ? "is-done" : "";
    });
    label.append(tick, el("span", "", s.label));
    li.append(label);
    if (s.doneAt) li.append(el("span", "when", when(s.doneAt)));
    list.append(li);
  }
  box.append(list);
  return box;
}

function preProduct(p, rows, build) {
  const li = el("li", "slot");
  if (p.interest) {
    // an interest list: a count only, nobody is ever asked to pay
    li.append(el("span", "slot-n", p.name), el("b", "", `${p.reserved} interested`), el("span", "slot-state", "interest list, no payments"));
    return li;
  }
  li.append(el("span", "slot-n", p.retired ? `${p.name} (no longer offered)` : p.name), el("b", "", `${p.reserved} of ${p.goal} in the open batch`),
    el("span", "slot-state", `now ${usd(p.price)}, deposit ${usd(p.deposit)}`));
  const reserved = rows.filter((r) => r.product === p.id && r.status === "confirmed").length;
  const deposits = rows.filter((r) => r.product === p.id && r.status === "deposit_paid").length;
  if (p.reserved >= p.goal && reserved) li.append(payBox(p, "deposit", reserved));
  if (deposits) li.append(payBox(p, "balance", deposits));
  if (build) li.append(buildBox(p, build));
  return li;
}

function preRow(r, names) {
  const li = el("li", "person panel");
  li.append(el("h3", "", `${names[r.product] || r.product}: ${r.name || r.email}`));
  const bundle = r.bundle === "light" ? "with a Buoy" : r.bundle === "has-light" ? "has own Buoy"
    : r.bundle ? `bundled with ${names[r.bundle] || r.bundle}` : "";
  li.append(el("p", "facts", [r.email, PRE_STATUS[r.status] || r.status, usd(r.price), bundle, r.batch ? `batch ${r.batch}` : "",
    r.region, r.car, r.confirmedAt ? `confirmed ${when(r.confirmedAt)}` : `asked ${when(r.createdAt)}`,
    r.paidAt ? `deposit ${when(r.paidAt)}` : "", r.balancePaidAt ? `paid ${when(r.balancePaidAt)}` : "",
    r.payState === "processing" ? "bank payment clearing" : r.payState === "failed" ? "bank payment failed" : "",
    r.refunded ? `${usd(r.refunded)} refunded` : "",
    r.warranty ? `3-yr warranty (+${usd(r.warranty)})` : r.warrantyIncluded ? "3-yr warranty (in the price)" : "",
    // paid outside Stripe (a pasted link): the add-on can't be chosen on their page, so it's added here by hand
    r.canAddWarranty && r.status === "balance_requested" && !stripeOn ? "can add the 3-yr warranty (+$79) by hand if they ask" : ""].filter(Boolean).join(" · ")));
  const pis = [["deposit", r.depositPi], ["balance", r.balancePi]].filter(([, pi]) => pi);
  if (pis.length) {
    const line = el("p", "facts", "Stripe: ");
    pis.forEach(([kind, pi], i) => {
      const a = el("a", "", kind);
      a.href = `https://dashboard.stripe.com/payments/${encodeURIComponent(pi)}`;
      a.target = "_blank";
      a.rel = "noopener";
      if (i) line.append(" · ");
      line.append(a);
    });
    li.append(line);
  }
  if (r.signedName) {
    const sig = el("p", "facts", `Signed the disclosure (v${r.signedVersion}) as "${r.signedName}", ${when(r.signedAt)} · `);
    const a = el("a", "", "see signature");
    a.href = `/api/admin/preorders/signature?id=${r.id}`;
    a.target = "_blank";
    a.rel = "noopener";
    sig.append(a);
    li.append(sig);
  }
  if (r.notes) li.append(el("p", "notes", r.notes));
  const actions = el("div", "actions");
  const button = (label, status, question, extra = {}) => {
    const b = el("button", "btn btn-small btn-ghost", label);
    b.type = "button";
    b.addEventListener("click", async () => {
      if (question && !window.confirm(question)) return;
      b.disabled = true;
      const x = await call("/api/admin/preorders/mark", { id: r.id, status, ...extra });
      b.disabled = false;
      if (x.error) return say($("dash-status"), x.error, "error");
      loadPreorders();
    });
    actions.append(b);
  };
  if (r.status === "deposit_requested") button("Deposit paid", "deposit_paid");
  if (r.status === "balance_requested") button("Paid in full", "paid");
  if (r.status === "balance_requested" && r.canAddWarranty) {
    button("Paid in full + 3-yr warranty", "paid", "Record the balance as paid by hand, with the 3-year warranty add-on paid too?", { warranty: true });
  }
  if (r.status !== "cancelled") button("Cancel", "cancelled", `Cancel ${r.email}'s reservation? Refund any payment with the Refund button (or in the payment provider).`);
  // refund through Stripe: what was paid there and isn't refunded yet
  const paidIn = (r.depositPi ? r.deposit : 0) + (r.balancePi && r.status === "paid" ? r.price - r.deposit + (r.warranty || 0) : 0);
  const left = paidIn - (r.refunded || 0);
  if (stripeOn && left > 0) {
    const b = el("button", "btn btn-small btn-ghost", "Refund…");
    b.type = "button";
    b.addEventListener("click", async () => {
      const answer = window.prompt(`Refund how much to ${r.email}? Up to ${usd(left)} (the balance payment is refunded first, then the deposit).`, (left / 100).toFixed(2));
      if (answer === null) return;
      const cents = Math.round(Number(answer.replaceAll("$", "").replaceAll(",", "").trim()) * 100);
      if (!Number.isFinite(cents) || cents <= 0) return say($("dash-status"), "Enter an amount like 100 or 129.50.", "error");
      b.disabled = true;
      const x = await call("/api/admin/preorders/refund", { id: r.id, amount: cents });
      b.disabled = false;
      if (x.error) return say($("dash-status"), x.error, "error");
      say($("dash-status"), `Refunded ${usd(x.refunded)} to ${r.email}.`, "ok");
      loadPreorders();
    });
    actions.append(b);
  }
  if (r.status === "cancelled") button("Back to reserved", "confirmed");
  if (actions.childElementCount) li.append(actions);
  return li;
}

/** Which Stripe account and mode the site's key belongs to, and its latest payment pages. */
async function stripeCheck(out) {
  const s = await call("/api/admin/stripe");
  if (s.error) return say(out, s.error, "error");
  if (!s.configured) return say(out, "Stripe isn't set up: no STRIPE_SECRET_KEY.", "error");
  const acct = s.account.error ? `account error: ${s.account.error}` : `${s.account.name || "(no name)"} · ${s.account.id}`;
  const lines = [`Mode: ${s.mode.toUpperCase()} · ${acct} · webhook secret ${s.webhookSecret ? "set" : "MISSING"}`];
  if (s.sessions.error) lines.push(`Payment pages: ${s.sessions.error}`);
  else if (!s.sessions.length) lines.push("No payment pages yet.");
  else for (const x of s.sessions) {
    lines.push(`${when(x.created)} · ${x.id.slice(0, 14)}… · ${x.status}/${x.paymentStatus} · ${usd(x.amount || 0)} · reservation ${x.reservation ?? "?"} ${x.kind ?? ""}`);
  }
  out.textContent = lines.join("\n");
  out.style.whiteSpace = "pre-wrap";
}

async function loadPreorders() {
  const [out, build] = await Promise.all([call("/api/admin/preorders"), call("/api/preorder/build")]);
  if (out.signedOut || out.error) return;
  stripeOn = !!out.stripe;
  const names = Object.fromEntries(out.products.map((p) => [p.id, p.name]));
  const builds = Object.fromEntries(((build && build.products) || []).map((b) => [b.id, b]));
  $("pre-products").replaceChildren(...out.products.map((p) => preProduct(p, out.preorders, builds[p.id])));
  if (stripeOn && !document.getElementById("stripe-check")) {
    const box = el("div", "actions");
    box.id = "stripe-check";
    const b = el("button", "btn btn-small btn-ghost", "Check Stripe");
    b.type = "button";
    const outLine = el("p", "facts", "");
    b.addEventListener("click", () => stripeCheck(outLine));
    box.append(b, outLine);
    $("pre-products").after(box);
  }
  $("preorders").replaceChildren(...(out.preorders.length
    ? out.preorders.map((r) => preRow(r, names))
    : [el("li", "muted", "No reservations yet.")]));
}

// ---- parts shop (src/shop.ts) --------------------------------------------------------------------

const SHOP_STATUS = { pending: "Checkout open (not paid)", paid: "Paid: to ship", shipped: "Shipped", cancelled: "Cancelled" };
const SHOP_PILL = { pending: "invited", paid: "invited", shipped: "accepted", cancelled: "declined" };

function stockCard(i) {
  const li = el("li", "slot");
  li.append(el("span", "slot-n", i.sku), el("b", "", i.name),
    el("span", "slot-state", `${i.price === null ? "price not set" : usd(i.price)} · up to ${i.max} per order${i.orderable ? "" : " · not for sale (coming soon)"}`));
  const row = el("div", "stock-row");
  const qty = el("input", "input");
  qty.type = "number";
  qty.min = "0";
  qty.step = "1";
  qty.inputMode = "numeric";
  qty.value = String(i.stock);
  qty.setAttribute("aria-label", `${i.name} in stock`);
  const b = el("button", "btn btn-small btn-ghost", "Save stock");
  b.type = "button";
  b.addEventListener("click", async () => {
    const n = Number(qty.value);
    if (!Number.isInteger(n) || n < 0) return say($("dash-status"), "Stock is a whole number, 0 or more.", "error");
    b.disabled = true;
    const x = await call("/api/admin/shop/stock", { sku: i.sku, qty: n });
    b.disabled = false;
    if (x.error) return say($("dash-status"), x.error, "error");
    say($("dash-status"), `${i.name}: ${x.qty} in stock.`, "ok");
  });
  row.append(qty, b);
  li.append(row);
  return li;
}

function shopOrder(o) {
  const li = el("li", "person panel");
  const head = el("div", "person-head");
  head.append(el("h3", "", `Order ${o.id}: ${o.name || o.email || "(not paid yet)"}`), el("span", `pill is-${SHOP_PILL[o.status] || "declined"}`, SHOP_STATUS[o.status] || o.status));
  li.append(head);
  li.append(el("p", "facts", [o.email, `${usd(o.total)} (${usd(o.subtotal)} + ${o.shipping ? usd(o.shipping) : "free"} shipping)`,
    `started ${when(o.createdAt)}`, o.paidAt ? `paid ${when(o.paidAt)}` : "", o.shippedAt ? `shipped ${when(o.shippedAt)}` : ""].filter(Boolean).join(" · ")));
  li.append(el("p", "facts", o.items.map((l) => `${l.qty} × ${l.name} (${l.sku})`).join(" · ")));
  if (o.address.length) li.append(el("p", "notes", [o.name, ...o.address].filter(Boolean).join("\n")));
  if (o.tracking) li.append(el("p", "facts", `Tracking: ${o.tracking}`));
  if (o.stockNote) li.append(el("p", "d-more", `Check this: ${o.stockNote}`));
  if (o.paymentIntent) {
    const a = el("a", "", "See the payment in Stripe");
    a.href = `https://dashboard.stripe.com/payments/${encodeURIComponent(o.paymentIntent)}`;
    a.target = "_blank";
    a.rel = "noopener";
    const p = el("p", "facts");
    p.append(a);
    li.append(p);
  }
  if (o.status === "paid") {
    const actions = el("div", "actions");
    const note = el("input", "input");
    note.maxLength = 300;
    note.placeholder = "Tracking or note for the buyer (optional)";
    note.setAttribute("aria-label", `Tracking for order ${o.id}`);
    const b = el("button", "btn btn-small btn-primary", "Mark shipped");
    b.type = "button";
    b.addEventListener("click", async () => {
      if (!window.confirm(`Mark order ${o.id} shipped and email ${o.email || "the buyer"}?`)) return;
      b.disabled = true;
      const x = await call("/api/admin/shop/ship", { id: o.id, tracking: note.value.trim() });
      b.disabled = false;
      if (x.error) return say($("dash-status"), x.error, "error");
      say($("dash-status"), x.emailed ? `Order ${o.id} shipped; the buyer has been emailed.` : `Order ${o.id} shipped, but the email didn't go out.`, x.emailed ? "ok" : "error");
      loadShop();
    });
    actions.append(note, b);
    li.append(actions);
  }
  return li;
}

async function loadShop() {
  const out = await call("/api/admin/shop");
  if (out.signedOut || out.error) return;
  $("shop-stock").replaceChildren(...out.items.map(stockCard));
  // checkouts nobody finished aren't worth showing once they're cancelled
  const orders = out.orders.filter((o) => o.status !== "cancelled" || o.paidAt);
  $("shop-orders").replaceChildren(...(orders.length ? orders.map(shopOrder) : [el("li", "muted", "No orders yet.")]));
}
$("shop-reload").addEventListener("click", loadShop);

// ---- hand updates (src/handupdate.ts) -----------------------------------------------------------

const HAND_STATUS = { new: "New", scheduled: "Scheduled", done: "Done", cancelled: "Cancelled" };
const HAND_PILL = { new: "invited", scheduled: "invited", done: "accepted", cancelled: "declined" };
let hand = [];

function handRow(r) {
  const li = el("li", "person panel");
  const head = el("div", "person-head");
  const who = el("div");
  who.append(el("h3", "", `${r.name}, ${r.area}`), el("span", "small muted", `Request ${r.id} · ${when(r.createdAt)}`));
  head.append(who, el("span", `pill is-${HAND_PILL[r.status] || "declined"}`, HAND_STATUS[r.status] || r.status));
  li.append(head);
  const mail = el("a", "", r.email);
  mail.href = `mailto:${encodeURIComponent(r.email).replace(/%40/g, "@")}?subject=${encodeURIComponent("Your Driftwood hand update")}`;
  const facts = el("p", "facts");
  facts.append(mail, ` · ${r.needLabel}`, r.version ? ` · Driftwood ${r.version}` : "", r.heard ? ` · heard from: ${r.heard}` : "");
  li.append(facts);
  li.append(el("p", "notes", `When: ${r.times}`));
  if (r.notes) li.append(el("p", "notes", r.notes));
  const actions = el("div", "actions");
  const pick = el("select", "input");
  pick.setAttribute("aria-label", `Status of request ${r.id}`);
  for (const [v, t] of Object.entries(HAND_STATUS)) {
    const o = el("option", "", t);
    o.value = v;
    o.selected = v === r.status;
    pick.append(o);
  }
  const save = el("button", "btn btn-small btn-primary", "Save status");
  save.type = "button";
  save.addEventListener("click", async () => {
    save.disabled = true;
    const x = await call("/api/admin/hand-updates/status", { id: r.id, status: pick.value });
    save.disabled = false;
    if (x.error) return say($("dash-status"), x.error, "error");
    say($("dash-status"), `${r.name}: ${HAND_STATUS[x.status].toLowerCase()}.`, "ok");
    loadHand();
  });
  const del = el("button", "btn btn-small btn-ghost btn-danger", "Delete");
  del.type = "button";
  del.addEventListener("click", async () => {
    if (!confirm(`Delete the request from ${r.name} (${r.email})? This can't be undone.`)) return;
    del.disabled = true;
    const x = await call("/api/admin/hand-updates/delete", { id: r.id });
    del.disabled = false;
    if (x.error) return say($("dash-status"), x.error, "error");
    say($("dash-status"), `Deleted the request from ${r.name}.`, "ok");
    loadHand();
  });
  actions.append(pick, save, del);
  li.append(actions);
  return li;
}

function renderHand() {
  const f = $("hand-filter").value;
  const rows = hand.filter((r) => f === "all" || (f === "open" ? r.status === "new" || r.status === "scheduled" : r.status === f));
  const fresh = hand.filter((r) => r.status === "new").length;
  $("hand-n").textContent = fresh ? `${hand.length}, ${fresh} new` : String(hand.length);
  $("hand-list").replaceChildren(...(rows.length ? rows.map(handRow) : [el("li", "muted", hand.length ? "None with this status." : "No requests yet.")]));
}

async function loadHand() {
  const out = await call("/api/admin/hand-updates");
  if (out.signedOut || out.error) return;
  hand = out.requests;
  renderHand();
}
$("hand-reload").addEventListener("click", loadHand);
$("hand-filter").addEventListener("change", renderHand);

// ---- box codes (Driftwood Buoy) ---------------------------------------------------------------------

$("code-make").addEventListener("click", async () => {
  const uid = $("code-uid").value.trim().toLowerCase();
  $("code-out").hidden = true;
  if (!/^[0-9a-f]{24}$/.test(uid)) {
    $("code-msg").textContent = "The device ID is 24 hex digits (nova id on the board).";
    return;
  }
  $("code-msg").textContent = "Making it…";
  const out = await call("/api/admin/boxes/code", { uid });
  if (out.signedOut || out.error) {
    $("code-msg").textContent = out.error || "Sign in again.";
    return;
  }
  $("code-msg").textContent = `Code for ${out.uid}: print it now, it isn't shown again.`;
  $("code-out").textContent = out.code;
  $("code-out").hidden = false;
});

// ---- Driftwood Harbor device keys --------------------------------------------------------------------------

$("key-set").addEventListener("click", async () => {
  const uid = $("key-uid").value.trim().toLowerCase();
  const pub = $("key-pub").value.trim().toLowerCase();
  if (!/^[0-9a-f]{24}$/.test(uid)) return ($("key-msg").textContent = "The device ID is 24 hex digits (nova id on the board).");
  if (!/^[0-9a-f]{64}$/.test(pub)) return ($("key-msg").textContent = "The device key is 64 hex digits.");
  $("key-msg").textContent = "Registering…";
  const out = await call("/api/admin/boxes/key", { uid, pub });
  $("key-msg").textContent = out.signedOut ? "Sign in again." : out.error || `Device key registered for ${out.uid}.`;
});

// ---- CAN research (the owner's own Driftwood Buoy with the research build) ---------------------------
// Server: src/research.ts. The ID map arrives as the board's own "NLR1" block and is decoded here.

let resRates = [];            // the firmware's bit rate list: [nominal, data] in bit/s
const idMapOpen = new Map();  // uid -> { sort, up, ch }: ID maps that are showing, kept across refreshes
const kbit = (n) => (n >= 1000000 ? `${n / 1000000} Mbit/s` : `${n / 1000} kbit/s`);
const rateName = (i) => (resRates[i] ? `${kbit(resRates[i][0])}, data ${kbit(resRates[i][1])}` : `rate ${i}`);
const FD_LEN = [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64]; // CAN FD: length code -> bytes
const hex2 = (b) => b.toString(16).padStart(2, "0");

async function markResearch(uid, on) {
  const out = await call("/api/admin/research/box", { uid, research: on });
  if (out.signedOut) return showSignIn();
  if (out.error) return say($("dash-status"), out.error, "error");
  say($("dash-status"), on ? `${uid} is a research board now.` : `${uid} is no longer a research board. Its captures are kept until you delete them.`, "ok");
  loadBoxes();
  loadResearch();
}

/** The "NLR1" block (lr_stats in the firmware): a 48-byte head, then 36 bytes per ID. Null if it isn't one. */
function decodeIdMap(buf) {
  const b = new Uint8Array(buf);
  const dv = new DataView(buf);
  if (b.length < 48 || String.fromCharCode(...b.subarray(0, 4)) !== "NLR1") return null;
  const four = (o) => [0, 1, 2, 3].map((i) => dv.getUint32(o + 4 * i, true));
  const n = Math.min(dv.getUint32(4, true), Math.floor((b.length - 48) / 36));
  const rows = [];
  for (let i = 0; i < n; i++) {
    const o = 48 + 36 * i;
    const id = dv.getUint32(o + 4, true);
    const fd = !!(b[o + 1] & 1);
    const len = fd ? FD_LEN[b[o + 2] & 15] : Math.min(b[o + 2], 8);
    rows.push({ ch: b[o], fd, brs: !!(b[o + 1] & 2), len, changed: b[o + 3], ext: id >>> 31, id: id & 0x1fffffff,
      count: dv.getUint32(o + 8, true), last: b.subarray(o + 12, o + 20), min: b.subarray(o + 20, o + 28), max: b.subarray(o + 28, o + 36) });
  }
  return { dropped: dv.getUint32(8, true), frames: four(12), errors: four(28), rows };
}

const bits = (v) => { let n = 0; for (let i = 0; i < 8; i++) n += (v >> i) & 1; return n; };
const ID_COLS = [
  ["ch", "Ch", (r) => r.ch], ["id", "ID", (r) => r.ext * 0x20000000 + r.id], ["count", "Frames", (r) => r.count],
  ["len", "Bytes", (r) => r.len], ["fd", "FD", (r) => Number(r.fd)], ["brs", "BRS", (r) => Number(r.brs)],
  ["changed", "Bytes that change", (r) => bits(r.changed)],
];

/** The ID map of one board: totals per channel, then a table that sorts on a click on a heading. */
function idMapView(map, at, state, rateText) {
  const box = el("div", "person");
  const n = (x) => x.toLocaleString();
  box.append(el("p", "small muted", `As of ${when(at)}: ${n(map.rows.length)} IDs${map.dropped ? `; ${n(map.dropped)} frames of further IDs didn't fit (the map holds 640)` : ""}. The table shows the first 8 bytes of each frame.`));
  const chans = el("ul", "small dev-log");
  for (let c = 0; c < 4; c++) {
    chans.append(el("li", "", `CAN${c + 1}: ${n(map.frames[c])} frames, ${n(map.errors[c])} errors, ${map.rows.filter((r) => r.ch === c + 1).length} IDs · ${rateText[c]}`));
  }
  box.append(chans);
  const pick = el("select", "input");
  pick.setAttribute("aria-label", "Channel");
  for (const [v, t] of [[0, "All channels"], [1, "CAN1"], [2, "CAN2"], [3, "CAN3"], [4, "CAN4"]]) {
    const o = el("option", "", t);
    o.value = String(v);
    pick.append(o);
  }
  pick.value = String(state.ch);
  const wrap = el("div", "idmap-wrap");
  const draw = () => {
    const col = ID_COLS.find((c) => c[0] === state.sort) || ID_COLS[0];
    const rows = map.rows.filter((r) => !state.ch || r.ch === state.ch)
      .sort((a, b) => (col[2](a) - col[2](b)) * (state.up ? 1 : -1) || a.ch - b.ch || a.id - b.id);
    const table = el("table", "idmap");
    const hr = el("tr");
    for (const [key, name] of ID_COLS) {
      const th = el("th");
      th.scope = "col";
      if (key === state.sort) th.setAttribute("aria-sort", state.up ? "ascending" : "descending");
      const b = el("button", "", `${name}${key === state.sort ? (state.up ? " ▲" : " ▼") : ""}`);
      b.type = "button";
      b.addEventListener("click", () => {
        // a second click on the same heading turns the order round; counts start with the biggest
        state.up = key === state.sort ? !state.up : key === "ch" || key === "id";
        state.sort = key;
        draw();
      });
      th.append(b);
      hr.append(th);
    }
    for (const name of ["Last", "Lowest", "Highest"]) hr.append(Object.assign(el("th", "", name), { scope: "col" }));
    const head = el("thead");
    head.append(hr);
    const body = el("tbody");
    for (const r of rows) {
      const tr = el("tr");
      const shown = Math.min(r.len, 8);
      const bytes = (a) => [...a.subarray(0, shown)].map(hex2).join(" ");
      // one place per byte: its number if it ever changed, a dot if it stayed the same
      const changing = Array.from({ length: shown }, (_, i) => ((r.changed >> i) & 1 ? String(i) : "·")).join(" ");
      tr.append(el("td", "", String(r.ch)), el("td", "", `${r.id.toString(16).toUpperCase().padStart(r.ext ? 8 : 3, "0")}${r.ext ? " x" : ""}`),
        el("td", "num", n(r.count)), el("td", "num", String(r.len)), el("td", r.fd ? "" : "quiet", r.fd ? "FD" : "–"),
        el("td", r.brs ? "" : "quiet", r.brs ? "BRS" : "–"), el("td", r.changed ? "" : "quiet", changing || "–"),
        el("td", "", bytes(r.last)), el("td", "quiet", bytes(r.min)), el("td", "quiet", bytes(r.max)));
      body.append(tr);
    }
    table.append(head, body);
    wrap.replaceChildren(rows.length ? table : el("p", "muted small", "No IDs on this channel yet."));
  };
  pick.addEventListener("change", () => { state.ch = Number(pick.value); draw(); });
  draw();
  box.append(pick, wrap, el("p", "small muted", "ID in hex (x = 29-bit). Bytes that change: the byte's number where it changed, a dot where it never did. Lowest and highest are per byte."));
  return box;
}

function researchCard(b) {
  const li = el("li", "person panel");
  const head = el("div", "person-head");
  const who = el("div");
  who.append(el("h3", "", `Research board ${b.uid}`), el("span", "small muted", b.last_seen
    ? `Last seen ${when(b.last_seen)} · firmware ${ver(b.fw)}${b.kind && b.kind !== "light" ? " · checks in as a Driftwood Harbor: the research block only goes to a Driftwood Buoy" : ""}`
    : "Hasn't checked in yet"));
  head.append(who, el("span", `pill is-${b.research ? "accepted" : "declined"}`, b.research ? "Research on" : "Research off"));
  li.append(head);

  // what the board reported with its newest capture: the rate each channel was running at
  const lastMeta = b.captures.find((c) => c.meta && Array.isArray(c.meta.rates));
  const rateText = b.rates.map((r, i) => {
    if (r >= 0) return `fixed at ${rateName(r)}`;
    return lastMeta ? `detecting; ${rateName(lastMeta.meta.rates[i])} at capture ${lastMeta.capture}` : "detecting (the rate found is reported with each capture)";
  });

  if (b.research) {
    // bit rates: detect, or one of the firmware's list
    const rates = el("div", "rate-row");
    const picks = b.rates.map((r, i) => {
      const lab = el("label", "", `CAN${i + 1} bit rate`);
      const sel = el("select", "input");
      const auto = el("option", "", "Detect (try each rate)");
      auto.value = "-1";
      sel.append(auto);
      resRates.forEach((_, k) => {
        const o = el("option", "", rateName(k));
        o.value = String(k);
        sel.append(o);
      });
      sel.value = String(r);
      lab.append(sel);
      rates.append(lab);
      return sel;
    });
    li.append(rates);
    const actions = el("div", "actions");
    const save = el("button", "btn btn-small btn-ghost", "Save bit rates");
    save.type = "button";
    save.addEventListener("click", async () => {
      const out = await call("/api/admin/research/rates", { uid: b.uid, rates: picks.map((p) => Number(p.value)) });
      if (out.signedOut) return showSignIn();
      if (out.error) return say($("dash-status"), out.error, "error");
      say($("dash-status"), "Bit rates saved. The board uses them from its next check-in.", "ok");
      loadResearch();
    });
    const cap = el("button", "btn btn-small btn-primary", "Capture now");
    cap.type = "button";
    cap.addEventListener("click", async () => {
      cap.disabled = true;
      const out = await call("/api/admin/research/capture", { uid: b.uid });
      if (out.signedOut) return showSignIn();
      if (out.error) { cap.disabled = false; return say($("dash-status"), out.error, "error"); }
      say($("dash-status"), `Capture ${out.capture} asked for. At its next check-in the board freezes its log and sends the last 2 MB, 512 KB per check-in. If it is still sending a capture you discarded, it finishes that one first.`, "ok");
      loadResearch();
    });
    actions.append(cap, save);
    li.append(actions);
  }

  // the ID map
  const mapBox = el("div", "person");
  const showMap = async () => {
    const state = idMapOpen.get(b.uid);
    let buf = null;
    try {
      const res = await fetch(`/api/admin/research/stats?uid=${b.uid}`, { credentials: "same-origin", cache: "no-store" });
      if (res.ok) buf = await res.arrayBuffer();
    } catch { /* shown below */ }
    const map = buf && decodeIdMap(buf);
    mapBox.replaceChildren(map ? idMapView(map, b.stats_at, state, rateText) : el("p", "muted small", "Couldn't read the ID map. Refresh and try again."));
  };
  const mapActions = el("div", "actions");
  if (b.stats_at) {
    const show = el("button", "btn btn-small btn-ghost", idMapOpen.has(b.uid) ? "Hide the ID map" : "Show the ID map");
    show.type = "button";
    show.addEventListener("click", () => {
      if (idMapOpen.has(b.uid)) {
        idMapOpen.delete(b.uid);
        mapBox.replaceChildren();
        show.textContent = "Show the ID map";
      } else {
        idMapOpen.set(b.uid, { sort: "ch", up: true, ch: 0 });
        show.textContent = "Hide the ID map";
        showMap();
      }
    });
    const dl = el("a", "btn btn-small btn-ghost", "Download ID map");
    dl.href = `/api/admin/research/stats?uid=${b.uid}`;
    dl.download = "";
    mapActions.append(show, dl);
    li.append(el("p", "facts", `ID map from ${when(b.stats_at)} (${Math.max(0, (b.stats_bytes - 48) / 36)} IDs)`));
    if (idMapOpen.has(b.uid)) showMap();
  } else {
    li.append(el("p", "facts", "No ID map yet: the board sends one at every check-in while the car is awake."));
  }
  const stop = el("button", `btn btn-small btn-ghost${b.research ? " btn-danger" : ""}`, b.research ? "Stop research" : "Turn research on again");
  stop.type = "button";
  stop.addEventListener("click", () => {
    if (!b.research || confirm(`Stop research on ${b.uid}? Its check-ins go back to normal and its uploads are refused. Captures stay until you delete them.`)) markResearch(b.uid, !b.research);
  });
  mapActions.append(stop);
  li.append(mapActions, mapBox);

  // captures
  li.append(el("h4", "section-title", `Captures (${b.captures.length})`));
  const list = el("ul", "captures");
  for (const c of b.captures) {
    const row = el("li");
    const state = c.finished_at ? `finished ${when(c.finished_at)}` : c.started_at ? "the board is still sending" : "waiting for the board's next check-in";
    row.append(el("b", "", `Capture ${c.capture}`));
    row.append(el("span", "small muted", [
      `asked ${when(c.asked_at)}`,
      c.started_at ? `started ${when(c.started_at)}` : "",
      state,
      c.meta && c.meta.unix ? `log frozen ${when(c.meta.unix * 1000)}` : "",
    ].filter(Boolean).join(" · ")));
    if (c.started_at) {
      const bar = el("progress");
      bar.max = Math.max(c.sectors, 1);
      bar.value = c.received;
      bar.setAttribute("aria-label", `Capture ${c.capture} progress`);
      row.append(bar, el("span", "small", `${c.received} of ${c.sectors} sectors received (${(c.received * 4096 / 1048576).toFixed(2)} MB)${c.finished_at && c.received < c.sectors ? "; the rest were never written on the board" : ""}`));
    }
    const actions = el("div", "actions");
    if (c.started_at) {
      const dl = el("a", "btn btn-small btn-primary", c.finished_at ? "Download" : "Download what arrived so far");
      dl.href = `/api/admin/research/download?uid=${b.uid}&capture=${c.capture}`;
      dl.download = "";
      actions.append(dl);
    }
    // the board can't be told to stop (src/research.ts): an unfinished capture is only thrown away here
    const del = el("button", "btn btn-small btn-ghost btn-danger", c.finished_at ? "Delete" : "Discard");
    del.type = "button";
    del.addEventListener("click", async () => {
      const ask = c.finished_at ? `Delete capture ${c.capture} and its ${c.received} sectors? This can't be undone.`
        : c.started_at ? `Discard capture ${c.capture} and the ${c.received} sectors received so far? This does not stop the board: it still sends the rest (up to 2 MB of SIM data in all, its log frozen until it is done), and none of it is kept. This can't be undone.`
        : `Discard capture ${c.capture}? This does not cancel it on the board: at its next check-in it still freezes its log and sends 2 MB of SIM data, and none of it is kept. This can't be undone.`;
      if (!confirm(ask)) return;
      const out = await call("/api/admin/research/delete", { uid: b.uid, capture: c.capture });
      if (out.signedOut) return showSignIn();
      if (out.error) return say($("dash-status"), out.error, "error");
      loadResearch();
    });
    actions.append(del);
    row.append(actions);
    list.append(row);
  }
  if (!b.captures.length) list.append(el("li", "muted small", "None yet. \"Capture now\" asks the board for the last 2 MB of its log."));
  li.append(list);
  return li;
}

async function loadResearch() {
  const out = await call("/api/admin/research");
  if (out.signedOut || out.error) return;
  resRates = out.rates;
  $("res-n").textContent = String(out.boxes.filter((b) => b.research).length);
  $("research").replaceChildren(...(out.boxes.length ? out.boxes.map(researchCard) : [el("li", "muted", "No research board yet.")]));
}

$("res-reload").addEventListener("click", loadResearch);
$("res-mark").addEventListener("click", async () => {
  const uid = $("res-uid").value.trim().toLowerCase();
  if (!/^[0-9a-f]{24}$/.test(uid)) {
    $("res-msg").textContent = "The device ID is 24 hex digits (nova id on the board).";
    return;
  }
  $("res-msg").textContent = "";
  $("res-uid").value = "";
  await markResearch(uid, true);
});

// ---- Transmit (the owner's own test Driftwood Buoy with the dev TX build) -----------------------------
// Server: src/devtx.ts. Commands ("NVTX" v1) are built and signed here with the dev command key, which stays in
// this page's memory: it is never uploaded or stored. WebCrypto Ed25519 when the browser has it, else /ed25519.js.

const TX_CODE = { 0: "ok", 1: "bad signature", 2: "bad format", 3: "stale counter", 4: "expired (check the clocks)", 5: "for another box",
  6: "car asleep or CAN off", 7: "over the cap", 8: "bus-off: stopped", 9: "TX error counter high: stopped", 10: "TX timeout: stopped",
  11: "preset empty", 12: "channel refused", 13: "CAN fault", 255: "cancelled" };
const TX_KIND = { 1: "frames", 2: "run preset", 3: "set preset" };
const TX_PRESET = { 1: "lock", 2: "unlock" };
const TX_PREFIX = "nova-light-tx:v1\n";
const TX_PKCS8 = "302e020100300506032b657004220420"; // PKCS#8 head for a raw 32-byte Ed25519 seed
const TX_FD_LENS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64];
let txKey = null; // { pub: hex, via, sign(bytes) -> Promise<Uint8Array> }
const txCards = new Map(); // uid -> refresh(): status and history only, so a half-filled frame form survives
const unhexB = (s) => Uint8Array.from(String(s).match(/../g) || [], (x) => parseInt(x, 16));
const hexB = (b) => [...b].map(hex2).join("");
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const secs = () => Math.floor(Date.now() / 1000);

async function txSigner(seedIn) {
  const seed = Uint8Array.from(seedIn); // own copy: callers may wipe theirs (Make a dev key), the fallback signs with it later
  try {
    const key = await crypto.subtle.importKey("pkcs8", cat(unhexB(TX_PKCS8), seed), { name: "Ed25519" }, true, ["sign"]);
    const jwk = await crypto.subtle.exportKey("jwk", key);
    const b64 = jwk.x.replace(/-/g, "+").replace(/_/g, "/");
    const pub = Uint8Array.from(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
    return { pub: hexB(pub), via: "the browser's WebCrypto", sign: async (m) => new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, m)) };
  } catch {
    const ed = await import("/ed25519.js");
    return { pub: hexB(await ed.getPublicKey(seed)), via: "the page's own Ed25519", sign: (m) => ed.sign(m, seed) };
  }
}

function showTxKey() {
  say($("tx-key-msg"), txKey ? `Key loaded: signing with ${txKey.via}.` : "", "ok");
  $("tx-pub").hidden = !txKey;
  $("tx-pub").textContent = txKey ? `Public key (OL_LIGHT_TX_PUBKEY, and for marking the board): ${txKey.pub}` : "";
  if (txKey && !$("tx-mark-pub").value) $("tx-mark-pub").value = txKey.pub;
  for (const r of txCards.values()) r();
}

$("tx-keyfile").addEventListener("change", () => {
  const f = $("tx-keyfile").files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = async () => {
    $("tx-keyfile").value = "";
    try {
      const j = JSON.parse(String(r.result));
      if (j.kind !== "nova-light-tx-key" || j.v !== 1 || !/^[0-9a-f]{64}$/.test(j.seed) || !/^[0-9a-f]{64}$/.test(j.pub)) {
        throw new Error("That isn't a dev command key file (light-tx-dev-key.json).");
      }
      const s = await txSigner(unhexB(j.seed));
      if (s.pub !== j.pub) throw new Error("The file's public key doesn't match its seed: not loaded.");
      txKey = s;
      showTxKey();
    } catch (e) {
      say($("tx-key-msg"), e instanceof SyntaxError ? "That file isn't JSON." : e.message, "error");
    }
  };
  r.readAsText(f);
});

$("tx-makekey").addEventListener("click", async () => {
  if (txKey && !confirm("Make a new dev key? Boards built with the loaded key only accept commands signed with it.")) return;
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const s = await txSigner(seed);
  const file = new Blob([`${JSON.stringify({ kind: "nova-light-tx-key", v: 1, seed: hexB(seed), pub: s.pub })}\n`], { type: "application/json" });
  const a = el("a");
  a.href = URL.createObjectURL(file);
  a.download = "light-tx-dev-key.json";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  seed.fill(0); // the signer keeps what it needs; the page keeps no other copy
  txKey = s;
  $("tx-mark-pub").value = s.pub;
  showTxKey();
});

async function markDevTx(uid, on, pub) {
  const out = await call("/api/admin/tx/box", { uid, dev_tx: on, ...(pub ? { pub } : {}) });
  if (out.signedOut) return showSignIn();
  if (out.error) return say($("dash-status"), out.error, "error");
  say($("dash-status"), on ? `${uid} is a dev TX board now: it follows the dev release channel only.`
    : `${uid} is no longer a dev TX board: no more commands or live sessions, and it follows the stable channel again.`, "ok");
  loadBoxes();
  loadTx();
}

$("tx-mark").addEventListener("click", async () => {
  const uid = $("tx-uid").value.trim().toLowerCase();
  const pub = $("tx-mark-pub").value.trim().toLowerCase();
  if (!/^[0-9a-f]{24}$/.test(uid)) return say($("tx-mark-msg"), "The device ID is 24 hex digits (nova id on the board).", "error");
  if (!/^[0-9a-f]{64}$/.test(pub)) return say($("tx-mark-msg"), "The public key is 64 hex digits (Make a dev key, or load your key file).", "error");
  if (!confirm(`Mark ${uid} as a dev TX board? Only for your own test board with the dev TX build.`)) return;
  say($("tx-mark-msg"), "");
  $("tx-uid").value = "";
  await markDevTx(uid, true, pub);
});

/** The command bytes before the signature ("NVTX" v1, little-endian). expires = issued + 5 minutes. */
function txBody({ uid, kind, preset = 0, counter, recs = [] }) {
  const issued = secs();
  const len = 40 + recs.reduce((n, r) => n + 12 + r.data.length, 0);
  const b = new Uint8Array(len);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, 0x5854564e, true);
  b[4] = 1; b[5] = kind; b[6] = preset; b[7] = recs.length;
  b.set(unhexB(uid), 8);
  dv.setUint32(20, counter, true);
  dv.setUint32(24, issued, true);
  dv.setUint32(28, issued + 300, true);
  dv.setUint16(32, len, true);
  let o = 40;
  for (const r of recs) {
    b[o] = r.ch; b[o + 1] = r.flags; b[o + 2] = r.data.length;
    dv.setUint32(o + 4, r.id, true);
    dv.setUint16(o + 8, r.repeat, true);
    dv.setUint16(o + 10, r.period, true);
    b.set(r.data, o + 12);
    o += 12 + r.data.length;
  }
  return b;
}

/** Signs and queues one command; the counter comes from the server's next_counter. */
async function txSend(uid, spec, note) {
  if (!txKey) return say($("dash-status"), "Load your dev command key first (Transmit, Dev command key).", "error");
  const info = await call(`/api/admin/tx?uid=${uid}`);
  if (info.signedOut) return showSignIn();
  if (info.error) return say($("dash-status"), info.error, "error");
  if (info.box.pub !== txKey.pub) return say($("dash-status"), "This board was marked with another dev command key. Load that key file.", "error");
  const body = txBody({ ...spec, uid, counter: info.next_counter });
  const sig = await txKey.sign(cat(new TextEncoder().encode(TX_PREFIX), body));
  const out = await call("/api/admin/tx/queue", { uid, blob: hexB(cat(body, sig)), note });
  if (out.signedOut) return showSignIn();
  if (out.error) return say($("dash-status"), out.error, "error");
  const live = info.box.live_until > secs();
  say($("dash-status"), `Queued as command ${out.counter} (valid 5 minutes). ${live ? "Live session: the board picks it up within about 10 s."
    : "The board picks it up at its next check-in; start a live session to have it within about 10 s."}`, "ok");
  txCards.get(uid)?.();
}

/** One frame record's inputs. */
function txRecRow(list) {
  const row = el("div", "tx-rec");
  const field = (text, input, cls = "") => {
    const lab = el("label", cls, text);
    lab.append(input);
    row.append(lab);
    return input;
  };
  const ch = el("select", "input");
  for (const n of [1, 2, 3]) {
    const o = el("option", "", `CAN ${n}`);
    o.value = String(n);
    ch.append(o);
  }
  field("Channel", ch);
  const id = field("ID (hex)", Object.assign(el("input", "input mono"), { placeholder: "123", spellcheck: false, autocomplete: "off" }));
  const ext = field("29-bit", Object.assign(el("input"), { type: "checkbox" }), "check");
  const fd = field("FD", Object.assign(el("input"), { type: "checkbox" }), "check");
  const brs = field("BRS", Object.assign(el("input"), { type: "checkbox" }), "check");
  const data = field("Data (hex)", Object.assign(el("input", "input mono"), { placeholder: "00 11 22 33", spellcheck: false, autocomplete: "off" }), "wide");
  const repeat = field("Repeat", Object.assign(el("input", "input"), { type: "number", min: 1, max: 200, value: 1 }));
  const period = field("Every (ms)", Object.assign(el("input", "input"), { type: "number", min: 0, max: 10000, value: 0 }));
  const del = el("button", "btn btn-small btn-ghost", "Remove");
  del.type = "button";
  del.addEventListener("click", () => { if (list.children.length > 1) row.remove(); });
  row.append(del);
  row.read = () => {
    const idText = id.value.trim().replace(/^0x/i, "");
    const bytes = data.value.replace(/[\s:,-]/g, "");
    if (!/^[0-9a-f]{1,8}$/i.test(idText)) throw new Error("Each frame needs an ID in hex.");
    if (bytes.length % 2 || !/^[0-9a-f]*$/i.test(bytes)) throw new Error("Data is hex bytes, e.g. 01 02 0a.");
    const r = { ch: Number(ch.value), flags: (ext.checked ? 1 : 0) | (fd.checked ? 2 : 0) | (brs.checked ? 4 : 0),
      id: parseInt(idText, 16), data: unhexB(bytes), repeat: Number(repeat.value), period: Number(period.value) };
    if (r.id > (ext.checked ? 0x1fffffff : 0x7ff)) throw new Error(`ID ${idText} is too big for ${ext.checked ? "29" : "11"} bits.`);
    if (brs.checked && !fd.checked) throw new Error("BRS needs FD.");
    if (fd.checked ? !TX_FD_LENS.includes(r.data.length) : r.data.length > 8) {
      throw new Error(fd.checked ? "An FD frame is 0-8, 12, 16, 20, 24, 32, 48 or 64 bytes." : "A classic frame is 0 to 8 bytes.");
    }
    if (!Number.isInteger(r.repeat) || r.repeat < 1 || r.repeat > 200) throw new Error("Repeat is 1 to 200.");
    if (!Number.isInteger(r.period) || r.period < 0 || r.period > 10000) throw new Error("The period is 0 to 10000 ms.");
    return r;
  };
  return row;
}

const txFlags = (f) => [f & 1 ? "bus-off" : "", f & 2 ? "error-passive seen" : "", f & 4 ? "aborted" : "", f & 8 ? "preset stored" : ""].filter(Boolean).join(", ");
function txLine(c) {
  const li = el("li", "small");
  const what = `#${c.counter} ${TX_KIND[c.kind] || c.kind}${c.preset ? ` (${TX_PRESET[c.preset]})` : ""}${c.note ? `: ${c.note}` : ""}`;
  let state;
  if (c.code === 255 && !c.result_at) state = "cancelled";
  else if (c.result_at) {
    state = `${TX_CODE[c.code] ?? `code ${c.code}`} · ${c.sent} sent · TEC ${c.tec} / REC ${c.rec}${c.flags ? ` · ${txFlags(c.flags)}` : ""} · ${when(c.result_at * 1000)}`;
  } else if (c.expires_at <= secs()) state = c.delivered_at ? "delivered, no result before it expired" : "expired, never delivered";
  else state = c.delivered_at ? `delivered ${when(c.delivered_at * 1000)}, waiting for the result` : "waiting for the board";
  li.append(el("span", c.result_at && c.code !== 0 ? "is-error" : "", `${what} · queued ${when(c.created_at * 1000)} · ${state}`));
  if (c.code === null) {
    const x = el("button", "btn btn-small btn-ghost", "Cancel");
    x.type = "button";
    x.addEventListener("click", async () => {
      const out = await call("/api/admin/tx/cancel", { uid: c.uid, id: c.id });
      if (out.error) return say($("dash-status"), out.error, "error");
      txCards.get(c.uid)?.();
    });
    li.append(" ", x);
  }
  return li;
}

function txCard(uid) {
  const li = el("li", "person panel");
  const head = el("div", "person-head");
  const who = el("div");
  const title = el("h3", "", `Dev TX board ${uid}`);
  const sub = el("span", "small muted", "");
  who.append(title, sub);
  const pill = el("span", "pill", "");
  head.append(who, pill);
  const facts = el("p", "facts", "");
  li.append(head, facts);

  const body = el("div");
  li.append(body);
  // quick actions: the presets and the live session
  const quick = el("div", "actions");
  const preset = (n, label) => {
    const b = el("button", "btn btn-small btn-primary", label);
    b.type = "button";
    b.addEventListener("click", () => txSend(uid, { kind: 2, preset: n }, label));
    return b;
  };
  const mins = Object.assign(el("input", "input"), { type: "number", min: 1, max: 60, value: 30, title: "Minutes" });
  mins.style.maxWidth = "6em";
  mins.setAttribute("aria-label", "Live session minutes");
  const startLive = el("button", "btn btn-small btn-ghost", "Start live session");
  startLive.type = "button";
  const stopLive = el("button", "btn btn-small btn-ghost", "Stop live session");
  stopLive.type = "button";
  const session = async (seconds) => {
    const out = await call("/api/admin/tx/session", { uid, seconds });
    if (out.error) return say($("dash-status"), out.error, "error");
    say($("dash-status"), seconds ? `Live session for ${seconds / 60} min: from its next check-in the board checks in about every 10 s.` : "Live session stopped: back to the normal schedule after its next check-in.", "ok");
    refresh();
  };
  startLive.addEventListener("click", () => {
    const m = Math.round(Number(mins.value));
    if (!(m >= 1 && m <= 60)) return say($("dash-status"), "A live session is 1 to 60 minutes.", "error");
    session(m * 60);
  });
  stopLive.addEventListener("click", () => session(0));
  quick.append(preset(1, "Lock"), preset(2, "Unlock"), mins, startLive, stopLive);
  body.append(quick);

  // frames: a raw send, or saved as the lock / unlock preset on the board
  const fold = el("details", "card fold");
  fold.append(el("summary", "", "Frames: send, or save as a preset"));
  fold.append(el("p", "muted small", "Up to 8 frames, sent in order: each one Repeat times, Every ms apart. At most 200 frames and 10 s in all. Set preset stores the frames on the board (nothing is sent); Lock and Unlock then send them."));
  const recs = el("div");
  recs.append(txRecRow(recs));
  const note = Object.assign(el("input", "input"), { placeholder: "Note for the history (optional)", maxLength: 200 });
  const add = el("button", "btn btn-small btn-ghost", "Add a frame");
  add.type = "button";
  add.addEventListener("click", () => { if (recs.children.length < 8) recs.append(txRecRow(recs)); });
  const read = () => {
    try {
      return [...recs.children].map((r) => r.read());
    } catch (e) {
      say($("dash-status"), e.message, "error");
      return null;
    }
  };
  const send = el("button", "btn btn-small btn-primary", "Send frames");
  send.type = "button";
  send.addEventListener("click", () => {
    const r = read();
    if (r) txSend(uid, { kind: 1, recs: r }, note.value.trim() || undefined);
  });
  const which = el("select", "input");
  which.style.maxWidth = "10em";
  which.setAttribute("aria-label", "Preset");
  for (const [v, t] of [["1", "as Lock"], ["2", "as Unlock"]]) {
    const o = el("option", "", t);
    o.value = v;
    which.append(o);
  }
  const setP = el("button", "btn btn-small btn-ghost", "Set preset");
  setP.type = "button";
  setP.addEventListener("click", () => {
    const r = read();
    if (!r) return;
    const n = Number(which.value);
    if (confirm(`Store these ${r.length} frame${r.length === 1 ? "" : "s"} as the ${TX_PRESET[n]} preset on the board?`)) {
      txSend(uid, { kind: 3, preset: n, recs: r }, note.value.trim() || `set ${TX_PRESET[n]}`);
    }
  });
  const fa = el("div", "actions");
  fa.append(add, send, which, setP);
  fold.append(recs, note, fa);
  body.append(fold);

  li.append(el("h4", "small", "History"));
  const hist = el("ul", "plain-list");
  li.append(hist);
  const stop = el("button", "btn btn-small btn-ghost btn-danger", "Stop dev TX on this board");
  stop.type = "button";
  const again = el("button", "btn btn-small btn-ghost", "Turn dev TX on again");
  again.type = "button";
  const foot = el("div", "actions");
  foot.append(stop, again);
  li.append(foot);
  let box = null;
  stop.addEventListener("click", () => {
    if (confirm(`Stop dev TX on ${uid}? It gets no more commands, and follows the stable release channel again (a stable build would replace the dev build).`)) markDevTx(uid, false);
  });
  again.addEventListener("click", () => markDevTx(uid, true, box?.pub));

  async function refresh() {
    const out = await call(`/api/admin/tx?uid=${uid}`);
    if (out.signedOut || out.error) return;
    box = out.box;
    const left = box.live_until - secs();
    sub.textContent = box.seen_at ? `Last check-in ${when(box.seen_at * 1000)}${box.tx_build ? " from a TX build" : " (not from a TX build: commands wait)"}` : "Hasn't checked in since it was marked";
    pill.className = `pill is-${box.dev_tx ? "accepted" : "declined"}`;
    pill.textContent = box.dev_tx ? (left > 0 ? `Live, ${Math.ceil(left / 60)} min left` : "Dev TX on") : "Dev TX off";
    facts.textContent = [
      `last counter ${box.last_counter}`,
      `next ${out.next_counter}`,
      `live-session data ${box.live_kb} kB in all`,
      !txKey ? "no key loaded" : txKey.pub === box.pub ? "the loaded key matches" : "the loaded key is NOT this board's key",
    ].join(" · ");
    body.hidden = !box.dev_tx;
    stop.hidden = !box.dev_tx;
    again.hidden = !!box.dev_tx;
    hist.replaceChildren(...(out.commands.length ? out.commands.map((c) => txLine({ ...c, uid })) : [el("li", "muted small", "No commands yet.")]));
    return left > 0;
  }
  li.refresh = refresh;
  txCards.set(uid, refresh);
  refresh();
  return li;
}

async function loadTx() {
  const out = await call("/api/admin/tx");
  if (out.signedOut || out.error) return;
  $("tx-n").textContent = String(out.boxes.filter((b) => b.dev_tx).length);
  txCards.clear();
  $("tx-boxes").replaceChildren(...(out.boxes.length ? out.boxes.map((b) => txCard(b.uid)) : [el("li", "muted", "No dev TX board yet.")]));
}
$("tx-reload").addEventListener("click", loadTx);
// while the Transmit tab is open: the history every 10 s, so results show up during a live session
setInterval(() => {
  if (document.hidden || $("panel-tx").hidden) return;
  for (const r of txCards.values()) r();
}, 10000);

// ---- releases -----------------------------------------------------------------------------------

const TARGET_NAME = { supervisor: "Supervisor firmware", card: "Video card firmware", app: "Driftwood app", android: "Android",
  "nrf-light": "nRF9151 · Driftwood Buoy (Buoy build)", "nrf-nova": "nRF9151 · Driftwood Harbor build",
  "app-icc": "Driftwood app (ICC, owner's car)", "app-icc-public": "Driftwood app (ICC, public)",
  "coastplay-icc": "CoastPlay (ICC)", "coastplay-box": "CoastPlay (Driftwood box)" };
const mb = (n) => `${(n / 1048576).toFixed(n > 10485760 ? 0 : 1)} MB`;

async function loadReleases() {
  const out = await call("/api/admin/releases");
  if (out.signedOut || out.error) return;
  $("releases").replaceChildren(...(out.releases.length ? out.releases.map((r) => {
    const li = el("li", "person panel");
    const head = el("div", "person-head");
    const who = el("div");
    who.append(el("h3", "", `${TARGET_NAME[r.target] || r.target} ${r.label}`), el("span", "small muted", `${mb(r.size)} · ${r.channel} · ${when(r.created_at)}`));
    head.append(who, el("span", `pill is-${r.retired ? "declined" : "accepted"}`, r.retired ? "Retired" : "Live"));
    li.append(head);
    if (r.notes) li.append(el("p", "notes", r.notes));
    if (!r.retired) {
      const actions = el("div", "actions");
      const b = el("button", "btn btn-small btn-ghost btn-danger", "Retire");
      b.type = "button";
      b.addEventListener("click", async () => {
        if (!confirm(`Stop offering ${TARGET_NAME[r.target]} ${r.label}? Boxes that have it keep it.`)) return;
        const res = await call("/api/admin/releases/retire", { id: r.id });
        if (res.error) return say($("dash-status"), res.error, "error");
        loadReleases();
      });
      actions.append(b);
      li.append(actions);
    }
    return li;
  }) : [el("li", "muted", out.storage ? "No releases yet." : "The RELEASES R2 bucket isn't set up yet.")]));
}

// Devices that checked app-icc with a device hash (releases.ts icc_devices), so the owner can find their own.
async function loadIccDevices() {
  const out = await call("/api/admin/releases/devices");
  if (out.signedOut) return;
  if (out.error) return say($("dash-status"), out.error, "error");
  $("icc-dev-n").textContent = String(out.devices.length);
  const state = out.owners
    ? `OWNER_DEVICE_IDS lists ${out.owners} device${out.owners === 1 ? "" : "s"}${out.ownersNotSeen ? ` (${out.ownersNotSeen} not seen here)` : ""}: other devices are offered the public build.`
    : "OWNER_DEVICE_IDS isn't set: device hashes change nothing yet.";
  const quiet = out.ownersQuiet
    ? ` Warning: ${out.ownersQuiet} listed device${out.ownersQuiet === 1 ? " hasn't" : "s haven't"} checked in for over ${out.quietDays} days. If that is your car, its hash may have changed (reset, new system image, new user): open Driftwood on it, tap Check now, find its new row by the device ID Driftwood shows, and add it.`
    : "";
  const lock = out.locked ? "The owner key lock is on." : "The owner key lock is off.";
  $("icc-devices").replaceChildren(el("li", out.ownersQuiet ? "small" : "muted small", `${state} ${lock}${quiet}`), ...(out.devices.length ? out.devices.map((d) => {
    const li = el("li", "person panel");
    const head = el("div", "person-head");
    const who = el("div");
    const code = el("code", "small", d.device);
    code.style.wordBreak = "break-all";
    who.append(el("h3", "", `Device ID ${d.id} · version ${d.version}`), code,
      el("span", "small muted", ` · first seen ${when(d.first_seen)} · last seen ${when(d.last_seen)} · ${d.checks} check${d.checks === 1 ? "" : "s"}`));
    head.append(who, el("span", `pill is-${d.owner && !d.quiet ? "accepted" : "declined"}`,
      d.owner ? (d.quiet ? "Listed, not seen lately" : "Listed") : d.key_ok ? "Owner key" : "Not listed"));
    li.append(head);
    const actions = el("div", "actions");
    const b = el("button", "btn btn-small btn-ghost", "Copy hash");
    b.type = "button";
    b.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(d.device); say($("dash-status"), "Hash copied.", "ok"); }
      catch { say($("dash-status"), "Couldn't copy: select the hash and copy it by hand.", "error"); }
    });
    actions.append(b);
    li.append(actions);
    return li;
  }) : [el("li", "muted", "No device has sent a hash yet.")]));
}
$("icc-dev-refresh").addEventListener("click", loadIccDevices);

// the two nRF9151 lines: quick picks for the target menu
for (const [id, target] of [["rel-nrf-light", "nrf-light"], ["rel-nrf-nova", "nrf-nova"]]) {
  $(id).addEventListener("click", () => {
    $("rel-target").value = target;
    $("rel-target").dispatchEvent(new Event("change"));
    for (const b of ["rel-nrf-light", "rel-nrf-nova"]) $(b).classList.toggle("btn-primary", b === id);
    $("rel-file").focus();
  });
}

$("rel-target").addEventListener("change", () => {
  const android = $("rel-target").value === "android";
  const companion = $("rel-target").value.startsWith("coastplay-");
  $("rel-file").hidden = android;
  $("rel-key").hidden = !android;
  const follow = companion && $("rel-follow").checked;
  $("rel-follow-row").hidden = !companion;
  $("rel-url").hidden = !companion;
  for (const id of ["rel-size", "rel-sha"]) $(id).hidden = !companion || follow;
  $("rel-signer").hidden = !follow;
  $("rel-file").hidden = android || follow;
  readNova();
});

// A .nova image carries its version in its header: show it as soon as the file is chosen (the server
// reads it again on upload; the box is only for the app's versionCode and Android).
const FW_CHIP = { supervisor: 1, card: 2, "nrf-light": 3, "nrf-nova": 3 };
const CHIP_NAME = { 1: "the supervisor", 2: "the video card", 3: "the nRF9151" };
async function readNova() {
  const target = $("rel-target").value;
  const input = $("rel-version");
  const file = $("rel-file").files[0];
  const fw = target in FW_CHIP;
  input.readOnly = fw;
  if (!fw) {
    if (input.dataset.auto) { input.value = ""; delete input.dataset.auto; }
    return;
  }
  input.value = "";
  input.dataset.auto = "1";
  if (!file) return;
  const h = new DataView(await file.slice(0, 16).arrayBuffer());
  if (h.byteLength < 16 || h.getUint32(0, true) !== 0x4d49564e) {
    input.value = "Not a signed Driftwood image (.nova)";
    return say($("dash-status"), "That file isn't a signed Driftwood image (.nova).", "error");
  }
  const chip = h.getUint8(5);
  if (chip !== FW_CHIP[target]) {
    input.value = `For ${CHIP_NAME[chip] || "another chip"}`;
    return say($("dash-status"), `That image is for ${CHIP_NAME[chip] || "another chip"}, not ${CHIP_NAME[FW_CHIP[target]]}.`, "error");
  }
  if (h.getUint8(6) !== 0) {
    input.value = "Developer-signed";
    return say($("dash-status"), "That image is signed with a developer key. Releases must be signed with the owner key.", "error");
  }
  input.value = `${ver(h.getUint32(8, true))} (from the file)`;
  say($("dash-status"), "");
}
$("rel-file").addEventListener("change", readNova);
$("rel-follow").addEventListener("change", () => {
  if ($("rel-follow").checked) $("rel-file").value = "";   // a hidden file must not block a followed link
  $("rel-target").dispatchEvent(new Event("change"));
});

$("rel-send").addEventListener("click", async () => {
  const target = $("rel-target").value;
  const b = $("rel-send");
  const common = { version: target in FW_CHIP ? "" : $("rel-version").value.trim(), label: $("rel-label").value.trim(), channel: $("rel-channel").value, notes: $("rel-notes").value };
  let out;
  b.disabled = true;
  say($("dash-status"), "Publishing…");
  if (target === "android") {
    out = await call("/api/admin/releases/register", { target, key: $("rel-key").value.trim(), ...common });
  } else if (target.startsWith("coastplay-") && $("rel-url").value.trim() && $("rel-file").files[0]) {
    b.disabled = false;
    return say($("dash-status"), "Choose a file or a link, not both.", "error");
  } else if (target.startsWith("coastplay-") && $("rel-follow").checked) {
    out = await call("/api/admin/releases/register", { target, follow: true, url: $("rel-url").value.trim(),
      signer: $("rel-signer").value.trim(), label: common.label, channel: common.channel, notes: common.notes });
  } else if (target.startsWith("coastplay-") && $("rel-url").value.trim()) {
    out = await call("/api/admin/releases/register", { target, url: $("rel-url").value.trim(),
      size: Number($("rel-size").value.trim()), sha256: $("rel-sha").value.trim(), ...common });
  } else {
    const file = $("rel-file").files[0];
    if (!file) { b.disabled = false; return say($("dash-status"), "Choose the file.", "error"); }
    const q = new URLSearchParams({ target, ...common });
    try {
      const res = await fetch(`/api/admin/releases?${q}`, { method: "POST", body: file, credentials: "same-origin",
        headers: { "Content-Type": "application/octet-stream" } });
      out = await res.json().catch(() => ({ error: `Upload failed (${res.status}).` }));
      if (res.status === 401) out = { signedOut: true };
    } catch {
      out = { error: "Couldn't reach the server." };
    }
  }
  b.disabled = false;
  if (out.signedOut) return showSignIn();
  if (out.error) return say($("dash-status"), out.error, "error");
  say($("dash-status"), `Published ${TARGET_NAME[target]} ${out.label || ""}.${out.note ? " " + out.note : ""}`, out.note ? "error" : "ok");
  $("rel-file").value = "";
  for (const id of ["rel-url", "rel-size", "rel-sha", "rel-signer"]) $(id).value = "";
  loadReleases();
});

// ---- developer access (docs: Oceanlive-nova docs/updates.md) --------------------------------------

const ver = (v) => (v ? `${v >>> 24}.${(v >>> 16) & 0xff}.${v & 0xffff}` : "–");
const when = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "never");
const START_CHECK = ["may start", "no image", "wrong chip", "too big", "bad signature", "no certificate",
  "certificate not owner-signed", "certificate for another box", "chip not covered", "other certificate",
  "", "flash error", "", "revoked", "lease ran out", "bad token"];

async function loadDev() {
  const out = await call("/api/admin/dev");
  if (out.signedOut || out.error) return;
  const keys = [];
  if (!out.ownerKeySet) keys.push("OWNER_PUB isn't set, so certificates can't be registered.");
  if (!out.leaseKeySet) keys.push("LEASE_KEY isn't set, so leases can't be renewed or revoked.");
  $("dev-keys").textContent = keys.join(" ");
  $("dev-n").textContent = String(out.certs.length);
  $("dev-certs").replaceChildren(...(out.certs.length ? out.certs.map(devCard) : [el("li", "muted", "No developer certificates yet.")]));
}

function devCard(c) {
  const li = el("li", "person panel");
  const head = el("div", "person-head");
  const who = el("div");
  who.append(el("h3", "", `${c.holder} · certificate ${c.serial}`), el("span", "small muted", `Box ${c.uid}`));
  head.append(who, el("span", `pill is-${c.status === "active" ? "accepted" : "declined"}`, c.status === "active" ? "Active" : "Revoked"));
  li.append(head);
  const covers = [c.targets & 2 ? "supervisor" : "", c.targets & 4 ? "video card" : ""].filter(Boolean).join(" + ");
  li.append(el("p", "facts", [
    `Covers ${covers || "nothing"}`,
    c.lease ? `lease ${c.lease} starts` : "no lease",
    `registered ${when(c.registered_at)}`,
  ].join(" · ")));
  li.append(el("p", "facts", [
    `Last seen ${when(c.last_seen)}`,
    `${c.checkins_30d ?? 0} check-ins in 30 days (${c.checkins ?? 0} in all)`,
  ].join(" · ")));
  if (c.last_seen) {
    li.append(el("p", "facts", [
      `Running ${c.signer === 1 ? "their firmware" : "your firmware"} ${ver(c.fw_version)}`,
      `${c.dev_builds ?? 0} developer builds seen`,
      `${c.dev_starts ?? 0} developer starts${c.lease ? `, lease to ${c.lease_until}` : ""}`,
      c.app_version ? `Driftwood app ${c.app_version}` : "",
    ].filter(Boolean).join(" · ")));
  }
  if (c.status === "revoked") li.append(el("p", "small muted", `Revoked ${when(c.revoked_at)}${c.revoke_reason ? `: ${c.revoke_reason}` : ""}`));
  if (c.notes) li.append(el("p", "notes", c.notes));

  const actions = el("div", "actions");
  const log = el("ol", "small dev-log");
  log.hidden = true;
  const b1 = el("button", "btn btn-small btn-ghost", "Check-ins");
  b1.type = "button";
  b1.addEventListener("click", async () => {
    if (!log.hidden) { log.hidden = true; return; }
    const out = await call(`/api/admin/dev/checkins?serial=${c.serial}`);
    if (out.error) return say($("dash-status"), out.error, "error");
    log.replaceChildren(...(out.checkins.length ? out.checkins.map((k) => el("li", "", [
      when(k.at),
      `${k.signer === 1 ? "their" : "your"} firmware ${ver(k.fw_version)}`,
      `${k.dev_starts} starts`,
      `start check: ${START_CHECK[k.start_check] || k.start_check}`,
      k.nova_on_screen ? "Driftwood on screen" : "factory screen",
      k.token ? `sent ${k.token}` : "",
    ].filter(Boolean).join(" · "))) : [el("li", "muted", "No check-ins yet.")]));
    log.hidden = false;
  });
  actions.append(b1);
  if (c.status === "active") {
    const b2 = el("button", "btn btn-small btn-ghost btn-danger", "Revoke");
    b2.type = "button";
    b2.addEventListener("click", async () => {
      const reason = prompt(`Revoke ${c.holder}'s certificate ${c.serial}? Their box gets the revocation at its next check-in and start. Reason (kept here):`);
      if (reason === null) return;
      const out = await call("/api/admin/dev/revoke", { serial: c.serial, reason });
      if (out.error) return say($("dash-status"), out.error, "error");
      say($("dash-status"), `Certificate ${c.serial} revoked.`, "ok");
      loadDev();
    });
    actions.append(b2);
  }
  li.append(actions, log);
  return li;
}

$("dev-register").addEventListener("click", async () => {
  const out = await call("/api/admin/dev/register", { cert: $("dev-cert").value.replace(/\s+/g, ""), notes: $("dev-notes").value });
  if (out.signedOut) return showSignIn();
  if (out.error) return say($("dash-status"), out.error, "error");
  say($("dash-status"), `Registered certificate ${out.cert.serial} for ${out.cert.holder}.`, "ok");
  $("dev-cert").value = "";
  $("dev-notes").value = "";
  loadDev();
});


// ---- inbox: files sent from /send ---------------------------------------------------------------
const bytes = (n) => { const u = ["B", "KB", "MB", "GB", "TB"]; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return `${n.toFixed(i < 2 ? 0 : 1)} ${u[i]}`; };
async function loadInbox() {
  const out = await call("/api/admin/inbox");
  if (out.signedOut || out.error) return;
  $("inbox-n").textContent = String(out.files.length);
  $("inbox-total").textContent = out.files.length ? `${bytes(out.files.reduce((a, f) => a + f.size, 0))} in all.` : "";
  $("inbox").replaceChildren(...(out.files.length ? out.files.map((f) => {
    const li = el("li", "person panel");
    const head = el("div", "person-head");
    const who = el("div");
    who.append(el("h3", "", f.name), el("span", "small muted", `${bytes(f.size)} · from ${f.from || "unknown"} · ${new Date(f.uploaded).toLocaleString()}`));
    head.append(who);
    li.append(head);
    if (f.note) li.append(el("p", "notes", f.note));
    const actions = el("div", "actions");
    const dl = el("a", "btn btn-small btn-primary", "Download");
    dl.href = `/api/admin/inbox/file?key=${encodeURIComponent(f.key)}`;
    const del = el("button", "btn btn-small btn-ghost btn-danger", "Delete");
    del.type = "button";
    del.addEventListener("click", async () => {
      if (!confirm(`Delete ${f.name} (${bytes(f.size)})? This can't be undone.`)) return;
      const r = await call("/api/admin/inbox/delete", { key: f.key });
      if (r.error) return say($("dash-status"), r.error, "error");
      say($("dash-status"), `Deleted ${f.name}.`, "ok");
      loadInbox();
    });
    actions.append(dl, del);
    li.append(actions);
    return li;
  }) : [el("li", "muted", "Nothing sent yet.")]));
}
$("inbox-refresh").addEventListener("click", loadInbox);

async function load() {
  const out = await call("/api/admin/responses?format=json");
  if (out.signedOut) return showSignIn();
  if (out.error) return say($("dash-status"), out.error, "error");
  data = out;
  $("signin").hidden = true;
  $("dash").hidden = false;
  $("sign-out").hidden = false;
  render();
  loadDev();
  loadInbox();
  loadReleases();
  loadIccDevices();
  loadBoxes();
  loadResearch();
  loadTx();
  loadPreorders();
  loadShop();
  loadHand();
}

function showSignIn() {
  $("dash").hidden = true;
  $("sign-out").hidden = true;
  $("signin").hidden = false;
}

$("send-link").addEventListener("click", async () => {
  const b = $("send-link");
  b.disabled = true;
  say($("signin-status"), "Sending…");
  const out = await call("/api/admin/login", {});
  b.disabled = false;
  if (out.error) return say($("signin-status"), out.error, "error");
  say($("signin-status"), `Sent to ${out.to}. Open the link in this browser within 15 minutes.`, "ok");
});

$("sign-out").addEventListener("click", async () => {
  await call("/api/admin/logout", {});
  showSignIn();
});
$("search").addEventListener("input", renderPeople);
$("filter").addEventListener("change", renderPeople);

// ---- tabs ---------------------------------------------------------------------------------------

const TABS = [...document.querySelectorAll("[data-tab]")];
function showTab(name, focus = false) {
  if (!TABS.some((t) => t.dataset.tab === name)) name = "preorders";
  for (const t of TABS) {
    const on = t.dataset.tab === name;
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
    $(`panel-${t.dataset.tab}`).hidden = !on;
    if (on && focus) t.focus();
  }
  try { localStorage.setItem("admin-tab", name); } catch { /* private mode */ }
}
for (const t of TABS) {
  t.addEventListener("click", () => showTab(t.dataset.tab));
  t.addEventListener("keydown", (e) => {
    const i = TABS.indexOf(t);
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    showTab(TABS[(next + TABS.length) % TABS.length].dataset.tab, true);
  });
}
let saved = "preorders";
try { saved = localStorage.getItem("admin-tab") || saved; } catch { /* private mode */ }
showTab(saved);

(async () => {
  const labelsReady = loadLabels();
  const m = location.hash.match(/^#login=([A-Za-z0-9_-]+)$/);
  if (m) {
    history.replaceState(null, "", location.pathname);
    const out = await call("/api/admin/session", { token: m[1] });
    if (out.error) {
      showSignIn();
      say($("signin-status"), out.error, "error");
      return;
    }
  }
  await labelsReady;
  await load();
})();
