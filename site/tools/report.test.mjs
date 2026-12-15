// Tests for the Driftwood report form's endpoint (src/report.js, routed by src/worker.js): validation, the honeypot,
// rate limits, photo sizes and types, storage under private/, the email (and none without REPORT_TO), and that
// the /downloads/ route can never serve the private reports. Fake R2 bucket and Notify binding.
// Usage (from site/): node --test tools/report.test.mjs   (Node 20+, no dependencies)
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker, { servableDownloadKey, ReportLimits } from "../src/worker.js";
import { nextRun } from "../src/report-limits.js";
import { reportEmail, validateFields, sniffImage, cleanReports, ipNetwork, redact, REPORTS_PREFIX, MAX_PHOTO_BYTES } from "../src/report.js";
import { stripImage } from "../src/image-clean.js";

const OWNER = "owner@example.net"; // stands in for the REPORT_TO secret

function fakeBucket() {
  const objects = new Map(); // key -> {bytes, uploaded, httpMetadata, customMetadata}
  const calls = [];
  const bucketCalls = (keys) => calls.push(`delete:${keys.length}`);
  const view = (k) => {
    const o = objects.get(k);
    if (!o) return null;
    return {
      key: k, size: o.bytes.byteLength, etag: "e", httpEtag: '"e"', uploaded: o.uploaded, httpMetadata: o.httpMetadata, customMetadata: o.customMetadata,
      body: new Response(o.bytes).body,
      text: async () => new TextDecoder().decode(o.bytes),
      arrayBuffer: async () => o.bytes.slice().buffer,
    };
  };
  return {
    objects,
    get: async (k) => view(k),
    head: async (k) => view(k),
    put: async (k, v, opts = {}) => {
      const bytes = typeof v === "string" ? new TextEncoder().encode(v) : new Uint8Array(v instanceof ArrayBuffer ? v : v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
      objects.set(k, { bytes, uploaded: new Date(), httpMetadata: opts.httpMetadata, customMetadata: opts.customMetadata });
    },
    calls, // ["list" | "delete:<n keys>", ...]
    delete: async (keys) => {
      keys = [].concat(keys);
      bucketCalls(keys);
      if (keys.length > 1000) throw new Error("R2 deletes at most 1000 keys at once");
      for (const k of keys) objects.delete(k);
    },
    // Like R2: keys in order, startAfter, limit (at most 1000), truncated.
    list: async ({ prefix = "", limit = 1000, startAfter } = {}) => {
      calls.push("list");
      const all = [...objects.keys()].filter((k) => k.startsWith(prefix) && (!startAfter || k > startAfter)).sort();
      const page = all.slice(0, Math.min(limit, 1000));
      return { objects: page.map((k) => ({ key: k, uploaded: objects.get(k).uploaded })), truncated: all.length > page.length };
    },
  };
}

// The ReportLimits Durable Object, run for real on an in-memory SQLite database (node:sqlite stands in
// for ctx.storage.sql). `delay` makes every call wait a random few milliseconds first, like a network hop.
// ctx.storage's alarm is a single settable time, as in a Durable Object.
function fakeLimits({ delay = false, env = {} } = {}) {
  const db = new DatabaseSync(":memory:");
  const sql = { exec: (q, ...binds) => db.prepare(q).all(...binds) };
  const storage = {
    sql,
    alarm: null,
    alarmSets: [],
    getAlarm: async () => storage.alarm,
    setAlarm: async (t) => { storage.alarm = typeof t === "number" ? t : t.getTime(); storage.alarmSets.push(storage.alarm); },
  };
  const object = new ReportLimits({ storage }, env);
  return {
    db,
    storage,
    object,
    idFromName: (name) => name,
    get: () => ({
      fetch: async (url, init) => {
        if (delay) await new Promise((r) => setTimeout(r, Math.random() * 10));
        return object.fetch(new Request(url, init));
      },
    }),
  };
}

function fakeEnv(extra = {}) {
  const sent = [];
  return {
    sent,
    DOWNLOADS: fakeBucket(),
    REPORT_LIMITS: fakeLimits(),
    NOTIFY: { send: async (n) => { sent.push(n); return { ok: true }; } },
    ASSETS: { fetch: async () => new Response("not found", { status: 404 }) },
    REPORT_TO: OWNER,
    REPORT_FROM: "nova@oceanlive.org",
    ...extra,
  };
}

const GOOD = {
  discord: "oceanfan42",
  kind: "problem",
  version: "2.0",
  build: "72",
  os: "2.6.1",
  installed: "coastplay",
  what: "Media tab freezes when I switch to Spotify.",
};
// Minimal well-formed pictures (the server parses them to remove hidden data). `pad` grows the picture's
// data so a photo can be any size.
const enc = (s) => new TextEncoder().encode(s);
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const seg = (marker, payload) => cat([0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff], payload);
const JFIF = seg(0xe0, cat(enc("JFIF\0"), [1, 1, 0, 0, 1, 0, 1, 0, 0]));
const EXIF = seg(0xe1, cat(enc("Exif\0\0"), enc("MM\0*GPSLatitude 47.6062 N, GPSLongitude 122.3321 W, iPhone 15 Pro")));
function jpeg({ pad = 0, exif = false, comment = false, trailer = null } = {}) {
  const data = new Uint8Array(16 + pad).fill(0x55);
  return cat([0xff, 0xd8], JFIF, exif ? EXIF : [], comment ? seg(0xfe, enc("shot at home")) : [],
    seg(0xdb, new Uint8Array(65)), seg(0xc0, new Uint8Array([8, 0, 1, 0, 1, 1, 1, 0x11, 0])),
    seg(0xda, new Uint8Array([1, 1, 0, 0, 0x3f, 0])), data, [0xff, 0x00, 0x12], [0xff, 0xd9], trailer || []);
}
const be32 = (n) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
const chunk = (type, data) => cat(be32(data.length), enc(type), data, [0, 0, 0, 0]);
function png({ pad = 0, exif = false, text = false } = {}) {
  return cat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], chunk("IHDR", new Uint8Array(13)), exif ? chunk("eXIf", enc("MM\0*GPS 47.6 N")) : [],
    text ? chunk("tEXt", enc("Comment\0home garage")) : [], chunk("IDAT", new Uint8Array(8 + pad)), chunk("IEND", new Uint8Array(0)));
}
const le32 = (n) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
function webp({ exif = false } = {}) {
  const ch = (type, data) => cat(enc(type), le32(data.length), data, data.length & 1 ? [0] : []);
  const body = cat(enc("WEBP"), ch("VP8X", new Uint8Array([exif ? 0x08 : 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), ch("VP8 ", new Uint8Array(11)), exif ? ch("EXIF", enc("MM\0*GPS 47.6 N")) : []);
  return cat(enc("RIFF"), le32(body.length), body);
}
const JPEG = jpeg();
const PNG = png();
const HEIC = new Uint8Array([0, 0, 0, 24, ...enc("ftypheic"), 0, 0, 0, 0]);
// A photo of exactly `size` bytes.
const sized = (make, size) => make({ pad: size - make().length });
const has = (bytes, text) => Buffer.from(bytes).includes(text);

function formOf(fields, photos = []) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  for (const [i, bytes] of photos.entries()) fd.append("photos", new Blob([bytes], { type: "image/jpeg" }), `IMG_${i}.jpg`);
  return fd;
}
const send = (env, fields = GOOD, photos = [], ip = "203.0.113.7") =>
  worker.fetch(new Request("https://oceanlive.org/api/nova/report", { method: "POST", headers: ip ? { "CF-Connecting-IP": ip } : {}, body: formOf(fields, photos) }), env);
const reportKeys = (env) => [...env.DOWNLOADS.objects.keys()].filter((k) => k.startsWith(REPORTS_PREFIX));

test("a good report is stored under private/, emailed to REPORT_TO and answered with its number", async () => {
  const env = fakeEnv();
  const res = await send(env, { ...GOOD, email: "Driver@Example.com", icc_app: "ICC390D51-APK-1.1.51-RC193" }, [JPEG, PNG]);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.emailed, true);
  assert.match(body.number, /^NR-\d{6}$/);
  const prefix = `${REPORTS_PREFIX}${body.number}/`;
  assert.deepEqual(reportKeys(env).sort(), [`${prefix}photo-1.jpg`, `${prefix}photo-2.png`, `${prefix}report.json`]);
  const stored = JSON.parse(await (await env.DOWNLOADS.get(`${prefix}report.json`)).text());
  assert.equal(stored.discord, "oceanfan42");
  assert.equal(stored.email, "Driver@Example.com");
  assert.equal(stored.photos.length, 2);
  assert.ok(!JSON.stringify(stored).includes("203.0.113.7"), "the IP address is never stored with the report");

  assert.equal(env.sent.length, 1);
  const mail = env.sent[0];
  assert.equal(mail.to, OWNER);
  assert.equal(mail.from, "nova@oceanlive.org");
  assert.equal(mail.replyTo, "Driver@Example.com");
  assert.match(mail.subject, /oceanfan42/);
  assert.match(mail.subject, new RegExp(body.number));
  assert.match(mail.text, /Car OS: 2\.6\.1/);
  assert.match(mail.text, /Driftwood: 2\.0 \(public\), build 72/);
  assert.doesNotMatch(mail.text, /Runs on|Car data/, "the optional setup rows are left out when not given");
  assert.match(mail.text, /> Media tab freezes/);
  assert.deepEqual(mail.attachments.map((a) => [a.filename, a.contentType, a.content.byteLength]), [["photo-1.jpg", "image/jpeg", JPEG.length], ["photo-2.png", "image/png", PNG.length]]);
});

