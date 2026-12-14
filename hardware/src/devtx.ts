/**
 * The Nova Light dev TX build (Oceanlive-nova fw/nrf/light_tx.conf, docs/light-tx-dev.md): the owner's own
 * test board, built with the owner's dev command public key, may send frames on CAN channels 1-3. Off for
 * every box until the admin marks it "dev TX"; customer boards run the listen-only build and never get any
 * of this. Channel 4 is never used for sending.
 *
 * The server only carries commands. Each one is signed in the admin page with the dev command key (the
 * private key stays in the browser and is never uploaded); the board checks the signature, the counter and
 * the expiry again before it acts.
 *
 * Signed command blob ("NVTX" v1), little-endian, times in Unix seconds:
 *   0 u32 magic 0x5854564E   4 u8 ver 1   5 u8 kind (1 raw, 2 run preset, 3 set preset)   6 u8 preset (0, 1 lock, 2 unlock)
 *   7 u8 nrec   8 [12] uid   20 u32 counter   24 u32 issued   28 u32 expires   32 u16 body_len   34 [6] zero
 *   then nrec records of 12 + len bytes:
 *   +0 u8 ch (1..3)   +1 u8 flags (1 EXT, 2 FD, 4 BRS)   +2 u8 len   +3 u8 0   +4 u32 id   +8 u16 repeat   +10 u16 period_ms
 *   +12 data
 *   then the 64-byte Ed25519 signature (RFC 8032) over "nova-light-tx:v1\n" followed by body[0..body_len].
 *
 * The board's check-in (box.ts) adds, from a TX build:
 *   "txb": 1, "tx": { "last": counter, "lkb": live-session kB, "res": [[counter, code, sent, tec, rec, flags], ...] }
 * and the answer for a dev TX box adds:
 *   "tx": { "ack": highest counter with a stored result, "live": seconds left (0 = none), "poll": 10, "cmds": [hex] }
 * At most one blob per answer: the oldest pending one, sent again until its result arrives or it expires.
 * A live session makes the board check in every ~10 s until it ends (at most an hour).
 *
 * Admin:
 *   GET  /api/admin/tx                      dev TX boxes
 *   GET  /api/admin/tx?uid=                 { box, next_counter, commands: last 50 }
 *   POST /api/admin/tx/box      { uid, dev_tx, pub }   mark or unmark (pub: the build's dev command key, 64 hex)
 *   POST /api/admin/tx/queue    { uid, blob, note? } -> { id, counter }
 *   POST /api/admin/tx/session  { uid, seconds }       0..3600, 0 stops
 *   POST /api/admin/tx/cancel   { uid, id }            a command with no result yet (code 255)
 */
import { ed25519 } from "@noble/curves/ed25519";
import { hex, unhex } from "./dev";
import type { Env } from "./env";
import { json } from "./util";

export const MAGIC = 0x5854564e; // "NVTX"
export const PREFIX = "nova-light-tx:v1\n";
export const HDR = 40;
export const SIG = 64;
export const MAX_REC = 8;
export const MAX_FRAMES = 200;
export const MAX_MS = 10000;
export const MAX_LIFE = 3600;
export const MAX_SESSION = 3600;
export const POLL_S = 10;
export const CANCELLED = 255;
const FD_LENS = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64]);

const uidOk = (u: unknown): u is string => typeof u === "string" && /^[0-9a-f]{24}$/.test(u);
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const isInt = (v: unknown, lo: number, hi: number): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

export interface TxRecord { ch: number; flags: number; id: number; repeat: number; period: number; data: Uint8Array }
export interface TxBlob {
  kind: number; preset: number; uid: string; counter: number; issued: number; expires: number; bodyLen: number;
  records: TxRecord[];
}

