/**
 * The Nova Light research build (Oceanlive-nova fw/nrf/src_light/research.c, fw/lib/lightres): the
 * owner's own board maps the car's CAN networks. Off for every box until the admin marks it "research".
 *
 * A research board's check-in answer (box.ts) adds what fw/lib/lightci parses:
 *   "research": { "capture": N, "rates": [r1, r2, r3, r4] }
 *        capture: the last capture asked for; rates: an index into RATES per CAN channel, -1 = detect
 *
 * The board, while the car is awake (binary bodies, no JSON):
 *   POST /api/box/research?uid=<24 hex>&kind=<kind>&capture=<n>&seq=<n>   -> 200 { ok: true }
 *     kind=stats  the ID map ("NLR1" block, layout below); replaces the last one
 *     kind=meta   {"capture","unix","up","seq","sectors","rates","fixed","fw"}: a capture starts
 *     kind=log    one 4096-byte sector of the log flash; seq is the sector's sequence number
 *     kind=end    empty: the capture is complete
 *
 * Who may post: these requests carry no secret (neither do check-ins), so the rules are narrow. The
 * box must be marked research. meta, log and end need a capture the admin asked for that is still
 * open. Sizes are exact, a log sector must carry the log flash's own header with the same sequence
 * number and fit the window its meta announced, and each box has an hourly limit. Someone who knows
 * a research board's device ID could replace its ID map or spoil a capture that is in progress;
 * nothing can be read back, and nothing else can be changed.
 * A capture that is finished or was deleted answers 200 and keeps nothing, so a board that missed an
 * answer carries on instead of sending the same part for ever.
 *
 * Deleting a capture does not stop the board. The firmware starts the newest number it is given, looks
 * only at the status of each answer, and has no way to be told "stop": a deleted capture that was still
 * waiting is frozen and sent all the same (up to 2 MB of SIM data), and one that was being sent is sent
 * to its end; none of it is kept. For the same reason one board has one open capture at a time: asked
 * for two, it would run only the newer one and the older would wait for ever.
 * Follow-up, needs a firmware change: a real cancel, for example the board stops when an answer says
 * "kept": false, or the check-in block names a capture to give up.
 *
 * Admin:
 *   GET  /api/admin/research                       boards, their settings and captures, the bit rate list
 *   POST /api/admin/research/box      { uid, research }   mark or unmark a board
 *   POST /api/admin/research/rates    { uid, rates: [4] } -1 = detect, or an index into RATES
 *   POST /api/admin/research/capture  { uid } -> { capture }   "Capture now"; 409 while one is still open
 *   POST /api/admin/research/delete   { uid, capture }   delete a capture and its sectors (the board isn't told)
 *   GET  /api/admin/research/stats?uid=              the raw ID map block
 *   GET  /api/admin/research/download?uid=&capture=  one file per capture (the container below)
 *
 * The ID map block (lr_stats in fw/lib/lightres), little-endian:
 *   "NLR1", ids u32, dropped u32, frames[4] u32, errors[4] u32, reserved u32   (48 bytes)
 *   then per ID 36 bytes: channel, flags (1 FD, 2 BRS), dlc, changed (bit n = byte n changed),
 *   id u32 (bit 31 = extended), count u32, last[8], min[8], max[8]
 *
 * The capture file (.nlc), read by the decode script:
 *   "NLC1\n"
 *   one line of JSON, ended by "\n": the board's meta plus uid, asked, started, finished (ms, or null)
 *        and received (the number of sectors in this file)
 *   then for each sector, in ascending seq: seq as 4 bytes little-endian, then its 4096 bytes
 */
import type { Env } from "./env";
import { bump, json, plainHeaders } from "./util";

/** The firmware's bit rate list (lr_rates in fw/lib/lightres/lightres.c): [nominal, data] in bit/s. */
export const RATES: [number, number][] = [
  [500000, 2000000], [500000, 5000000], [250000, 2000000], [1000000, 2000000], [125000, 1000000], [500000, 1000000],
];
const STATS_HDR = 48;
const STATS_REC = 36;
const MAX_IDS = 640;
const SECTOR = 4096;
const CAPTURE_SECTORS = 512; // 2 MB: what the board sends for one capture
const META_MAX = 512;
/** Uploads per board per hour: a check-in every 5 minutes sends at most 131 (ID map, meta, 128 sectors, end). */
const PER_HOUR = 2400;
const HOUR = 60 * 60 * 1000;
const LOG_MAGIC = 0x31474c4f; // "OLG1": the header of a written log sector (light/firmware ol_disclog.h)