test("without REPORT_TO the report is stored but nothing is emailed", async () => {
  for (const extra of [{ REPORT_TO: undefined }, { REPORT_TO: "" }, { REPORT_TO: "not an address" }]) {
    const env = fakeEnv(extra);
    const res = await send(env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.emailed, false);
    assert.equal(env.sent.length, 0);
    assert.ok(env.DOWNLOADS.objects.has(`${REPORTS_PREFIX}${body.number}/report.json`));
    assert.equal(await (await env.DOWNLOADS.get(`${REPORTS_PREFIX}${body.number}/not-emailed.txt`)).text(), "not_configured\n");
  }
});

test("a mail Worker that refuses or fails still leaves the report stored, and no Reply-To without an email", async () => {
  const env = fakeEnv({ NOTIFY: { send: async () => ({ ok: false, error: "nova@oceanlive.org isn't a mailbox" }) } });
  const body = await (await send(env)).json();
  assert.equal(body.ok, true);
  assert.equal(body.emailed, false);
  assert.ok(env.DOWNLOADS.objects.has(`${REPORTS_PREFIX}${body.number}/report.json`));
  const env2 = fakeEnv({ NOTIFY: { send: async () => { throw new Error("binding down"); } } });
  assert.equal((await (await send(env2)).json()).emailed, false);
  const env3 = fakeEnv();
  await send(env3);
  assert.equal(env3.sent[0].replyTo, undefined);
  assert.equal(env3.sent[0].attachments, undefined);
});

