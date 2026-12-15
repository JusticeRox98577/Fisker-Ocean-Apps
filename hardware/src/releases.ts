/**
 * Nova releases: the files boxes update to (Oceanlive-nova docs/updates.md).
 *
 *   GET  /api/updates?target=supervisor|card|app|app-icc|android|nrf-light|nrf-nova&have=<version>&channel=stable|beta
 *        (never the dev channel: dev nrf-light builds reach only boxes marked "dev TX", through their check-in, devtx.ts)
 *        app-icc: the Nova app built for Android 8 (the Fisker Ocean's own screen computer, the ICC), the owner's
 *        own car (test key); app-icc-public: the same for everyone else's car (Ocean Live's release key)
 *        coastplay-icc, coastplay-box: CoastPlay, a separate app Nova installs and updates next to itself, for the
 *        ICC and for the Nova Box. Signed by CoastPlay's maintainer; uploaded here, or registered as an external
 *        https link to the maintainer's own download (then Nova fetches it from there and checks size and SHA-256).
 *        -> { update: null } or { update: { id, target, version, label, size, sha256, url, payload? } }
 *   GET  /api/updates/file/<id>         the file, with HTTP Range support (Android's update_engine streams)
 * app-icc is the owner's own test builds: once the secret OWNER_CHANNEL_KEY_SHA256 is set, check, manifest and file
 * answer for it only to requests whose X-Nova-Owner-Key header hashes to it (anyone else: no update, 404), and
 * those answers are never cached publicly. Without the secret, app-icc is served like every other target.
 * Newer app-icc builds also send X-Nova-Device (a one-way hash of the device id). With the secret OWNER_DEVICE_IDS
 * set (a list of those hashes), only the listed devices keep app-icc; a device that sends a hash not on the list gets
 * { update: null, switch: { manifest } } from the check instead: the newest app-icc-public build, so the app can
 * offer to move to it (iccAccess below has the rules). Each app-icc check with a device hash is recorded
 * (icc_devices, recordDevice) and listed in /admin, so the owner can find their own device's hash.
 * Admin:
 *   GET  /api/admin/releases
 *   POST /api/admin/releases?target=&version=&label=&channel=&notes=   body: the file (up to 90 MB)
 *   POST /api/admin/releases/register { target: "android", key, version, label, channel, notes }
 *        an Android OTA zip already put in R2 with wrangler (they are too big to upload here)
 *   POST /api/admin/releases/register { target: "coastplay-icc"|"coastplay-box", url, size, sha256, version, label, channel, notes }
 *        a companion app hosted elsewhere (https), offered by link
 *   POST /api/admin/releases/register { target: "coastplay-…", follow: true, url, signer, label, channel, notes }
 *        a link that always serves the maintainer's newest build: Nova checks it for changes itself and installs a
 *        download only when it is signed with the certificate whose SHA-256 is [signer] and newer than the one installed.
 *        Offered whatever version the box has ({ update: { follow: true, url, signer, … } }).
 *   POST /api/admin/releases/retire { id }
 *   GET  /api/admin/releases/devices   the devices that checked app-icc with a device hash (icc_devices)
 *
 * Supervisor and card images must be owner-signed .nova files: checked here against OWNER_PUB before they
 * are offered (the boxes check them again). Developer-signed images are refused: developers install their
 * own builds with novaboot.py.
 */
import { twistedEdwards } from "@noble/curves/abstract/edwards";
import { ed25519 } from "@noble/curves/ed25519";
import { blake2b } from "@noble/hashes/blake2b";
import { hex, unhex } from "./dev";
import type { Env } from "./env";
import { bump, json, sha256 as sha256Text } from "./util";

const eddsa = twistedEdwards({ ...ed25519.CURVE, hash: (m: Uint8Array | string) => blake2b(m, { dkLen: 64 }) });
export const TARGETS = ["supervisor", "card", "app", "app-icc", "app-icc-public", "android", "nrf-light", "nrf-nova",
  "coastplay-icc", "coastplay-box"] as const;
/** Companion apps Nova installs next to itself (not the Nova app). */
export const COMPANION_TARGETS = new Set(["coastplay-icc", "coastplay-box"]);
/** An external file: the release row's r2_key starts with this, followed by the https link. */
const EXT = "ext:";
/** A followed link (r2_key "follow:<url>"; the sha256 column holds the signing certificate's SHA-256). */
const FOLLOW = "follow:";
type Target = (typeof TARGETS)[number];
// .nova chip numbers (fw/lib/novaboot enum nb_target). The nRF9151 (SuperNova) has two firmware lines:
// nrf-light and nrf-nova: the Nova firmware's Light build (Nova Light boards) and SuperNova build.
const FW_TARGET: Record<string, number> = { supervisor: 1, card: 2, "nrf-light": 3, "nrf-nova": 3 };
const CHIP: Record<number, string> = { 1: "supervisor", 2: "video card", 3: "nRF9151" };
const MAX_UPLOAD = 90 * 1024 * 1024;