const uidOk = (u: unknown): u is string => typeof u === "string" && /^[0-9a-f]{24}$/.test(u);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
/** A whole number from 0 to 2^32 - 1 written in digits, or null. */
const uint = (s: string | null) => (s !== null && /^\d{1,10}$/.test(s) && Number(s) <= 0xffffffff ? Number(s) : null);
const isUint = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 0xffffffff;
const blob = (b: Uint8Array) => b.slice().buffer;
const bytes = (v: unknown) => new Uint8Array(v as ArrayLike<number>);

function parseRates(s: string): number[] {
  try {
    const v = JSON.parse(s);
    if (Array.isArray(v) && v.length === 4 && v.every((x) => Number.isInteger(x) && x >= -1 && x < RATES.length)) return v;
  } catch { /* falls through */ }
  return [-1, -1, -1, -1];
}

/* ---- the board ---- */

/** The research block of a check-in answer, or null for a box that isn't marked research. */
export async function checkinBlock(env: Env, uid: string): Promise<{ capture: number; rates: number[] } | null> {
  const r = await env.DB.prepare("SELECT rates, capture FROM research_boxes WHERE uid = ?1 AND research = 1").bind(uid)
    .first<{ rates: string; capture: number }>();
  return r ? { capture: r.capture, rates: parseRates(r.rates) } : null;
}

/** The request body if it is at most max bytes, or null. Stops reading as soon as it is too long. */
async function readBody(req: Request, max: number): Promise<Uint8Array | null> {
  if (Number(req.headers.get("Content-Length") ?? "0") > max) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const out = new Uint8Array(max);
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out.subarray(0, n);
    if (n + value.length > max) {
      await reader.cancel();
      return null;
    }
    out.set(value, n);
    n += value.length;
  }
}