test("required fields, choices, patterns and lengths are checked on the server", async () => {
  const cases = [
    [{ discord: "" }, "discord"],
    [{ discord: "a" }, "discord"],
    [{ discord: "x".repeat(41) }, "discord"],
    [{ discord: "bad name\nBcc: x@y.z" }, "discord"],
    [{ kind: "rant" }, "kind"],
    [{ version: "1.1" }, "version"],
    [{ build: "72a" }, "build"],
    [{ build: "12345678" }, "build"],
    [{ build: "" }, "build"],
    [{ os: "3.0" }, "os"],
    [{ installed: "magic" }, "installed"],
    [{ platform: "phone" }, "platform"],
    [{ source: "magic" }, "source"],
    [{ what: "" }, "what"],
    [{ what: "short" }, "what"],
    [{ what: "x".repeat(5001) }, "what"],
    [{ steps: "x".repeat(3001) }, "steps"],
    [{ icc_app: "<script>" }, "icc_app"],
    [{ others: "x".repeat(301) }, "others"],
    [{ feedback_no: "1; drop" }, "feedback_no"],
    [{ email: "not-an-email" }, "email"],
    [{ email: "a@b.c\r\nBcc: x@y.z" }, "email"],
  ];
  for (const [change, field] of cases) {
    const env = fakeEnv();
    const res = await send(env, { ...GOOD, ...change });
    assert.equal(res.status, 400, JSON.stringify(change));
    const body = await res.json();
    assert.equal(body.field, field, JSON.stringify(change));
    assert.ok(body.error);
    assert.equal(reportKeys(env).length, 0);
    assert.equal(env.sent.length, 0);
  }
  // A missing required field (not just empty) too.
  const { what, ...noWhat } = GOOD;
  assert.equal((await (await send(fakeEnv(), noWhat)).json()).field, "what");
  // Limits count characters, not bytes; a leading @ on the Discord name is dropped.
  const ok = validateFields({ ...GOOD, discord: "@Ocean_Fan.42", what: "é".repeat(5000) });
  assert.equal(ok.ok, true);
  assert.equal(ok.report.discord, "Ocean_Fan.42");
});

test("the release version, the Driftwood Switch install and the optional platform and car data are accepted and emailed", async () => {
  const r = validateFields({ ...GOOD, installed: "switch", platform: "centre_screen", source: "both" });
  assert.equal(r.ok, true);
  const { text } = reportEmail(r.report, "NR-123456", []);
  assert.match(text, /Installed with: Moved automatically from a test build \(Driftwood Switch\)/);
  assert.match(text, /Runs on: Centre screen/);
  assert.match(text, /Car data: Both \(recommended\): head unit and OBD adapter/);
  for (const version of ["2.0", "1.0.0", "0.1.x", "unsure"]) assert.equal(validateFields({ ...GOOD, version }).ok, true, version);
  const blank = validateFields(GOOD);
  assert.equal(blank.report.platform, "");
  assert.equal(blank.report.source, "");
});

test("unknown and repeated fields are refused", async () => {
  for (const fields of [{ ...GOOD, vin: "1ABC" }, { ...GOOD, admin: "1" }]) {
    const env = fakeEnv();
    const res = await send(env, fields);
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /doesn't know/);
    assert.equal(reportKeys(env).length, 0);
  }
  const fd = formOf(GOOD);
  fd.append("discord", "someone_else");
  const env = fakeEnv();
  const res = await worker.fetch(new Request("https://oceanlive.org/api/nova/report", { method: "POST", body: fd }), env);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).field, "discord");
  // A text field sent as a file, and a photo sent as text.
  const fd2 = formOf(GOOD);
  fd2.set("what", new Blob(["a file instead of text"]), "x.txt");
  assert.equal((await worker.fetch(new Request("https://oceanlive.org/api/nova/report", { method: "POST", body: fd2 }), fakeEnv())).status, 400);
  const fd3 = formOf(GOOD);
  fd3.append("photos", "not a file");
  assert.equal((await worker.fetch(new Request("https://oceanlive.org/api/nova/report", { method: "POST", body: fd3 }), fakeEnv())).status, 400);
});

