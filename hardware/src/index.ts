/**
 * Ocean Live Hardware (hardware.oceanlive.org): the Nova beta tester sign-up.
 *
 * Public:
 *   GET  /api/info            { open }                   whether the form takes sign-ups
 *   GET  /api/stats           { responses, interest, boards, spokenFor }   counts only
 *   POST /api/signup          { email, consent, features, ... } -> { ok: true }
 *   POST /api/invite          { token }                  the yes/no page for a picked tester
 *   POST /api/invite/answer   { token, answer }
 *
 * Admin (only ADMIN_EMAIL, see auth.ts):
 *   POST /api/admin/login     emails a one-time sign-in link to ADMIN_EMAIL
 *   POST /api/admin/session   { token } -> session cookie
 *   POST /api/admin/logout
 *   GET  /api/admin/responses ?format=csv|json|summary
 *   POST /api/admin/pick      { email }   invite (or re-send the invitation)
 *   POST /api/admin/unpick    { email }   free their board
 *   POST /api/admin/delete    { email }   remove their answer
 *
 * SuperNova boxes (box.ts): /api/box/* for cars, car screens and phones; /api/admin/boxes.
 * The research build on the owner's own Nova Light (research.ts): POST /api/box/research; /api/admin/research*.
 * The dev TX build on the owner's own test Light (devtx.ts): rides on /api/box/checkin; /api/admin/tx*.
 * Car probe reports from the Nova app (probe.ts): POST /api/box/probe; /api/admin/probe*.
 * The app library for the owner's head unit (apps.ts): GET /api/apps*; /api/admin/apps*.
 * Nova releases (releases.ts): GET /api/updates, /api/updates/manifest, /api/updates/file/<id>; /api/admin/releases*
 *   (/api/admin/releases/devices: the devices that checked the private app-icc target with a device hash).
 * Developer access to Nova boxes (dev.ts): POST /api/dev/checkin from boxes, /api/admin/dev* for the owner.
 *
 * Pre-orders (preorders.ts): /api/preorder*, /api/reservation*; /api/admin/preorders*; /api/stripe/webhook
 * (payments, stripe.ts). On preorder.oceanlive.org
 * the home page is public/preorder.html.
 * The parts shop (shop.ts, public/parts.html): /api/shop*; /api/admin/shop*.
 * Hand updates (handupdate.ts, public/hand-update.html): /api/hand-update*; /api/admin/hand-updates*.
 * Files sent to the owner (send.ts, public/send.html): /api/send/*; /api/admin/inbox*.
 * The map gateway for Nova's navigation (maps.ts): /api/maps/route, geocode, reverse, chargers-along, weather, tiles.
 *   Cars sign in with their Ocean Live session (Authorization: Bearer, the same as the copilot on api.oceanlive.org).
 *
 * Everything else is the static pages in public/. No cookies for visitors; the only thing kept about
 * someone who doesn't sign up is a hashed network address in a counter that expires after an hour.
 */
import { endSession, isSignedIn, requestLink, startSession } from "./auth";
import { type Env, boards, isClosed, num } from "./env";
import { checkSignUp } from "./form";
import { allRows, deleteSignUp, publicStats, saveSignUp, tally, toCsv } from "./store";
import { checkin, checkins, listCerts, register, revoke } from "./dev";
import * as releases from "./releases";
import * as box from "./box";
import * as research from "./research";
import * as devtx from "./devtx";
import * as probe from "./probe";
import * as apps from "./apps";
import * as appstore from "./appstore";
import * as dtccatalog from "./dtccatalog";
import * as remote from "./remote";
import * as backup from "./backup";
import * as signing from "./signing";
import * as preorders from "./preorders";
import * as send from "./send";
import * as shop from "./shop";
import * as handupdate from "./handupdate";
import * as maps from "./maps";
import { inviteAnswer, inviteInfo, pick, unpick } from "./testers";
import { bump, cleanup, json, plainHeaders, readJson, sameOrigin, sha256, tokenFrom } from "./util";

const HOUR = 60 * 60 * 1000;

const notFound = () => json({ error: "Not found." }, 404);
const wrongMethod = (allow: string) => json({ error: `Use ${allow.split(", ")[0]}.` }, 405, { Allow: allow });
const badBody = () => json({ error: "Something went wrong. Reload the page and try again." }, 400);

