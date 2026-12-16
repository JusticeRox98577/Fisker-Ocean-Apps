/**
 * Plain-language descriptions of Fisker Ocean fault codes, for Ocean Live's fault scan ("Get Fisker fault
 * descriptions"). The list itself is not in this repo: it is uploaded to the release bucket at
 * private-catalog/ocean-dtc-catalog.json by the owner's private tooling.
 *
 *   GET /api/dtc-catalog   -> the catalog JSON ({"dtcLabels": {...}}), only while DTC_CATALOG_PUBLIC is "1"
 *
 * Off by default: until the owner sets DTC_CATALOG_PUBLIC to "1", the answer is a 404 whether or not the file is
 * uploaded, so uploading it shares nothing on its own. Read-only: there is no upload route here.
 */
import type { Env } from "./env";
import { json, plainHeaders } from "./util";

export const DTC_CATALOG_KEY = "private-catalog/ocean-dtc-catalog.json";

export function isPublic(env: Env): boolean {
  return String(env.DTC_CATALOG_PUBLIC ?? "").trim() === "1";
}

export async function catalog(env: Env, req: Request): Promise<Response> {
  const missing = () => json({ error: "Fault descriptions aren't available yet." }, 404, { "Cache-Control": "no-store" });
  if (!isPublic(env) || !env.RELEASES) return missing();
  const obj = await env.RELEASES.get(DTC_CATALOG_KEY, { onlyIf: req.headers });
  if (!obj) return missing();
  const headers = plainHeaders({
    "Content-Type": "application/json; charset=utf-8",
    // An hour on the phone; a changed catalog shows up after that, and the flag going off stops new downloads.
    "Cache-Control": "public, max-age=3600",
    ETag: obj.httpEtag,
  });
  // onlyIf matched If-None-Match: R2 hands back the metadata without a body
  if (!("body" in obj)) return new Response(null, { status: 304, headers });
  return new Response(req.method === "HEAD" ? null : obj.body, { headers });
}