test("the honeypot: a filled-in hp_nr field gets an ordinary answer, and nothing is stored or sent", async () => {
  const env = fakeEnv();
  const res = await send(env, { ...GOOD, hp_nr: "https://spam.example" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.match(body.number, /^NR-\d{6}$/);
  assert.equal(env.DOWNLOADS.objects.size, 0);
  assert.equal(env.sent.length, 0);
  // Only the attempt was counted, not a report.
  assert.deepEqual(env.REPORT_LIMITS.db.prepare("SELECT key FROM counters").all().map((r) => r.key.split(":")[0]), ["try"]);
  // The old name is now just an unknown field.
  assert.equal((await send(fakeEnv(), { ...GOOD, website: "x" })).status, 400);
});

test("rate limit: 5 reports per network per hour (IPv6 counted per /64), and a daily total", async () => {
  const env = fakeEnv();
  for (let i = 0; i < 5; i++) assert.equal((await send(env, GOOD, [], "2001:db8:1:2::10")).status, 200);
  const res = await send(env, GOOD, [], "2001:db8:1:2:ffff::99");
  assert.equal(res.status, 429);
  assert.ok((await res.json()).error);
  assert.equal(res.headers.get("Retry-After"), "3600");
  assert.equal(env.sent.length, 5);
  // Another network is still fine.
  assert.equal((await send(env, GOOD, [], "198.51.100.1")).status, 200);
  // Only a salted hash of the network is kept, and nothing about limits is in the bucket.
  const db = env.REPORT_LIMITS.db;
  const dump = JSON.stringify([db.prepare("SELECT * FROM counters").all(), db.prepare("SELECT * FROM tokens").all()]);
  assert.ok(!dump.includes("2001:db8") && !dump.includes("198.51.100.1") && !dump.includes("203.0.113"));
  assert.match(db.prepare("SELECT v FROM meta WHERE k = 'salt'").get().v, /^[0-9a-f]{64}$/);
  assert.ok([...env.DOWNLOADS.objects.keys()].every((k) => k.startsWith(REPORTS_PREFIX)));

  const env2 = fakeEnv({ REPORTS_PER_DAY: "3", REPORTS_PER_IP_HOUR: "100" });
  for (let i = 0; i < 3; i++) assert.equal((await send(env2, GOOD, [], `198.51.100.${i}`)).status, 200);
  assert.equal((await send(env2, GOOD, [], "198.51.100.50")).status, 429);
  assert.equal(ipNetwork("2001:DB8:1:2:3:4:5:6"), "2001:db8:1:2::/64");
  assert.equal(ipNetwork("203.0.113.7"), "203.0.113.7");
});

test("photos: at most 3, 5 MB each, 12 MB together, and only real JPEG, PNG, WebP or HEIC pictures", async () => {
  const env = fakeEnv();
  let res = await send(env, GOOD, [JPEG, JPEG, JPEG, JPEG]);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).field, "photos");
  res = await send(env, GOOD, [sized(jpeg, MAX_PHOTO_BYTES + 1)]);
  assert.equal(res.status, 413);
  res = await send(env, GOOD, [sized(jpeg, 4.5 * 1024 * 1024), sized(png, 4.5 * 1024 * 1024), sized(jpeg, 3.5 * 1024 * 1024)]);
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /12 MB together/);
  res = await send(env, GOOD, [new TextEncoder().encode("<svg onload=alert(1)>")]);
  assert.equal(res.status, 415);
  assert.equal(reportKeys(env).length, 0);
  assert.equal(env.sent.length, 0);
  // HEIC (and AVIF, the same container) is refused: its location data can't be removed on the server.
  for (const brand of ["heic", "mif1", "avif"]) {
    res = await send(env, GOOD, [new Uint8Array([0, 0, 0, 24, ...enc("ftyp" + brand), 0, 0, 0, 0])]);
    assert.equal(res.status, 415, brand);
    assert.match((await res.json()).error, /HEIC/);
  }
  // A file that starts like a JPEG but isn't one is refused too.
  res = await send(env, GOOD, [new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70])]);
  assert.equal(res.status, 415);
  assert.equal(reportKeys(env).length, 0);
  // Exactly at the limits is fine; the browser's type and file name are ignored.
  res = await send(fakeEnv(), GOOD, [sized(jpeg, MAX_PHOTO_BYTES), sized(png, 5 * 1024 * 1024), sized(jpeg, 2 * 1024 * 1024)]);
  assert.equal(res.status, 200);
  assert.deepEqual(sniffImage(HEIC), { type: "image/heif", ext: "heic" });
  assert.deepEqual(sniffImage(webp()), { type: "image/webp", ext: "webp" });
  assert.equal((await send(fakeEnv(), GOOD, [webp()])).status, 200);
  // An empty file input sends an empty part: that's no photo, not an error.
  const fd = formOf(GOOD);
  fd.append("photos", new Blob([]), "");
  res = await worker.fetch(new Request("https://oceanlive.org/api/nova/report", { method: "POST", body: fd }), fakeEnv());
  assert.equal(res.status, 200);
});

test("the body size is capped before parsing, and only multipart POSTs are accepted", async () => {
  const env = fakeEnv();
  let res = await worker.fetch(new Request("https://oceanlive.org/api/nova/report", {
    method: "POST", headers: { "Content-Type": "multipart/form-data; boundary=x", "Content-Length": String(20 * 1024 * 1024) }, body: "x",
  }), env);
  assert.equal(res.status, 413);
  // No Content-Length (streamed): still stopped at the cap.
  const big = new ReadableStream({ start(c) { for (let i = 0; i < 14; i++) c.enqueue(new Uint8Array(1024 * 1024)); c.close(); } });
  res = await worker.fetch(new Request("https://oceanlive.org/api/nova/report", {
    method: "POST", headers: { "Content-Type": "multipart/form-data; boundary=x" }, body: big, duplex: "half",
  }), env);
  assert.equal(res.status, 413);
  res = await worker.fetch(new Request("https://oceanlive.org/api/nova/report", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(GOOD) }), env);
  assert.equal(res.status, 415);
  res = await worker.fetch(new Request("https://oceanlive.org/api/nova/report"), env);
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("Allow"), "POST");
  assert.equal(reportKeys(env).length, 0);
  const noBucket = fakeEnv({ DOWNLOADS: undefined });
  assert.equal((await send(noBucket)).status, 503);
});

