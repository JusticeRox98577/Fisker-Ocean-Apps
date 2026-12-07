/**
 * Remote diagnostics for the owner's own car: Nova on the car's ICC asks for a command every few seconds (the
 * ICC can only connect out), runs it through the car's ADB and sends the output back. Only cars whose ID was
 * approved (an object remote-allow/<id>) take part, only when the owner turned it on in Nova, and only the
 * release key can queue commands (the same key that publishes the car's updates).
 *
 *   POST /api/admin/remote/allow?id=        approve a car (release key)
 *   POST /api/admin/remote?id=              body: the command; -> { n }      (release key)
 *   GET  /api/admin/remote?id=&n=           the output, or 202 while waiting  (release key)
 *   GET  /api/remote/next?id=               (car) -> { n, command } or 204
 *   POST /api/remote/result?id=&n=          (car) body: the output
 */
import type { Env } from "./env";
import { json, plainHeaders } from "./util";

const ID = /^[0-9a-f]{32}$/;
const N = /^\d{13}$/;
const MAX_CMD = 16 * 1024;
const MAX_OUT = 4 * 1024 * 1024;

async function allowed(env: Env, id: string | null): Promise<boolean> {
  return !!id && ID.test(id) && !!env.RELEASES && (await env.RELEASES.head(`remote-allow/${id}`)) !== null;
}

export async function allow(env: Env, url: URL): Promise<Response> {
  const id = url.searchParams.get("id") ?? "";
  if (!ID.test(id) || !env.RELEASES) return json({ error: "A car ID, please." }, 400);
  await env.RELEASES.put(`remote-allow/${id}`, "1");
  return json({ ok: true });
}

export async function queue(env: Env, req: Request, url: URL, now: number): Promise<Response> {
  const id = url.searchParams.get("id");
  if (!(await allowed(env, id))) return json({ error: "This car isn't approved." }, 403);
  const command = (await req.text()).trim();
  if (!command || command.length > MAX_CMD) return json({ error: "Empty or too long." }, 400);
  const n = String(now).padStart(13, "0");
  await env.RELEASES!.put(`remote/${id}/cmd/${n}`, command);
  return json({ ok: true, n });
}

export async function output(env: Env, url: URL): Promise<Response> {
  const id = url.searchParams.get("id"); const n = url.searchParams.get("n") ?? "";
  if (!(await allowed(env, id)) || !N.test(n)) return json({ error: "No such command." }, 404);
  const out = await env.RELEASES!.get(`remote/${id}/out/${n}`);
  if (!out) return json({ waiting: true }, 202);
  return new Response(out.body, { headers: plainHeaders({ "Content-Type": "text/plain; charset=utf-8" }) });
}

export async function next(env: Env, url: URL): Promise<Response> {
  const id = url.searchParams.get("id");
  if (!(await allowed(env, id))) return json({ error: "This car isn't approved." }, 403);
  const list = await env.RELEASES!.list({ prefix: `remote/${id}/cmd/`, limit: 1 });
  const obj = list.objects[0];
  if (!obj) return new Response(null, { status: 204 });
  const n = obj.key.split("/").pop()!;
  const cmd = await env.RELEASES!.get(obj.key);
  await env.RELEASES!.delete(obj.key);
  await env.RELEASES!.put(`remote/${id}/run/${n}`, "1");
  return json({ n, command: cmd ? await cmd.text() : "" });
}

export async function result(env: Env, req: Request, url: URL): Promise<Response> {
  const id = url.searchParams.get("id"); const n = url.searchParams.get("n") ?? "";
  if (!(await allowed(env, id)) || !N.test(n)) return json({ error: "No such command." }, 404);
  if (!(await env.RELEASES!.head(`remote/${id}/run/${n}`))) return json({ error: "Not a command this car was given." }, 404);
  const body = await req.arrayBuffer();
  if (body.byteLength > MAX_OUT) return json({ error: "Too big." }, 413);
  await env.RELEASES!.put(`remote/${id}/out/${n}`, body, { httpMetadata: { contentType: "text/plain" } });
  await env.RELEASES!.delete(`remote/${id}/run/${n}`);
  return json({ ok: true });
}
