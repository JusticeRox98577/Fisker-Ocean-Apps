// The page the reservation emails link to. The token is in the #fragment, so it never reaches server
// logs; it's sent in a POST body. Opening the link from the first email confirms the reservation.
document.documentElement.classList.replace("no-js", "js");

// Back from Stripe's payment page: the token was kept in this tab (it never goes to Stripe).
const query = new URLSearchParams(location.search);
const back = query.get("paid");
// Stripe's id for the payment page they came back from: the server asks Stripe how it went
const checkout = back === "1" ? query.get("session") || "" : "";
const ask = () => post("/api/reservation", checkout ? { session: checkout } : {});
let stored = "";
try { stored = sessionStorage.getItem("nova-res") || ""; } catch { /* storage blocked */ }
const token = location.hash.slice(1) || (back !== null ? stored : "");
if (token && !location.hash) history.replaceState(null, "", `/reservation#${token}`);
const $ = (id) => document.getElementById(id);
const title = $("r-title");
const status = $("r-status");
const money = (cents) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

async function post(url, extra = {}) {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, ...extra }),
      credentials: "omit",
      cache: "no-store",
    });
    const body = await res.json().catch(() => null);
    if (res.ok && body) return body;
    return { error: (body && body.error) || "Something went wrong. Please try again later." };
  } catch {
    return { error: "Couldn't reach the server. Check your connection and try again." };
  }
}

function fail(msg) {
  status.textContent = msg;
  status.classList.add("is-error");
}

const LINES = {
  deposit_requested: "Time for the deposit: pay it to keep your place.",
  deposit_paid: "Your deposit is in. I'll email you for the rest right before I order the parts.",
  balance_requested: "The parts are about to be ordered: time to pay the rest of the price.",
  paid: "You've paid in full. Follow your batch's build below.",
};

