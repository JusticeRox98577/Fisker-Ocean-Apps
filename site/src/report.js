// The Driftwood report form (oceanlive.org/driftwood/report; Driftwood was called Nova): owners of the Ocean
// send a problem, idea or question about Driftwood, the launcher on the car's centre screen. Each report is stored privately in R2 and emailed to
// the project owner. It replaced the public GitHub issue form, so photos of a car's screen are not public.
//
//   POST /api/nova/report   (the old name stays: it's an API path) multipart/form-data (the fields in FIELDS, plus up to 3 "photos")
//                           -> 200 {ok:true, number:"NR-123456", emailed:true|false}
//                           -> 4xx {error:"...", field?:"<name>"}
//
// Storage: the DOWNLOADS bucket (ocean-live-downloads), under PRIVATE_PREFIX. That bucket has no public
// r2.dev address and no custom domain; the only way in from the internet is src/worker.js's /downloads/
// route, which serves only <channel>/latest.json and the APK objects it names, and refuses any key under
// "private/" (servableDownloadKey) as a second lock.
//   private/nova-reports/NR-123456/report.json    the answers (no IP address)
//   private/nova-reports/NR-123456/photo-1.jpg    the photos, with their hidden data (Exif, GPS) removed
// Reports are deleted after REPORT_RETENTION_DAYS (365) by cleanReports(), which the ReportLimits Durable
// Object runs from its daily alarm (src/report-limits.js; there is no cron).
//
// Limits and duplicates: the ReportLimits Durable Object (src/report-limits.js, binding REPORT_LIMITS),
// which counts atomically. Before the body is read: every POST counts as an attempt for its network
// (REPORT_TRIES_PER_IP_HOUR), and a network or day already at its report limit is refused. After the
// checks: the report counts (REPORTS_PER_IP_HOUR, REPORTS_PER_DAY), and so does its email
// (REPORT_EMAILS_PER_DAY; over it the report is stored but not emailed, so form spam can't use up the
// mail Worker's daily sending budget that hardware sign-in emails need). The page sends a random token
// per report, so a retry after a dropped connection gets the same number instead of a second report.
//
// Email: through the mail Worker's Notify entry point (mail/src/notify.ts, bound as NOTIFY), from
// REPORT_FROM (a mailbox in webmail, default nova@oceanlive.org) to the secret REPORT_TO. The owner's
// address is only ever in that secret, never in this repository. No REPORT_TO (or no NOTIFY binding, or
// the mail Worker refuses): the report is still stored, and the reporter still gets the number.
//
// Plain JS, no dependencies. Tested by tools/report.test.mjs (node --test).

import { stripImage } from "./image-clean.js";

export const REPORT_PATH = "/api/nova/report";
export const PRIVATE_PREFIX = "private/";
export const REPORTS_PREFIX = "private/nova-reports/";
export const REPORT_RETENTION_DAYS = 365;

export const MAX_PHOTOS = 3;
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const MAX_PHOTOS_BYTES = 12 * 1024 * 1024;
// The photos plus every text field at its longest, plus multipart overhead.
export const MAX_BODY = MAX_PHOTOS_BYTES + 256 * 1024;

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

const KINDS = { problem: "Something doesn't work", idea: "Idea or request", question: "Question" };
const VERSIONS = { "2.0": "2.0 (public)", "1.0.0": "1.0.0", "0.1.x": "0.1.x (test build)", unsure: "Not sure" };
const OS_VERSIONS = { "2.1": "2.1", "2.2": "2.2", "2.2.3": "2.2.3", "2.5": "2.5", "2.5.2": "2.5.2", "2.6": "2.6", "2.6.1": "2.6.1", "2.7": "2.7", other: "Other or not sure" };
const INSTALLED = {
  adb: "adb from a computer",
  coastplay: "CoastPlay",
  autokit: "AutoKit",
  usb_key: "Driftwood Setup USB key / Driftwood Shell",
  switch: "Moved automatically from a test build (Driftwood Switch)",
  someone_else: "Someone else installed it",
  unsure: "Not sure",
};

