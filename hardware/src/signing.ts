/**
 * Ocean Live's app signing keys, kept privately in the release bucket under signing/ so builds can be signed from
 * any machine that has the release key. Never public: both directions need the release key (index.ts checks it).
 *
 *   PUT /api/admin/signing?name=<file>    body: the file
 *   GET /api/admin/signing?name=<file>    the file
 */
import type { Env } from "./env";
import { json, plainHeaders } from "./util";

const NAME = /^[A-Za-z0-9._-]{1,80}$/;
const MAX = 256 * 1024;

export async function handle(env: Env, req: Request, url: URL): Promise<Response> {
  const name = url.searchParams.get("name") ?? "";
  if (!NAME.test(name) || !env.RELEASES) return json({ error: "A file name, please." }, 400);
  const key = `signing/${name}`;
  if (req.method === "PUT") {
    const body = await req.arrayBuffer();
    if (body.byteLength === 0 || body.byteLength > MAX) return json({ error: "Empty or too big." }, 400);
    await env.RELEASES.put(key, body);
    return json({ ok: true, size: body.byteLength });
  }
  if (req.method === "GET") {
    const obj = await env.RELEASES.get(key);
    if (!obj) return json({ error: "No such file." }, 404);
    return new Response(obj.body, { headers: plainHeaders({ "Content-Type": "application/octet-stream", "Cache-Control": "no-store" }) });
  }
  return json({ error: "GET or PUT" }, 405);
}