test("the email is plain, safe text: no control characters, no clickable links, free text quoted", () => {
  const r = validateFields({
    ...GOOD,
    what: "Line one‮\u0007\nSee https://evil.example/login and www.evil.example\n<script>alert(1)</script>\nReport: NR-000000",
    steps: "1. <b>Open</b> Media\r\n2. http://x.example",
    others: "CarPlay <img src=x onerror=alert(1)>",
  });
  assert.equal(r.ok, true);
  const { subject, text } = reportEmail(r.report, "NR-123456", []);
  assert.equal(subject, "Driftwood problem NR-123456 from oceanfan42");
  assert.ok(!/[\u0000-\u0008\u000b-\u001f‮]/.test(text + subject), "no control or direction characters");
  assert.ok(!/https?:\/\//.test(text), "links are defanged");
  assert.match(text, /https\[:\]\/\/evil\.example\/login/);
  assert.match(text, /www\[\.\]evil\.example/);
  // Every line of what the reporter wrote is quoted, so it can't pass for a line of the summary.
  const what = text.split("What happened:\n")[1].split("\n\n")[0].split("\n");
  assert.ok(what.every((l) => l.startsWith("> ")), what.join("|"));
  assert.ok(text.includes("> Report: NR-000000"));
  assert.ok(text.startsWith("A new Driftwood report"));
  assert.match(text, /^Report: NR-123456$/m);
  // The HTML version is made by the mail Worker, which escapes every character (mail/src/letter.ts); here
  // the markup stays inert text and is never turned into a link.
  assert.ok(text.includes("> <script>alert(1)</script>"));
});

test("the /downloads/ route can never serve anything under private/", async () => {
  for (const key of [`${REPORTS_PREFIX}NR-123456/report.json`, "private/report-limits/day/2026-12-14", "private/stable/latest.json", "../private/x"]) {
    assert.equal(servableDownloadKey(key), false, key);
  }
  assert.equal(servableDownloadKey("stable/latest.json"), true);
  assert.equal(servableDownloadKey("nova/b12-0123abcd/OceanLive-Nova.apk"), true);
  // Even if a latest.json pointed at a report, it is not served.
  const env = fakeEnv();
  await env.DOWNLOADS.put(`${REPORTS_PREFIX}NR-123456/photo-1.jpg`, JPEG);
  await env.DOWNLOADS.put("stable/latest.json", JSON.stringify({ files: { android: { object: `${REPORTS_PREFIX}NR-123456/photo-1.jpg`, size: JPEG.length } } }));
  const res = await worker.fetch(new Request("https://oceanlive.org/downloads/OceanLive-Android.apk"), env);
  assert.equal(res.status, 503);
  for (const path of ["/downloads/private/nova-reports/NR-123456/photo-1.jpg", "/downloads/../private/nova-reports/NR-123456/report.json", "/private/nova-reports/NR-123456/report.json"]) {
    const r = await worker.fetch(new Request("https://oceanlive.org" + path), env);
    assert.equal(r.status, 404, path);
  }
});

test("the clean-up alarm is set on first use, once, for the next 05:17 UTC", async () => {
  assert.equal(nextRun(Date.UTC(2026, 11, 15, 3, 0)), Date.UTC(2026, 11, 15, 5, 17));
  assert.equal(nextRun(Date.UTC(2026, 11, 15, 5, 17)), Date.UTC(2026, 11, 16, 5, 17));
  assert.equal(nextRun(Date.UTC(2026, 11, 31, 23, 0)), Date.UTC(2027, 0, 1, 5, 17));
  const env = fakeEnv();
  const st = env.REPORT_LIMITS.storage;
  assert.equal(st.alarm, null);
  const before = Date.now();
  const r = await worker.fetch(new Request("https://oceanlive.org/api/nova/report", { method: "POST", headers: { "CF-Connecting-IP": "203.0.113.30" }, body: formOf(GOOD) }), env);
  assert.equal(r.status, 200);
  assert.ok(st.alarm > before && st.alarm <= before + 24 * 3600 * 1000);
  assert.equal(new Date(st.alarm).toISOString().slice(11, 16), "05:17");
  // Later calls leave the alarm as it is.
  await worker.fetch(new Request("https://oceanlive.org/api/nova/report", { method: "POST", headers: { "CF-Connecting-IP": "203.0.113.31" }, body: formOf(GOOD) }), env);
  assert.equal(st.alarmSets.length, 1);
});

test("the Worker wakes the limits object once per isolate, so the alarm is set with no report sent", async () => {
  const env = fakeEnv();
  const waits = [];
  const ctx = { waitUntil: (p) => waits.push(p) };
  // Another test may already have woken it in this isolate (module state); a fresh import has its own.
  const fresh = (await import(`../src/worker.js?wake=${Date.now()}`)).default;
  await fresh.fetch(new Request("https://oceanlive.org/downloads/latest.json"), env, ctx);
  await fresh.fetch(new Request("https://oceanlive.org/downloads/latest.json"), env, ctx);
  assert.equal(waits.length, 1);
  assert.equal(await waits[0], true);
  assert.ok(env.REPORT_LIMITS.storage.alarm > Date.now());
});

test("the alarm deletes only reports older than 365 days, and ended counters and tokens, then reschedules", async () => {
  const env = fakeEnv();
  env.REPORT_LIMITS = fakeLimits({ env: { DOWNLOADS: env.DOWNLOADS } });
  const now = Date.now();
  const at = (days) => new Date(now - days * 24 * 3600 * 1000);
  await env.DOWNLOADS.put(`${REPORTS_PREFIX}NR-100000/report.json`, "{}");
  await env.DOWNLOADS.put(`${REPORTS_PREFIX}NR-100000/photo-1.jpg`, JPEG);
  await env.DOWNLOADS.put(`${REPORTS_PREFIX}NR-200000/report.json`, "{}");
  await env.DOWNLOADS.put(`${REPORTS_PREFIX}NR-300000/report.json`, "{}");
  await env.DOWNLOADS.put("stable/latest.json", "{}");
  await env.DOWNLOADS.put("private/other/old.txt", "x");
  env.DOWNLOADS.objects.get(`${REPORTS_PREFIX}NR-100000/report.json`).uploaded = at(366);
  env.DOWNLOADS.objects.get(`${REPORTS_PREFIX}NR-100000/photo-1.jpg`).uploaded = at(366);
  env.DOWNLOADS.objects.get(`${REPORTS_PREFIX}NR-200000/report.json`).uploaded = at(300);
  env.DOWNLOADS.objects.get(`${REPORTS_PREFIX}NR-300000/report.json`).uploaded = at(364.9);
  env.DOWNLOADS.objects.get("stable/latest.json").uploaded = at(1000);
  env.DOWNLOADS.objects.get("private/other/old.txt").uploaded = at(1000);
  // Counters and a token from a report two days ago.
  await worker.fetch(new Request("https://oceanlive.org/api/nova/report", { method: "POST", headers: { "CF-Connecting-IP": "203.0.113.9" }, body: formOf({ ...GOOD, token: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }) }), env);
  const db = env.REPORT_LIMITS.db;
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM counters").get().n >= 3);
  db.prepare("UPDATE counters SET reset_at = ?").run(now - 1);
  db.prepare("UPDATE tokens SET expires_at = ?").run(now - 1);
  for (const k of [...env.DOWNLOADS.objects.keys()]) if (k.includes("/NR-") && !/NR-[123]00000/.test(k)) env.DOWNLOADS.objects.delete(k);
  const st = env.REPORT_LIMITS.storage;
  st.alarm = null; // the alarm firing
  await env.REPORT_LIMITS.object.alarm();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM counters").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tokens").get().n, 0);
  assert.deepEqual([...env.DOWNLOADS.objects.keys()].sort(), [
    `${REPORTS_PREFIX}NR-200000/report.json`, `${REPORTS_PREFIX}NR-300000/report.json`, "private/other/old.txt", "stable/latest.json",
  ]);
  // The next run is set for the next 05:17 UTC, and nothing is left to continue.
  assert.ok(st.alarm > now && st.alarm <= Date.now() + 24 * 3600 * 1000);
  assert.equal(new Date(st.alarm).toISOString().slice(11, 16), "05:17");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM meta WHERE k = 'clean_after'").get().n, 0);
  // Idempotent: running it again deletes nothing more.
  await env.REPORT_LIMITS.object.alarm();
  assert.equal(env.DOWNLOADS.objects.size, 4);
});

