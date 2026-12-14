import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { twistedEdwards } from "@noble/curves/abstract/edwards";
import { ed25519 } from "@noble/curves/ed25519";
import { blake2b } from "@noble/hashes/blake2b";
import { beforeEach, describe, expect, it } from "vitest";
import { hex } from "../src/dev";
import type { Env, MailService } from "../src/env";
import worker from "../src/index";
import { DEVICE_NEW_PER_NETWORK_DAY, DEVICE_ROWS, cleanup as releasesCleanup, hashList, iccAccess, novaManifest, readOtaZip } from "../src/releases";

const ORIGIN = "https://hardware.oceanlive.org";
const eddsa = twistedEdwards({ ...ed25519.CURVE, hash: (m: Uint8Array | string) => blake2b(m, { dkLen: 64 }) });
const owner = new Uint8Array(32).fill(1);
let sent: { text: string }[] = [];
const mail: MailService = { send: async (n) => { sent.push(n); return { ok: true }; } };
const testEnv = (): Env => ({ ...env, MAIL: mail, OWNER_PUB: hex(eddsa.getPublicKey(owner)) });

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

/** A .nova image as novaboot.py sign makes it. */
function nova(target: number, version: number, signer = 0, key = owner, codeLen = 1000, name = ""): Uint8Array {
  const code = Uint8Array.from({ length: codeLen }, (_, i) => (i * 7) & 255);
  const h = new Uint8Array(64);
  const dv = new DataView(h.buffer);
  dv.setUint32(0, 0x4d49564e, true); h[4] = 1; h[5] = target; h[6] = signer;
  dv.setUint32(8, version, true); dv.setUint32(12, code.length, true);
  h.set(new TextEncoder().encode(name).slice(0, 23), 24);
  const sig = eddsa.sign(blake2b(new Uint8Array([...h, ...code]), { dkLen: 64 }), key);
  const area = target === 3 ? 0x200 : 0x100;
  const out = new Uint8Array(area + code.length);
  out.set(h); out.set(sig, 64); out.set(code, area);
  return out;
}

/** A minimal zip with stored entries, like an A/B OTA. */
function zip(files: Record<string, Uint8Array>): Uint8Array {
  const parts: number[] = [];
  const central: number[] = [];
  const le = (n: number, b: number) => Array.from({ length: b }, (_, i) => (n >>> (8 * i)) & 255);
  for (const [name, data] of Object.entries(files)) {
    const nm = [...new TextEncoder().encode(name)];
    const off = parts.length;
    parts.push(...le(0x04034b50, 4), ...le(20, 2), 0, 0, 0, 0, 0, 0, 0, 0, ...le(0, 4), ...le(data.length, 4), ...le(data.length, 4),
      ...le(nm.length, 2), ...le(0, 2), ...nm, ...data);
    central.push(...le(0x02014b50, 4), ...le(20, 2), ...le(20, 2), 0, 0, 0, 0, 0, 0, 0, 0, ...le(0, 4), ...le(data.length, 4),
      ...le(data.length, 4), ...le(nm.length, 2), 0, 0, 0, 0, 0, 0, 0, 0, ...le(0, 4), ...le(off, 4), ...nm);
  }
  const cdOff = parts.length;
  return Uint8Array.from([...parts, ...central, ...le(0x06054b50, 4), 0, 0, 0, 0, ...le(Object.keys(files).length, 2),
    ...le(Object.keys(files).length, 2), ...le(central.length, 4), ...le(cdOff, 4), 0, 0]);
}

