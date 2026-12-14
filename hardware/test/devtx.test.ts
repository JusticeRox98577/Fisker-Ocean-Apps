import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { ed25519 } from "@noble/curves/ed25519";
import { beforeEach, describe, expect, it } from "vitest";
import { hex, unhex } from "../src/dev";
import { parseBlob, verifyBlob } from "../src/devtx";
import type { Env, MailService } from "../src/env";
import worker from "../src/index";
// @ts-ignore: the admin page's plain-JS fallback (no type declarations)
import * as fallback from "../public/ed25519.js";

const ORIGIN = "https://hardware.oceanlive.org";
const UID = "0102030405060708090a0b0c";
const OTHER = "ffeeddccbbaa998877665544";
let sent: { text: string }[] = [];
const mail: MailService = { send: async (n) => { sent.push(n); return { ok: true }; } };
const testEnv = (): Env => ({ ...env, MAIL: mail });

/*
 * Test vectors for the firmware (Oceanlive-nova lighttx): computed with Node's crypto (Ed25519, RFC 8032).
 * Seed 01 02 .. 20 (32 bytes), uid 0102030405060708090a0b0c, issued 1800000000, expires 1800000300.
 */
const SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const VEC_PUB = "79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664";
const VEC = {
  // kind 1 raw, counter 1: ch 1, std id 0x123, classic, 8 bytes 00..77, repeat 3, period 100 ms
  raw: "4e565458010100010102030405060708090a0b0c0100000000d2496b2cd3496b3c00000000000000010008002301000003006400001122334455667729ec232a5322f9884fe240df0c4d15c7a0d0c12fa26c91fa86741674f7f47bd61d7086a94199dad9c608bce13be6979231c7a03c67f6c80e94b42342b179b30d",
  // kind 3 set preset unlock, counter 2: ch 3, ext id 0x1abcde0, FD+BRS, 12 bytes 00..0b, repeat 1, period 0
  setUnlock: "4e565458010302010102030405060708090a0b0c0200000000d2496b2cd3496b400000000000000003070c00e0cdab0101000000000102030405060708090a0bd3d90620f4abff8deff21a2f70ff0cbd2873f30d17f4f9c14082383e1a09ba7a7fdab5c8b8f6ca6ea5871d916c8da81b41be13f1b718904828388f749992e808",
  // kind 2 run preset lock, counter 3, no records
  runLock: "4e565458010201000102030405060708090a0b0c0300000000d2496b2cd3496b2800000000000000e253478c6e5185f31a2dbc8648b8fafb4a8200f331a2a056988a7d7d4a8faf56f5c34cbdebfa66f67255e68236c5d7dd28d66f9ca87c3a398cd42be9961c8c00",
};

interface Rec { ch: number; flags?: number; id: number; repeat?: number; period?: number; data?: number[] }
/** A command as the admin page builds it. */
function build(o: { kind: number; preset?: number; counter: number; issued?: number; expires?: number; uid?: string; recs?: Rec[]; key?: Uint8Array; bodyLen?: number }): string {
  const recs = o.recs ?? [];
  const issued = o.issued ?? Math.floor(Date.now() / 1000);
  const len = 40 + recs.reduce((n, r) => n + 12 + (r.data?.length ?? 0), 0);
  const b = new Uint8Array(len);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, 0x5854564e, true); b[4] = 1; b[5] = o.kind; b[6] = o.preset ?? 0; b[7] = recs.length;
  b.set(unhex(o.uid ?? UID)!, 8);
  dv.setUint32(20, o.counter, true); dv.setUint32(24, issued, true); dv.setUint32(28, o.expires ?? issued + 300, true);
  dv.setUint16(32, o.bodyLen ?? len, true);
  let p = 40;
  for (const r of recs) {
    const d = r.data ?? [];
    b[p] = r.ch; b[p + 1] = r.flags ?? 0; b[p + 2] = d.length;
    dv.setUint32(p + 4, r.id, true); dv.setUint16(p + 8, r.repeat ?? 1, true); dv.setUint16(p + 10, r.period ?? 0, true);
    b.set(d, p + 12);
    p += 12 + d.length;
  }
  const msg = new Uint8Array([...new TextEncoder().encode("nova-light-tx:v1\n"), ...b]);
  return hex(b) + hex(ed25519.sign(msg, o.key ?? SEED));
}