// Where Driftwood runs, and where it reads the car (both optional).
const PLATFORMS = { centre_screen: "Centre screen", ai_box: "AI box", pulse: "Pulse", harbor: "Driftwood Harbor" };
const SOURCES = { both: "Both (recommended): head unit and OBD adapter", head_unit: "Head unit", obd: "OBD adapter", demo: "Demo car" };

const choice = (map, label, required = true) => ({ type: "choice", map, label, required });
const line = (max, label, extra = {}) => ({ type: "line", max, label, ...extra });
const multi = (max, label, extra = {}) => ({ type: "text", max, label, ...extra });

// Every field the form may send. Anything else is refused. `token` (a random id the page makes per report)
// and the honeypot are not stored.
export const FIELDS = {
  discord: line(40, "Discord username", { required: true, min: 2, pattern: /^[\p{L}\p{N}_.#-]+$/u, hint: "letters, numbers, dots and underscores" }),
  kind: choice(KINDS, "What kind of report"),
  version: choice(VERSIONS, "Driftwood version"),
  build: line(7, "Build number", { required: true, pattern: /^\d+$/, hint: "only digits, like 72" }),
  os: choice(OS_VERSIONS, "Car software version"),
  icc_app: line(100, "ICC app string", { pattern: /^[\w.+\- ]+$/, hint: "letters, numbers, dots and dashes" }),
  installed: choice(INSTALLED, "How Driftwood was installed"),
  platform: choice(PLATFORMS, "Where Driftwood runs", false),
  source: choice(SOURCES, "Car data", false),
  others: line(300, "Other apps"),
  feedback_no: line(20, "Feedback number", { pattern: /^[\w#-]+$/, hint: "letters, numbers and dashes" }),
  what: multi(5000, "What happened", { required: true, min: 10 }),
  steps: multi(3000, "How to make it happen again"),
  email: line(254, "Email for replies"),
  token: line(40, "Form token", { pattern: /^[A-Za-z0-9-]{16,40}$/, hint: "letters, numbers and dashes" }),
  // The honeypot. Named so browsers and password managers don't fill it in (unlike "website").
  hp_nr: { type: "honeypot" },
};
export const HONEYPOT = "hp_nr";
const PHOTO_FIELD = "photos";

const API_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};
function json(data, status, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...API_HEADERS, "Content-Type": "application/json; charset=utf-8", ...extra } });
}
const bad = (error, field, status = 400) => json(field ? { error, field } : { error }, status);

// Control characters and the invisible direction marks that can make text read differently from what it is.
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;
export const cleanText = (s) => String(s).replace(/\r\n?/g, "\n").replace(CONTROLS, "").trim();
export const cleanLine = (s) => cleanText(s).replace(/[\n\t]+/g, " ").replace(/ {2,}/g, " ");
export const isValidEmail = (a) => a.length <= 254 && /^[^\s@<>()",;:\[\]\\]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(a);

/** Checks the text fields: {ok:true, report} or {ok:false, error, field}. Lengths count characters. */
export function validateFields(raw) {
  const report = {};
  for (const [name, spec] of Object.entries(FIELDS)) {
    if (spec.type === "honeypot") continue;
    const given = raw[name] ?? "";
    let v = spec.type === "text" ? cleanText(given) : cleanLine(given);
    if (name === "discord") v = v.replace(/^@/, "");
    const length = [...v].length;
    if (!v) {
      if (spec.required) return { ok: false, field: name, error: spec.type === "choice" ? `Choose an answer for "${spec.label}".` : `Fill in "${spec.label}".` };
      report[name] = "";
      continue;
    }
    if (spec.type === "choice") {
      if (!Object.hasOwn(spec.map, v)) return { ok: false, field: name, error: `Choose one of the answers for "${spec.label}".` };
    } else {
      if (length > spec.max) return { ok: false, field: name, error: `"${spec.label}" is too long (at most ${spec.max} characters).` };
      if (spec.min && length < spec.min) return { ok: false, field: name, error: `"${spec.label}" is too short (at least ${spec.min} characters).` };
      if (spec.pattern && !spec.pattern.test(v)) return { ok: false, field: name, error: `"${spec.label}" can only have ${spec.hint}.` };
    }
    report[name] = v;
  }
  if (report.email && !isValidEmail(report.email)) return { ok: false, field: "email", error: "Check the email address, or leave it empty." };
  return { ok: true, report };
}

/** The photo's real type from its first bytes (what the browser says is ignored): {type, ext} or null. */
// HEIC/HEIF (and AVIF, which shares the container) is recognised only to refuse it with a helpful message:
// its location data can't be removed here. The page turns HEIC into JPEG first where the browser can.
export function sniffImage(b) {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: "image/jpeg", ext: "jpg" };
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return { type: "image/png", ext: "png" };
  const ascii = (from, to) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { type: "image/webp", ext: "webp" };
  if (b.length >= 12 && ascii(4, 8) === "ftyp") return { type: "image/heif", ext: "heic" };
  return null;
}

/** The body, read up to MAX_BODY bytes: an ArrayBuffer, or null when it is larger. */
async function readCapped(request) {
  if (!request.body) return new ArrayBuffer(0);
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out.buffer;
}

/** The network a report comes from: an IPv4 address as is, an IPv6 address cut to its /64 (as the mail Worker counts). */
export function ipNetwork(ip) {
  const s = String(ip).trim().toLowerCase().split("%")[0];
  if (!s.includes(":")) return s;
  const parts = s.split("::");
  if (parts.length > 2) return s;
  const head = parts[0] ? parts[0].split(":") : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  if (tail.some((g) => g.includes("."))) return s;
  const groups = parts.length === 2 ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail] : head;
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return s;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}

const num = (v, fallback) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback);