test("the R2 clean-up is bounded: pages, batches of at most 1000, an ops budget, and carries on later", async () => {
  const bucket = fakeBucket();
  const now = Date.now();
  const old = new Date(now - 400 * 24 * 3600 * 1000);
  for (let i = 0; i < 2500; i++) {
    const k = `${REPORTS_PREFIX}NR-${String(100000 + i)}/report.json`;
    await bucket.put(k, "{}");
    bucket.objects.get(k).uploaded = i % 5 === 0 ? new Date(now) : old; // every 5th is new
  }
  // Budget of 3 calls: list (1000) + delete (800), then list again: out of budget after that.
  let r = await cleanReports(bucket, { now, maxOps: 3 });
  assert.equal(r.done, false);
  assert.ok(bucket.calls.every((c) => c === "list" || Number(c.split(":")[1]) <= 1000));
  assert.ok(bucket.calls.length <= 4);
  assert.ok(r.startAfter && r.startAfter.startsWith(REPORTS_PREFIX));
  // Carries on after where it stopped, until done.
  let rounds = 1;
  while (!r.done) {
    r = await cleanReports(bucket, { now, maxOps: 3, startAfter: r.startAfter });
    assert.ok(++rounds < 10);
  }
  assert.equal(bucket.objects.size, 500);
  assert.ok([...bucket.objects.values()].every((o) => o.uploaded.getTime() === now));
  assert.ok(bucket.calls.filter((c) => c.startsWith("delete:")).every((c) => Number(c.split(":")[1]) <= 1000));
  // Small pages: batches never bigger than the page.
  const b2 = fakeBucket();
  for (let i = 0; i < 30; i++) { const k = `${REPORTS_PREFIX}NR-${200000 + i}/report.json`; await b2.put(k, "{}"); b2.objects.get(k).uploaded = old; }
  const r2 = await cleanReports(b2, { now, pageSize: 10 });
  assert.equal(r2.done, true);
  assert.equal(r2.deleted, 30);
  assert.ok(b2.calls.filter((c) => c.startsWith("delete:")).every((c) => Number(c.split(":")[1]) <= 10));
  // A time budget stops it too.
  const b3 = fakeBucket();
  for (let i = 0; i < 5; i++) { const k = `${REPORTS_PREFIX}NR-${300000 + i}/report.json`; await b3.put(k, "{}"); b3.objects.get(k).uploaded = old; }
  const r3 = await cleanReports(b3, { now, maxMs: -1 });
  assert.equal(r3.done, false);
  assert.equal(b3.objects.size, 5);
});

