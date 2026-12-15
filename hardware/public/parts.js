// The parts shop: the parts and stock from /api/shop, a cart kept in this tab, and checkout on a Stripe
// page (/api/shop/checkout). The page only sends part numbers and quantities; prices are the server's.
// Back from Stripe (?order=&session=), it asks /api/shop/order how the payment went.
document.documentElement.classList.replace("no-js", "js");

const $ = (id) => document.getElementById(id);
const money = (cents) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
const query = new URLSearchParams(location.search);
let shop = null;
/** sku -> quantity */
let cart = new Map();

try {
  const saved = JSON.parse(sessionStorage.getItem("parts-cart") || "[]");
  if (Array.isArray(saved)) cart = new Map(saved.filter((x) => Array.isArray(x) && typeof x[0] === "string" && Number.isInteger(x[1])));
} catch { /* storage blocked */ }

function save() {
  try { sessionStorage.setItem("parts-cart", JSON.stringify([...cart])); } catch { /* storage blocked */ }
}

function say(el, msg, error = false) {
  el.textContent = msg;
  el.classList.toggle("is-error", error);
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

/** The most of an item that can go in the cart: its per-order limit, and what's in stock. */
function most(item) {
  if (!item.orderable || !item.inStock) return 0;
  return item.left === null ? item.max : Math.min(item.max, item.left);
}

function stockLine(item) {
  if (!item.orderable) return item.note || "Not for sale yet";
  if (!item.inStock) return "Out of stock";
  return item.left !== null && item.left <= 3 ? `Only ${item.left} left` : "In stock";
}

function card(item) {
  const li = el("li", `panel product shop-item${item.orderable && item.inStock ? "" : " is-unavailable"}`);
  li.append(el("h3", "", item.name), el("p", "price", ""), el("p", "", item.description));
  // A part without a price yet says so; its note isn't repeated below.
  if (item.price === null) li.querySelector(".price").append(el("b", "", "Price coming soon"));
  else li.querySelector(".price").append(el("b", "", money(item.price)));
  if (item.guide && /^https:\/\//.test(item.guide.href)) {
    const a = el("a", "", item.guide.text);
    a.href = item.guide.href;
    const p = el("p", "small");
    p.append(a);
    li.append(p);
  }
  if (item.price !== null || item.orderable) li.append(el("p", `stock${item.orderable && item.inStock ? " is-in" : ""}`, stockLine(item)));
  const max = most(item);
  if (!max) return li;

  const row = el("div", "stepper");
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", `How many ${item.name}`);
  const minus = el("button", "icon-btn", "−");
  minus.type = "button";
  minus.setAttribute("aria-label", `One less ${item.name}`);
  const count = el("output", "qty", "0");
  count.setAttribute("aria-live", "polite");
  const plus = el("button", "icon-btn", "+");
  plus.type = "button";
  plus.setAttribute("aria-label", `One more ${item.name}`);
  const sync = () => {
    const n = cart.get(item.sku) || 0;
    count.textContent = String(n);
    minus.disabled = n <= 0;
    plus.disabled = n >= max;
  };
  const change = (d) => {
    const n = Math.max(0, Math.min(max, (cart.get(item.sku) || 0) + d));
    if (n) cart.set(item.sku, n);
    else cart.delete(item.sku);
    save();
    sync();
    renderCart();
  };
  minus.addEventListener("click", () => change(-1));
  plus.addEventListener("click", () => change(1));
  row.append(minus, count, plus);
  li.append(row);
  if (max < item.max && item.left !== null) li.append(el("p", "small muted", `Up to ${max} per order right now.`));
  sync();
  return li;
}

function renderItems() {
  $("items").replaceChildren(...shop.items.map(card));
}

function renderCart() {
  const lines = shop ? shop.items.filter((i) => cart.get(i.sku)).map((i) => ({ item: i, qty: cart.get(i.sku) })) : [];
  const subtotal = lines.reduce((a, l) => a + l.qty * l.item.price, 0);
  const shipping = subtotal >= (shop ? shop.freeFrom : Infinity) ? 0 : shop ? shop.shipping : 0;
  $("cart-empty").hidden = lines.length > 0;
  $("cart-sums").hidden = !lines.length;
  $("cart-lines").replaceChildren(...lines.map((l) => {
    const li = el("li");
    li.append(el("span", "", `${l.qty} × ${l.item.name}`), el("span", "amount", money(l.qty * l.item.price)));
    return li;
  }));
  $("sum-sub").textContent = money(subtotal);
  $("sum-ship").textContent = shipping ? money(shipping) : "Free";
  $("sum-total").textContent = money(subtotal + shipping);
  $("ship-note").textContent = !shop ? ""
    : lines.length && shipping ? `Free shipping from ${money(shop.freeFrom)}: add ${money(shop.freeFrom - subtotal)} more.`
    : `Shipping is ${money(shop.shipping)}, free from ${money(shop.freeFrom)}.`;
  $("checkout").disabled = !lines.length || !shop.open;
  // Say why Checkout can't be pressed yet (empty when it can).
  $("checkout-hint").textContent = !lines.length ? "Add a part to your cart to check out."
    : !shop.open ? "Online checkout isn't open yet." : "";
}

async function load() {
  try {
    const res = await fetch("/api/shop", { credentials: "omit", cache: "no-store" });
    shop = await res.json();
    if (!res.ok || !shop || !Array.isArray(shop.items)) throw new Error("bad answer");
  } catch {
    shop = null;
    say($("load-status"), "Couldn't load the parts. Check your connection and reload the page.", true);
    return;
  }
  // drop anything from an earlier visit that can't be bought now
  for (const [sku, n] of cart) {
    const item = shop.items.find((i) => i.sku === sku);
    const max = item ? most(item) : 0;
    if (!max) cart.delete(sku);
    else if (n > max) cart.set(sku, max);
  }
  save();
  if (!shop.open) say($("load-status"), "Online checkout isn't open yet. Please check back soon.");
  else if (!shop.items.some((i) => i.inStock)) say($("load-status"), "Everything is out of stock right now. Please check back soon.");
  renderItems();
  renderCart();
}

$("checkout").addEventListener("click", async () => {
  const b = $("checkout");
  b.disabled = true;
  say($("cart-status"), "Opening the secure checkout…");
  let out = null;
  try {
    const res = await fetch("/api/shop/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      cache: "no-store",
      body: JSON.stringify({ items: [...cart].map(([sku, qty]) => ({ sku, qty })) }),
    });
    out = await res.json().catch(() => null);
    if (res.ok && out && out.url) {
      location.assign(out.url);
      return;
    }
  } catch { /* shown below */ }
  b.disabled = false;
  say($("cart-status"), (out && out.error) || "Couldn't reach the server. Check your connection and try again.", true);
  $("cart-status").focus();
  if (out && out.error) load(); // stock may have changed
});

