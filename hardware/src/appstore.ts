/**
 * The Nova store: a small catalog of open-source apps that run on the Ocean's ICC (Android 8.1, x86_64),
 * built from F-Droid's index by tools/build_store_catalog.py and kept in the release bucket as
 * store/catalog.json. The car downloads it once and searches it locally (fast on a slow head unit);
 * APKs come straight from f-droid.org.
 *
 *   GET  /api/store/catalog          -> { built, source, apps: [...] }   public (F-Droid's data is public)
 *   POST /api/admin/store            body: the catalog JSON (release key)
 */
import type { Env } from "./env";
import { json, plainHeaders } from "./util";

const KEY = "store/catalog.json";
const MAX = 8 * 1024 * 1024;

export async function catalog(env: Env): Promise<Response> {
  const obj = env.RELEASES ? await env.RELEASES.get(KEY) : null;
  if (!obj) return json({ error: "The store isn't set up yet." }, 404);
  return new Response(obj.body, {
    headers: plainHeaders({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=3600", ETag: obj.httpEtag }),
  });
}

export async function upload(env: Env, req: Request): Promise<Response> {
  if (!env.RELEASES) return json({ error: "Storage is not set up." }, 503);
  if (Number(req.headers.get("Content-Length") ?? "0") > MAX) return json({ error: "Too big." }, 413);
  const text = await req.text();
  if (text.length > MAX) return json({ error: "Too big." }, 413);
  let data: unknown;
  try { data = JSON.parse(text); } catch { return json({ error: "Not JSON." }, 400); }
  const apps = (data as { apps?: unknown }).apps;
  if (!Array.isArray(apps) || apps.length === 0) return json({ error: "No apps in the catalog." }, 400);
  await env.RELEASES.put(KEY, text, { httpMetadata: { contentType: "application/json" } });
  return json({ ok: true, apps: apps.length });
}