const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
export const fwLabel = (v: number) => `${v >>> 24}.${(v >>> 16) & 0xff}.${v & 0xffff}`;

interface ReleaseRow {
  id: number; target: string; version: number; label: string; channel: string; r2_key: string; size: number;
  sha256: string; payload_offset: number | null; payload_size: number | null; payload_props: string | null;
  notes: string; created_at: number; retired: number;
}

/** A .nova image (fw/lib/novaboot): owner-signed, for the named chip. Returns its version or an error. */
export function checkNova(img: Uint8Array, target: Target, ownerPub: Uint8Array): number | string {
  if (img.length < 0x200 + 8 || u32(img, 0) !== 0x4d49564e || img[4] !== 1) return "That isn't a signed Driftwood image (.nova).";
  if (img[5] !== FW_TARGET[target]) return `That image is for the ${CHIP[img[5]] ?? "?"}.`;
  if (img[6] !== 0) return "That image is signed with a developer key. Releases must be signed with the owner key.";
  const size = u32(img, 12);
  const area = img[5] === 3 ? 0x200 : 0x100; // header area: 0x200 on the nRF9151 (TF-M alignment)
  if (img.length !== area + size) return "The image size doesn't match its header.";
  const digest = blake2b(new Uint8Array([...img.slice(0, 64), ...img.slice(area)]), { dkLen: 64 });
  if (!eddsa.verify(img.slice(64, 128), digest, ownerPub)) return "The signature doesn't match the owner key.";
  // Both nRF9151 lines are chip 3, so the signed header's name (offset 24) says which build it is: a SuperNova
  // image offered to Light boards (or the other way round) would run on the wrong hardware.
  const line = NRF_LINE[target];
  if (line) {
    const name = new TextDecoder().decode(img.slice(24, 48)).replace(/\0[\s\S]*$/, "").trim().toLowerCase();
    const named = /^(nova )?light/.test(name) ? "nrf-light" : /^(super)?nova/.test(name) && !name.includes("light") ? "nrf-nova" : "";
    if (named !== target) {
      return named
        ? `That image is the ${named === "nrf-light" ? "Driftwood Buoy" : "Driftwood Harbor"} build ("${name}"), not ${target}.`
        : `Name the image after its build when signing, so the two nRF9151 lines can't be mixed up: novaboot.py sign --name "${line} <version>".`;
    }
  }
  return u32(img, 8);
}
/** What an nRF9151 image's header name must start with for each line (both are chip 3). */
const NRF_LINE: Record<string, string> = { "nrf-light": "light", "nrf-nova": "supernova" };

async function sha256(data: ArrayBuffer): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
}

function update(r: ReleaseRow) {
  if (r.r2_key.startsWith(FOLLOW)) {
    return { id: r.id, target: r.target, version: 0, label: r.label, size: 0, sha256: "", follow: true,
      url: r.r2_key.slice(FOLLOW.length), signer: r.sha256 };
  }
  return {
    id: r.id, target: r.target, version: r.version, label: r.label, size: r.size, sha256: r.sha256,
    url: r.r2_key.startsWith(EXT) ? r.r2_key.slice(EXT.length) : `/api/updates/file/${r.id}`,
    ...(r.payload_offset != null
      ? { payload: { offset: r.payload_offset, size: r.payload_size, headers: (r.payload_props ?? "").split("\n").filter(Boolean) } }
      : {}),
  };
}

/** The target only the owner's own builds get, once OWNER_CHANNEL_KEY_SHA256 is set. */
export const PRIVATE_TARGET = "app-icc";
/** The header that carries the owner key. */
export const OWNER_KEY_HEADER = "X-Nova-Owner-Key";
/** The header that carries the device hash (64 hex digits: SHA-256 of a prefix and the device id, made on the device). */
export const DEVICE_HEADER = "X-Nova-Device";
/** Answers about the private target: for this caller only, never kept by a shared cache. */
const PRIVATE = { "Cache-Control": "private, no-store", Vary: `${OWNER_KEY_HEADER}, ${DEVICE_HEADER}` };
/** The public target a device that isn't listed is offered instead (switch). */
const SWITCH_TARGET = "app-icc-public";
/** The lowest versionCode a switch may point at (1.0.0). */
const SWITCH_MIN_VERSION = 10000000;
/** Rows kept in icc_devices, and for how long a device not seen is kept. */
export const DEVICE_ROWS = 1000;
const DEVICE_DAYS = 90;

