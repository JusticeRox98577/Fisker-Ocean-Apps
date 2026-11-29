import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env, MailService } from "../src/env";
import worker from "../src/index";

const ORIGIN = "https://hardware.oceanlive.org";
const UID = "0102030405060708090a0b0c";
const OTHER = "ffeeddccbbaa998877665544";
let sent: { text: string }[] = [];
const mail: MailService = { send: async (n) => { sent.push(n); return { ok: true }; } };
const testEnv = (): Env => ({ ...env, MAIL: mail });

async function call(path: string, init: RequestInit & { cookie?: string; origin?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("Cookie", init.cookie);
  if (init.method === "POST") headers.set("Origin", init.origin ?? ORIGIN);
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
const admin = (path: string, body?: unknown) => call(`/api/admin/research${path}`, body === undefined ? { cookie }
  : { method: "POST", cookie, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const listed = async () => ((await (await admin("")).json()) as any).boxes as any[];

/** A check-in as the Light sends it; returns the answer's text and JSON. */
async function checkin(uid = UID, kind = "light") {
  const res = await call("/api/box/checkin", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ uid, kind, fw: 0x00010000, v12: 13600, ignition: 1, state: 2 }) });
  const text = await res.text();
  return { text, body: JSON.parse(text) };
}

/** A research upload as research.c post() sends it: octet-stream, everything else in the query. */
const post = (kind: string, capture: number, seq: number, body?: Uint8Array | string, uid = UID) =>
  call(`/api/box/research?uid=${uid}&kind=${kind}&capture=${capture}&seq=${seq}`, {
    method: "POST", body: body === undefined ? undefined : body, headers: { "Content-Type": "application/octet-stream", "User-Agent": "OLD/1.0.0" } });

/** An ID map block as lr_stats() writes it, with n IDs. */
function stats(n: number, fill = 0): Uint8Array {
  const b = new Uint8Array(48 + 36 * n).fill(fill);
  const dv = new DataView(b.buffer);
  b.set(new TextEncoder().encode("NLR1"));
  dv.setUint32(4, n, true);
  return b;
}

/** A log sector as the log flash holds it: "OLG1", its sequence number, the number inverted, then records. */
function sector(seq: number, fill = seq & 255): Uint8Array {
  const b = new Uint8Array(4096).fill(fill);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, 0x31474c4f, true); dv.setUint32(4, seq, true); dv.setUint32(8, ~seq >>> 0, true); dv.setUint32(12, 0, true);
  return b;
}

const meta = (capture: number, seq: number, sectors: number) =>
  `{"capture":${capture},"unix":1795000000,"up":412,"seq":${seq},"sectors":${sectors},"rates":[0,2,0,5],"fixed":[0,0,0,1],"fw":"1.0.0"}`;