async function call(path: string, init: RequestInit & { cookie?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("Cookie", init.cookie);
  if (init.method === "POST") headers.set("Origin", ORIGIN);
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), testEnv(), ctx);
  await waitOnExecutionContext(ctx);
  return res;
}
async function signIn() {
  sent = [];
  await call("/api/admin/login", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } });
  const token = sent[0].text.match(/#login=([A-Za-z0-9_-]+)/)![1];
  const res = await call("/api/admin/session", { method: "POST", body: JSON.stringify({ token }), headers: { "Content-Type": "application/json" } });
  return res.headers.get("Set-Cookie")!.split(";")[0];
}
let cookie = "";
const post = async (path: string, body: unknown) => {
  const r = await call(`/api/admin/tx${path}`, { method: "POST", cookie, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  return { status: r.status, body: (await r.json()) as any };
};
const info = async (uid = UID) => (await (await call(`/api/admin/tx?uid=${uid}`, { cookie })).json()) as any;
async function checkin(extra: Record<string, unknown> = {}, uid = UID) {
  const r = await call("/api/box/checkin", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ uid, kind: "light", fw: 0x00010000, v12: 13600, ignition: 1, state: 2, ...extra }) });
  return (await r.json()) as any;
}

beforeEach(async () => {
  await env.DB.batch(["boxes", "dev_tx_boxes", "tx_commands", "releases", "counters"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  cookie = await signIn();
});

describe("NVTX command format", () => {
  it("matches the Node test vectors (noble, the page's fallback and the parser agree)", async () => {
    expect(hex(ed25519.getPublicKey(SEED))).toBe(VEC_PUB);
    expect(hex(await fallback.getPublicKey(SEED))).toBe(VEC_PUB);
    const raw = parseBlob(unhex(VEC.raw)!);
    if (typeof raw === "string") throw new Error(raw);
    expect(raw).toMatchObject({ kind: 1, preset: 0, uid: UID, counter: 1, issued: 1800000000, expires: 1800000300, bodyLen: 60 });
    expect(raw.records[0]).toMatchObject({ ch: 1, flags: 0, id: 0x123, repeat: 3, period: 100 });
    expect(hex(raw.records[0].data)).toBe("0011223344556677");
    const set = parseBlob(unhex(VEC.setUnlock)!);
    if (typeof set === "string") throw new Error(set);
    expect(set).toMatchObject({ kind: 3, preset: 2, counter: 2, bodyLen: 64 });
    expect(set.records[0]).toMatchObject({ ch: 3, flags: 7, id: 0x1abcde0 });
    const run = parseBlob(unhex(VEC.runLock)!);
    if (typeof run === "string") throw new Error(run);
    expect(run).toMatchObject({ kind: 2, preset: 1, counter: 3, bodyLen: 40, records: [] });
    for (const [v, p] of [[VEC.raw, raw], [VEC.setUnlock, set], [VEC.runLock, run]] as const) {
      const b = unhex(v)!;
      expect(verifyBlob(b, p.bodyLen, unhex(VEC_PUB)!)).toBe(true);
      // Ed25519 is deterministic: both signers give the vector's signature
      const msg = new Uint8Array([...new TextEncoder().encode("nova-light-tx:v1\n"), ...b.subarray(0, p.bodyLen)]);
      expect(hex(ed25519.sign(msg, SEED))).toBe(v.slice(p.bodyLen * 2));
      expect(hex(await fallback.sign(msg, SEED))).toBe(v.slice(p.bodyLen * 2));
      // one bit changed anywhere in the body: refused
      const bad = b.slice();
      bad[21] ^= 1;
      expect(verifyBlob(bad, p.bodyLen, unhex(VEC_PUB)!)).toBe(false);
    }
  });

  it("refuses commands outside the rules", () => {
    const err = (o: Parameters<typeof build>[0]) => parseBlob(unhex(build(o))!);
    const ok = { kind: 1, counter: 5 };
    expect(typeof err({ ...ok, recs: [{ ch: 1, id: 0x7ff, data: [1, 2, 3] }] })).toBe("object");
    for (const bad of [
      { ...ok, recs: [{ ch: 4, id: 1 }] },                                  // channel 4 never sends
      { ...ok, recs: [{ ch: 0, id: 1 }] },
      { ...ok, recs: [{ ch: 1, id: 0x800 }] },                              // 11-bit ID too big
      { ...ok, recs: [{ ch: 1, flags: 1, id: 0x20000000 }] },               // 29-bit ID too big
      { ...ok, recs: [{ ch: 1, id: 1, data: Array(9).fill(0) }] },          // classic frame over 8 bytes
      { ...ok, recs: [{ ch: 1, flags: 2, id: 1, data: Array(9).fill(0) }] }, // FD length not allowed
      { ...ok, recs: [{ ch: 1, flags: 4, id: 1 }] },                        // BRS without FD
      { ...ok, recs: [{ ch: 1, flags: 8, id: 1 }] },                        // unknown flag
      { ...ok, recs: [{ ch: 1, id: 1, repeat: 0 }] },
      { ...ok, recs: [{ ch: 1, id: 1, repeat: 201 }] },
      { ...ok, recs: [{ ch: 1, id: 1, repeat: 150 }, { ch: 2, id: 2, repeat: 51 }] }, // over 200 frames
      { ...ok, recs: [{ ch: 1, id: 1, repeat: 101, period: 100 }] },       // over 10 s
      { ...ok, recs: [{ ch: 1, id: 1, period: 10001 }] },
      { ...ok, recs: Array(9).fill({ ch: 1, id: 1 }) },                    // over 8 records
      { ...ok, recs: [] },
      { ...ok, preset: 1, recs: [{ ch: 1, id: 1 }] },                       // raw with a preset
      { kind: 2, preset: 1, counter: 5, recs: [{ ch: 1, id: 1 }] },         // run preset with records
      { kind: 2, preset: 3, counter: 5 },
      { kind: 3, preset: 0, counter: 5, recs: [{ ch: 1, id: 1 }] },
      { kind: 4, counter: 5 },
      { ...ok, counter: 0, recs: [{ ch: 1, id: 1 }] },
      { ...ok, issued: 1000, expires: 1000 + 3601, recs: [{ ch: 1, id: 1 }] }, // valid for over an hour
      { ...ok, bodyLen: 41, recs: [{ ch: 1, id: 1 }] },
    ]) expect(typeof err(bad), JSON.stringify(bad)).toBe("string");
    // FD lengths: 12..64 steps, BRS with FD
    expect(typeof err({ ...ok, recs: [{ ch: 2, flags: 6, id: 1, data: Array(64).fill(0) }] })).toBe("object");
    expect(typeof parseBlob(unhex(VEC.raw)!.subarray(0, 100))).toBe("string");
  });
});

describe("dev TX boxes", () => {
  it("marks a box, queues signed commands, relays them and stores results", async () => {
    const pub = hex(ed25519.getPublicKey(SEED));
    const s = Math.floor(Date.now() / 1000);
    // not a dev TX box yet: nothing in its check-in, queueing refused
    expect((await checkin()).tx).toBeUndefined();
    expect((await post("/queue", { uid: UID, blob: build({ kind: 2, preset: 1, counter: 1 }) })).status).toBe(403);
    expect((await post("/box", { uid: UID, dev_tx: true })).status).toBe(400); // needs the key
    expect((await post("/box", { uid: UID, dev_tx: true, pub: "00" })).status).toBe(400);
    expect((await post("/box", { uid: UID, dev_tx: true, pub })).body).toMatchObject({ ok: true, dev_tx: true });
    const boxes = (await (await call("/api/admin/boxes", { cookie })).json()) as any;
    expect(boxes.boxes.find((b: any) => b.uid === UID).dev_tx).toBe(1);
    expect((await info()).next_counter).toBe(1);

    // the server can't forge or redirect a command
    const stranger = new Uint8Array(32).fill(8);
    expect((await post("/queue", { uid: UID, blob: build({ kind: 2, preset: 1, counter: 1, key: stranger }) })).status).toBe(403);
    expect((await post("/queue", { uid: UID, blob: build({ kind: 2, preset: 1, counter: 1, uid: OTHER }) })).status).toBe(400);
    expect((await post("/queue", { uid: UID, blob: build({ kind: 2, preset: 1, counter: 1, issued: s - 400, expires: s - 1 }) })).status).toBe(400);
    expect((await post("/queue", { uid: UID, blob: build({ kind: 2, preset: 1, counter: 1, issued: s + 120 }) })).status).toBe(400);
    expect((await post("/queue", { uid: UID, blob: build({ kind: 1, counter: 1, recs: [{ ch: 4, id: 1 }] }) })).status).toBe(400);

    const c1 = build({ kind: 2, preset: 2, counter: 1 });
    const q1 = await post("/queue", { uid: UID, blob: c1, note: "unlock" });
    expect(q1.status).toBe(200);
    expect(q1.body.counter).toBe(1);
    expect((await post("/queue", { uid: UID, blob: build({ kind: 2, preset: 1, counter: 1 }) })).status).toBe(409);
    const c2 = build({ kind: 1, counter: 2, recs: [{ ch: 2, id: 0x10, data: [1, 2], repeat: 2, period: 50 }] });
    expect((await post("/queue", { uid: UID, blob: c2 })).status).toBe(200);
    expect((await info()).next_counter).toBe(3);

    // a board not running the TX build (no txb) can't act on a command: it waits, not marked delivered
    expect((await checkin({ tx: { last: 0 } })).tx.cmds).toEqual([]);
    expect((await info()).commands.every((c: any) => c.delivered_at === null)).toBe(true);
    // the board gets the oldest one, again until it reports a result
    let r = await checkin({ txb: 1, tx: { last: 0, lkb: 0, res: [] } });
    expect(r.tx).toEqual({ ack: 0, live: 0, poll: 10, cmds: [c1] });
    expect(r.commands).toEqual([]);
    expect((await checkin({ txb: 1, tx: { last: 0, lkb: 0, res: [] } })).tx.cmds).toEqual([c1]);
    // it acted on 1 (counter saved, result pending): then 2
    r = await checkin({ txb: 1, tx: { last: 1, lkb: 3, res: [[1, 0, 0, 0, 0, 0]] } });
    expect(r.tx).toMatchObject({ ack: 1, cmds: [c2] });
    r = await checkin({ txb: 1, tx: { last: 2, lkb: 3, res: [[2, 9, 1, 120, 3, 4], ["x"], [1, 2]] } });
    expect(r.tx).toMatchObject({ ack: 2, cmds: [] });
    const got = await info();
    expect(got.box).toMatchObject({ dev_tx: true, pub, last_counter: 2, live_kb: 3, tx_build: 1 });
    expect(got.commands.map((c: any) => [c.counter, c.code, c.sent, c.tec, c.rec, c.flags])).toEqual([[2, 9, 1, 120, 3, 4], [1, 0, 0, 0, 0, 0]]);
    expect(got.commands[1]).toMatchObject({ kind: 2, preset: 2, note: "unlock" });
    expect(got.commands[1].delivered_at).toBeGreaterThan(0);
    // a counter the board has used is stale
    expect((await post("/queue", { uid: UID, blob: build({ kind: 2, preset: 1, counter: 2 }) })).status).toBe(409);

    // cancelled before delivery: never sent
    const c3 = build({ kind: 2, preset: 1, counter: 3 });
    const q3 = await post("/queue", { uid: UID, blob: c3 });
    expect((await post("/cancel", { uid: UID, id: q3.body.id })).status).toBe(200);
    expect((await post("/cancel", { uid: UID, id: q3.body.id })).status).toBe(404);
    expect((await checkin({ txb: 1, tx: { last: 2, lkb: 3, res: [] } })).tx.cmds).toEqual([]);
    expect((await info()).commands[0]).toMatchObject({ counter: 3, code: 255 });

    // unmarked: the box gets nothing any more and the session ends
    await post("/session", { uid: UID, seconds: 600 });
    expect((await post("/box", { uid: UID, dev_tx: false })).status).toBe(200);
    expect((await checkin({ txb: 1, tx: { last: 2 } })).tx).toBeUndefined();
    expect((await post("/session", { uid: UID, seconds: 60 })).status).toBe(404);
    expect((await info()).box).toMatchObject({ dev_tx: false, live_until: 0, pub });
  });

  it("starts and stops a live session", async () => {
    await post("/box", { uid: UID, dev_tx: true, pub: VEC_PUB });
    expect((await post("/session", { uid: UID, seconds: 3601 })).status).toBe(400);
    expect((await post("/session", { uid: UID, seconds: -1 })).status).toBe(400);
    expect((await post("/session", { uid: UID, seconds: 1800 })).status).toBe(200);
    const live = (await checkin()).tx.live;
    expect(live).toBeGreaterThan(1790);
    expect(live).toBeLessThanOrEqual(1800);
    expect((await post("/session", { uid: UID, seconds: 0 })).status).toBe(200);
    expect((await checkin()).tx.live).toBe(0);
    expect((await post("/session", { uid: OTHER, seconds: 60 })).status).toBe(404);
  });

  it("offers the dev release channel to dev TX boxes only, and never through /api/updates", async () => {
    const add = (version: number, channel: string) =>
      env.DB.prepare(`INSERT INTO releases (target, version, label, channel, r2_key, size, sha256, notes, created_at, retired)
        VALUES ('nrf-light', ?1, 'x', ?2, 'k', 180000, 's', '', 0, 0)`).bind(version, channel).run();
    await add(0x00020000, "stable");
    await add(0x00030000, "beta");
    await add(0x00090000, "dev");
    expect((await checkin()).update.v).toBe(0x00020000);
    expect((await checkin({}, OTHER)).update.v).toBe(0x00020000);
    await post("/box", { uid: UID, dev_tx: true, pub: VEC_PUB });
    expect((await checkin()).update.v).toBe(0x00090000);
    expect((await checkin({ fw: 0x00090000 })).update).toBeUndefined(); // not the public build either
    expect((await checkin({}, OTHER)).update.v).toBe(0x00020000);
    for (const ch of ["stable", "beta", "dev"]) {
      const u = ((await (await call(`/api/updates?target=nrf-light&have=0&channel=${ch}`)).json()) as any).update;
      expect(u.version).toBe(ch === "beta" ? 0x00030000 : 0x00020000);
    }
    // uploads: the dev channel is only for Light builds
    const up = await call("/api/admin/releases?target=app&version=5&channel=dev", { method: "POST", cookie, body: Uint8Array.from([0x50, 0x4b, 3, 4]) });
    expect(up.status).toBe(400);
    const reg = await call("/api/admin/releases/register", { method: "POST", cookie, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "coastplay-box", url: "https://example.org/a.apk", size: 10, sha256: "a".repeat(64), version: 3, channel: "dev" }) });
    expect(reg.status).toBe(400);
  });
});