async function signUp(req: Request, env: Env, ctx: ExecutionContext, now: number): Promise<Response> {
  if (isClosed(env)) return json({ error: "Sign-ups for the beta are closed for now." }, 403);
  if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
  if (!(req.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) {
    return json({ error: "Send JSON." }, 415);
  }
  const body = await readJson(req);
  if (body === "too-big") return json({ error: "That's too long. Shorten the notes and try again." }, 413);
  if (!body) return badBody();

  // Honeypot: people never see this field, so anything in it is a bot. Answer as if it worked.
  if (String(body.website ?? "").trim()) return json({ ok: true });

  const checked = checkSignUp(body);
  if (!checked.ok) return json({ error: checked.error }, 400);

  const ip = req.headers.get("CF-Connecting-IP");
  if (ip) {
    const count = await bump(env.DB, `ip:${await sha256(`hardware:${ip}`)}`, HOUR, now);
    if (count > num(env.PER_IP_PER_HOUR, 5)) {
      return json({ error: "Too many sign-ups from this network. Please try again in an hour." }, 429);
    }
  }

  await saveSignUp(env.DB, checked.value, now);
  ctx.waitUntil(cleanup(env.DB, now).catch(() => {}));
  return json({ ok: true });
}

async function stats(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const seconds = num(env.STATS_CACHE_SECONDS, 60);
  // The same for everyone, so it's shared for a minute to keep database reads low.
  const cache = seconds > 0 ? caches.default : null;
  const key = new Request(new URL("/api/stats", req.url).toString());
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit;
  }
  const res = json(await publicStats(env.DB, boards(env)), 200, { "Cache-Control": `public, max-age=${seconds}` });
  if (cache) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

async function invite(req: Request, env: Env, ctx: ExecutionContext, now: number, answer: boolean): Promise<Response> {
  if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
  // a yes carries the drawn signature (a small PNG)
  const body = await readJson(req, answer ? 320 * 1024 : 16 * 1024);
  if (!body || body === "too-big") return badBody();
  const ip = req.headers.get("CF-Connecting-IP");
  if (ip && (await bump(env.DB, `invite:${await sha256(`hardware:${ip}`)}`, HOUR, now)) > 30) {
    return json({ error: "Too many tries. Please wait an hour." }, 429);
  }
  const token = tokenFrom(body.token);
  return answer ? inviteAnswer(env, ctx, body, token, now) : inviteInfo(env, token);
}

/** Whether the request's bearer key hashes to RELEASE_KEY_SHA256 (constant-time compare). */
async function releaseKeyOk(req: Request, env: Env): Promise<boolean> {
  const want = (env.RELEASE_KEY_SHA256 ?? "").toLowerCase();
  const key = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (want.length !== 64 || key.length < 32) return false;
  const got = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}

async function admin(req: Request, env: Env, ctx: ExecutionContext, path: string, now: number): Promise<Response> {
  if (path === "/api/admin/login") return req.method === "POST" ? requestLink(req, env, now) : wrongMethod("POST");
  if (path === "/api/admin/session") return req.method === "POST" ? startSession(req, env, now) : wrongMethod("POST");
  if (path === "/api/admin/logout") return req.method === "POST" ? endSession(req, env) : wrongMethod("POST");

  // Release uploads from a build machine: "Authorization: Bearer <key>", checked against the SHA-256 in the
  // RELEASE_KEY_SHA256 secret. Only the ICC builds of the Nova app (app-icc, app-icc-public), nothing else.
  if (path === "/api/admin/apps" && req.method === "POST" && req.headers.has("Authorization")) {
    if (!(await releaseKeyOk(req, env))) return json({ error: "Wrong key." }, 401);
    return apps.upload(env, req, new URL(req.url));
  }
  // App signing keys (signing.ts): the release key only, both ways.
  if (path === "/api/admin/signing") {
    if (!(await releaseKeyOk(req, env))) return json({ error: "Wrong key." }, 401);
    return signing.handle(env, req, new URL(req.url));
  }
  // Remote diagnostics for the owner's car (remote.ts): the release key only.
  if (path === "/api/admin/remote/allow" || path === "/api/admin/remote") {
    if (!(await releaseKeyOk(req, env))) return json({ error: "Wrong key." }, 401);
    const u = new URL(req.url);
    if (path === "/api/admin/remote/allow") return req.method === "POST" ? remote.allow(env, u) : wrongMethod("POST");
    if (req.method === "POST") return remote.queue(env, req, u, now);
    if (req.method === "GET") return remote.output(env, u);
    return wrongMethod("GET or POST");
  }
  // A time-limited download link for one Inbox file (send.ts): the release key only.
  if (path === "/api/admin/inbox/link") {
    if (!(await releaseKeyOk(req, env))) return json({ error: "Wrong key." }, 401);
    return req.method === "POST" ? send.makeLink(env, req, new URL(req.url), now) : wrongMethod("POST");
  }
  // The Inbox (send.ts) for build tools and agents: the release key may read and list it (GET only).
  if (path.startsWith("/api/admin/inbox") && req.method === "GET" && req.headers.has("Authorization")) {
    if (!(await releaseKeyOk(req, env))) return json({ error: "Wrong key." }, 401);
    return send.admin(env, req, new URL(req.url), path);
  }
  if (path === "/api/admin/store" && req.method === "POST") {
    if (!(await releaseKeyOk(req, env))) return json({ error: "Wrong key." }, 401);
    return appstore.upload(env, req);
  }
  if (path === "/api/admin/releases" && req.method === "POST" && req.headers.has("Authorization")) {
    if (!(await releaseKeyOk(req, env))) return json({ error: "Wrong key." }, 401);
    const t = new URL(req.url).searchParams.get("target");
    if (t !== "app-icc" && t !== "app-icc-public") return json({ error: "The upload key is only for the ICC builds." }, 403);
    return releases.upload(env, req, now);
  }

  if (!(await isSignedIn(req, env, now))) return json({ error: "Sign in first." }, 401);

  if (path.startsWith("/api/admin/inbox")) {
    // changes (delete) only from the admin page itself, like every other admin change
    if (req.method !== "GET" && !sameOrigin(req)) return json({ error: "Not allowed." }, 403);
    return send.admin(env, req, new URL(req.url), path);
  }

  if (path === "/api/admin/responses") {
    if (req.method !== "GET") return wrongMethod("GET");
    const rows = await allRows(env.DB);
    const format = new URL(req.url).searchParams.get("format") ?? "csv";
    if (format === "json") return json({ responses: rows, boards: boards(env) });
    if (format === "summary") return json(tally(rows));
    const day = new Date(now).toISOString().slice(0, 10);
    return new Response(toCsv(rows), {
      headers: plainHeaders({
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="nova-beta-${day}.csv"`,
      }),
    });
  }

  if (path === "/api/admin/releases") {
    if (req.method === "GET") return releases.list(env);
    if (req.method !== "POST") return wrongMethod("GET, POST");
    if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
    return releases.upload(env, req, now);
  }
  if (path === "/api/admin/releases/devices") return req.method === "GET" ? releases.devices(env, now) : wrongMethod("GET");
  if (path === "/api/admin/releases/register" || path === "/api/admin/releases/retire") {
    if (req.method !== "POST") return wrongMethod("POST");
    if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
    const body = await readJson(req);
    if (!body || body === "too-big") return badBody();
    return path.endsWith("/register") ? releases.register(env, body, now) : releases.retire(env, body);
  }
  if (path === "/api/admin/boxes") return req.method === "GET" ? box.listBoxes(env) : wrongMethod("GET");
  if (path === "/api/admin/boxes/code") {
    if (req.method !== "POST") return wrongMethod("POST");
    if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
    const body = await readJson(req);
    if (!body || body === "too-big") return badBody();
    return box.makeBoxCode(env, body, now);
  }
  if (path === "/api/admin/boxes/key") {
    if (req.method !== "POST") return wrongMethod("POST");
    if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
    const body = await readJson(req);
    if (!body || body === "too-big") return badBody();
    return box.setBoxKey(env, body, now);
  }
  if (path === "/api/admin/apps") {
    if (req.method !== "POST") return wrongMethod("POST");
    if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
    return apps.upload(env, req, new URL(req.url));
  }
  if (path === "/api/admin/apps/allow") {
    if (req.method !== "POST") return wrongMethod("POST");
    if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
    const body = await readJson(req);
    if (!body || body === "too-big") return badBody();
    return apps.allow(env, body);
  }
  if (path === "/api/admin/probe") return req.method === "GET" ? probe.list(env) : wrongMethod("GET");
  if (path === "/api/admin/probe/download") return req.method === "GET" ? probe.download(env, new URL(req.url)) : wrongMethod("GET");
  if (path === "/api/admin/research") return req.method === "GET" ? research.list(env) : wrongMethod("GET");
  if (path === "/api/admin/research/stats") return req.method === "GET" ? research.statsFile(env, new URL(req.url)) : wrongMethod("GET");
  if (path === "/api/admin/research/download") return req.method === "GET" ? research.download(env, new URL(req.url)) : wrongMethod("GET");
  if (["/api/admin/research/box", "/api/admin/research/rates", "/api/admin/research/capture", "/api/admin/research/delete"].includes(path)) {
    if (req.method !== "POST") return wrongMethod("POST");
    if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
    const body = await readJson(req);
    if (!body || body === "too-big") return badBody();
    if (path.endsWith("/box")) return research.setBox(env, body, now);
    if (path.endsWith("/rates")) return research.setRates(env, body);
    return path.endsWith("/capture") ? research.captureNow(env, body, now) : research.deleteCapture(env, body);
  }
  if (path === "/api/admin/tx") return req.method === "GET" ? devtx.get(env, new URL(req.url)) : wrongMethod("GET");
  if (["/api/admin/tx/box", "/api/admin/tx/queue", "/api/admin/tx/session", "/api/admin/tx/cancel"].includes(path)) {
    if (req.method !== "POST") return wrongMethod("POST");
    if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
    const body = await readJson(req);
    if (!body || body === "too-big") return badBody();
    const s = Math.floor(now / 1000);
    if (path.endsWith("/box")) return devtx.setBox(env, body, s);
    if (path.endsWith("/queue")) return devtx.queue(env, body, s);
    return path.endsWith("/session") ? devtx.session(env, body, s) : devtx.cancel(env, body);
  }
  if (path === "/api/admin/preorders") return req.method === "GET" ? preorders.list(env, new URL(req.url), now) : wrongMethod("GET");
  if (path === "/api/admin/tester-signature") {
    if (req.method !== "GET") return wrongMethod("GET");
    const r = await env.DB.prepare("SELECT sig_png FROM responses WHERE email = ?1")
      .bind(String(new URL(req.url).searchParams.get("email") ?? "").toLowerCase()).first<{ sig_png: ArrayBuffer | number[] | null }>();
    if (!r?.sig_png) return json({ error: "No signature." }, 404);
    return new Response(new Uint8Array(r.sig_png as ArrayLike<number>), { headers: plainHeaders({ "Content-Type": "image/png", "Content-Security-Policy": "default-src 'none'" }) });
  }
  if (path === "/api/admin/stripe") return req.method === "GET" ? preorders.stripeStatus(env) : wrongMethod("GET");
  if (path === "/api/admin/preorders/signature") return req.method === "GET" ? preorders.signatureImage(env, new URL(req.url)) : wrongMethod("GET");
  if (path === "/api/admin/preorders/request" || path === "/api/admin/preorders/mark" || path === "/api/admin/preorders/step" || path === "/api/admin/preorders/refund") {
    if (req.method !== "POST") return wrongMethod("POST");
    if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
    const body = await readJson(req);
    if (!body || body === "too-big") return badBody();
    if (path.endsWith("/step")) return preorders.setStep(env, body, now);
    if (path.endsWith("/refund")) return preorders.refundAdmin(env, body);
    return path.endsWith("/request") ? preorders.requestPayments(env, body, now) : preorders.mark(env, body, now);
  }
  if (path === "/api/admin/shop") return req.method === "GET" ? shop.adminList(env) : wrongMethod("GET");
  if (path === "/api/admin/shop/stock" || path === "/api/admin/shop/ship") {
    if (req.method !== "POST") return wrongMethod("POST");
    if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
    const body = await readJson(req);
    if (!body || body === "too-big") return badBody();
    return path.endsWith("/stock") ? shop.setStock(env, body) : shop.ship(env, body, now);
  }
  if (path === "/api/admin/hand-updates") return req.method === "GET" ? handupdate.list(env, new URL(req.url), now) : wrongMethod("GET");
  if (path === "/api/admin/hand-updates/status" || path === "/api/admin/hand-updates/delete") {
    if (req.method !== "POST") return wrongMethod("POST");
    if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
    const body = await readJson(req);
    if (!body || body === "too-big") return badBody();
    return path.endsWith("/status") ? handupdate.setStatus(env, body, now) : handupdate.remove(env, body);
  }
  if (path === "/api/admin/dev") return req.method === "GET" ? listCerts(env, now) : wrongMethod("GET");
  if (path === "/api/admin/dev/checkins") {
    return req.method === "GET" ? checkins(env, Number(new URL(req.url).searchParams.get("serial"))) : wrongMethod("GET");
  }
  if (path === "/api/admin/dev/register" || path === "/api/admin/dev/revoke") {
    if (req.method !== "POST") return wrongMethod("POST");
    if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
    const body = await readJson(req);
    if (!body || body === "too-big") return badBody();
    return path.endsWith("/register") ? register(env, body, now) : revoke(env, body, now);
  }

  const actions: Record<string, (email: string) => Promise<Response>> = {
    "/api/admin/pick": (email) => pick(env, email, now),
    "/api/admin/unpick": (email) => unpick(env, email),
    "/api/admin/delete": async (email) => json({ ok: true, deleted: await deleteSignUp(env.DB, email) }),
  };
  const action = actions[path];
  if (!action) return notFound();
  if (req.method !== "POST") return wrongMethod("POST");
  // Changes only from the admin page itself (the cookie is SameSite=Strict as well).
  if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
  const body = await readJson(req);
  if (!body || body === "too-big" || typeof body.email !== "string" || !body.email) return badBody();
  const res = await action(body.email);
  ctx.waitUntil(caches.default.delete(new Request(new URL("/api/stats", req.url).toString())).catch(() => false));
  return res;
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) {
      // preorder.oceanlive.org: its home page is the pre-order page (wrangler.jsonc sends "/" here first).
      if (url.pathname === "/" && url.hostname.startsWith("preorder.")) {
        return env.ASSETS.fetch(new Request(new URL("/preorder", url).toString(), req));
      }
      return env.ASSETS.fetch(req);
    }
    const now = Date.now();
    try {
      if (url.pathname.startsWith("/api/admin/")) return await admin(req, env, ctx, url.pathname, now);
      if (url.pathname.startsWith("/api/maps/")) return await maps.handle(req, env, ctx, url.pathname, now);
      const fileId = /^\/api\/updates\/file\/(\d+)$/.exec(url.pathname);
      if (fileId) {
        if (req.method !== "GET" && req.method !== "HEAD") return wrongMethod("GET, HEAD");
        return await releases.file(env, req, Number(fileId[1]));
      }
      switch (url.pathname) {
        case "/api/health":
          // For status.oceanlive.org ("Driftwood updates and maps"): the database answers and, when
          // bound, the release bucket can be listed. Nothing private in the answer.
          if (req.method !== "GET" && req.method !== "HEAD") return wrongMethod("GET, HEAD");
          return await health(env);
        case "/api/info":
          if (req.method !== "GET" && req.method !== "HEAD") return wrongMethod("GET, HEAD");
          return json({ open: !isClosed(env) });
        case "/api/stats":
          if (req.method !== "GET" && req.method !== "HEAD") return wrongMethod("GET, HEAD");
          return await stats(req, env, ctx);
        case "/api/signup":
          if (req.method !== "POST") return wrongMethod("POST");
          return await signUp(req, env, ctx, now);
        case "/api/box/checkin":
        case "/api/box/pair/start":
        case "/api/box/pair/request":
        case "/api/box/pair/finish":
        case "/api/box/claim":
        case "/api/box/command": {
          // from cars, car screens and phones: no browser, no cookies
          if (req.method !== "POST") return wrongMethod("POST");
          // the raw body too: a box signs exactly what it sent (box.ts, device signatures)
          const raw = await req.clone().text();
          const body = await readJson(req);
          if (!body || body === "too-big") return badBody();
          const ip = req.headers.get("CF-Connecting-IP");
          if (ip && (await bump(env.DB, `box:${await sha256(`hardware:${ip}`)}`, HOUR, now)) > 600) {
            return json({ error: "Too many requests. Try again later." }, 429);
          }
          const signed = { path: url.pathname, raw, sig: req.headers.get("X-Nova-Sig") ?? "" };
          if (url.pathname === "/api/box/checkin") return await box.checkin(env, body, now, signed);
          if (url.pathname === "/api/box/pair/start") return await box.pairStart(env, body, now, signed);
          const fn = { "/api/box/pair/request": box.pairRequest, "/api/box/pair/finish": box.pairFinish, "/api/box/claim": box.claim,
            "/api/box/command": box.command }[url.pathname]!;
          return await fn(env, body, now);
        }
        case "/api/send/start":
        case "/api/send/part":
        case "/api/send/finish":
        case "/api/send/abort":
          return await send.handle(env, req, url, now);
        case "/api/inbox/dl":
          return await send.download(env, req, url, now);
        case "/api/backup/start":
        case "/api/backup/part":
        case "/api/backup/finish":
        case "/api/backup/list":
        case "/api/backup/file":
          return await backup.handle(env, req, url);
        case "/api/remote/next":
          if (req.method !== "GET") return wrongMethod("GET");
          return await remote.next(env, url);
        case "/api/remote/result":
          if (req.method !== "POST") return wrongMethod("POST");
          return await remote.result(env, req, url);
        case "/api/store/catalog":
          if (req.method !== "GET") return wrongMethod("GET");
          return await appstore.catalog(env);
        case "/api/dtc-catalog":
          // Fault-code descriptions for Ocean Live: 404 unless the owner set DTC_CATALOG_PUBLIC to "1".
          if (req.method !== "GET" && req.method !== "HEAD") return wrongMethod("GET, HEAD");
          return await dtccatalog.catalog(env, req);
        case "/api/apps":
          if (req.method !== "GET") return wrongMethod("GET");
          return await apps.list(env, url);
        case "/api/apps/file":
          if (req.method !== "GET") return wrongMethod("GET");
          return await apps.file(env, url);
        case "/api/box/probe":
          // a Nova app's car probe report (probe.ts): plain text, counted per network
          if (req.method !== "POST") return wrongMethod("POST");
          return await probe.upload(env, req, now);
        case "/api/box/research":
          // from a research board: a binary body, counted per board (research.ts)
          if (req.method !== "POST") return wrongMethod("POST");
          return await research.upload(env, req, url, now);
        case "/api/box/pair/poll":
          if (req.method !== "GET") return wrongMethod("GET");
          return await box.pairPoll(env, url.searchParams.get("code") ?? "", url.searchParams.get("secret") ?? "", now);
        case "/api/box/pair/status":
          if (req.method !== "GET") return wrongMethod("GET");
          return await box.pairStatus(env, url.searchParams.get("code") ?? "", now);
        case "/api/box/status":
          if (req.method !== "GET") return wrongMethod("GET");
          return await box.status(env, url, now);
        case "/api/updates":
          if (req.method !== "GET" && req.method !== "HEAD") return wrongMethod("GET, HEAD");
          return await releases.check(env, req, url, now);
        case "/api/updates/manifest":
          if (req.method !== "GET" && req.method !== "HEAD") return wrongMethod("GET, HEAD");
          return await releases.manifest(env, req, url);
        case "/api/dev/checkin": {
          // From the Nova app on a box with a developer certificate (no browser, no cookies).
          if (req.method !== "POST") return wrongMethod("POST");
          const body = await readJson(req);
          if (!body || body === "too-big") return badBody();
          const ip = req.headers.get("CF-Connecting-IP");
          if (ip && (await bump(env.DB, `dev:${await sha256(`hardware:${ip}`)}`, HOUR, now)) > 120) {
            return json({ error: "Too many check-ins. Try again later." }, 429);
          }
          return await checkin(env, body, now);
        }
        case "/api/preorder/info":
          if (req.method !== "GET" && req.method !== "HEAD") return wrongMethod("GET, HEAD");
          return await preorders.info(env);
        case "/api/preorder/build":
          if (req.method !== "GET" && req.method !== "HEAD") return wrongMethod("GET, HEAD");
          return await preorders.builds(env);
        case "/api/preorder":
        case "/api/preorder/lookup":
        case "/api/reservation":
        case "/api/reservation/confirm":
        case "/api/reservation/cancel":
        case "/api/reservation/pay": {
          if (req.method !== "POST") return wrongMethod("POST");
          if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
          // a reservation carries the drawn signature (a small PNG)
          const body = await readJson(req, url.pathname === "/api/preorder" ? 320 * 1024 : 16 * 1024);
          if (body === "too-big") return json({ error: "That's too long. Shorten the notes, or clear the signature and sign again." }, 413);
          if (!body) return badBody();
          const ip = req.headers.get("CF-Connecting-IP");
          const reserving = url.pathname === "/api/preorder" || url.pathname === "/api/preorder/lookup";
          if (ip && (await bump(env.DB, `${reserving ? "pre" : "res"}:${await sha256(`hardware:${ip}`)}`, HOUR, now)) > (reserving ? num(env.PER_IP_PER_HOUR, 5) : 30)) {
            return json({ error: "Too many tries from this network. Please try again in an hour." }, 429);
          }
          if (url.pathname === "/api/preorder/lookup") return await preorders.lookup(env, body);
          if (reserving) return await preorders.reserve(env, body, now);
          const token = tokenFrom(body.token);
          if (url.pathname === "/api/reservation") return await preorders.show(env, ctx, token, body.session, now);
          if (url.pathname === "/api/reservation/pay") return await preorders.pay(env, token, body.method, body.warranty);
          return url.pathname.endsWith("/confirm") ? await preorders.confirm(env, ctx, token, now) : await preorders.cancel(env, ctx, token, now);
        }
        case "/api/shop":
          if (req.method !== "GET" && req.method !== "HEAD") return wrongMethod("GET, HEAD");
          return await shop.catalog(env);
        case "/api/shop/checkout":
        case "/api/shop/order": {
          const checkingOut = url.pathname === "/api/shop/checkout";
          if (req.method !== (checkingOut ? "POST" : "GET")) return wrongMethod(checkingOut ? "POST" : "GET");
          if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
          const ip = req.headers.get("CF-Connecting-IP");
          if (ip && (await bump(env.DB, `shop${checkingOut ? "" : "-order"}:${await sha256(`hardware:${ip}`)}`, HOUR, now)) > (checkingOut ? 20 : 60)) {
            return json({ error: "Too many tries from this network. Please try again in an hour." }, 429);
          }
          if (!checkingOut) return await shop.order(env, ctx, url, now);
          const body = await readJson(req);
          if (body === "too-big") return json({ error: "That cart is too big." }, 413);
          if (!body) return badBody();
          return await shop.checkout(env, body, now);
        }
        case "/api/hand-update/info":
          if (req.method !== "GET" && req.method !== "HEAD") return wrongMethod("GET, HEAD");
          return handupdate.info();
        case "/api/hand-update": {
          if (req.method !== "POST") return wrongMethod("POST");
          if (!sameOrigin(req)) return json({ error: "Not allowed." }, 403);
          if (!(req.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) return json({ error: "Send JSON." }, 415);
          const body = await readJson(req);
          if (body === "too-big") return json({ error: "That's too long. Shorten the notes and try again." }, 413);
          if (!body) return badBody();
          return await handupdate.reserve(env, ctx, req, body, now);
        }
        case "/api/stripe/webhook":
          // from Stripe, not a browser: no same-origin check; the signature is checked instead
          if (req.method !== "POST") return wrongMethod("POST");
          return await preorders.webhook(env, ctx, req, now);
        case "/api/invite":
        case "/api/invite/answer":
          if (req.method !== "POST") return wrongMethod("POST");
          return await invite(req, env, ctx, now, url.pathname.endsWith("/answer"));
        default:
          return notFound();
      }
    } catch (e) {
      console.error("hardware error", e instanceof Error ? e.stack : e);
      return json({ error: "Something went wrong on my side. Please try again in a minute." }, 500);
    }
  },

  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    // Each cleanup on its own: one that fails (a missing table, say) doesn't stop the others.
    const jobs: [string, () => Promise<void>][] = [
      ["counters", () => cleanup(env.DB, Date.now())],
      ["box", () => box.cleanup(env, Date.now())],
      ["preorders", () => preorders.cleanup(env, Date.now())],
      ["shop", () => shop.cleanup(env, Date.now())],
      ["releases", () => releases.cleanup(env, Date.now())],
    ];
    for (const [name, job] of jobs) {
      try { await job(); } catch (e) { console.error(`scheduled cleanup ${name} failed: ${e instanceof Error ? e.message : String(e)}`); }
    }
  },
};

/** GET /api/health: { ok } — true when D1 answers and the release bucket (if bound) can be listed. A good
 *  answer is remembered for 30 s in this isolate, so calling it in a loop doesn't run storage operations each
 *  time; a bad one is never remembered, so recovery shows at once. */
let healthyUntil = 0;
async function health(env: Env): Promise<Response> {
  try {
    if (Date.now() >= healthyUntil) {
      await env.DB.prepare("SELECT 1").first();
      if (env.RELEASES) await env.RELEASES.list({ limit: 1 });
      healthyUntil = Date.now() + 30_000;
    }
    return json({ ok: true }, 200, { "Cache-Control": "no-store" });
  } catch {
    return json({ ok: false }, 503, { "Cache-Control": "no-store" });
  }
}