beforeEach(async () => {
  await env.DB.batch(["boxes", "box_telemetry", "counters", "research_boxes", "research_captures", "research_sectors", "sessions", "login_links"]
    .map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  cookie = await signIn();
});

describe("The Light research build", () => {
  it("is off for every box until the admin marks it, and off again when unmarked", async () => {
    expect((await checkin()).body.research).toBeUndefined();
    expect((await post("stats", 0, 0, stats(2))).status).toBe(403);
    expect((await post("stats", 0, 0, stats(2), OTHER)).status).toBe(403); // a box that never checked in
    expect(await listed()).toEqual([]);

    expect((await admin("/box", { uid: UID, research: true })).status).toBe(200);
    // exactly the keys fw/lib/lightci parses: capture (a number), rates (four numbers, -1 = detect)
    const on = await checkin();
    expect(on.body.research).toEqual({ capture: 0, rates: [-1, -1, -1, -1] });
    expect(on.text).toContain('"research":{"capture":0,"rates":[-1,-1,-1,-1]}');
    expect(on.body).toMatchObject({ commands: [] });
    expect(on.body.t).toBeGreaterThan(1_700_000_000);
    // another Light, and this box checking in as a SuperNova, get nothing
    expect((await checkin(OTHER)).body.research).toBeUndefined();
    expect((await checkin(UID, "supernova")).body.research).toBeUndefined();
    expect((await post("stats", 0, 0, stats(2))).status).toBe(200);
    expect((await post("stats", 0, 0, stats(2), OTHER)).status).toBe(403);

    expect((await admin("/box", { uid: UID, research: false })).status).toBe(200);
    expect((await checkin()).body.research).toBeUndefined();
    expect((await post("stats", 0, 0, stats(2))).status).toBe(403);
    expect((await admin("/capture", { uid: UID })).status).toBe(404);
    expect((await listed())[0]).toMatchObject({ uid: UID, research: false });
    expect((await admin("/box", { uid: "nope", research: true })).status).toBe(400);
    expect((await admin("/box", { uid: UID, research: "yes" })).status).toBe(400);
  });

  it("sends the bit rates the admin fixed and the capture number", async () => {
    await admin("/box", { uid: UID, research: true });
    expect((await admin("/rates", { uid: UID, rates: [0, -1, 3, 5] })).status).toBe(200);
    expect((await checkin()).text).toContain('"research":{"capture":0,"rates":[0,-1,3,5]}');
    for (const bad of [[0, 0, 0], [0, 0, 0, 6], [0, 0, 0, -2], [0, 0, 0, 1.5], "0,0,0,0"]) {
      expect((await admin("/rates", { uid: UID, rates: bad })).status).toBe(400);
    }
    expect((await admin("/rates", { uid: OTHER, rates: [0, 0, 0, 0] })).status).toBe(404);
    expect(((await (await admin("/capture", { uid: UID })).json()) as any).capture).toBe(1);
    await post("meta", 1, 0, meta(1, 900, 2));
    await post("end", 1, 0);
    expect(((await (await admin("/capture", { uid: UID })).json()) as any).capture).toBe(2);
    expect((await checkin()).body.research).toEqual({ capture: 2, rates: [0, -1, 3, 5] });
    const out = (await (await admin("")).json()) as any;
    expect(out.rates[0]).toEqual([500000, 2000000]);
    expect(out.rates).toHaveLength(6);
    expect(out.boxes[0]).toMatchObject({ uid: UID, research: true, rates: [0, -1, 3, 5], capture: 2, kind: "light" });
    expect(out.boxes[0].captures.map((c: any) => c.capture)).toEqual([2, 1]);
  });

  it("keeps only the latest ID map, and only one that has the right shape", async () => {
    await admin("/box", { uid: UID, research: true });
    expect((await admin(`/stats?uid=${UID}`)).status).toBe(404);
    const wrongMagic = stats(1); wrongMagic[0] = 0x58;
    const wrongCount = stats(3); new DataView(wrongCount.buffer).setUint32(4, 2, true);
    for (const bad of [new Uint8Array(0), stats(1).subarray(0, 47), stats(1).subarray(0, 83), wrongMagic, wrongCount]) {
      expect((await post("stats", 0, 0, bad)).status).toBe(400);
    }
    expect((await post("stats", 0, 0, new Uint8Array(48 + 640 * 36 + 1))).status).toBe(413);
    expect((await post("bogus", 0, 0, stats(1))).status).toBe(400);
    expect((await call(`/api/box/research?uid=${UID}&kind=stats`, { method: "POST", body: stats(1) })).status).toBe(400);
    expect((await call(`/api/box/research?uid=${UID}&kind=stats&capture=0&seq=0`)).status).toBe(405);

    expect((await post("stats", 0, 0, stats(640, 7))).status).toBe(200); // the biggest there is
    expect((await post("stats", 0, 0, stats(0))).status).toBe(200);      // nothing seen yet
    expect((await post("stats", 0, 0, stats(3, 9))).status).toBe(200);
    const res = await admin(`/stats?uid=${UID}`);
    expect(res.headers.get("Content-Disposition")).toContain(`nova-idmap-${UID}.nlr`);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(stats(3, 9));
    expect((await listed())[0]).toMatchObject({ stats_bytes: 48 + 3 * 36 });
  });

  it("takes a capture from Capture now to end, and hands it back as one file", async () => {
    await admin("/box", { uid: UID, research: true });
    // nothing was asked for yet
    expect((await post("meta", 1, 0, meta(1, 900, 3))).status).toBe(409);
    expect((await post("log", 1, 900, sector(900))).status).toBe(409);
    expect((await post("end", 1, 0)).status).toBe(409);
    expect((await post("meta", 0, 0, meta(0, 900, 3))).status).toBe(409);

    expect(((await (await admin("/capture", { uid: UID })).json()) as any).capture).toBe(1);
    expect((await checkin()).body.research.capture).toBe(1);
    expect((await listed())[0].captures[0]).toMatchObject({ capture: 1, started_at: null, finished_at: null, received: 0, meta: null });
    expect((await admin(`/download?uid=${UID}&capture=1`)).status).toBe(404); // nothing to download yet
    // the meta comes first
    expect((await post("log", 1, 900, sector(900))).status).toBe(409);
    expect((await post("end", 1, 0)).status).toBe(409);
    for (const bad of ["x", "[1]", meta(2, 900, 3), meta(1, 900, 513), meta(1, 2, 3), `{"capture":1,"seq":"900","sectors":3}`, "x".repeat(513)]) {
      expect((await post("meta", 1, 0, bad)).status).toBeGreaterThanOrEqual(400);
    }
    expect((await post("meta", 1, 0, meta(1, 900, 3))).status).toBe(200);
    expect((await post("meta", 2, 0, meta(2, 900, 3))).status).toBe(409); // a capture nobody asked for

    // sectors: exactly 4096 bytes, their own header, inside the capture (898, 899, 900)
    expect((await post("log", 1, 898, sector(898).subarray(0, 4095))).status).toBe(400);
    expect((await post("log", 1, 898, new Uint8Array(4097))).status).toBe(413);
    expect((await post("log", 1, 898, new Uint8Array(4096))).status).toBe(400); // erased flash: no header
    expect((await post("log", 1, 898, sector(899))).status).toBe(400);          // another sector's bytes
    expect((await post("log", 1, 897, sector(897))).status).toBe(400);
    expect((await post("log", 1, 901, sector(901))).status).toBe(400);
    expect((await post("log", 1, 898, sector(898))).status).toBe(200);
    expect((await post("log", 1, 900, sector(900))).status).toBe(200);
    expect((await post("log", 1, 899, sector(899, 1))).status).toBe(200);
    expect((await listed())[0].captures[0]).toMatchObject({ received: 3, sectors: 3, finished_at: null });
    // sent again because its answer was lost: kept once, the later copy wins
    expect((await post("log", 1, 899, sector(899, 2))).status).toBe(200);
    expect((await listed())[0].captures[0].received).toBe(3);

    expect(await (await post("end", 1, 0)).json()).toEqual({ ok: true });
    const done = (await listed())[0].captures[0];
    expect(done.finished_at).toBeGreaterThan(0);
    expect(done.meta).toMatchObject({ capture: 1, seq: 900, sectors: 3, rates: [0, 2, 0, 5], fixed: [0, 0, 0, 1], fw: "1.0.0" });
    // after the end nothing changes, and the board is told all is well so it stops
    expect(await (await post("end", 1, 0)).json()).toEqual({ ok: true, kept: false });
    expect(await (await post("log", 1, 899, sector(899, 3))).json()).toEqual({ ok: true, kept: false });
    expect(await (await post("meta", 1, 0, meta(1, 5000, 3))).json()).toEqual({ ok: true, kept: false });

    // the file: "NLC1\n", one line of JSON, then seq (4 bytes, little-endian) + 4096 bytes per sector, ascending
    const res = await admin(`/download?uid=${UID}&capture=1`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toContain(`nova-capture-${UID}-1.nlc`);
    const file = new Uint8Array(await res.arrayBuffer());
    expect(new TextDecoder().decode(file.subarray(0, 5))).toBe("NLC1\n");
    const nl = file.indexOf(10, 5);
    const line = JSON.parse(new TextDecoder().decode(file.subarray(5, nl)));
    expect(line).toMatchObject({ capture: 1, unix: 1795000000, up: 412, seq: 900, sectors: 3, rates: [0, 2, 0, 5], fixed: [0, 0, 0, 1],
      fw: "1.0.0", uid: UID, received: 3 });
    expect(line.finished).toBeGreaterThanOrEqual(line.started);
    expect(file.length).toBe(nl + 1 + 3 * 4100);
    const want = [sector(898), sector(899, 2), sector(900)];
    [898, 899, 900].forEach((seq, i) => {
      const o = nl + 1 + i * 4100;
      expect(new DataView(file.buffer).getUint32(o, true)).toBe(seq);
      expect(file.subarray(o + 4, o + 4100)).toEqual(want[i]);
    });
  });

  it("drops the first try's sectors when the board restarts a capture", async () => {
    await admin("/box", { uid: UID, research: true });
    await admin("/capture", { uid: UID });
    await post("meta", 1, 0, meta(1, 900, 3));
    await post("log", 1, 898, sector(898));
    await post("log", 1, 900, sector(900));
    // restarted: the log moved on by two sectors, so 898 isn't part of the capture any more
    expect((await post("meta", 1, 0, meta(1, 902, 3))).status).toBe(200);
    const { results } = await env.DB.prepare("SELECT seq FROM research_sectors WHERE uid = ?1 AND capture = 1").bind(UID).all();
    expect(results).toEqual([{ seq: 900 }]);
  });

  it("takes one capture at a time: Capture now is refused while one is waiting or being sent", async () => {
    await admin("/box", { uid: UID, research: true });
    expect(((await (await admin("/capture", { uid: UID })).json()) as any).capture).toBe(1);
    // waiting for the board: the board would start only the newer one, and this one would wait for ever
    const waiting = await admin("/capture", { uid: UID });
    expect(waiting.status).toBe(409);
    expect(await waiting.json()).toMatchObject({ capture: 1, error: expect.stringContaining("Capture 1 is still waiting or being sent") });
    await post("meta", 1, 0, meta(1, 900, 2));
    await post("log", 1, 900, sector(900));
    expect((await admin("/capture", { uid: UID })).status).toBe(409); // being sent
    // nothing changed: same number in the check-in, one capture listed
    expect((await checkin()).body.research.capture).toBe(1);
    expect((await listed())[0]).toMatchObject({ capture: 1 });
    expect((await listed())[0].captures.map((c: any) => c.capture)).toEqual([1]);
    await post("end", 1, 0);
    expect(((await (await admin("/capture", { uid: UID })).json()) as any).capture).toBe(2);
    // a discarded capture doesn't block the next one either, and its number isn't used again
    expect((await admin("/delete", { uid: UID, capture: 2 })).status).toBe(200);
    expect(((await (await admin("/capture", { uid: UID })).json()) as any).capture).toBe(3);
    expect((await listed())[0].captures.map((c: any) => c.capture)).toEqual([3, 1]);
    // another board's open capture is its own business
    await admin("/box", { uid: OTHER, research: true });
    expect(((await (await admin("/capture", { uid: OTHER })).json()) as any).capture).toBe(1);
    // a board that is no longer research: 404, not 409
    await admin("/box", { uid: UID, research: false });
    expect((await admin("/capture", { uid: UID })).status).toBe(404);
  });

  it("lets the admin delete a capture; the board's later parts are answered and dropped", async () => {
    await admin("/box", { uid: UID, research: true });
    await admin("/capture", { uid: UID });
    await post("meta", 1, 0, meta(1, 900, 2));
    await post("log", 1, 899, sector(899));
    expect((await admin("/delete", { uid: UID, capture: 1 })).status).toBe(200);
    expect((await admin("/delete", { uid: UID, capture: 1 })).status).toBe(404);
    expect((await admin("/delete", { uid: UID })).status).toBe(400);
    expect((await admin(`/download?uid=${UID}&capture=1`)).status).toBe(404);
    await admin("/capture", { uid: UID });
    await post("meta", 2, 0, meta(2, 950, 2));
    await post("log", 2, 950, sector(950));
    // the board wasn't told: it sends the deleted capture to its end, and each part is answered 200 and dropped
    expect(await (await post("log", 1, 900, sector(900))).json()).toEqual({ ok: true, kept: false });
    expect(await (await post("end", 1, 0)).json()).toEqual({ ok: true, kept: false });
    const { results } = await env.DB.prepare("SELECT capture, seq FROM research_sectors WHERE uid = ?1").bind(UID).all();
    expect(results).toEqual([{ capture: 2, seq: 950 }]); // the other capture is untouched
    expect((await listed())[0].captures.map((c: any) => c.capture)).toEqual([2]);
    // an unfinished capture can be downloaded as far as it got
    const part = new Uint8Array(await (await admin(`/download?uid=${UID}&capture=2`)).arrayBuffer());
    const nl = part.indexOf(10, 5);
    expect(JSON.parse(new TextDecoder().decode(part.subarray(5, nl)))).toMatchObject({ capture: 2, received: 1, finished: null });
    expect(part.length).toBe(nl + 1 + 4100);
  });

  it("limits how much one board can send in an hour", async () => {
    await admin("/box", { uid: UID, research: true });
    expect((await post("stats", 0, 0, stats(1))).status).toBe(200);
    await env.DB.prepare("UPDATE counters SET count = 2400 WHERE key = ?1").bind(`research:${UID}`).run();
    expect((await post("stats", 0, 0, stats(1))).status).toBe(429);
  });

  it("keeps the admin routes for the signed-in admin, from this site", async () => {
    await admin("/box", { uid: UID, research: true });
    const json = { "Content-Type": "application/json" };
    for (const path of ["", `/stats?uid=${UID}`, `/download?uid=${UID}&capture=1`]) {
      expect((await call(`/api/admin/research${path}`)).status).toBe(401);
    }
    for (const path of ["/box", "/rates", "/capture", "/delete"]) {
      const body = JSON.stringify({ uid: UID, research: false, rates: [0, 0, 0, 0], capture: 1 });
      expect((await call(`/api/admin/research${path}`, { method: "POST", body, headers: json })).status).toBe(401);
      expect((await call(`/api/admin/research${path}`, { method: "POST", body, headers: json, cookie, origin: "https://evil.example" })).status).toBe(403);
      expect((await call(`/api/admin/research${path}`, { cookie })).status).toBe(405);
    }
    // nothing changed
    expect((await listed())[0]).toMatchObject({ research: true, rates: [-1, -1, -1, -1], capture: 0 });
    // the boxes list says which box is a research board
    const boxes = ((await (await call("/api/admin/boxes", { cookie })).json()) as any).boxes;
    expect(boxes).toEqual([]);
    await checkin();
    await checkin(OTHER);
    const after = ((await (await call("/api/admin/boxes", { cookie })).json()) as any).boxes;
    expect(after.find((b: any) => b.uid === UID).research).toBe(1);
    expect(after.find((b: any) => b.uid === OTHER).research).toBe(0);
  });
});