beforeEach(async () => {
  await env.DB.batch(["releases", "counters", "sessions", "login_links", "icc_devices"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
});

describe("releases", () => {
  it("takes owner-signed images only, and offers the newest", async () => {
    const cookie = await signIn();
    const up = (img: Uint8Array, q: string) => call(`/api/admin/releases?${q}`, { method: "POST", body: img, cookie });
    expect((await up(nova(1, 0x00020000, 1), "target=supervisor")).status).toBe(400); // developer-signed
    expect((await up(nova(1, 0x00020000, 0, new Uint8Array(32).fill(9)), "target=supervisor")).status).toBe(400); // other key
    expect((await up(nova(2, 0x00020000), "target=supervisor")).status).toBe(400); // card image
    const bad = nova(1, 0x00020000); bad[0x180] ^= 1;
    expect((await up(bad, "target=supervisor")).status).toBe(400); // tampered
    expect((await up(nova(1, 0x00020000), "target=supervisor")).status).toBe(200);
    expect((await up(nova(1, 0x00030001), "target=supervisor&channel=beta")).status).toBe(200);

    let r = (await (await call("/api/updates?target=supervisor&have=65536")).json()) as any;
    expect(r.update).toMatchObject({ version: 0x00020000, label: "0.2.0", size: 1256 });
    r = (await (await call("/api/updates?target=supervisor&have=65536&channel=beta")).json()) as any;
    expect(r.update.label).toBe("0.3.1");
    r = (await (await call("/api/updates?target=supervisor&have=131072")).json()) as any;
    expect(r.update).toBeNull();

    const f = await call(`/api/updates/file/${(await (await call("/api/updates?target=supervisor&have=0")).json() as any).update.id}`);
    expect(new Uint8Array(await f.arrayBuffer())).toEqual(nova(1, 0x00020000));
  });

  it("keeps the two nRF9151 firmware lines apart", async () => {
    const cookie = await signIn();
    const up = (img: Uint8Array, t: string) => call(`/api/admin/releases?target=${t}`, { method: "POST", body: img, cookie });
    expect((await up(nova(1, 0x00010000), "nrf-light")).status).toBe(400); // a supervisor image
    // both lines are chip 3: the signed header's name says which build it is
    expect((await up(nova(3, 0x00050000, 0, owner, 1000, "supernova 0.5.0"), "nrf-light")).status).toBe(400);
    expect((await up(nova(3, 0x00050000, 0, owner, 1000, "light 0.5.0"), "nrf-nova")).status).toBe(400);
    expect((await up(nova(3, 0x00050000, 0, owner, 1000, "nrf 0.5.0"), "nrf-light")).status).toBe(400); // no line named
    expect((await up(nova(3, 0x00040002, 0, owner, 1000, "light 0.4.2"), "nrf-light")).status).toBe(200);
    expect((await up(nova(3, 0x00010000, 0, owner, 1000, "supernova 0.1.0"), "nrf-nova")).status).toBe(200);
    const light = ((await (await call("/api/updates?target=nrf-light&have=0")).json()) as any).update;
    const fresh = ((await (await call("/api/updates?target=nrf-nova&have=0")).json()) as any).update;
    expect([light.label, fresh.label]).toEqual(["0.4.2", "0.1.0"]);
  });

  it("serves ranges, and retires", async () => {
    const cookie = await signIn();
    const apk = Uint8Array.from({ length: 5000 }, (_, i) => (i === 0 ? 0x50 : i === 1 ? 0x4b : i & 255));
    const res = await call("/api/admin/releases?target=app&version=7&label=0.1.1", { method: "POST", body: apk, cookie });
    const id = ((await res.json()) as any).id;
    const part = await call(`/api/updates/file/${id}`, { headers: { Range: "bytes=100-199" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("Content-Range")).toBe("bytes 100-199/5000");
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(apk.slice(100, 200));
    expect((await call("/api/admin/releases/retire", { method: "POST", body: JSON.stringify({ id }), cookie, headers: { "Content-Type": "application/json" } })).status).toBe(200);
    expect(((await (await call("/api/updates?target=app&have=1")).json()) as any).update).toBeNull();
  });

  it("keeps the ICC build of the Nova app apart from the SuperNova one", async () => {
    const cookie = await signIn();
    const apk = Uint8Array.from({ length: 3000 }, (_, i) => (i === 0 ? 0x50 : i === 1 ? 0x4b : i & 255));
    expect((await call("/api/admin/releases?target=app-icc&version=12&label=0.1.0-icc", { method: "POST", body: apk, cookie })).status).toBe(200);
    const icc = ((await (await call("/api/updates?target=app-icc&have=1")).json()) as any).update;
    expect([icc.target, icc.version]).toEqual(["app-icc", 12]);
    expect(((await (await call("/api/updates?target=app-icc&have=12")).json()) as any).update).toBeNull();
    // the manifest phone apps poll to carry Nova updates to cars without internet
    const man = (await (await call("/api/updates/manifest?target=app-icc&channel=stable")).json()) as any;
    expect([man.package, man.target, man.channel, man.versionCode, man.minSdk]).toEqual(["org.oceanlive.nova", "app-icc", "stable", 12, 26]);
    expect(man.url).toMatch(/^https:\/\/hardware\.oceanlive\.org\/api\/updates\/file\/\d+$/);
    expect(man.signer).toMatch(/^bdbb0240/);
    expect((await call("/api/updates/manifest?target=coastplay-icc")).status).toBe(400);
    expect((await call("/api/admin/releases?target=app-icc&version=13", { method: "POST", body: new Uint8Array([1, 2, 3]), cookie })).status).toBe(400);
  });

  it("offers CoastPlay uploads and external links apart from Nova", async () => {
    const cookie = await signIn();
    const apk = new Uint8Array([0x50, 0x4b, 3, 4, 9, 9]);
    expect((await call("/api/admin/releases?target=coastplay-icc&version=40", { method: "POST", body: apk, cookie })).status).toBe(200);
    const up = ((await (await call("/api/updates?target=coastplay-icc&have=0")).json()) as any).update;
    expect([up.target, up.version, up.url]).toEqual(["coastplay-icc", 40, `/api/updates/file/${up.id}`]);
    expect(((await (await call("/api/updates?target=app-icc&have=0")).json()) as any).update).toBeNull();
    const reg = (b: Record<string, unknown>) => call("/api/admin/releases/register", { method: "POST", cookie,
      body: JSON.stringify(b), headers: { "Content-Type": "application/json" } });
    const ok = { target: "coastplay-icc", url: "https://example.org/coastplay-41.apk", size: 1234, sha256: "ab".repeat(32), version: 41 };
    expect((await reg({ ...ok, url: "http://example.org/x.apk" })).status).toBe(400);
    expect((await reg({ ...ok, sha256: "" })).status).toBe(400);
    expect((await reg({ ...ok, size: 0 })).status).toBe(400);
    expect((await reg(ok)).status).toBe(200);
    const ext = ((await (await call("/api/updates?target=coastplay-icc&have=40")).json()) as any).update;
    expect([ext.version, ext.url, ext.size, ext.sha256]).toEqual([41, ok.url, 1234, ok.sha256]);
    const file = await call(`/api/updates/file/${ext.id}`, { redirect: "manual" });
    expect([file.status, file.headers.get("Location")]).toEqual([302, ok.url]);
    expect(((await (await call("/api/updates?target=coastplay-box&have=0")).json()) as any).update).toBeNull();
  });

  it("follows a maintainer's link with a pinned signing certificate", async () => {
    const cookie = await signIn();
    const reg = (b: Record<string, unknown>) => call("/api/admin/releases/register", { method: "POST", cookie,
      body: JSON.stringify(b), headers: { "Content-Type": "application/json" } });
    const signer = "50ecacecef050e26cc036e31086bca5e9180c5495a2a95c803dc68b8ca6159c7";
    expect((await reg({ target: "coastplay-box", follow: true, url: "https://example.org/CoastPlay.apk", signer: "no" })).status).toBe(400);
    expect((await reg({ target: "coastplay-box", follow: true, url: "https://example.org/old.apk", signer })).status).toBe(200);
    expect((await reg({ target: "coastplay-box", follow: true, url: "https://example.org/CoastPlay.apk", signer: signer.toUpperCase() })).status).toBe(200);
    const u = ((await (await call("/api/updates?target=coastplay-box&have=999999999")).json()) as any).update;
    expect([u.follow, u.url, u.signer, u.version]).toEqual([true, "https://example.org/CoastPlay.apk", signer, 0]);
  });

  it("takes app-icc uploads with the release key, and nothing else", async () => {
    const key = "k".repeat(40);
    const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const withKey = (target: string, k = key) => { const ctx = createExecutionContext();
      return worker.fetch(new Request(`${ORIGIN}/api/admin/releases?target=${target}&version=21&label=t&channel=beta`,
        { method: "POST", body: Uint8Array.from([0x50, 0x4b, 3, 4]), headers: { Authorization: `Bearer ${k}` } }), { ...testEnv(), RELEASE_KEY_SHA256: sha }, ctx); };
    expect((await withKey("app-icc")).status).toBe(200);
    expect((await withKey("app")).status).toBe(403);
    expect((await withKey("app-icc", "x".repeat(40))).status).toBe(401);
  });

  describe("the private app-icc target (OWNER_CHANNEL_KEY_SHA256)", () => {
    const ownerKey = "owner-key-" + "a1B2_c3D4-".repeat(4);
    const hashOf = async (k: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(k)))]
      .map((b) => b.toString(16).padStart(2, "0")).join("");
    const apk = Uint8Array.from({ length: 4000 }, (_, i) => (i === 0 ? 0x50 : i === 1 ? 0x4b : (i * 3) & 255));
    /** A request with or without the lock and the key. */
    async function get(path: string, lock: string | undefined, key?: string, extra: Record<string, string> = {}) {
      const headers: Record<string, string> = { ...extra };
      if (key !== undefined) headers["X-Nova-Owner-Key"] = key;
      const ctx = createExecutionContext();
      const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers }), { ...testEnv(), OWNER_CHANNEL_KEY_SHA256: lock }, ctx);
      await waitOnExecutionContext(ctx);
      return res;
    }
    async function publish() {
      const cookie = await signIn();
      const up = (q: string) => call(`/api/admin/releases?${q}`, { method: "POST", body: apk, cookie });
      const own = ((await (await up("target=app-icc&version=101029&label=0.1.1 (build 29) t")).json()) as any).id as number;
      const pub = ((await (await up("target=app-icc-public&version=10000036&label=1.0.0 (build 36) t")).json()) as any).id as number;
      return { own, pub };
    }

    it("changes nothing while the secret is unset", async () => {
      const { own } = await publish();
      for (const lock of [undefined, "", "  "]) {
        const c = await get("/api/updates?target=app-icc&have=0", lock);
        expect(((await c.json()) as any).update.id).toBe(own);
        expect(c.headers.get("Cache-Control")).toBe("public, max-age=300");
        const m = await get("/api/updates/manifest?target=app-icc", lock);
        expect([m.status, m.headers.get("Cache-Control")]).toEqual([200, "public, max-age=300"]);
        const f = await get(`/api/updates/file/${own}`, lock);
        expect([f.status, f.headers.get("Cache-Control")]).toEqual([200, "public, max-age=31536000, immutable"]);
        expect(new Uint8Array(await f.arrayBuffer())).toEqual(apk);
      }
    });

    it("hides app-icc from callers without the right key", async () => {
      const { own } = await publish();
      const lock = await hashOf(ownerKey);
      for (const key of [undefined, "", "short", ownerKey + "x", "z".repeat(ownerKey.length), ownerKey.toUpperCase()]) {
        const c = await get("/api/updates?target=app-icc&have=0", lock, key);
        expect(c.status).toBe(200);
        expect(((await c.json()) as any).update).toBeNull();
        expect(c.headers.get("Cache-Control")).toBe("private, no-store");
        expect(c.headers.get("Vary")).toBe("X-Nova-Owner-Key, X-Nova-Device");
        const m = await get("/api/updates/manifest?target=app-icc&channel=beta", lock, key);
        expect([m.status, ((await m.json()) as any).error, m.headers.get("Cache-Control")]).toEqual([404, "No release yet.", "private, no-store"]);
        // a locked app-icc file answers exactly like an id that doesn't exist, headers included
        const missing = await get(`/api/updates/file/${own + 1000}`, lock, key);
        const f = await get(`/api/updates/file/${own}`, lock, key);
        expect([f.status, ((await f.json()) as any).error, f.headers.get("Cache-Control")]).toEqual([404, "Not found.", "no-store"]);
        expect([...f.headers]).toEqual([...missing.headers]);
        expect(await missing.text()).toBe(JSON.stringify({ error: "Not found." }));
        const part = await get(`/api/updates/file/${own}`, lock, key, { Range: "bytes=0-99" });
        expect([part.status, part.headers.get("Cache-Control"), part.headers.get("Vary")]).toEqual([404, "no-store", null]);
      }
    });

    it("takes several hashes, so the key can be changed with an overlap", async () => {
      const { own } = await publish();
      const next = "next-key-" + "Z9y8_x7W6-".repeat(4);
      const lock = `${await hashOf(ownerKey)}, ${await hashOf(next)}`;
      for (const key of [ownerKey, next]) {
        const c = await get("/api/updates?target=app-icc&have=0", lock, key);
        expect(((await c.json()) as any).update.id).toBe(own);
        expect((await get(`/api/updates/file/${own}`, lock, key)).status).toBe(200);
      }
      expect(((await (await get("/api/updates?target=app-icc&have=0", lock, "other-".repeat(8))).json()) as any).update).toBeNull();
      // a malformed entry is ignored, the good one still opens it
      const c = await get("/api/updates?target=app-icc&have=0", `junk,${await hashOf(next)}`, next);
      expect(((await c.json()) as any).update.id).toBe(own);
    });

    it("serves app-icc to the owner key, privately", async () => {
      const { own } = await publish();
      const lock = (await hashOf(ownerKey)).toUpperCase(); // hex in either case
      const c = await get("/api/updates?target=app-icc&have=0", lock, ownerKey);
      expect(((await c.json()) as any).update).toMatchObject({ id: own, target: "app-icc", version: 101029 });
      expect([c.headers.get("Cache-Control"), c.headers.get("Vary")]).toEqual(["private, no-store", "X-Nova-Owner-Key, X-Nova-Device"]);
      expect(((await (await get("/api/updates?target=app-icc&have=101029", lock, ownerKey)).json()) as any).update).toBeNull();
      const m = await get("/api/updates/manifest?target=app-icc", lock, ownerKey);
      const man = (await m.json()) as any;
      expect([m.status, man.target, man.versionCode, man.url]).toEqual([200, "app-icc", 101029, `${ORIGIN}/api/updates/file/${own}`]);
      expect(m.headers.get("Cache-Control")).toBe("private, no-store");
      const f = await get(`/api/updates/file/${own}`, lock, ownerKey);
      expect([f.status, f.headers.get("Cache-Control"), f.headers.get("Vary")]).toEqual([200, "private, no-store", "X-Nova-Owner-Key, X-Nova-Device"]);
      expect(new Uint8Array(await f.arrayBuffer())).toEqual(apk);
      const part = await get(`/api/updates/file/${own}`, lock, ownerKey, { Range: "bytes=100-199" });
      expect([part.status, part.headers.get("Content-Range"), part.headers.get("Cache-Control")]).toEqual([206, "bytes 100-199/4000", "private, no-store"]);
      expect(new Uint8Array(await part.arrayBuffer())).toEqual(apk.slice(100, 200));
      const past = await get(`/api/updates/file/${own}`, lock, ownerKey, { Range: "bytes=5000-" });
      expect([past.status, past.headers.get("Cache-Control")]).toEqual([416, "private, no-store"]);
      // a malformed secret locks the target and no key opens it
      expect(((await (await get("/api/updates?target=app-icc&have=0", "not-a-hash", ownerKey)).json()) as any).update).toBeNull();
    });

    it("leaves app-icc-public and the other targets as they were", async () => {
      const { pub } = await publish();
      const lock = await hashOf(ownerKey);
      for (const key of [undefined, "wrong-".repeat(8)]) {
        const c = await get("/api/updates?target=app-icc-public&have=0", lock, key);
        expect(((await c.json()) as any).update.id).toBe(pub);
        expect([c.headers.get("Cache-Control"), c.headers.get("Vary")]).toEqual(["public, max-age=300", null]);
        const m = await get("/api/updates/manifest?target=app-icc-public", lock, key);
        expect([m.status, ((await m.json()) as any).versionCode, m.headers.get("Cache-Control")]).toEqual([200, 10000036, "public, max-age=300"]);
        const part = await get(`/api/updates/file/${pub}`, lock, key, { Range: "bytes=0-9" });
        expect([part.status, part.headers.get("Cache-Control")]).toEqual([206, "public, max-age=31536000, immutable"]);
        expect(new Uint8Array(await part.arrayBuffer())).toEqual(apk.slice(0, 10));
        const other = await get("/api/updates?target=supervisor&have=0", lock, key);
        expect([other.status, other.headers.get("Cache-Control")]).toEqual([200, "public, max-age=300"]);
      }
    });

    describe("device hashes (OWNER_DEVICE_IDS, X-Nova-Device)", () => {
      const dev = (n: number) => n.toString(16).padStart(2, "0").repeat(32);
      const OWNER = dev(0xa1), OTHER = dev(0xb2), OWNER2 = dev(0xc3);
      /** A request with any of: the lock, the device list, the key, the device hash. */
      async function req(path: string, o: { lock?: string; owners?: string; key?: string; device?: string; cookie?: string; ip?: string } = {}) {
        const headers: Record<string, string> = {};
        if (o.ip) headers["CF-Connecting-IP"] = o.ip;
        if (o.key !== undefined) headers["X-Nova-Owner-Key"] = o.key;
        if (o.device !== undefined) headers["X-Nova-Device"] = o.device;
        if (o.cookie) headers.Cookie = o.cookie;
        const ctx = createExecutionContext();
        const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers }),
          { ...testEnv(), OWNER_CHANNEL_KEY_SHA256: o.lock, OWNER_DEVICE_IDS: o.owners }, ctx);
        await waitOnExecutionContext(ctx);
        return res;
      }
      const CHECK = "/api/updates?target=app-icc&have=101028";
      const PRIV = ["private, no-store", "X-Nova-Owner-Key, X-Nova-Device"];
      const heads = (r: Response) => [r.headers.get("Cache-Control"), r.headers.get("Vary")];
      const publicManifest = async () => (await (await req("/api/updates/manifest?target=app-icc-public")).json()) as any;

      it("decides each case (pure)", () => {
        const owners = [OWNER];
        const a = (locked: boolean, keyOk: boolean, os: string[], device: string | null) => iccAccess({ locked, keyOk, owners: os, device });
        // lock off, no list: as before
        expect(a(false, false, [], OTHER)).toEqual({ serve: true, offerSwitch: false, private: false });
        expect(a(false, false, [], null)).toEqual({ serve: true, offerSwitch: false, private: false });
        // lock off, list: an unlisted hash gets the switch; listed or no hash as before (privately)
        expect(a(false, false, owners, OTHER)).toEqual({ serve: true, offerSwitch: true, private: true });
        expect(a(false, true, owners, OTHER)).toEqual({ serve: true, offerSwitch: true, private: true });
        expect(a(false, false, owners, OWNER)).toEqual({ serve: true, offerSwitch: false, private: true });
        expect(a(false, false, owners, null)).toEqual({ serve: true, offerSwitch: false, private: true });
        // lock on, no list: the key alone, as before
        expect(a(true, true, [], OTHER)).toEqual({ serve: true, offerSwitch: false, private: true });
        expect(a(true, true, [], null)).toEqual({ serve: true, offerSwitch: false, private: true });
        expect(a(true, false, [], OTHER)).toEqual({ serve: false, offerSwitch: false, private: true });
        // lock on, list: key and a listed hash; key and another hash: switch; no key: nothing
        expect(a(true, true, owners, OWNER)).toEqual({ serve: true, offerSwitch: false, private: true });
        expect(a(true, true, owners, OTHER)).toEqual({ serve: false, offerSwitch: true, private: true });
        expect(a(true, true, owners, null)).toEqual({ serve: false, offerSwitch: false, private: true });
        expect(a(true, false, owners, OWNER)).toEqual({ serve: false, offerSwitch: false, private: true });
        expect(a(true, false, owners, OTHER)).toEqual({ serve: false, offerSwitch: false, private: true });
      });

      it("reads the list leniently", () => {
        expect(hashList(undefined)).toEqual([]);
        expect(hashList(`  ${OWNER.toUpperCase()},${OTHER}\n junk, ${OWNER2.slice(1)} ${"g".repeat(64)}`)).toEqual([OWNER, OTHER]);
      });

      it("changes nothing without the list (lock off)", async () => {
        const { own } = await publish();
        for (const device of [undefined, OTHER, "not-a-hash"]) {
          const c = await req(CHECK, { device });
          const body = (await c.json()) as any;
          expect([body.update.id, "switch" in body, ...heads(c)]).toEqual([own, false, "public, max-age=300", null]);
        }
      });

      it("offers the public build to an unlisted device while the lock is off", async () => {
        const { own, pub } = await publish();
        const c = await req(CHECK, { owners: OWNER, device: OTHER });
        const body = (await c.json()) as any;
        expect(body.update).toBeNull();
        expect(body.switch.manifest).toEqual(await publicManifest());
        expect(body.switch.manifest).toMatchObject({ target: "app-icc-public", versionCode: 10000036, package: "org.oceanlive.nova",
          signer: "b291a3d8389cf9b05338a49ce4774bf80caf3141aa91cea52ec63038569c2cdd", url: `${ORIGIN}/api/updates/file/${pub}`, size: 4000 });
        expect(heads(c)).toEqual(PRIV);
        // the hash is matched in either case; the key changes nothing while the lock is off
        const k = (await (await req(CHECK, { owners: OWNER, device: OTHER.toUpperCase(), key: ownerKey })).json()) as any;
        expect(k.switch.manifest.versionCode).toBe(10000036);
        // the listed device, a request without a hash (older builds) or with a malformed one: as before, privately
        for (const device of [OWNER, OWNER.toUpperCase(), undefined, "xyz", OTHER.slice(2)]) {
          const r = await req(CHECK, { owners: `${OWNER2}, ${OWNER}`, device });
          const b = (await r.json()) as any;
          expect([b.update.id, "switch" in b, ...heads(r)]).toEqual([own, false, ...PRIV]);
        }
        // downloads are unchanged while the lock is off
        const m = await req("/api/updates/manifest?target=app-icc", { owners: OWNER, device: OTHER });
        expect([m.status, ((await m.json()) as any).versionCode, ...heads(m)]).toEqual([200, 101029, ...PRIV]);
        const f = await req(`/api/updates/file/${own}`, { owners: OWNER, device: OTHER });
        expect([f.status, ...heads(f)]).toEqual([200, ...PRIV]);
        expect(new Uint8Array(await f.arrayBuffer())).toEqual(apk);
      });

      it("offers no switch without a public 1.0.0 to move to", async () => {
        const cookie = await signIn();
        const up = (q: string) => call(`/api/admin/releases?${q}`, { method: "POST", body: apk, cookie });
        await up("target=app-icc&version=101029&label=0.1.1 (build 29) t");
        const none = (await (await req(CHECK, { owners: OWNER, device: OTHER })).json()) as any;
        expect(none).toEqual({ update: null });
        // below 1.0.0, or only on beta: still none
        await up("target=app-icc-public&version=9999999&label=0.9.9 t");
        await up("target=app-icc-public&version=10000040&label=1.0.0 (build 40) t&channel=beta");
        expect((await (await req(CHECK, { owners: OWNER, device: OTHER })).json()) as any).toEqual({ update: null });
        const id = ((await (await up("target=app-icc-public&version=10000036&label=1.0.0 (build 36) t")).json()) as any).id;
        const s = (await (await req(`${CHECK}&channel=beta`, { owners: OWNER, device: OTHER })).json()) as any;
        expect([s.switch.manifest.versionCode, s.switch.manifest.channel, s.switch.manifest.url]).toEqual([10000036, "stable", `${ORIGIN}/api/updates/file/${id}`]);
        // a retired public build isn't offered
        await call("/api/admin/releases/retire", { method: "POST", cookie, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
        expect((await (await req(CHECK, { owners: OWNER, device: OTHER })).json()) as any).toEqual({ update: null });
      });

      it("serves only the listed device with the key while the lock is on", async () => {
        const { own } = await publish();
        const lock = await hashOf(ownerKey);
        const owners = `${OWNER} ${OWNER2}`;
        for (const device of [OWNER, OWNER2]) {
          const c = await req(CHECK, { lock, owners, key: ownerKey, device });
          const b = (await c.json()) as any;
          expect([b.update.id, "switch" in b, ...heads(c)]).toEqual([own, false, ...PRIV]);
          const m = await req("/api/updates/manifest?target=app-icc", { lock, owners, key: ownerKey, device });
          expect([m.status, ((await m.json()) as any).versionCode, ...heads(m)]).toEqual([200, 101029, ...PRIV]);
          const f = await req(`/api/updates/file/${own}`, { lock, owners, key: ownerKey, device });
          expect([f.status, ...heads(f)]).toEqual([200, ...PRIV]);
        }
        // the key on another device: the switch, and app-icc is gone for it
        const sw = await req(CHECK, { lock, owners, key: ownerKey, device: OTHER });
        const swb = (await sw.json()) as any;
        expect([swb.update, swb.switch.manifest]).toEqual([null, await publicManifest()]);
        expect(heads(sw)).toEqual(PRIV);
        const missing = await req(`/api/updates/file/${own + 1000}`, { lock, owners, key: ownerKey, device: OTHER });
        const f = await req(`/api/updates/file/${own}`, { lock, owners, key: ownerKey, device: OTHER });
        expect(f.status).toBe(404);
        expect([...f.headers]).toEqual([...missing.headers]);
        const m = await req("/api/updates/manifest?target=app-icc", { lock, owners, key: ownerKey, device: OTHER });
        expect([m.status, ...heads(m)]).toEqual([404, ...PRIV]);
        // the key without a hash (older builds), or a malformed one: nothing, and no switch
        for (const device of [undefined, "", "abc", OWNER + "0"]) {
          const c = (await (await req(CHECK, { lock, owners, key: ownerKey, device })).json()) as any;
          expect(c).toEqual({ update: null });
          expect((await req(`/api/updates/file/${own}`, { lock, owners, key: ownerKey, device })).status).toBe(404);
        }
        // no key or a wrong one: nothing, listed device or not, and no switch
        for (const key of [undefined, "wrong-".repeat(8)]) {
          for (const device of [OWNER, OTHER, undefined]) {
            const c = await req(CHECK, { lock, owners, key, device });
            expect([await c.json(), ...heads(c)]).toEqual([{ update: null }, ...PRIV]);
            expect((await req(`/api/updates/file/${own}`, { lock, owners, key, device })).status).toBe(404);
          }
        }
      });

      it("keeps the key alone enough while the lock is on and the list is unset", async () => {
        const { own } = await publish();
        const lock = await hashOf(ownerKey);
        for (const owners of [undefined, "", "junk"]) {
          for (const device of [OTHER, undefined]) {
            const b = (await (await req(CHECK, { lock, owners, key: ownerKey, device })).json()) as any;
            expect([b.update.id, "switch" in b]).toEqual([own, false]);
            expect((await req(`/api/updates/file/${own}`, { lock, owners, key: ownerKey, device })).status).toBe(200);
          }
        }
      });

      it("leaves the other targets alone", async () => {
        const { pub } = await publish();
        const lock = await hashOf(ownerKey);
        for (const o of [{ owners: OWNER }, { lock, owners: OWNER, key: ownerKey }]) {
          const c = await req("/api/updates?target=app-icc-public&have=0", { ...o, device: OTHER });
          const b = (await c.json()) as any;
          expect([b.update.id, "switch" in b, ...heads(c)]).toEqual([pub, false, "public, max-age=300", null]);
        }
        await req("/api/updates?target=supervisor&have=0", { owners: OWNER, device: OTHER });
        expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM icc_devices").first("n")).toBe(0);
      });

      it("records each device's last check and lists it for the admin only", async () => {
        await publish();
        const lock = await hashOf(ownerKey);
        await req("/api/updates?target=app-icc&have=101027", { lock, key: ownerKey, device: OWNER });
        await req("/api/updates?target=app-icc&have=101029", { lock, key: ownerKey, device: OWNER.toUpperCase() });
        await req("/api/updates?target=app-icc&have=101028", { lock, key: ownerKey, device: OTHER });
        await req("/api/updates?target=app-icc&have=101026", { lock, key: "wrong-".repeat(8), device: OTHER }); // lock on, wrong key: not recorded
        await req("/api/updates?target=app-icc&have=101028", { lock, key: "wrong-".repeat(8), device: dev(0xd4) }); // not recorded
        await req("/api/updates?target=app-icc&have=101028", { lock, key: ownerKey, device: "short" }); // not recorded
        await req("/api/updates?target=app-icc&have=101028", { lock, key: ownerKey }); // not recorded
        expect((await req("/api/admin/releases/devices", { owners: OWNER })).status).toBe(401);
        expect((await req("/api/admin/releases/devices", { owners: OWNER, key: ownerKey, device: OWNER })).status).toBe(401);
        const cookie = await signIn();
        const res = await req("/api/admin/releases/devices", { lock, owners: `${OWNER}, ${OWNER2}`, cookie });
        const out = (await res.json()) as any;
        expect([out.locked, out.owners, out.ownersNotSeen, out.ownersQuiet]).toEqual([true, 2, 1, 0]);
        const rows = Object.fromEntries(out.devices.map((d: any) => [d.device, d]));
        expect(Object.keys(rows).sort()).toEqual([OWNER, OTHER].sort());
        expect(rows[OWNER]).toMatchObject({ version: 101029, key_ok: 1, checks: 2, owner: true, quiet: false, id: OWNER.slice(0, 12) });
        expect(rows[OTHER]).toMatchObject({ version: 101028, key_ok: 1, checks: 1, owner: false, quiet: false, id: OTHER.slice(0, 12) });
        expect(rows[OWNER].first_seen).toBeLessThanOrEqual(rows[OWNER].last_seen);
        expect(rows[OWNER].last_seen).toBeGreaterThan(Date.now() - 60000);
      });

      it("forgets devices after 90 days and keeps at most DEVICE_ROWS rows", async () => {
        const now = Date.now();
        const day = 86400000;
        const put = (d: string, keyOk: number, seen: number) =>
          env.DB.prepare("INSERT INTO icc_devices (device, version, key_ok, checks, first_seen, last_seen) VALUES (?1, 1, ?2, 1, ?3, ?3)").bind(d, keyOk, seen);
        await env.DB.batch([put(OWNER, 1, now - 89 * day), put(OTHER, 0, now - 91 * day), put(OWNER2, 1, now - 91 * day)]);
        await releasesCleanup(env, now);
        const left = await env.DB.prepare("SELECT device FROM icc_devices").all<{ device: string }>();
        expect(left.results.map((r) => r.device)).toEqual([OWNER]);
        // fill past the cap: the oldest devices without the key go first, the key holder stays
        const rows = Array.from({ length: DEVICE_ROWS + 5 }, (_, i) => put(i.toString(16).padStart(64, "0"), 0, now - day + i));
        for (let i = 0; i < rows.length; i += 200) await env.DB.batch(rows.slice(i, i + 200));
        await releasesCleanup(env, now);
        expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM icc_devices").first("n")).toBe(DEVICE_ROWS);
        expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM icc_devices WHERE device = ?1").bind(OWNER).first("n")).toBe(1);
        const gone = (i: number) => env.DB.prepare("SELECT COUNT(*) AS n FROM icc_devices WHERE device = ?1").bind(i.toString(16).padStart(64, "0")).first("n");
        expect([await gone(0), await gone(5), await gone(6), await gone(DEVICE_ROWS + 4)]).toEqual([0, 0, 1, 1]);
        // a new device past the cap trims at once
        await req("/api/updates?target=app-icc&have=1", { device: dev(0xee) });
        expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM icc_devices").first("n")).toBe(DEVICE_ROWS);
        expect(await gone(6)).toBe(0);
      });

      it("never drops a listed device, and flags one that went quiet", async () => {
        const now = Date.now();
        const day = 86400000;
        const put = (d: string, keyOk: number, seen: number) =>
          env.DB.prepare("INSERT INTO icc_devices (device, version, key_ok, checks, first_seen, last_seen) VALUES (?1, 1, ?2, 1, ?3, ?3)").bind(d, keyOk, seen);
        const listed = { ...testEnv(), OWNER_DEVICE_IDS: `${OWNER},${OWNER2}` };
        // a listed device older than 90 days and without the key stays; an unlisted one goes
        await env.DB.batch([put(OWNER, 0, now - 120 * day), put(OWNER2, 1, now - day), put(OTHER, 0, now - 91 * day)]);
        await releasesCleanup(listed, now);
        const left = await env.DB.prepare("SELECT device FROM icc_devices ORDER BY device").all<{ device: string }>();
        expect(left.results.map((r) => r.device)).toEqual([OWNER, OWNER2]);
        // fake rows with the key (it is inside every leaked build) can't push the listed device out
        const rows = Array.from({ length: DEVICE_ROWS + 5 }, (_, i) => put(i.toString(16).padStart(64, "0"), 1, now - i));
        for (let i = 0; i < rows.length; i += 200) await env.DB.batch(rows.slice(i, i + 200));
        await releasesCleanup(listed, now);
        expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM icc_devices").first("n")).toBe(DEVICE_ROWS);
        expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM icc_devices WHERE device IN (?1, ?2)").bind(OWNER, OWNER2).first("n")).toBe(2);
        // /admin: the listed device quiet for 120 days is flagged, the one seen yesterday isn't
        const cookie = await signIn();
        const out = (await (await req("/api/admin/releases/devices", { owners: `${OWNER},${OWNER2}`, cookie })).json()) as any;
        const byId = Object.fromEntries(out.devices.map((d: any) => [d.device, d]));
        expect([out.ownersQuiet, out.ownersNotSeen, out.quietDays]).toEqual([1, 0, 7]);
        expect([byId[OWNER]?.quiet, byId[OWNER2]?.quiet]).toEqual([true, false]);
      });

      it("records at most a few new devices per network a day", async () => {
        for (let i = 0; i < DEVICE_NEW_PER_NETWORK_DAY + 3; i++) {
          await req("/api/updates?target=app-icc&have=1", { device: dev(i + 1), ip: "203.0.113.7" });
        }
        expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM icc_devices").first("n")).toBe(DEVICE_NEW_PER_NETWORK_DAY);
        // a known device still updates its row from that network, and another network still adds
        await req("/api/updates?target=app-icc&have=5", { device: dev(1), ip: "203.0.113.7" });
        expect(await env.DB.prepare("SELECT version FROM icc_devices WHERE device = ?1").bind(dev(1)).first("version")).toBe(5);
        await req("/api/updates?target=app-icc&have=1", { device: dev(0xfe), ip: "198.51.100.9" });
        expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM icc_devices").first("n")).toBe(DEVICE_NEW_PER_NETWORK_DAY + 1);
        // the check itself is answered as usual for a device that wasn't recorded
        const c = await req("/api/updates?target=app-icc&have=1", { device: dev(0x77), ip: "203.0.113.7" });
        expect(c.status).toBe(200);
      });

      it("runs each daily cleanup even when an earlier one fails", async () => {
        const now = Date.now();
        await env.DB.prepare("INSERT INTO icc_devices (device, version, key_ok, checks, first_seen, last_seen) VALUES (?1, 1, 0, 1, ?2, ?2)")
          .bind(OTHER, now - 100 * 86400000).run();
        const db = new Proxy(env.DB, {
          get(t, k) {
            if (k === "batch") return () => { throw new Error("boom"); };
            const v = Reflect.get(t, k);
            return typeof v === "function" ? v.bind(t) : v;
          },
        });
        const errors: unknown[] = [];
        const orig = console.error;
        console.error = (...a: unknown[]) => { errors.push(a); };
        try {
          await worker.scheduled!({} as ScheduledController, { ...testEnv(), DB: db } as Env);
        } finally { console.error = orig; }
        expect(errors.length).toBeGreaterThan(0);
        expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM icc_devices").first("n")).toBe(0);
      });
    });

    it("keeps the release list behind admin sign-in", async () => {
      await publish();
      const lock = await hashOf(ownerKey);
      expect((await get("/api/admin/releases", lock, ownerKey)).status).toBe(401);
      expect((await get("/api/admin/releases", lock, undefined, { Authorization: `Bearer ${ownerKey}` })).status).toBe(401);
    });
  });

  it("registers an Android OTA from R2 and finds its payload", async () => {
    const cookie = await signIn();
    const payload = Uint8Array.from({ length: 3000 }, (_, i) => i & 255);
    const props = new TextEncoder().encode("FILE_HASH=abc\nFILE_SIZE=3000\nMETADATA_HASH=def\nMETADATA_SIZE=10\n");
    const z = zip({ "META-INF/com/android/metadata": new TextEncoder().encode("x"), "payload.bin": payload, "payload_properties.txt": props });
    await env.RELEASES!.put("ota/nova-20261127.zip", z);
    const found = await readOtaZip(env.RELEASES!, "ota/nova-20261127.zip");
    if (typeof found === "string") throw new Error(found);
    expect(z.slice(found.offset, found.offset + found.length)).toEqual(payload);
    const res = await call("/api/admin/releases/register", {
      method: "POST", cookie, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "android", key: "ota/nova-20261127.zip", version: 1795000000, label: "Nova OS 2026-11-27" }),
    });
    expect(res.status).toBe(200);
    const u = ((await (await call("/api/updates?target=android&have=1700000000")).json()) as any).update;
    expect(u.payload).toEqual({ offset: found.offset, size: 3000, headers: ["FILE_HASH=abc", "FILE_SIZE=3000", "METADATA_HASH=def", "METADATA_SIZE=10"] });
  });
});

describe("novaManifest", () => {
  const row = { id: 130, target: "app-icc-public", version: 10000036, label: "1.0.0 (build 36) Readable settings text", channel: "stable",
    r2_key: "k", size: 8204966, sha256: "ab", payload_offset: null, payload_size: null, payload_props: null, notes: "", created_at: 5, retired: 0 };
  it("splits the label and names the signer", () => {
    const m = novaManifest(row, "beta", "https://hardware.oceanlive.org");
    expect([m.versionName, m.build, m.notes, m.channel, m.url]).toEqual(["1.0.0", 36, "Readable settings text", "beta", "https://hardware.oceanlive.org/api/updates/file/130"]);
    expect(m.signer).toBe("b291a3d8389cf9b05338a49ce4774bf80caf3141aa91cea52ec63038569c2cdd");
  });
});