/** Whether the private target is locked (the secret is set). */
function locked(env: Env): boolean {
  return (env.OWNER_CHANNEL_KEY_SHA256 ?? "").trim() !== "";
}

/** Pure: the well-formed SHA-256 hashes (lowercase hex) in a secret, separated by commas or spaces. */
export function hashList(value: string | undefined): string[] {
  return (value ?? "").toLowerCase().split(/[\s,]+/).filter((w) => /^[0-9a-f]{64}$/.test(w));
}

/** Pure: the request's device hash (lowercase), or null when it has none or a malformed one. */
export function deviceOf(req: Request): string | null {
  const d = (req.headers.get(DEVICE_HEADER) ?? "").trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(d) ? d : null;
}

/**
 * Whether the request's X-Nova-Owner-Key hashes to OWNER_CHANNEL_KEY_SHA256 (constant-time compare). The secret may
 * hold several hashes, separated by commas or spaces, so a new key can be added before the old one is removed.
 */
export async function ownerKeyOk(env: Env, req: Request): Promise<boolean> {
  const wants = (env.OWNER_CHANNEL_KEY_SHA256 ?? "").toLowerCase().split(/[\s,]+/).filter((w) => w.length === 64);
  const key = req.headers.get(OWNER_KEY_HEADER) ?? "";
  if (wants.length === 0 || key.length < 32) return false;
  const got = await sha256Text(key);
  let ok = false;
  for (const want of wants) {
    let diff = 0;
    for (let i = 0; i < 64; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
    ok = ok || diff === 0;
  }
  return ok;
}

/** What one app-icc request may have. */
export interface IccAccess {
  /** check, manifest and file answer as usual (otherwise: no update, 404). */
  serve: boolean;
  /** the check answers { update: null, switch } instead. */
  offerSwitch: boolean;
  /** answers are private, no-store, and vary on both headers. */
  private: boolean;
}

/**
 * Pure: the rules for the private target.
 * - Lock off (no OWNER_CHANNEL_KEY_SHA256): everything is served as before. With OWNER_DEVICE_IDS set, a request
 *   whose device hash isn't listed is offered the switch by the check (files and manifest stay as before); a request
 *   without a device hash (older builds) is answered as before.
 * - Lock on: served only with the owner key and, when OWNER_DEVICE_IDS is set, a listed device hash. With the key but
 *   a device hash that isn't listed, the check offers the switch. Everything else: no update, 404. That includes the
 *   key without a device hash (builds that don't send one yet): they are not served, so they can't climb to a build
 *   that would get the switch. Keep the lock off until those have updated (README, OWNER_DEVICE_IDS).
 */
export function iccAccess(o: { locked: boolean; keyOk: boolean; owners: string[]; device: string | null }): IccAccess {
  const listed = o.device !== null && o.owners.includes(o.device);
  if (!o.locked) {
    const offerSwitch = o.owners.length > 0 && o.device !== null && !listed;
    return { serve: true, offerSwitch, private: o.owners.length > 0 };
  }
  const serve = o.keyOk && (o.owners.length === 0 || listed);
  return { serve, offerSwitch: !serve && o.keyOk && o.device !== null, private: true };
}

/** null: serve as usual (not the private target); otherwise what this caller may have. */
async function privateAccess(env: Env, req: Request, target: string): Promise<(IccAccess & { keyOk: boolean }) | null> {
  if (target !== PRIVATE_TARGET) return null;
  const keyOk = await ownerKeyOk(env, req);
  const a = iccAccess({ locked: locked(env), keyOk, owners: hashList(env.OWNER_DEVICE_IDS), device: deviceOf(req) });
  return { ...a, keyOk };
}

/** The newest stable public build, as /api/updates/manifest gives it, if it is one a switch may point at. */
async function switchManifest(env: Env, origin: string) {
  const r = await env.DB.prepare(
    `SELECT * FROM releases WHERE target = ?1 AND retired = 0 AND r2_key NOT LIKE 'follow:%' AND r2_key NOT LIKE 'ext:%'
     AND channel = 'stable' ORDER BY version DESC LIMIT 1`,
  ).bind(SWITCH_TARGET).first<ReleaseRow>();
  return r && r.version >= SWITCH_MIN_VERSION ? novaManifest(r, "stable", origin) : null;
}

/** New devices one network may add to icc_devices per day; beyond that its new hashes aren't recorded. */
export const DEVICE_NEW_PER_NETWORK_DAY = 20;
/** A listed device not seen for this long is flagged in /admin (its hash may have changed: reset, new user). */
export const DEVICE_QUIET_MS = 7 * 86400000;

/**
 * Keeps a device's last app-icc check (never the device id itself: the hash the device sent). A known device costs one
 * write. A new one is counted per network first ([ip]; DEVICE_NEW_PER_NETWORK_DAY), so one network can't flood the
 * table, and the table is trimmed after it.
 */
export async function recordDevice(env: Env, device: string, version: number, keyOk: boolean, now: number, ip: string | null = null): Promise<void> {
  const v = Number.isSafeInteger(version) && version >= 0 ? version : 0;
  const known = await env.DB.prepare(
    "UPDATE icc_devices SET version = ?2, key_ok = ?3, checks = checks + 1, last_seen = ?4 WHERE device = ?1",
  ).bind(device, v, keyOk ? 1 : 0, now).run();
  if ((known.meta?.changes ?? 0) > 0) return;
  if (ip && (await bump(env.DB, `iccdev:${await sha256Text(`hardware:${ip}`)}`, 86400000, now)) > DEVICE_NEW_PER_NETWORK_DAY) return;
  await env.DB.prepare(
    `INSERT INTO icc_devices (device, version, key_ok, checks, first_seen, last_seen) VALUES (?1, ?2, ?3, 1, ?4, ?4)
     ON CONFLICT(device) DO UPDATE SET version = excluded.version, key_ok = excluded.key_ok, checks = checks + 1,
     last_seen = excluded.last_seen`,
  ).bind(device, v, keyOk ? 1 : 0, now).run();
  await trimDevices(env);
}

/**
 * At most DEVICE_ROWS rows. Devices listed in OWNER_DEVICE_IDS are never trimmed; then devices with the owner key are
 * kept first, then the most recently seen.
 */
async function trimDevices(env: Env): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM icc_devices WHERE device IN
     (SELECT device FROM icc_devices ORDER BY (device IN (SELECT value FROM json_each(?2))) DESC, key_ok DESC, last_seen DESC
      LIMIT -1 OFFSET ?1)
     AND device NOT IN (SELECT value FROM json_each(?2))`,
  ).bind(DEVICE_ROWS, JSON.stringify(hashList(env.OWNER_DEVICE_IDS))).run();
}

/** Daily: forgets devices not seen for 90 days (except listed ones, which /admin flags instead). */
export async function cleanup(env: Env, now: number): Promise<void> {
  await env.DB.prepare("DELETE FROM icc_devices WHERE last_seen < ?1 AND device NOT IN (SELECT value FROM json_each(?2))")
    .bind(now - DEVICE_DAYS * 86400000, JSON.stringify(hashList(env.OWNER_DEVICE_IDS))).run();
  await trimDevices(env);
}

/** GET /api/admin/releases/devices */
export async function devices(env: Env, now = Date.now()): Promise<Response> {
  const owners = hashList(env.OWNER_DEVICE_IDS);
  const { results } = await env.DB.prepare(
    "SELECT device, version, key_ok, checks, first_seen, last_seen FROM icc_devices ORDER BY last_seen DESC LIMIT ?1",
  ).bind(DEVICE_ROWS).all<{ device: string; last_seen: number }>();
  const seen = new Map(results.map((r) => [r.device, r.last_seen]));
  const quiet = (d: string) => owners.includes(d) && now - (seen.get(d) ?? now) > DEVICE_QUIET_MS;
  return json({
    devices: results.map((r) => ({ ...r, id: r.device.slice(0, 12), owner: owners.includes(r.device), quiet: quiet(r.device) })),
    locked: locked(env),
    owners: owners.length,
    ownersNotSeen: owners.filter((o) => !seen.has(o)).length,
    ownersQuiet: owners.filter(quiet).length,
    quietDays: DEVICE_QUIET_MS / 86400000,
  });
}

/** GET /api/updates */
export async function check(env: Env, req: Request, url: URL, now = Date.now()): Promise<Response> {
  const target = url.searchParams.get("target") ?? "";
  const have = Number(url.searchParams.get("have") ?? "0");
  const beta = url.searchParams.get("channel") === "beta";
  if (!(TARGETS as readonly string[]).includes(target) || !Number.isFinite(have)) return json({ error: "target and have, please." }, 400);
  const access = await privateAccess(env, req, target);
  if (access) {
    const device = deviceOf(req);
    // With the lock on, only checks with the owner key are recorded (anyone could send a hash).
    if (device && (!locked(env) || access.keyOk)) {
      // a failure here must not cost the device its update
      try { await recordDevice(env, device, have, access.keyOk, now, req.headers.get("CF-Connecting-IP")); } catch { /* not recorded */ }
    }
    if (access.offerSwitch) {
      const m = await switchManifest(env, url.origin);
      return json(m ? { update: null, switch: { manifest: m } } : { update: null }, 200, PRIVATE);
    }
    if (!access.serve) return json({ update: null }, 200, PRIVATE);
  }
  const r = await env.DB.prepare(
    `SELECT * FROM releases WHERE target = ?1 AND retired = 0 AND (version > ?2 OR r2_key LIKE 'follow:%')
     AND (channel = 'stable' OR (?3 AND channel = 'beta')) ORDER BY (r2_key LIKE 'follow:%') DESC, version DESC LIMIT 1`,
  ).bind(target, have, beta ? 1 : 0).first<ReleaseRow>();
  return json({ update: r ? update(r) : null }, 200, access?.private ? PRIVATE : { "Cache-Control": "public, max-age=300" });
}

/**
 * Nova's ICC builds, for phone apps that carry Nova updates to cars without internet (CoastPilot, CoastPlay).
 * Each build is signed with its own key; Android only updates an app with the key it was installed with.
 */
export const NOVA_MANIFEST_TARGETS: Record<string, { signer: string; minSdk: number }> = {
  // the owner's car (0.1.x, the owner test key, docs/keys.md in Oceanlive-nova)
  "app-icc": { signer: "bdbb0240218880c56bf70897e4f9ffe1baf00bfd7d54ee373773d3a4224107e1", minSdk: 26 },
  // everyone else (1.0.0, Ocean Live's release key)
  "app-icc-public": { signer: "b291a3d8389cf9b05338a49ce4774bf80caf3141aa91cea52ec63038569c2cdd", minSdk: 26 },
};

/** Pure: the manifest for a Nova release row: "1.0.0 (build 36) What changed" -> versionName 1.0.0, build 36. */
export function novaManifest(r: ReleaseRow, channel: string, origin: string) {
  const t = NOVA_MANIFEST_TARGETS[r.target];
  const m = /^(\d+\.\d+\.\d+)(?: \(build (\d+)\))?\s*(.*)$/s.exec(r.label ?? "");
  return {
    format: 1,
    package: "org.oceanlive.nova",
    target: r.target,
    channel,
    versionCode: r.version,
    versionName: m ? m[1] : r.label,
    build: m && m[2] ? Number(m[2]) : null,
    url: `${origin}/api/updates/file/${r.id}`,
    sha256: r.sha256,
    size: r.size,
    minSdk: t.minSdk,
    signer: t.signer,
    notes: (m ? m[3] : "") || r.notes || "",
    published: r.created_at,
  };
}

/** GET /api/updates/manifest?target=app-icc|app-icc-public&channel=stable|beta: the newest Nova build. */
export async function manifest(env: Env, req: Request, url: URL): Promise<Response> {
  const target = url.searchParams.get("target") ?? "";
  const channel = url.searchParams.get("channel") === "beta" ? "beta" : "stable";
  if (!(target in NOVA_MANIFEST_TARGETS)) return json({ error: "target is app-icc or app-icc-public." }, 400);
  const access = await privateAccess(env, req, target);
  if (access && !access.serve) return json({ error: "No release yet." }, 404, PRIVATE);
  const r = await env.DB.prepare(
    `SELECT * FROM releases WHERE target = ?1 AND retired = 0 AND r2_key NOT LIKE 'follow:%'
     AND (channel = 'stable' OR (?2 AND channel = 'beta')) ORDER BY version DESC LIMIT 1`,
  ).bind(target, channel === "beta" ? 1 : 0).first<ReleaseRow>();
  if (!r) return json({ error: "No release yet." }, 404, access?.private ? PRIVATE : {});
  return json(novaManifest(r, channel, url.origin), 200, access?.private ? PRIVATE : { "Cache-Control": "public, max-age=300" });
}

const APP_TARGETS = new Set(["app", "app-icc", "app-icc-public", ...COMPANION_TARGETS]);

/**
 * Pure: the file's name, so a browser saves "nova-1.0.0-build12.apk" rather than "81". Nova's apps are sent as
 * Android apps; everything else stays plain bytes (update_engine and the firmware flashers don't care).
 */
export function fileName(target: string, version: number, label: string): string {
  const m = /^(\d+\.\d+\.\d+) \(build (\d+)\)/.exec(label ?? "");
  if (COMPANION_TARGETS.has(target)) return `${target.split("-")[0]}-${version}.apk`;
  if (APP_TARGETS.has(target)) return m ? `nova-${m[1]}-build${m[2]}.apk` : `nova-${version}.apk`;
  return `${target}-${version}.bin`;
}

function fileHeaders(r: { target: string; version: number; label: string }): Record<string, string> {
  return {
    "Content-Type": APP_TARGETS.has(r.target) ? "application/vnd.android.package-archive" : "application/octet-stream",
    "Content-Disposition": `attachment; filename="${fileName(r.target, r.version, r.label)}"`,
  };
}

/** GET /api/updates/file/<id>, with Range. */
export async function file(env: Env, req: Request, id: number): Promise<Response> {
  const r = await env.DB.prepare("SELECT * FROM releases WHERE id = ?1").bind(id).first<ReleaseRow>();
  if (!r) return json({ error: "Not found." }, 404);
  const a = await privateAccess(env, req, r.target);
  // Exactly the answer for an id that doesn't exist (no-store, nothing else), so ids can't be told apart.
  if (a && !a.serve) return json({ error: "Not found." }, 404);
  const access = !!a?.private;
  const own = access ? PRIVATE : {};
  const cache = access ? PRIVATE : { "Cache-Control": "public, max-age=31536000, immutable" };
  for (const prefix of [EXT, FOLLOW]) {
    if (!r.r2_key.startsWith(prefix)) continue;
    const to = r.r2_key.slice(prefix.length);
    // (an external link is public at its own address whatever the lock says: upload app-icc builds as files)
    return access ? new Response(null, { status: 302, headers: { Location: to, ...PRIVATE } }) : Response.redirect(to, 302);
  }
  if (!env.RELEASES) return json({ error: "Not found." }, 404, own);
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get("Range") ?? "");
  if (m) {
    const start = Number(m[1]);
    const end = m[2] ? Math.min(Number(m[2]), r.size - 1) : r.size - 1;
    if (start > end || start >= r.size) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${r.size}`, ...own } });
    const obj = await env.RELEASES.get(r.r2_key, { range: { offset: start, length: end - start + 1 } });
    if (!obj) return json({ error: "Not found." }, 404, own);
    return new Response(obj.body, {
      status: 206,
      headers: { "Content-Range": `bytes ${start}-${end}/${r.size}`, "Content-Length": String(end - start + 1),
        "Accept-Ranges": "bytes", ...cache, ...fileHeaders(r) },
    });
  }
  const obj = await env.RELEASES.get(r.r2_key);
  if (!obj) return json({ error: "Not found." }, 404, own);
  return new Response(obj.body, {
    headers: { "Content-Length": String(r.size), "Accept-Ranges": "bytes", ...cache, ...fileHeaders(r) },
  });
}