/** Pure: the blob's header and records, checked against the format rules (not the signature or the clock). */
export function parseBlob(b: Uint8Array): TxBlob | string {
  if (b.length < HDR + SIG || u32(b, 0) !== MAGIC || b[4] !== 1) return "That isn't a signed transmit command (NVTX v1).";
  const kind = b[5], preset = b[6], nrec = b[7];
  const bodyLen = u16(b, 32);
  if (bodyLen < HDR || b.length !== bodyLen + SIG) return "The command's length doesn't match its header.";
  if (b.subarray(34, 40).some((x) => x !== 0)) return "Reserved header bytes must be zero.";
  if (kind === 1) { if (nrec < 1 || nrec > MAX_REC || preset !== 0) return "A raw send has 1 to 8 records and no preset."; }
  else if (kind === 2) { if (nrec !== 0 || (preset !== 1 && preset !== 2)) return "Running a preset names lock or unlock and has no records."; }
  else if (kind === 3) { if (nrec < 1 || nrec > MAX_REC || (preset !== 1 && preset !== 2)) return "Setting a preset names lock or unlock and has 1 to 8 records."; }
  else return "Unknown command kind.";
  const records: TxRecord[] = [];
  let o = HDR, frames = 0, ms = 0;
  for (let i = 0; i < nrec; i++) {
    if (o + 12 > bodyLen) return "The records run past the end of the command.";
    const ch = b[o], flags = b[o + 1], len = b[o + 2], id = u32(b, o + 4), repeat = u16(b, o + 8), period = u16(b, o + 10);
    if (ch < 1 || ch > 3) return `Record ${i + 1}: CAN channel 1 to 3 only.`;
    if (flags & ~7 || b[o + 3] !== 0) return `Record ${i + 1}: unknown flags.`;
    const ext = !!(flags & 1), fd = !!(flags & 2), brs = !!(flags & 4);
    if (brs && !fd) return `Record ${i + 1}: BRS needs FD.`;
    if (fd ? !FD_LENS.has(len) : len > 8) return `Record ${i + 1}: ${fd ? "an FD frame is 0-8, 12, 16, 20, 24, 32, 48 or 64 bytes" : "a classic frame is 0 to 8 bytes"}.`;
    if (id > (ext ? 0x1fffffff : 0x7ff)) return `Record ${i + 1}: the ID is too big for ${ext ? "29" : "11"} bits.`;
    if (repeat < 1 || repeat > MAX_FRAMES) return `Record ${i + 1}: repeat is 1 to 200.`;
    if (period > MAX_MS) return `Record ${i + 1}: the period is at most 10000 ms.`;
    if (o + 12 + len > bodyLen) return "The records run past the end of the command.";
    records.push({ ch, flags, id, repeat, period, data: b.slice(o + 12, o + 12 + len) });
    frames += repeat;
    ms += repeat * period;
    o += 12 + len;
  }
  if (o !== bodyLen) return "The command's length doesn't match its records.";
  if (kind !== 2 && (frames > MAX_FRAMES || ms > MAX_MS)) return "Over the cap: at most 200 frames and 10 s per command.";
  const counter = u32(b, 20), issued = u32(b, 24), expires = u32(b, 28);
  if (counter === 0) return "The counter starts at 1.";
  if (expires < issued || expires - issued > MAX_LIFE) return "A command is valid for at most an hour.";
  return { kind, preset, uid: hex(b.slice(8, 20)), counter, issued, expires, bodyLen, records };
}

/** Pure: the bytes the signature covers. */
export function signedBytes(b: Uint8Array, bodyLen: number): Uint8Array {
  const p = new TextEncoder().encode(PREFIX);
  const out = new Uint8Array(p.length + bodyLen);
  out.set(p);
  out.set(b.subarray(0, bodyLen), p.length);
  return out;
}

/** Pure: whether the blob is signed by pub (32-byte Ed25519 public key). */
export function verifyBlob(b: Uint8Array, bodyLen: number, pub: Uint8Array): boolean {
  try {
    return ed25519.verify(b.subarray(bodyLen, bodyLen + SIG), signedBytes(b, bodyLen), pub);
  } catch {
    return false;
  }
}

function pubOk(v: unknown): string | null {
  const p = unhex(v);
  if (!p || p.length !== 32) return null;
  try {
    ed25519.ExtendedPoint.fromHex(p);
  } catch {
    return null;
  }
  return hex(p);
}

interface BoxRow {
  uid: string; dev_tx: number; pub: string | null; live_until: number; live_kb: number; last_counter: number;
  tx_build: number; seen_at: number | null; created_at: number;
}

/* ---- the board ---- */

/** Whether the box is marked dev TX (the check-in uses it for the release channel too). */
export async function isDevTx(env: Env, uid: string): Promise<boolean> {
  return !!(await env.DB.prepare("SELECT 1 FROM dev_tx_boxes WHERE uid = ?1 AND dev_tx = 1").bind(uid).first());
}

/**
 * A dev TX box's check-in: stores what the board reports (results are accepted unsigned, like the rest of a
 * Light's check-in; someone who knows the uid could only spoil the history shown in /admin) and returns the
 * answer's "tx" block. Call only for a box marked dev TX.
 */