/** One call to the ReportLimits Durable Object (src/report-limits.js). Throws when it can't answer. */
async function limits(env, body) {
  const ns = env.REPORT_LIMITS;
  if (!ns || typeof ns.idFromName !== "function") throw new Error("no REPORT_LIMITS binding");
  const res = await ns.get(ns.idFromName("nova-reports")).fetch("https://report-limits/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => null);
  if (!res.ok || !out || out.error) throw new Error(`report limits: ${res.status} ${out && out.error ? out.error : ""}`);
  return out;
}

/**
 * Makes sure the ReportLimits Durable Object has its daily clean-up alarm set (every call to it does that;
 * this one does nothing else). src/worker.js sends it once per isolate, so the alarm gets set after a
 * deploy even if no report is sent. Never throws.
 */
export async function wakeReportLimits(env) {
  if (!env || !env.REPORT_LIMITS) return false;
  try {
    await limits(env, { op: "wake" });
    return true;
  } catch (e) {
    console.error("nova report limits wake failed", e instanceof Error ? e.message : e);
    return false;
  }
}

function caps(env) {
  const ipMax = num(env.REPORTS_PER_IP_HOUR, 5);
  return {
    tryMax: num(env.REPORT_TRIES_PER_IP_HOUR, ipMax * 4),
    ipMax,
    dayMax: num(env.REPORTS_PER_DAY, 100),
    emailMax: num(env.REPORT_EMAILS_PER_DAY, 20),
  };
}

const LIMITED = {
  network: "You've sent several reports in a short time. Please try again in an hour.",
  day: "The report form has had a lot of reports today. Please try again tomorrow, or ask on Discord.",
};
const limited = (which) => json({ error: LIMITED[which] || LIMITED.network }, 429, { "Retry-After": "3600" });

// Error text from the mail Worker can contain addresses (Resend names the recipient when it refuses
// one). REPORT_TO must never reach the logs, so every address is blanked out.
export const redact = (s) => String(s ?? "").replace(/[^\s@<>()"',;:]+@[^\s@<>()"',;:]+/g, "<addr>").slice(0, 300);

function reportNumber() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 900000 + 100000;
  return `NR-${n}`;
}

// Links in what the reporter wrote are written so they can't be clicked in the email (no phishing buttons).
const defang = (s) => s.replace(/\b(https?|ftp):\/\//gi, "$1[:]//").replace(/\bwww\./gi, "www[.]");
// Free text goes in as a quote ("> "), so it can never pass for a line of the summary around it.
const quote = (s) => defang(s).split("\n").map((l) => `> ${l}`).join("\n");

/**
 * The email for the owner: {subject, text}. Plain text only: control and direction characters are removed,
 * links are defanged and free text is quoted. The mail Worker builds the HTML version from this text and
 * escapes every character there (mail/src/letter.ts), so nothing the reporter typed can become markup.
 */
export function reportEmail(r, number, photos, deleteAfter = "") {
  const one = (s) => defang(cleanLine(s));
  const subject = `Driftwood ${r.kind === "problem" ? "problem" : r.kind === "idea" ? "idea" : "question"} ${number} from ${one(r.discord)}`.slice(0, 200);
  const rows = [
    ["Report", number],
    ["Discord", r.discord],
    ["Kind", KINDS[r.kind]],
    ["Driftwood", `${VERSIONS[r.version]}, build ${r.build}`],
    ["Car OS", OS_VERSIONS[r.os]],
    ["Installed with", INSTALLED[r.installed]],
    ["Runs on", PLATFORMS[r.platform]],
    ["Car data", SOURCES[r.source]],
    ["ICC app", r.icc_app],
    ["Other apps", r.others],
    ["Feedback number", r.feedback_no],
    ["Reply to", r.email || "(no email given: reply on Discord)"],
    ["Photos", photos.length ? `${photos.length} attached` : "none"],
  ].filter(([, v]) => v);
  const text = [
    `A new Driftwood report from the form on oceanlive.org/driftwood/report.`,
    rows.map(([k, v]) => `${k}: ${one(v)}`).join("\n"),
    `What happened:\n${quote(r.what)}`,
    r.steps ? `How to make it happen again:\n${quote(r.steps)}` : "",
    `It's stored privately as ${REPORTS_PREFIX}${number}/ in the ocean-live-downloads bucket and deleted automatically after ${REPORT_RETENTION_DAYS} days.`,
    `Privacy policy: please delete this email (and its copy in the sender's Sent folder) by ${deleteAfter || `${REPORT_RETENTION_DAYS} days from now`}. Hidden photo data (location, camera) was removed before it was sent.`,
  ].filter(Boolean).join("\n\n");
  return { subject, text };
}

function emailTo(env) {
  const to = String(env.REPORT_TO || "").trim();
  return to && isValidEmail(to) ? to : "";
}

async function sendReport(env, report, number, photos, deleteAfter) {
  const to = emailTo(env);
  if (!to) return "not_configured";
  if (!env.NOTIFY || typeof env.NOTIFY.send !== "function") return "no_mail_service";
  const { subject, text } = reportEmail(report, number, photos, deleteAfter);
  try {
    const r = await env.NOTIFY.send({
      from: env.REPORT_FROM || "nova@oceanlive.org",
      to,
      subject,
      text,
      label: "Driftwood report",
      ...(report.email ? { replyTo: report.email } : {}),
      ...(photos.length ? { attachments: photos.map((p) => ({ filename: p.name, contentType: p.type, content: p.bytes })) } : {}),
    });
    if (r && r.ok) return "sent";
    console.error("nova report email refused", number, redact(r && r.error));
    return "refused";
  } catch (e) {
    console.error("nova report email failed", number, redact(e instanceof Error ? e.message : e));
    return "failed";
  }
}

export async function handleReport(request, env, now = Date.now()) {
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405, { Allow: "POST" });
  if (!env.DOWNLOADS) return bad("The report form isn't available right now. Please try again later, or ask on Discord.", undefined, 503);
  const type = request.headers.get("Content-Type") || "";
  if (!/^multipart\/form-data\s*;/i.test(type)) return bad("Send the report with the form on oceanlive.org/driftwood/report.", undefined, 415);
  if (Number(request.headers.get("Content-Length") || 0) > MAX_BODY) return bad("The report is too large. Photos can be 12 MB together.", PHOTO_FIELD, 413);

  // Limits first, before the body is read: every POST counts as an attempt for its network, and a
  // network or day already at its report limit is refused without reading or parsing anything.
  const cap = caps(env);
  const ip = request.headers.get("CF-Connecting-IP");
  const network = ip ? ipNetwork(ip) : "";
  if (!network) console.warn("nova report without CF-Connecting-IP; per-network limit skipped");
  try {
    const pre = await limits(env, { op: "check", network, now, tryMax: cap.tryMax, ipMax: cap.ipMax, dayMax: cap.dayMax });
    if (pre.limited) return limited(pre.limited);
  } catch (e) {
    console.error("nova report limit check failed", e instanceof Error ? e.message : e);
    return bad("The report form isn't available right now. Please try again later.", undefined, 503);
  }

  const body = await readCapped(request);
  if (!body) return bad("The report is too large. Photos can be 12 MB together.", PHOTO_FIELD, 413);

  let form;
  try {
    form = await new Response(body, { headers: { "Content-Type": type } }).formData();
  } catch {
    return bad("The report didn't arrive in one piece. Please try again.");
  }

  const raw = {};
  const files = [];
  for (const [name, value] of form.entries()) {
    if (name === PHOTO_FIELD) {
      // An empty file input sends an empty part (which some parsers read as an empty string): no photo.
      if (typeof value === "string") {
        if (value) return bad("Photos must be files.", PHOTO_FIELD);
        continue;
      }
      if (value.size) files.push(value);
      continue;
    }
    if (!Object.hasOwn(FIELDS, name)) return bad("The report has a field this form doesn't know. Please reload the page and try again.");
    if (typeof value !== "string") return bad(`"${FIELDS[name].label || name}" must be text.`, name);
    if (Object.hasOwn(raw, name)) return bad("The report has a field twice. Please reload the page and try again.", name);
    raw[name] = value;
  }

  // The honeypot: people never see it. A bot that fills it in gets an ordinary answer, and nothing is kept
  // or sent. Logged (no details) so a real person caught by it would show up in the Worker's logs.
  if (raw[HONEYPOT]) {
    console.log("nova report honeypot hit");
    return json({ ok: true, number: reportNumber(), emailed: false }, 200);
  }

  const v = validateFields(raw);
  if (!v.ok) return bad(v.error, v.field);
  const { token, ...report } = v.report;

  if (files.length > MAX_PHOTOS) return bad(`At most ${MAX_PHOTOS} photos.`, PHOTO_FIELD);
  const photos = [];
  let total = 0;
  for (const f of files) {
    if (f.size > MAX_PHOTO_BYTES) return bad("Each photo can be at most 5 MB.", PHOTO_FIELD, 413);
    total += f.size;
    if (total > MAX_PHOTOS_BYTES) return bad("The photos can be at most 12 MB together.", PHOTO_FIELD, 413);
    const sent = new Uint8Array(await f.arrayBuffer());
    const kind = sniffImage(sent);
    if (!kind) return bad("Photos must be JPEG, PNG or WebP pictures.", PHOTO_FIELD, 415);
    if (kind.type === "image/heif") {
      return bad("HEIC photos can't be sent here. Please send a screenshot, or the photo as a JPEG.", PHOTO_FIELD, 415);
    }
    // The photo's hidden data (Exif with the GPS position, XMP, comments, anything after the picture) is
    // removed here, so it's never stored or emailed.
    const bytes = stripImage(sent, kind.type);
    if (!bytes) return bad("One of the photos couldn't be read. Please try another picture or a screenshot.", PHOTO_FIELD, 415);
    photos.push({ name: `photo-${photos.length + 1}.${kind.ext}`, type: kind.type, bytes, size: bytes.byteLength });
  }

  let number = "";
  let wantEmail;
  try {
    for (let i = 0; i < 8 && !number; i++) {
      const n = reportNumber();
      if (!(await env.DOWNLOADS.head(`${REPORTS_PREFIX}${n}/report.json`))) number = n;
    }
    if (!number) throw new Error("no free report number");
    const r = await limits(env, {
      op: "report", network, token, number, now, ipMax: cap.ipMax, dayMax: cap.dayMax, email: !!emailTo(env), emailMax: cap.emailMax,
    });
    // The same report sent again (a retry after a dropped connection, or a double tap): same number.
    if (r.duplicate) return json({ ok: true, number: r.duplicate, emailed: false, duplicate: true }, 200);
    if (r.limited) return limited(r.limited);
    wantEmail = !!r.email;
  } catch (e) {
    console.error("nova report limit check failed", e instanceof Error ? e.message : e);
    return bad("The report form isn't available right now. Please try again later.", undefined, 503);
  }

  const created = new Date(now).toISOString();
  const deleteAfter = new Date(now + REPORT_RETENTION_DAYS * DAY_MS).toISOString().slice(0, 10);
  try {
    const prefix = `${REPORTS_PREFIX}${number}/`;
    for (const p of photos) {
      await env.DOWNLOADS.put(prefix + p.name, p.bytes, { httpMetadata: { contentType: p.type }, customMetadata: { created } });
    }
    const stored = {
      number,
      created,
      ...report,
      photos: photos.map((p) => ({ name: p.name, type: p.type, size: p.size })),
      delete_after: deleteAfter,
    };
    await env.DOWNLOADS.put(prefix + "report.json", JSON.stringify(stored, null, 2), {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
      customMetadata: { created },
    });
  } catch (e) {
    console.error("nova report store failed", e instanceof Error ? e.message : e);
    // Let a retry with the same token store it.
    if (token) await limits(env, { op: "release", token }).catch(() => {});
    return bad("Your report couldn't be saved. Please try again in a few minutes.", undefined, 503);
  }

  const status = emailTo(env) && !wantEmail ? "daily_email_limit" : await sendReport(env, report, number, photos, deleteAfter);
  if (status !== "sent") {
    // Kept with the report, so a report that wasn't emailed is easy to find in the bucket.
    try {
      await env.DOWNLOADS.put(`${REPORTS_PREFIX}${number}/not-emailed.txt`, `${status}\n`, { httpMetadata: { contentType: "text/plain" } });
    } catch { /* the report itself is saved */ }
  }
  return json({ ok: true, number, emailed: status === "sent" }, 200);
}

/**
 * Retention: deletes the R2 objects under REPORTS_PREFIX uploaded more than REPORT_RETENTION_DAYS ago.
 * Run once a day by the ReportLimits Durable Object's alarm (src/report-limits.js); no cron.
 * Bounded: lists in pages of `pageSize`, deletes in batches of at most 1000 keys (R2's limit), and stops
 * after `maxOps` list/delete calls or `maxMs`. Then it returns {done:false, startAfter: <last key looked
 * at>}, and the next run continues after that key. Idempotent: running it again only finds what's left.
 * -> {deleted, done, startAfter}
 */
export async function cleanReports(bucket, { now = Date.now(), startAfter, pageSize = 1000, maxOps = 50, maxMs = 15000 } = {}) {
  if (!bucket) return { deleted: 0, done: true };
  const started = Date.now();
  const maxAge = REPORT_RETENTION_DAYS * DAY_MS;
  const batch = Math.min(1000, Math.max(1, pageSize));
  let deleted = 0;
  let ops = 0;
  let after = startAfter || undefined;
  for (;;) {
    if (ops >= maxOps || Date.now() - started > maxMs) return { deleted, done: false, startAfter: after };
    const opts = { prefix: REPORTS_PREFIX, limit: batch };
    if (after) opts.startAfter = after;
    const page = await bucket.list(opts);
    ops++;
    const objects = page.objects || [];
    const old = objects.filter((o) => now - new Date(o.uploaded).getTime() > maxAge).map((o) => o.key);
    if (old.length) {
      await bucket.delete(old);
      ops++;
      deleted += old.length;
    }
    if (!page.truncated || !objects.length) return { deleted, done: true };
    after = objects[objects.length - 1].key;
  }
}