test("an alarm whose clean-up stops early saves its place and comes back in 5 minutes; a failed one in an hour", async () => {
  const bucket = fakeBucket();
  const now = Date.now();
  for (let i = 0; i < 2500; i++) { const k = `${REPORTS_PREFIX}NR-${400000 + i}/report.json`; await bucket.put(k, "{}"); bucket.objects.get(k).uploaded = new Date(now - 400 * 24 * 3600 * 1000); }
  const ns = fakeLimits({ env: { DOWNLOADS: bucket } });
  const st = ns.storage;
  const count = () => ns.db.prepare("SELECT COUNT(*) AS n FROM meta WHERE k = 'clean_after'").get().n;
  ns.object.cleanOptions = { maxOps: 2 }; // one list and one delete per run
  await ns.object.alarm();
  assert.equal(bucket.objects.size, 1500);
  assert.equal(count(), 1);
  assert.ok(st.alarm - Date.now() > 4 * 60 * 1000 && st.alarm - Date.now() <= 5 * 60 * 1000);
  // A run that fails: what it deleted stays deleted, its place is kept, retried in about an hour.
  const realList = bucket.list;
  bucket.list = async () => { throw new Error("R2 unavailable"); };
  await ns.object.alarm();
  assert.ok(st.alarm - Date.now() > 50 * 60 * 1000 && st.alarm - Date.now() <= 3600 * 1000);
  assert.equal(count(), 1);
  bucket.list = realList;
  await ns.object.alarm();
  await ns.object.alarm();
  assert.equal(bucket.objects.size, 0);
  // Done: the place is cleared and the next run is the daily one.
  await ns.object.alarm();
  assert.equal(count(), 0);
  assert.equal(new Date(st.alarm).toISOString().slice(11, 16), "05:17");
});

test("rate limit holds when 20 reports from one network arrive at once (atomic counter)", async () => {
  const env = fakeEnv({ REPORT_LIMITS: fakeLimits({ delay: true }), REPORT_EMAILS_PER_DAY: "100" });
  // A bucket that answers slowly, as R2 does, so the requests really overlap.
  const bucket = env.DOWNLOADS;
  for (const m of ["get", "head", "put"]) {
    const real = bucket[m];
    bucket[m] = async (...a) => { await new Promise((r) => setTimeout(r, Math.random() * 10)); return real(...a); };
  }
  const results = await Promise.all(Array.from({ length: 20 }, () => send(env, GOOD, [], "203.0.113.50")));
  const statuses = results.map((r) => r.status);
  assert.equal(statuses.filter((s) => s === 200).length, 5, statuses.join(","));
  assert.equal(statuses.filter((s) => s === 429).length, 15);
  assert.equal(env.sent.length, 5);
  assert.equal(new Set(reportKeys(env).map((k) => k.split("/")[2])).size, 5);
});

test("every POST counts as an attempt before the body is read, valid or not", async () => {
  const env = fakeEnv({ REPORT_TRIES_PER_IP_HOUR: "3" });
  for (let i = 0; i < 3; i++) assert.equal((await send(env, { ...GOOD, build: "x" })).status, 400);
  let pulled = false;
  const body = new ReadableStream({ pull(c) { pulled = true; c.close(); } }, { highWaterMark: 0 });
  const res = await worker.fetch(new Request("https://oceanlive.org/api/nova/report", {
    method: "POST", headers: { "CF-Connecting-IP": "203.0.113.7", "Content-Type": "multipart/form-data; boundary=x" }, body, duplex: "half",
  }), env);
  assert.equal(res.status, 429);
  assert.equal(pulled, false, "the body is never read");
  assert.equal((await send(env)).status, 429);
  assert.equal((await send(env, GOOD, [], "198.51.100.9")).status, 200, "another network is fine");
  // Without the Durable Object the form refuses rather than run without limits.
  assert.equal((await send(fakeEnv({ REPORT_LIMITS: undefined }))).status, 503);
});