/** POST /api/box/research: one part of a research upload. */
export async function upload(env: Env, req: Request, url: URL, now: number): Promise<Response> {
  const q = url.searchParams;
  const uid = q.get("uid");
  const kind = q.get("kind") ?? "";
  const capture = uint(q.get("capture"));
  const seq = uint(q.get("seq"));
  const max = ({ stats: STATS_HDR + MAX_IDS * STATS_REC, meta: META_MAX, log: SECTOR, end: 0 } as Record<string, number>)[kind];
  if (!uidOk(uid) || max === undefined || capture === null || seq === null) return json({ error: "uid, kind, capture, seq" }, 400);
  const box = await env.DB.prepare("SELECT capture FROM research_boxes WHERE uid = ?1 AND research = 1").bind(uid).first<{ capture: number }>();
  if (!box) return json({ error: "Not a research board." }, 403);
  if ((await bump(env.DB, `research:${uid}`, HOUR, now)) > PER_HOUR) return json({ error: "Too many uploads. Try again later." }, 429);
  const body = await readBody(req, max);
  if (!body) return json({ error: "Too big." }, 413);

  if (kind === "stats") {
    const ids = (body.length - STATS_HDR) / STATS_REC;
    if (body.length < STATS_HDR || u32(body, 0) !== 0x31524c4e || !Number.isInteger(ids) || u32(body, 4) !== ids) {
      return json({ error: "That isn't an ID map." }, 400);
    }
    await env.DB.prepare("UPDATE research_boxes SET stats = ?2, stats_at = ?3 WHERE uid = ?1").bind(uid, blob(body), now).run();
    return json({ ok: true });
  }

  // meta, log, end: only for a capture the admin asked for
  if (capture < 1 || capture > box.capture) return json({ error: "That capture wasn't asked for." }, 409);
  const cap = await env.DB.prepare("SELECT seq, sectors, started_at, finished_at FROM research_captures WHERE uid = ?1 AND capture = ?2")
    .bind(uid, capture).first<{ seq: number | null; sectors: number | null; started_at: number | null; finished_at: number | null }>();
  // finished, or deleted in /admin: nothing more is kept, and the board may stop sending
  if (!cap || cap.finished_at) return json({ ok: true, kept: false });

  if (kind === "meta") {
    let m: Record<string, unknown> | null = null;
    try {
      const v = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body));
      if (v && typeof v === "object" && !Array.isArray(v)) m = v;
    } catch { /* not JSON */ }
    if (!m || m.capture !== capture || !isUint(m.seq) || !isUint(m.sectors) || m.sectors > CAPTURE_SECTORS || m.sectors > m.seq) {
      return json({ error: "That isn't a capture's meta." }, 400);
    }
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE research_captures SET meta = ?3, seq = ?4, sectors = ?5, started_at = COALESCE(started_at, ?6)
         WHERE uid = ?1 AND capture = ?2`,
      ).bind(uid, capture, JSON.stringify(m), m.seq, m.sectors, now),
      // the board restarted and froze its log again: sectors from the first try that aren't part of this one go
      env.DB.prepare("DELETE FROM research_sectors WHERE uid = ?1 AND capture = ?2 AND (seq > ?3 OR seq <= ?3 - ?4)")
        .bind(uid, capture, m.seq, m.sectors),
    ]);
    return json({ ok: true });
  }

  if (cap.started_at === null || cap.seq === null || cap.sectors === null) return json({ error: "Send the capture's meta first." }, 409);
  if (kind === "end") {
    await env.DB.prepare("UPDATE research_captures SET finished_at = ?3 WHERE uid = ?1 AND capture = ?2").bind(uid, capture, now).run();
    return json({ ok: true });
  }

  // a log sector: exactly as it is in the flash, with its own header (magic, sequence, sequence inverted)
  if (body.length !== SECTOR) return json({ error: "A log sector is 4096 bytes." }, 400);
  if (u32(body, 0) !== LOG_MAGIC || u32(body, 4) !== seq || u32(body, 8) !== (~seq >>> 0)) return json({ error: "That isn't this log sector." }, 400);
  if (seq > cap.seq || seq <= cap.seq - cap.sectors) return json({ error: "That sector isn't part of this capture." }, 400);
  await env.DB.prepare(
    `INSERT INTO research_sectors (uid, capture, seq, received_at, data) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT(uid, capture, seq) DO UPDATE SET received_at = ?4, data = ?5`,
  ).bind(uid, capture, seq, now, blob(body)).run();
  return json({ ok: true });
}

/* ---- admin ---- */

export async function list(env: Env): Promise<Response> {
  const [boxes, captures] = await env.DB.batch([
    env.DB.prepare(
      `SELECT r.uid, r.research, r.rates, r.capture, r.stats_at, length(r.stats) AS stats_bytes, b.kind, b.last_seen, b.fw, b.state
       FROM research_boxes r LEFT JOIN boxes b ON b.uid = r.uid ORDER BY r.research DESC, r.created_at`,
    ),
    env.DB.prepare(
      `SELECT c.uid, c.capture, c.asked_at, c.started_at, c.finished_at, c.sectors, c.meta,
         (SELECT COUNT(*) FROM research_sectors s WHERE s.uid = c.uid AND s.capture = c.capture) AS received
       FROM research_captures c ORDER BY c.capture DESC LIMIT 500`,
    ),
  ]);
  const caps = (captures.results as Record<string, unknown>[]).map((c) => ({ ...c, uid: c.uid, meta: c.meta ? JSON.parse(String(c.meta)) : null }));
  return json({
    rates: RATES,
    boxes: (boxes.results as Record<string, unknown>[]).map((b) => ({
      ...b, research: !!b.research, rates: parseRates(String(b.rates)), captures: caps.filter((c) => c.uid === b.uid),
    })),
  });
}

/** Marks a board as research, or stops it. What it sent stays until its captures are deleted. */
export async function setBox(env: Env, b: Record<string, unknown>, now: number): Promise<Response> {
  if (!uidOk(b.uid)) return json({ error: "The device ID is 24 hex digits (nova id on the board)." }, 400);
  if (typeof b.research !== "boolean") return json({ error: "research: true or false" }, 400);
  await env.DB.prepare(
    `INSERT INTO research_boxes (uid, research, created_at) VALUES (?1, ?2, ?3)
     ON CONFLICT(uid) DO UPDATE SET research = ?2`,
  ).bind(b.uid, b.research ? 1 : 0, now).run();
  return json({ ok: true, uid: b.uid, research: b.research });
}

export async function setRates(env: Env, b: Record<string, unknown>): Promise<Response> {
  if (!uidOk(b.uid)) return json({ error: "uid" }, 400);
  const r = b.rates;
  if (!Array.isArray(r) || r.length !== 4 || !r.every((x) => Number.isInteger(x) && x >= -1 && x < RATES.length)) {
    return json({ error: "Four bit rates: -1 to detect, or a number from the list." }, 400);
  }
  const done = await env.DB.prepare("UPDATE research_boxes SET rates = ?2 WHERE uid = ?1 RETURNING uid").bind(b.uid, JSON.stringify(r)).first();
  return done ? json({ ok: true, rates: r }) : json({ error: "Not a research board." }, 404);
}

/**
 * "Capture now": the board sees the new number at its next check-in, freezes its log and sends it.
 * Refused while the board has a capture that isn't finished: the board starts only the newest number,
 * and only when it isn't sending one, so a second request would leave the first waiting for ever.
 */
export async function captureNow(env: Env, b: Record<string, unknown>, now: number): Promise<Response> {
  if (!uidOk(b.uid)) return json({ error: "uid" }, 400);
  const open = "SELECT 1 FROM research_captures WHERE uid = ?1 AND finished_at IS NULL";
  const [asked] = await env.DB.batch<{ capture: number }>([
    env.DB.prepare(`UPDATE research_boxes SET capture = capture + 1 WHERE uid = ?1 AND research = 1 AND NOT EXISTS (${open}) RETURNING capture`)
      .bind(b.uid),
    env.DB.prepare(
      `INSERT INTO research_captures (uid, capture, asked_at)
       SELECT uid, capture, ?2 FROM research_boxes WHERE uid = ?1 AND research = 1 AND NOT EXISTS (${open})`,
    ).bind(b.uid, now),
  ]);
  if (asked.results.length) return json({ ok: true, capture: asked.results[0].capture });
  const busy = await env.DB.prepare(
    `SELECT c.capture FROM research_captures c JOIN research_boxes r ON r.uid = c.uid AND r.research = 1
     WHERE c.uid = ?1 AND c.finished_at IS NULL ORDER BY c.capture DESC`,
  ).bind(b.uid).first<{ capture: number }>();
  if (!busy) return json({ error: "Not a research board." }, 404);
  return json({ error: `Capture ${busy.capture} is still waiting or being sent. Wait for it to finish, or discard it.`, capture: busy.capture }, 409);
}

/** Removes a capture and its sectors here. The board isn't told (see the top): it still sends an unfinished one. */
export async function deleteCapture(env: Env, b: Record<string, unknown>): Promise<Response> {
  if (!uidOk(b.uid) || !isUint(b.capture)) return json({ error: "uid, capture" }, 400);
  const [, gone] = await env.DB.batch([
    env.DB.prepare("DELETE FROM research_sectors WHERE uid = ?1 AND capture = ?2").bind(b.uid, b.capture),
    env.DB.prepare("DELETE FROM research_captures WHERE uid = ?1 AND capture = ?2 RETURNING capture").bind(b.uid, b.capture),
  ]);
  return gone.results.length ? json({ ok: true }) : json({ error: "No such capture." }, 404);
}

const fileHeaders = (name: string) => plainHeaders({
  "Content-Type": "application/octet-stream",
  "Content-Disposition": `attachment; filename="${name}"`,
});

/** GET /api/admin/research/stats?uid=: the board's latest ID map, as it sent it. */
export async function statsFile(env: Env, url: URL): Promise<Response> {
  const uid = url.searchParams.get("uid");
  if (!uidOk(uid)) return json({ error: "uid" }, 400);
  const r = await env.DB.prepare("SELECT stats FROM research_boxes WHERE uid = ?1").bind(uid).first<{ stats: unknown }>();
  if (!r?.stats) return json({ error: "No ID map yet." }, 404);
  return new Response(bytes(r.stats), { headers: fileHeaders(`nova-idmap-${uid}.nlr`) });
}

/** GET /api/admin/research/download?uid=&capture=: the capture as one .nlc file (layout at the top). */
export async function download(env: Env, url: URL): Promise<Response> {
  const uid = url.searchParams.get("uid");
  const capture = uint(url.searchParams.get("capture"));
  if (!uidOk(uid) || capture === null) return json({ error: "uid, capture" }, 400);
  const cap = await env.DB.prepare("SELECT asked_at, started_at, finished_at, meta FROM research_captures WHERE uid = ?1 AND capture = ?2")
    .bind(uid, capture).first<{ asked_at: number; started_at: number | null; finished_at: number | null; meta: string | null }>();
  if (!cap) return json({ error: "No such capture." }, 404);
  if (!cap.meta) return json({ error: "The board hasn't started sending this capture yet." }, 404);
  // a few sectors a query, so the database never hands over 2 MB at once
  const sectors: { seq: number; data: unknown }[] = [];
  for (let after = -1; ;) {
    const { results } = await env.DB.prepare(
      "SELECT seq, data FROM research_sectors WHERE uid = ?1 AND capture = ?2 AND seq > ?3 ORDER BY seq LIMIT 32",
    ).bind(uid, capture, after).all<{ seq: number; data: unknown }>();
    sectors.push(...results);
    if (results.length < 32) break;
    after = results[results.length - 1].seq;
  }
  const head = new TextEncoder().encode(
    `NLC1\n${JSON.stringify({ ...JSON.parse(cap.meta), uid, asked: cap.asked_at, started: cap.started_at, finished: cap.finished_at, received: sectors.length })}\n`,
  );
  const out = new Uint8Array(head.length + sectors.length * (4 + SECTOR));
  const view = new DataView(out.buffer);
  out.set(head);
  sectors.forEach((s, i) => {
    const o = head.length + i * (4 + SECTOR);
    view.setUint32(o, s.seq, true);
    out.set(bytes(s.data).subarray(0, SECTOR), o + 4);
  });
  return new Response(out, { headers: fileHeaders(`nova-capture-${uid}-${capture}.nlc`) });
}
