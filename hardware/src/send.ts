/**
 * "Send files to Ocean Live" (public/send.html): anyone can send the owner large files (car logs, videos, dumps),
 * up to MAX_FILE each, in parts, since a Worker takes at most 100 MB per request. Files are private: only the
 * signed-in admin can list, download or delete them (Admin, Inbox). Stored in the release bucket under
 * inbox/<16 hex>/<name>, with who sent it and their note as custom metadata.
 *
 *   POST /api/send/start   { name, size, from, note }      -> { key, upload, partSize }
 *   PUT  /api/send/part?key=&upload=&part=N   body: one part (partSize, the last may be smaller) -> { etag }
 *   POST /api/send/finish?key=&upload=   body: [{ part, etag }] -> { ok, size }
 *   POST /api/send/abort?key=&upload=
 *   GET  /api/admin/inbox                    (signed in) -> { files: [{ key, name, size, uploaded, from, note }] }
 *   GET  /api/admin/inbox/file?key=          (signed in) the file
 *   POST /api/admin/inbox/delete { key }     (signed in)
 *
 * Limits: 20 files per address per hour; MAX_FILE per file. The upload id R2 hands out is the only way to add
 * parts to an upload, so nobody can write into someone else's.
 */
import type { Env } from "./env";
import { bump, json, plainHeaders, readJson } from "./util";

export const PART = 64 * 1024 * 1024;               // 64 MB parts
export const MAX_FILE = 50 * 1024 * 1024 * 1024;     // 50 GB per file (800 parts)
const PER_HOUR = 20;
const KEY = /^inbox\/[0-9a-f]{16}\/[A-Za-z0-9 ._()+-]{1,150}$/;

/** A safe file name: letters, digits and . _ - ( ) + and spaces; anything else becomes "_". */
export function safeName(raw: unknown): string {
  const s = String(raw ?? "").split(/[\\/]/).pop()!.normalize("NFKC")
    .replace(/[^A-Za-z0-9 ._()+-]/g, "_").replace(/^[ .]+/, "").replace(/\s+/g, " ").trim().slice(0, 150);
  return s || "file";
}

function clip(raw: unknown, n: number): string {
  return String(raw ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
}

function hex16(): string {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export async function handle(env: Env, req: Request, url: URL, now: number): Promise<Response> {
  const R = env.RELEASES;
  if (!R) return json({ error: "Uploads aren't available right now." }, 503);
  if (url.pathname === "/api/send/start") {
    if (req.method !== "POST") return json({ error: "POST" }, 405);
    const ip = req.headers.get("CF-Connecting-IP") ?? "unknown";
    if ((await bump(env.DB, `send:${ip}`, 3600_000, now)) > PER_HOUR) return json({ error: "That's a lot of files: try again in an hour." }, 429);
    const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!b) return json({ error: "A file, please." }, 400);
    const size = Number(b.size);
    if (!Number.isFinite(size) || size <= 0) return json({ error: "That file is empty." }, 400);
    if (size > MAX_FILE) return json({ error: "Files can be up to 50 GB each." }, 413);
    const from = clip(b.from, 100);
    if (!from) return json({ error: "Your name or Discord name, please, so we know who sent it." }, 400);
    const key = `inbox/${hex16()}/${safeName(b.name)}`;
    const up = await R.createMultipartUpload(key, {
      httpMetadata: { contentType: "application/octet-stream" },
      customMetadata: { from, note: clip(b.note, 1000), size: String(size), at: String(now) },
    });
    return json({ key, upload: up.uploadId, partSize: PART });
  }
  const key = url.searchParams.get("key") ?? "";
  const upload = url.searchParams.get("upload") ?? "";
  if (!KEY.test(key) || !upload) return json({ error: "key and upload, please." }, 400);
  switch (url.pathname) {
    case "/api/send/part": {
      if (req.method !== "PUT") return json({ error: "PUT" }, 405);
      const n = Number(url.searchParams.get("part"));
      if (!Number.isInteger(n) || n < 1 || n > Math.ceil(MAX_FILE / PART)) return json({ error: "Bad part number." }, 400);
      if (Number(req.headers.get("Content-Length") ?? "0") > PART || !req.body) return json({ error: "Part too big." }, 413);
      try {
        const part = await R.resumeMultipartUpload(key, upload).uploadPart(n, req.body);
        return json({ etag: part.etag });
      } catch {
        return json({ error: "That upload isn't open any more. Start again." }, 404);
      }
    }
    case "/api/send/finish": {
      if (req.method !== "POST") return json({ error: "POST" }, 405);
      const parts = (await req.json().catch(() => null)) as { part: number; etag: string }[] | null;
      if (!Array.isArray(parts) || parts.length === 0) return json({ error: "parts, please." }, 400);
      try {
        const obj = await R.resumeMultipartUpload(key, upload)
          .complete(parts.map((p) => ({ partNumber: Number(p.part), etag: String(p.etag) })));
        return json({ ok: true, size: obj.size });
      } catch {
        return json({ error: "The upload couldn't be put together. Try sending it again." }, 409);
      }
    }
    case "/api/send/abort": {
      if (req.method !== "POST") return json({ error: "POST" }, 405);
      await R.resumeMultipartUpload(key, upload).abort().catch(() => {});
      return json({ ok: true });
    }
  }
  return json({ error: "Not found." }, 404);
}

/** The admin side (the caller has checked the session). */
export async function admin(env: Env, req: Request, url: URL, path: string): Promise<Response> {
  const R = env.RELEASES;
  if (!R) return json({ error: "No bucket." }, 503);
  if (path === "/api/admin/inbox") {
    const files: unknown[] = [];
    let cursor: string | undefined;
    do {
      const res = await R.list({ prefix: "inbox/", cursor, include: ["customMetadata"] });
      for (const o of res.objects) {
        const m = o.customMetadata ?? {};
        files.push({ key: o.key, name: o.key.split("/").pop(), size: o.size, uploaded: o.uploaded, from: m.from ?? "", note: m.note ?? "" });
      }
      cursor = res.truncated ? res.cursor : undefined;
    } while (cursor);
    files.sort((a, b) => +new Date((b as { uploaded: Date }).uploaded) - +new Date((a as { uploaded: Date }).uploaded));
    return json({ files });
  }
  if (path === "/api/admin/inbox/file") {
    const key = url.searchParams.get("key") ?? "";
    if (!KEY.test(key)) return json({ error: "Bad key." }, 400);
    const obj = await R.get(key);
    if (!obj) return json({ error: "No such file." }, 404);
    const name = key.split("/").pop()!;
    return new Response(obj.body, { headers: plainHeaders({
      "Content-Type": "application/octet-stream", "Content-Length": String(obj.size),
      "Content-Disposition": `attachment; filename="${name.replace(/"/g, "_")}"`,
    }) });
  }
  if (path === "/api/admin/inbox/delete") {
    if (req.method !== "POST") return json({ error: "POST" }, 405);
    // JSON only (readJson checks the Content-Type): a cross-site form can't send it
    const b = await readJson(req);
    if (!b || b === "too-big" || typeof b.key !== "string" || !KEY.test(b.key)) return json({ error: "Bad key." }, 400);
    await R.delete(b.key);
    return json({ ok: true });
  }
  return json({ error: "Not found." }, 404);
}