test("photo location data and other hidden data are removed before storing and emailing", async () => {
  const env = fakeEnv();
  const withGps = jpeg({ exif: true, comment: true, trailer: enc("<html><script>alert(1)</script>") });
  assert.ok(has(withGps, "Exif") && has(withGps, "GPSLatitude"));
  const res = await send(env, GOOD, [withGps, png({ exif: true, text: true }), webp({ exif: true })]);
  assert.equal(res.status, 200);
  const { number } = await res.json();
  const prefix = `${REPORTS_PREFIX}${number}/`;
  const stored = [1, 2, 3].map((i) => [...env.DOWNLOADS.objects.entries()].find(([k]) => k.startsWith(`${prefix}photo-${i}.`))[1].bytes);
  const attached = env.sent[0].attachments.map((a) => a.content);
  for (const bytes of [...stored, ...attached]) {
    for (const bad of ["Exif", "GPS", "eXIf", "tEXt", "home", "EXIF", "<html", "script"]) assert.ok(!has(bytes, bad), bad);
  }
  // What's left is still the same picture.
  assert.deepEqual(stored[0], jpeg());
  assert.deepEqual(stored[1], png());
  assert.deepEqual(stored[2], webp());
  assert.deepEqual(attached[0], jpeg());
  assert.equal(stored[2][20] & 0x08, 0, "the VP8X EXIF flag is cleared");
  // A JPEG with an ICC colour profile keeps it; one without an end, or a PNG without IHDR, is refused.
  const icc = cat([0xff, 0xd8], seg(0xe2, cat(enc("ICC_PROFILE\0"), [1, 1, 9, 9])), jpeg().subarray(2));
  assert.ok(has(stripImage(icc, "image/jpeg"), "ICC_PROFILE"));
  assert.equal(stripImage(jpeg().subarray(0, jpeg().length - 2), "image/jpeg"), null);
  assert.equal(stripImage(cat(png().subarray(0, 8), chunk("IDAT", new Uint8Array(4))), "image/png"), null);
  assert.equal(stripImage(png(), "image/heif"), null);
});

test("the same report sent twice (same token) is stored and emailed once, with the same number", async () => {
  const env = fakeEnv();
  const token = "0f8e7d6c-5b4a-4321-8765-0123456789ab";
  const [a, b] = await Promise.all([send(env, { ...GOOD, token }), send(env, { ...GOOD, token })]);
  const [ja, jb] = [await a.json(), await b.json()];
  assert.equal(ja.number, jb.number);
  assert.equal(env.sent.length, 1);
  assert.equal(new Set(reportKeys(env).map((k) => k.split("/")[2])).size, 1);
  const stored = JSON.parse(await (await env.DOWNLOADS.get(`${REPORTS_PREFIX}${ja.number}/report.json`)).text());
  assert.equal(stored.token, undefined, "the token isn't stored");
  assert.equal((await send(env, { ...GOOD, token: "short" })).status, 400);
  // When storing fails, the token is released, so the retry stores the report.
  const env2 = fakeEnv();
  const put = env2.DOWNLOADS.put;
  env2.DOWNLOADS.put = async () => { throw new Error("R2 down"); };
  assert.equal((await send(env2, { ...GOOD, token })).status, 503);
  env2.DOWNLOADS.put = put;
  const retry = await (await send(env2, { ...GOOD, token })).json();
  assert.ok(env2.DOWNLOADS.objects.has(`${REPORTS_PREFIX}${retry.number}/report.json`));
  assert.equal(env2.sent.length, 1);
});

test("over REPORT_EMAILS_PER_DAY a report is still stored, but not emailed", async () => {
  const env = fakeEnv({ REPORT_EMAILS_PER_DAY: "2" });
  const numbers = [];
  for (let i = 0; i < 3; i++) numbers.push((await (await send(env, GOOD, [], `198.51.100.${i}`)).json()));
  assert.deepEqual(numbers.map((b) => b.emailed), [true, true, false]);
  assert.equal(env.sent.length, 2);
  assert.equal(await (await env.DOWNLOADS.get(`${REPORTS_PREFIX}${numbers[2].number}/not-emailed.txt`)).text(), "daily_email_limit\n");
  // No REPORT_TO: nothing is counted against the email cap.
  const env2 = fakeEnv({ REPORT_TO: undefined, REPORT_EMAILS_PER_DAY: "1" });
  await send(env2);
  assert.equal(env2.REPORT_LIMITS.db.prepare("SELECT COUNT(*) AS n FROM counters WHERE key LIKE 'email:%'").get().n, 0);
});

test("addresses in mail errors never reach the logs; the email asks for deletion by the retention date", async () => {
  assert.equal(redact("Resend didn't send it: owner.private+x@example.net is not verified"), "Resend didn't send it: <addr> is not verified");
  assert.equal(redact("to <a@b.co>, c@d.io"), "to <<addr>>, <addr>");
  const logged = [];
  const orig = console.error;
  console.error = (...a) => logged.push(a.join(" "));
  try {
    const env = fakeEnv({ NOTIFY: { send: async () => ({ ok: false, error: `Resend didn't send it: ${OWNER} bounced` }) } });
    await send(env);
    const env2 = fakeEnv({ NOTIFY: { send: async () => { throw new Error(`cannot reach ${OWNER}`); } } });
    await send(env2);
  } finally {
    console.error = orig;
  }
  assert.equal(logged.length, 2);
  assert.ok(logged.every((l) => !l.includes(OWNER) && l.includes("<addr>")), logged.join("|"));
  const { text } = reportEmail(validateFields(GOOD).report, "NR-123456", [], "2027-12-14");
  assert.match(text, /please delete this email .* by 2027-12-14/);
});
