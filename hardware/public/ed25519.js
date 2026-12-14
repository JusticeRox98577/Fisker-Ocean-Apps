// A small Ed25519 (RFC 8032) for the admin page, used only when the browser's WebCrypto has no Ed25519.
// Signing and public keys only; SHA-512 comes from WebCrypto. Not constant-time: it runs on the owner's own
// computer, in the admin page, on a key that never leaves it.
const P = 2n ** 255n - 19n;
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const D = mod(-121665n * inv(121666n));
const I = pow(2n, (P - 1n) / 4n);

function mod(a, m = P) {
  const r = a % m;
  return r >= 0n ? r : r + m;
}
function pow(b, e, m = P) {
  let r = 1n;
  b = mod(b, m);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return r;
}
function inv(a) {
  return pow(mod(a), P - 2n);
}

// the base point
const BY = (4n * inv(5n)) % P;
const BX = recoverX(BY, 0);
const B = [BX, BY, 1n, mod(BX * BY)];

function recoverX(y, sign) {
  const xx = mod((y * y - 1n) * inv(D * y * y + 1n));
  let x = pow(xx, (P + 3n) / 8n);
  if (mod(x * x - xx) !== 0n) x = mod(x * I);
  if (mod(x) % 2n !== BigInt(sign)) x = mod(-x);
  return x;
}

// extended coordinates (X, Y, Z, T), x = X/Z, y = Y/Z, xy = T/Z
function add(p, q) {
  const [X1, Y1, Z1, T1] = p, [X2, Y2, Z2, T2] = q;
  const a = mod((Y1 - X1) * (Y2 - X2));
  const b = mod((Y1 + X1) * (Y2 + X2));
  const c = mod(2n * D * T1 * T2);
  const d = mod(2n * Z1 * Z2);
  const e = b - a, f = d - c, g = d + c, h = b + a;
  return [mod(e * f), mod(g * h), mod(f * g), mod(e * h)];
}
function mul(s, p) {
  let r = [0n, 1n, 1n, 0n];
  let q = p;
  while (s > 0n) {
    if (s & 1n) r = add(r, q);
    q = add(q, q);
    s >>= 1n;
  }
  return r;
}
function encode(p) {
  const zi = inv(p[2]);
  const x = mod(p[0] * zi), y = mod(p[1] * zi);
  const out = le(y, 32);
  if (x & 1n) out[31] |= 0x80;
  return out;
}
function le(n, len) {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Number(n & 255n);
    n >>= 8n;
  }
  return out;
}
function num(bytes) {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
  return n;
}
async function sha512(...parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const all = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.length;
  }
  return new Uint8Array(await crypto.subtle.digest("SHA-512", all));
}
async function expand(seed) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error("The seed is 32 bytes.");
  const h = await sha512(seed);
  const a = h.slice(0, 32);
  a[0] &= 248;
  a[31] &= 127;
  a[31] |= 64;
  const s = num(a);
  return { s, prefix: h.slice(32), pub: encode(mul(s, B)) };
}

/** The 32-byte public key for a 32-byte seed. */
export async function getPublicKey(seed) {
  return (await expand(seed)).pub;
}

/** The 64-byte signature of msg with the 32-byte seed. */
export async function sign(msg, seed) {
  const { s, prefix, pub } = await expand(seed);
  const r = mod(num(await sha512(prefix, msg)), L);
  const R = encode(mul(r, B));
  const k = mod(num(await sha512(R, pub, msg)), L);
  const S = mod(r + k * s, L);
  const out = new Uint8Array(64);
  out.set(R);
  out.set(le(S, 32), 32);
  return out;
}