export async function list(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    "SELECT id, target, version, label, channel, size, sha256, notes, created_at, retired, payload_offset FROM releases ORDER BY created_at DESC LIMIT 200",
  ).all();
  return json({ releases: results, storage: !!env.RELEASES });
}

/** "dev": nrf-light builds for boxes marked dev TX only (callers refuse it for every other target). */
function meta(get: (k: string) => unknown) {
  const c = get("channel");
  const channel = c === "beta" ? "beta" : c === "dev" ? "dev" : "stable";
  return { channel, label: String(get("label") ?? "").slice(0, 40), notes: String(get("notes") ?? "").slice(0, 1000) };
}

/** POST /api/admin/releases?target=...  body: the file */
export async function upload(env: Env, req: Request, now: number): Promise<Response> {
  if (!env.RELEASES) return json({ error: "The RELEASES bucket isn't set up." }, 500);
  const url = new URL(req.url);
  const target = url.searchParams.get("target") as Target;
  if (!["supervisor", "card", "app", "app-icc", "app-icc-public", "nrf-light", "nrf-nova", ...COMPANION_TARGETS].includes(target)) {
    return json({ error: "Upload firmware or app files here; Android OTAs go through R2 (register)." }, 400);
  }
  const len = Number(req.headers.get("Content-Length") ?? "0");
  if (len > MAX_UPLOAD) return json({ error: "Too big to upload here." }, 413);
  const data = await req.arrayBuffer();
  if (data.byteLength > MAX_UPLOAD || data.byteLength === 0) return json({ error: "Empty or too big." }, 400);
  const bytes = new Uint8Array(data);
  const m = meta((k) => url.searchParams.get(k));
  if (m.channel === "dev" && target !== "nrf-light") return json({ error: "The dev channel is only for Driftwood Buoy builds (dev TX boxes)." }, 400);
  let version: number;
  if (APP_TARGETS.has(target)) {
    version = Number(url.searchParams.get("version"));
    if (!Number.isInteger(version) || version <= 0) return json({ error: "Give the app's versionCode." }, 400);
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return json({ error: "That isn't an APK." }, 400);
  } else {
    const owner = unhex(env.OWNER_PUB);
    if (!owner || owner.length !== 32) return json({ error: "OWNER_PUB isn't set." }, 500);
    const v = checkNova(bytes, target, owner);
    if (typeof v === "string") return json({ error: v }, 400);
    if (target === "nrf-light" && bytes.length > 0x58000) {
      return json({ error: "Too big for a Driftwood Buoy: its staging area holds 352 KB (header, TF-M and firmware)." }, 400);
    }
    version = v;
    m.label = m.label || fwLabel(v);
  }
  const sum = await sha256(data);
  const key = `releases/${target}/${version}-${sum.slice(0, 12)}`;
  await env.RELEASES.put(key, data);
  const r = await env.DB.prepare(
    `INSERT INTO releases (target, version, label, channel, r2_key, size, sha256, notes, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) RETURNING id`,
  ).bind(target, version, m.label || String(version), m.channel, key, data.byteLength, sum, m.notes, now).first<{ id: number }>();
  return json({ ok: true, id: r?.id, version, label: m.label || String(version), ...(await followNote(env, target)) });
}