export async function checkinBlock(env: Env, uid: string, b: Record<string, unknown>, nowS: number) {
  const box = await env.DB.prepare("SELECT * FROM dev_tx_boxes WHERE uid = ?1").bind(uid).first<BoxRow>();
  if (!box) return null;
  const tx = (b.tx && typeof b.tx === "object" && !Array.isArray(b.tx) ? b.tx : {}) as Record<string, unknown>;
  const last = isInt(tx.last, 0, 0xffffffff) ? tx.last : box.last_counter;
  const lkb = isInt(tx.lkb, 0, 0xffffffff) ? tx.lkb : box.live_kb;
  const res = (Array.isArray(tx.res) ? tx.res : [])
    .filter((r): r is number[] => Array.isArray(r) && r.length === 6 && r.every((x) => isInt(x, 0, 0xffffffff)))
    .slice(0, 8);
  let ack = 0;
  const stmts = [
    env.DB.prepare("UPDATE dev_tx_boxes SET tx_build = ?2, last_counter = ?3, live_kb = ?4, seen_at = ?5 WHERE uid = ?1")
      .bind(uid, b.txb === 1 ? 1 : 0, last, lkb, nowS),
  ];
  for (const [counter, code, sent, tec, rec, flags] of res) {
    // the board's result wins, even over a cancel here (it may have acted before it saw the cancel)
    stmts.push(env.DB.prepare(
      `UPDATE tx_commands SET code = ?3, sent = ?4, tec = ?5, rec = ?6, flags = ?7, result_at = ?8
       WHERE uid = ?1 AND counter = ?2 AND result_at IS NULL`,
    ).bind(uid, counter, code, sent, tec, rec, flags, nowS));
    ack = Math.max(ack, counter);
  }
  await env.DB.batch(stmts);
  const stored = await env.DB.prepare("SELECT MAX(counter) AS c FROM tx_commands WHERE uid = ?1 AND result_at IS NOT NULL")
    .bind(uid).first<{ c: number | null }>();
  ack = Math.max(ack, stored?.c ?? 0);
  // only a TX build can act on a command; a board running another build (txb missing) keeps them waiting
  const next = b.txb !== 1 ? null : await env.DB.prepare(
    `SELECT id, blob FROM tx_commands WHERE uid = ?1 AND code IS NULL AND counter > ?2 AND expires_at > ?3
     ORDER BY counter LIMIT 1`,
  ).bind(uid, last, nowS).first<{ id: number; blob: string }>();
  if (next) await env.DB.prepare("UPDATE tx_commands SET delivered_at = ?2 WHERE id = ?1").bind(next.id, nowS).run();
  return { ack, live: Math.max(0, box.live_until - nowS), poll: POLL_S, cmds: next ? [next.blob] : [] };
}

/* ---- admin ---- */

export async function get(env: Env, url: URL): Promise<Response> {
  const uid = url.searchParams.get("uid");
  if (uid === null) {
    const { results } = await env.DB.prepare("SELECT * FROM dev_tx_boxes ORDER BY created_at DESC LIMIT 50").all<BoxRow>();
    return json({ boxes: results.map((r) => ({ ...r, dev_tx: !!r.dev_tx })) });
  }
  if (!uidOk(uid)) return json({ error: "uid" }, 400);
  const box = await env.DB.prepare("SELECT * FROM dev_tx_boxes WHERE uid = ?1").bind(uid).first<BoxRow>();
  if (!box) return json({ error: "Not a dev TX box." }, 404);
  const [max, cmds] = await env.DB.batch([
    env.DB.prepare("SELECT MAX(counter) AS c FROM tx_commands WHERE uid = ?1").bind(uid),
    env.DB.prepare(
      `SELECT id, counter, kind, preset, note, created_at, expires_at, delivered_at, result_at, code, sent, tec, rec, flags
       FROM tx_commands WHERE uid = ?1 ORDER BY counter DESC LIMIT 50`,
    ).bind(uid),
  ]);
  const top = Number((max.results[0] as { c: number | null } | undefined)?.c ?? 0);
  return json({
    box: { uid: box.uid, dev_tx: !!box.dev_tx, pub: box.pub, live_until: box.live_until, live_kb: box.live_kb,
      last_counter: box.last_counter, tx_build: box.tx_build, seen_at: box.seen_at },
    next_counter: Math.max(box.last_counter, top) + 1,
    commands: cmds.results,
  });
}