/** Back from Stripe: how the payment went. */
async function showResult() {
  const order = query.get("order");
  const session = query.get("session");
  const box = $("result");
  if (query.get("cancelled") === "1") {
    box.hidden = false;
    box.classList.add("thanks-neutral");
    $("result-title").textContent = "Checkout cancelled";
    $("result-line").textContent = "Nothing was charged. Your cart is still here.";
    return;
  }
  if (!order || !session) return;
  box.hidden = false;
  $("result-title").textContent = "Checking your payment…";
  let r = null;
  try {
    const res = await fetch(`/api/shop/order?id=${encodeURIComponent(order)}&session=${encodeURIComponent(session)}`, { credentials: "omit", cache: "no-store" });
    r = await res.json().catch(() => null);
  } catch { /* shown below */ }
  if (!r || r.error) {
    box.classList.add("thanks-neutral");
    $("result-title").textContent = "Order not found";
    $("result-line").textContent = (r && r.error) || "Couldn't reach the server. Reload the page to try again.";
    return;
  }
  const titles = { paid: "Paid, thanks", shipped: "Shipped", pending: "Payment pending", cancelled: "Checkout cancelled" };
  $("result-title").textContent = `${titles[r.status] || "Your order"} (order ${r.id})`;
  $("result-line").textContent = r.line + (r.tracking ? ` Tracking: ${r.tracking}` : "");
  box.classList.toggle("thanks-neutral", r.status === "pending" || r.status === "cancelled");
  $("result-items").replaceChildren(
    ...r.items.map((l) => el("li", "", `${l.qty} × ${l.name}: ${money(l.qty * l.price)}`)),
    el("li", "", `Shipping: ${r.shipping ? money(r.shipping) : "free"} · Total: ${money(r.total)}`),
  );
  if (r.status === "paid" || r.status === "shipped") {
    cart.clear();
    save();
    if (shop) renderItems();
    renderCart();
  }
  box.focus();
}

renderCart();
load().then(showResult);