/** Finds payload.bin and payload_properties.txt in an Android OTA zip in R2, with ranged reads. */
export async function readOtaZip(bucket: R2Bucket, key: string): Promise<{ size: number; offset: number; length: number; props: string } | string> {
  const head = await bucket.head(key);
  if (!head) return "No such object in R2.";
  const size = head.size;
  const tailLen = Math.min(size, 65557);
  const tail = new Uint8Array(await (await bucket.get(key, { range: { offset: size - tailLen, length: tailLen } }))!.arrayBuffer());
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (u32(tail, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return "That isn't a zip file.";
  let cdSize = u32(tail, eocd + 12);
  let cdOff = u32(tail, eocd + 16);
  if (cdOff === 0xffffffff) {
    // zip64: the locator sits just before the end record
    const loc = eocd - 20;
    if (loc < 0 || u32(tail, loc) !== 0x07064b50) return "A zip64 file without its locator.";
    const recOff = Number(new DataView(tail.buffer).getBigUint64(loc + 8, true));
    const rec = new Uint8Array(await (await bucket.get(key, { range: { offset: recOff, length: 56 } }))!.arrayBuffer());
    const dv = new DataView(rec.buffer);
    cdSize = Number(dv.getBigUint64(40, true));
    cdOff = Number(dv.getBigUint64(48, true));
  }
  const cd = new Uint8Array(await (await bucket.get(key, { range: { offset: cdOff, length: cdSize } }))!.arrayBuffer());
  const entries = new Map<string, { method: number; csize: number; local: number }>();
  for (let p = 0; p + 46 <= cd.length && u32(cd, p) === 0x02014b50;) {
    const nameLen = u16(cd, p + 28), extraLen = u16(cd, p + 30), commentLen = u16(cd, p + 32);
    const name = new TextDecoder().decode(cd.slice(p + 46, p + 46 + nameLen));
    let csize = u32(cd, p + 20), local = u32(cd, p + 42);
    if (csize === 0xffffffff || local === 0xffffffff) {
      // zip64 extra field: uncompressed, compressed, local offset (only those that overflowed)
      const ex = cd.slice(p + 46 + nameLen, p + 46 + nameLen + extraLen);
      for (let q = 0; q + 4 <= ex.length;) {
        const id = u16(ex, q), n = u16(ex, q + 2);
        if (id === 1) {
          const dv = new DataView(ex.buffer, ex.byteOffset + q + 4, n);
          let k = 0;
          if (u32(cd, p + 24) === 0xffffffff) k += 8;
          if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(k, true)); k += 8; }
          if (local === 0xffffffff) local = Number(dv.getBigUint64(k, true));
        }
        q += 4 + n;
      }
    }
    entries.set(name, { method: u16(cd, p + 10), csize, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  const dataAt = async (e: { local: number }) => {
    const lh = new Uint8Array(await (await bucket.get(key, { range: { offset: e.local, length: 30 } }))!.arrayBuffer());
    return e.local + 30 + u16(lh, 26) + u16(lh, 28);
  };
  const payload = entries.get("payload.bin");
  const propsE = entries.get("payload_properties.txt");
  if (!payload || !propsE) return "Not an A/B OTA: payload.bin or payload_properties.txt is missing.";
  if (payload.method !== 0) return "payload.bin must be stored uncompressed (as Android builds it).";
  const pOff = await dataAt(propsE);
  let props = new Uint8Array(await (await bucket.get(key, { range: { offset: pOff, length: propsE.csize } }))!.arrayBuffer());
  if (propsE.method === 8) {
    const s = new Blob([props]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    props = new Uint8Array(await new Response(s).arrayBuffer());
  }
  return { size, offset: await dataAt(payload), length: payload.csize, props: new TextDecoder().decode(props).trim() };
}

/** POST /api/admin/releases/register */
export async function register(env: Env, body: Record<string, unknown>, now: number): Promise<Response> {
  if (body.channel === "dev") return json({ error: "The dev channel is only for Driftwood Buoy builds (dev TX boxes)." }, 400);
  if (COMPANION_TARGETS.has(String(body.target))) return registerExternal(env, body, now);
  if (!env.RELEASES) return json({ error: "The RELEASES bucket isn't set up." }, 500);
  if (body.target !== "android") return json({ error: "Only Android OTAs are registered from R2." }, 400);
  const key = String(body.key ?? "");
  const version = Number(body.version);
  if (!key || !Number.isInteger(version) || version <= 0) return json({ error: "key and version (the build's ro.build.date.utc), please." }, 400);
  const z = await readOtaZip(env.RELEASES, key);
  if (typeof z === "string") return json({ error: z }, 400);
  const m = meta((k) => body[k]);
  const r = await env.DB.prepare(
    `INSERT INTO releases (target, version, label, channel, r2_key, size, sha256, payload_offset, payload_size, payload_props, notes, created_at)
     VALUES ('android', ?1, ?2, ?3, ?4, ?5, '', ?6, ?7, ?8, ?9, ?10) RETURNING id`,
  ).bind(version, m.label || String(version), m.channel, key, z.size, z.offset, z.length, z.props, m.notes, now).first<{ id: number }>();
  return json({ ok: true, id: r?.id, payload: { offset: z.offset, size: z.length } });
}

/** Pure: checks an external companion release; returns an error, or null when it is fine. */
export function externalError(body: Record<string, unknown>): string | null {
  let u: URL;
  try { u = new URL(String(body.url ?? "")); } catch { return "Give the https link to the APK."; }
  if (u.protocol !== "https:" || u.username || u.password) return "The link must be plain https.";
  if (body.follow === true) {
    return /^[0-9a-f]{64}$/.test(String(body.signer ?? "").toLowerCase().replace(/:/g, ""))
      ? null : "Give the SHA-256 of the maintainer's signing certificate (apksigner verify --print-certs).";
  }
  const size = Number(body.size), version = Number(body.version);
  if (!Number.isInteger(version) || version <= 0) return "Give the app's versionCode.";
  if (!Number.isInteger(size) || size <= 0 || size > 300 * 1024 * 1024) return "Give the APK's size in bytes (300 MB at most).";
  if (!/^[0-9a-f]{64}$/.test(String(body.sha256 ?? "").toLowerCase())) return "Give the APK's SHA-256 (64 hex digits): Driftwood checks it.";
  return null;
}

async function registerExternal(env: Env, body: Record<string, unknown>, now: number): Promise<Response> {
  const err = externalError(body);
  if (err) return json({ error: err }, 400);
  const m = meta((k) => body[k]);
  if (body.follow === true) {
    // one followed link per target: it replaces the earlier ones
    await env.DB.prepare("UPDATE releases SET retired = 1 WHERE target = ?1 AND r2_key LIKE 'follow:%'").bind(String(body.target)).run();
    const r = await env.DB.prepare(
      `INSERT INTO releases (target, version, label, channel, r2_key, size, sha256, notes, created_at)
       VALUES (?1, 0, ?2, ?3, ?4, 0, ?5, ?6, ?7) RETURNING id`,
    ).bind(String(body.target), m.label || "newest", m.channel, FOLLOW + new URL(String(body.url)).toString(),
      String(body.signer).toLowerCase().replace(/:/g, ""), m.notes, now).first<{ id: number }>();
    return json({ ok: true, id: r?.id, follow: true });
  }
  const version = Number(body.version);
  const r = await env.DB.prepare(
    `INSERT INTO releases (target, version, label, channel, r2_key, size, sha256, notes, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) RETURNING id`,
  ).bind(String(body.target), version, m.label || String(version), m.channel, EXT + new URL(String(body.url)).toString(),
    Number(body.size), String(body.sha256).toLowerCase(), m.notes, now).first<{ id: number }>();
  return json({ ok: true, id: r?.id, version, label: m.label || String(version), ...(await followNote(env, String(body.target))) });
}

/** A live followed link is what boxes get for this target: say so when another release is published next to it. */
async function followNote(env: Env, target: string): Promise<{ note?: string }> {
  if (!COMPANION_TARGETS.has(target)) return {};
  const f = await env.DB.prepare("SELECT id FROM releases WHERE target = ?1 AND retired = 0 AND r2_key LIKE 'follow:%' LIMIT 1")
    .bind(target).first();
  return f ? { note: "A followed link is live for this target, so boxes keep getting that one. Retire it to offer this release." } : {};
}

export async function retire(env: Env, body: Record<string, unknown>): Promise<Response> {
  const r = await env.DB.prepare("UPDATE releases SET retired = 1 WHERE id = ?1").bind(Number(body.id)).run();
  return r.meta.changes ? json({ ok: true }) : json({ error: "No such release." }, 404);
}