export async function setBox(env: Env, b: Record<string, unknown>, nowS: number): Promise<Response> {
  if (!uidOk(b.uid)) return json({ error: "The device ID is 24 hex digits (nova id on the board)." }, 400);
  if (typeof b.dev_tx !== "boolean") return json({ error: "dev_tx: true or false" }, 400);
  const pub = b.pub === undefined || b.pub === null || b.pub === "" ? null : pubOk(b.pub);
  if (b.pub && !pub) return json({ error: "The dev command key is a 32-byte Ed25519 public key (64 hex digits)." }, 400);
  if (b.dev_tx && !pub) return json({ error: "Give the dev command public key that is built into this board's firmware." }, 400);
  await env.DB.prepare(
    `INSERT INTO dev_tx_boxes (uid, dev_tx, pub, created_at) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(uid) DO UPDATE SET dev_tx = ?2, pub = COALESCE(?3, pub), live_until = CASE WHEN ?2 = 1 THEN live_until ELSE 0 END`,
  ).bind(b.uid, b.dev_tx ? 1 : 0, pub, nowS).run();
  return json({ ok: true, uid: b.uid, dev_tx: b.dev_tx });
}

export async function queue(env: Env, b: Record<string, unknown>, nowS: number): Promise<Response> {
  if (!uidOk(b.uid)) return json({ error: "uid" }, 400);
  const blob = unhex(b.blob);
  if (!blob) return json({ error: "blob: the signed command in hex." }, 400);
  const c = parseBlob(blob);
  if (typeof c === "string") return json({ error: c }, 400);
  if (c.uid !== b.uid) return json({ error: "The command is for another box." }, 400);
  const box = await env.DB.prepare("SELECT * FROM dev_tx_boxes WHERE uid = ?1 AND dev_tx = 1").bind(b.uid).first<BoxRow>();
  if (!box || !box.pub) return json({ error: "Not a dev TX box." }, 403);
  if (!verifyBlob(blob, c.bodyLen, unhex(box.pub)!)) return json({ error: "Not signed with this box's dev command key." }, 403);
  if (c.expires <= nowS) return json({ error: "The command has expired. Check this computer's clock." }, 400);
  if (c.issued > nowS + 60) return json({ error: "The command is dated in the future. Check this computer's clock." }, 400);
  if (c.counter <= box.last_counter) return json({ error: "Stale counter: the board has used it already. Reload and try again." }, 409);
  const note = typeof b.note === "string" ? b.note.slice(0, 200) : null;
  const r = await env.DB.prepare(
    `INSERT INTO tx_commands (uid, counter, kind, preset, blob, note, created_at, expires_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT(uid, counter) DO NOTHING RETURNING id`,
  ).bind(b.uid, c.counter, c.kind, c.preset, hex(blob), note, nowS, c.expires).first<{ id: number }>();
  if (!r) return json({ error: "That counter is queued already. Reload and try again." }, 409);
  return json({ id: r.id, counter: c.counter });
}

export async function session(env: Env, b: Record<string, unknown>, nowS: number): Promise<Response> {
  if (!uidOk(b.uid)) return json({ error: "uid" }, 400);
  if (!isInt(b.seconds, 0, MAX_SESSION)) return json({ error: "seconds: 0 to 3600 (0 stops the session)." }, 400);
  const until = b.seconds ? nowS + b.seconds : 0;
  const r = await env.DB.prepare("UPDATE dev_tx_boxes SET live_until = ?2 WHERE uid = ?1 AND dev_tx = 1 RETURNING uid")
    .bind(b.uid, until).first();
  return r ? json({ ok: true, live_until: until }) : json({ error: "Not a dev TX box." }, 404);
}

export async function cancel(env: Env, b: Record<string, unknown>): Promise<Response> {
  if (!uidOk(b.uid) || !Number.isInteger(b.id)) return json({ error: "uid and id" }, 400);
  const r = await env.DB.prepare("UPDATE tx_commands SET code = ?3 WHERE uid = ?1 AND id = ?2 AND code IS NULL RETURNING id")
    .bind(b.uid, b.id, CANCELLED).first();
  return r ? json({ ok: true }) : json({ error: "No such command waiting." }, 404);
}

/** Daily: commands that expired more than 30 days ago. */
export async function cleanup(env: Env, nowS: number): Promise<void> {
  await env.DB.prepare("DELETE FROM tx_commands WHERE expires_at < ?1").bind(nowS - 30 * 86400).run();
}