function renderBuild(r) {
  const list = $("r-build");
  $("r-build-line").textContent = r.batch
    ? `Batch ${r.batch}. Each step is ticked off as it happens.`
    : "Your batch starts when it's paid in full, right before the parts are ordered. Here's what happens then:";
  list.replaceChildren(...(r.build || []).map((s) => {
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

/** An interest list (Drive Assist): no line, price, payments or build, just in or out. */
function showInterest(r) {
  const cancelled = r.status === "cancelled";
  title.textContent = cancelled ? `You've left the ${r.productName} interest list` : `You're on the ${r.productName} interest list`;
  $("r-line").textContent = cancelled
    ? "You can join again below."
    : `${r.reserved} ${r.reserved === 1 ? "person is" : "people are"} interested so far. Thanks for letting me know.`;
  document.querySelector("#r-view .progress").hidden = true;
  $("r-facts").replaceChildren(...[
    "This is very early research, not a pre-order. Nothing is designed yet, and it may never become a product.",
    "There's no price, no deposit and nothing to pay. I'll only email you about it if it gets closer to being real.",
  ].map((t) => Object.assign(document.createElement("li"), { textContent: t })));
  $("r-pay").hidden = true;
  for (const id of ["r-build-title", "r-build-line", "r-build"]) $(id).hidden = true;
  $("r-cancel").textContent = "Leave the interest list";
  $("r-cancel-yes").textContent = "Yes, take me off";
  $("r-again").textContent = "Join again";
  $("r-cancel-row").hidden = cancelled;
  $("r-sure").hidden = true;
  $("r-again-row").hidden = !cancelled;
  $("r-view").hidden = false;
}

function show(r) {
  // the 3 years of hardware and support: in the $799 price, or bought as the add-on (the server says which)
  $("r-warranty").hidden = !r.warranty;
  if (r.interest) return showInterest(r);
  const cancelled = r.status === "cancelled";
  const left = Math.max(0, r.goal - r.reserved);
  title.textContent = cancelled ? `Your ${r.productName} reservation is cancelled` : `You've reserved a ${r.productName}`;
  let text = LINES[r.status] || "";
  if (cancelled) text = "Nothing was charged. You can reserve again below.";
  if (r.status === "confirmed") {
    text = left > 0
      ? `You're number ${r.position} in line. ${left} more ${left === 1 ? "reservation" : "reservations"} and this batch gets built.`
      : `You're number ${r.position} in line. This batch has enough reservations: watch your email for the deposit link.`;
  }
  $("r-line").textContent = text;
  $("r-bar").style.width = `${Math.min(100, (100 * r.reserved) / r.goal)}%`;
  $("r-count").textContent = `${r.reserved} of ${r.goal} reserved`;
  const closed = r.status === "balance_requested" || r.status === "paid";
  const next = (r.tiers || []).find(([from]) => from > r.reserved);
  const off = r.bundleOff || 0;
  const facts = [
    closed
      ? `Your batch's final price: ${money(r.price)}.`
      : `Your price right now: ${money(r.price)}${r.price < r.reservedAt ? ` (down from ${money(r.reservedAt)} when you reserved)` : ""}. You never pay more than ${money(r.reservedAt)}.`,
    !closed && next ? `${next[0] - r.reserved} more reservations and it drops to ${money(Math.min(r.reservedAt, next[1] - off))} for everyone in your batch.` : "",
    r.bundle === "light" ? "A Driftwood Buoy was reserved with it at the bundle price; it has its own reservation and status link." : "",
    r.bundleOff ? "This Buoy is at the bundle price, because it came with a Flare or Quasar." : "",
    `Refundable deposit at ${r.goal} reservations: ${money(r.deposit)}. The rest is due right before the parts are ordered.`,
    r.status === "paid" ? "Paid in full."
      : ["deposit_paid", "balance_requested"].includes(r.status) ? "Deposit paid. You can cancel and get it back until you've paid in full."
      : "Nothing has been charged.",
  ].filter(Boolean);
  $("r-facts").replaceChildren(...facts.map((t) => Object.assign(document.createElement("li"), { textContent: t })));
  renderPay(r);
  renderBuild(r);
  $("r-cancel-row").hidden = cancelled;
  $("r-sure").hidden = true;
  $("r-again-row").hidden = !cancelled;
  $("r-view").hidden = false;
}

let payView = null;

/** The pay box's title and total, with the 3-year add-on when it's ticked. */
function payTotal() {
  const r = payView;
  if (!r || !r.owed) return;
  const add = r.warrantyOffer && $("r-add-warranty").checked ? r.warrantyOffer : 0;
  $("r-pay-title").textContent = r.owed.kind === "deposit" ? `Pay the ${money(r.owed.amount)} deposit` : `Pay the rest: ${money(r.owed.amount + add)}`;
  $("r-pay-total").hidden = !r.warrantyOffer;
  $("r-pay-total").textContent = add
    ? `Total: ${money(r.owed.amount + add)} (the rest of the price ${money(r.owed.amount)} + 3 years of hardware and support ${money(add)})`
    : `Total: ${money(r.owed.amount)}`;
}
$("r-add-warranty").addEventListener("change", payTotal);

function renderPay(r) {
  const box = $("r-pay");
  const clearing = r.payState === "processing";
  box.hidden = !r.owed && !clearing;
  const offer = !clearing && !!r.owed && !!r.warrantyOffer;
  if (!offer || !payView || payView.warrantyOffer !== r.warrantyOffer) $("r-add-warranty").checked = false;
  $("r-warranty-opt").hidden = !offer;
  if (offer) $("r-warranty-label").textContent = `Add 3 years of hardware and support: +${money(r.warrantyOffer)}`;
  payView = r;
  if (box.hidden) return;
  $("r-pay-title").textContent = "Payment on its way";
  $("r-pay-total").hidden = true;
  if (!clearing) payTotal();
  $("r-pay-line").textContent = clearing
    ? "Your bank payment is clearing. That takes a few business days; I'll email you when it's in. Nothing more to do."
    : r.payState === "failed"
    ? "Your last bank payment didn't go through, so nothing was taken. Please try again, with another account or a card."
    : r.owed.kind === "deposit"
    ? "Refundable: cancel any time before you've paid in full and it comes straight back."
    : "Your batch's final price, less the deposit you've paid. After this I order the parts.";
  for (const id of ["r-pay-bank", "r-pay-card"]) $(id).hidden = clearing;
}

async function payWith(method) {
  try { sessionStorage.setItem("nova-res", token); } catch { /* storage blocked: the email link still works */ }
  const buttons = document.querySelectorAll("#r-view button");
  for (const b of buttons) b.disabled = true;
  status.textContent = "Opening the secure payment page…";
  status.classList.remove("is-error");
  // only a yes or no for the add-on: the server works out what it costs
  const r = await post("/api/reservation/pay", { method, warranty: !$("r-warranty-opt").hidden && $("r-add-warranty").checked });
  if (r.url) return location.assign(r.url);
  for (const b of buttons) b.disabled = false;
  fail(r.error || "Couldn't start the payment. Please try again.");
}
$("r-pay-bank").addEventListener("click", () => payWith("bank"));
$("r-pay-card").addEventListener("click", () => payWith("card"));

async function act(url, working) {
  const buttons = document.querySelectorAll("#r-view button");
  for (const b of buttons) b.disabled = true;
  status.textContent = working;
  status.classList.remove("is-error");
  const r = await post(url);
  for (const b of buttons) b.disabled = false;
  if (r.error) return fail(r.error);
  status.textContent = "";
  show(r);
  title.focus();
}

$("r-cancel").addEventListener("click", () => {
  $("r-cancel-row").hidden = true;
  $("r-sure").hidden = false;
  $("r-cancel-yes").focus();
});
$("r-cancel-no").addEventListener("click", () => {
  $("r-sure").hidden = true;
  $("r-cancel-row").hidden = false;
});
$("r-cancel-yes").addEventListener("click", () => act("/api/reservation/cancel", "Cancelling…"));
$("r-again").addEventListener("click", () => act("/api/reservation/confirm", "Reserving…"));

(async () => {
  if (!token) {
    title.textContent = "This link is incomplete";
    return fail("Open the link from your email again, or copy the whole link into your browser.");
  }
  let r = await ask();
  if (r.error) {
    title.textContent = "This link doesn't work";
    return fail(r.error);
  }
  if (r.status === "unconfirmed") {
    r = await post("/api/reservation/confirm");
    if (r.error) return fail(r.error);
    status.textContent = r.interest ? "Confirmed: you're on the list." : "Confirmed. Thank you!";
  }
  if (back === "1") {
    status.textContent = r.payState === "processing" ? "Thanks! Your bank payment is on its way."
      : !r.owed ? "Thanks! Your payment is in."
      : "Thanks! Your payment is going through; this page updates once it's in.";
  }
  if (back === "0") status.textContent = "Payment cancelled: nothing was charged.";
  show(r);
  // the webhook can arrive a moment after Stripe sends people back: look again a few times
  if (back === "1" && r.owed && r.payState !== "processing") {
    for (const wait of [2000, 4000, 8000]) {
      await new Promise((ok) => setTimeout(ok, wait));
      const again = await ask();
      if (again.error) break;
      show(again);
      if (!again.owed || again.payState === "processing") {
        status.textContent = again.payState === "processing" ? "Thanks! Your bank payment is on its way." : "Thanks! Your payment is in.";
        break;
      }
    }
  }
})();
