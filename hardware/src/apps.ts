/**
 * The app library for the owner's own head unit (the Fisker Ocean's ICC running Nova): APKs of apps the
 * owner wants on the car, kept in the release bucket under apps/, installed by Nova through the ICC's
 * own ADB. Link entries (the maker's own download URL, nothing stored here) are listed to every head unit
 * with a well-formed library ID. APK copies stored here are other companies' files, so those are listed
 * and served only to head units whose library ID was approved (an object apps-allow/<id> in the bucket,
 * added by the owner).
 *
 *   GET  /api/apps?id=<library id>                      -> { apps: [{ package, label, version, size, sha256, url }] }
 *   GET  /api/apps/file?id=<library id>&package=<pkg>   the APK
 *   POST /api/admin/apps?package=&label=&version=       body: the APK (admin session or the release key)
 *   POST /api/admin/apps?package=&label=&version=&url=&size=  no body: a link to the maker's own download
 *   POST /api/admin/apps/allow { id }                   approve a head unit's library ID (admin session)
 */
import type { Env } from "./env";
import { json, plainHeaders } from "./util";

const ID = /^[0-9a-f]{32}$/;
const PKG = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;
const MAX = 200 * 1024 * 1024;

async function allowed(env: Env, id: string | null): Promise<boolean> {
  if (!id || !ID.test(id) || !env.RELEASES) return false;
  return (await env.RELEASES.head(`apps-allow/${id}`)) !== null;
}

export async function list(env: Env, url: URL): Promise<Response> {
  const id = url.searchParams.get("id");
  if (!id || !ID.test(id) || !env.RELEASES) return json({ error: "A library ID is 32 hex digits." }, 400);
  const approved = await allowed(env, id);
  const res = await env.RELEASES.list({ prefix: "apps/", include: ["customMetadata"] } as R2ListOptions);
  const apps = res.objects.filter((o) => approved || !!o.customMetadata?.link).map((o) => ({
    package: o.customMetadata?.package ?? "",
    label: o.customMetadata?.label ?? "",
    version: Number(o.customMetadata?.version ?? 0),
    size: Number(o.customMetadata?.size) || o.size,
    sha256: o.customMetadata?.sha256 ?? "",
    url: o.customMetadata?.link || `/api/apps/file?id=${id}&package=${encodeURIComponent(o.customMetadata?.package ?? "")}`,
  })).filter((a) => a.package).sort((a, b) => a.label.localeCompare(b.label));
  return json({ apps });
}

export async function file(env: Env, url: URL): Promise<Response> {
  if (!(await allowed(env, url.searchParams.get("id")))) return json({ error: "This library ID isn't approved." }, 403);
  const pkg = url.searchParams.get("package") ?? "";
  if (!PKG.test(pkg)) return json({ error: "No such app." }, 404);
  const obj = await env.RELEASES!.get(`apps/${pkg}.apk`);
  if (!obj) return json({ error: "No such app." }, 404);
  return new Response(obj.body, { headers: plainHeaders({ "Content-Type": "application/vnd.android.package-archive", "Content-Length": String(obj.size) }) });
}

export async function upload(env: Env, req: Request, url: URL): Promise<Response> {
  if (!env.RELEASES) return json({ error: "Storage is not set up." }, 503);
  const pkg = url.searchParams.get("package") ?? "";
  const label = (url.searchParams.get("label") ?? pkg).slice(0, 60);
  const version = Number(url.searchParams.get("version"));
  if (!PKG.test(pkg) || !Number.isInteger(version) || version <= 0) return json({ error: "package and version (versionCode), please." }, 400);
  if (Number(req.headers.get("Content-Length") ?? "0") > MAX) return json({ error: "Too big." }, 413);
  // A link entry: the app comes from its maker's own download (https only), nothing is stored but the link.
  const link = url.searchParams.get("url");
  if (link) {
    if (!/^https:\/\/[^\s]+$/.test(link)) return json({ error: "The link must be https." }, 400);
    const size = String(Math.max(0, Math.floor(Number(url.searchParams.get("size")) || 0)));   // the download's size, for the list
    await env.RELEASES.put(`apps/${pkg}.apk`, "", { customMetadata: { package: pkg, label, version: String(version), sha256: "", link, size } });
    return json({ ok: true, package: pkg, version, link });
  }
  const data = new Uint8Array(await req.arrayBuffer());
  if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b) return json({ error: "That isn't an APK." }, 400);
  const sum = [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.RELEASES.put(`apps/${pkg}.apk`, data, { customMetadata: { package: pkg, label, version: String(version), sha256: sum } });
  return json({ ok: true, package: pkg, version, size: data.length });
}

export async function allow(env: Env, body: unknown): Promise<Response> {
  const id = (body as { id?: unknown })?.id;
  if (typeof id !== "string" || !ID.test(id) || !env.RELEASES) return json({ error: "A library ID is 32 hex digits." }, 400);
  await env.RELEASES.put(`apps-allow/${id}`, "1");
  return json({ ok: true });
}
