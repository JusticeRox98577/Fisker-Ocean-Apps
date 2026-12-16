/**
 * Car data upgrade (public/hand-update.html, at /hand-update): Fisker Ocean owners reserve a spot for the Driftwood
 * car data upgrade, done remotely by the owner of Ocean Live with the customer's laptop on the car's Wi-Fi. Nothing is booked
 * here: the owner gets an email with the request and writes back to agree a day, time and place.
 *
 * Public:
 *   GET  /api/hand-update/info   { open, visit, needs }   what the page shows about the visit
 *   POST /api/hand-update        { name, email, area, times, need, notes, version, heard, website } -> { ok, emailed }
 *
 * Admin (signed in, index.ts):
 *   GET  /api/admin/hand-updates         ?format=json|csv   newest first
 *   POST /api/admin/hand-updates/status  { id, status }     new | scheduled | done | cancelled
 *   POST /api/admin/hand-updates/delete  { id }
 *
 * The owner's address is never in this file: requests go to ADMIN_EMAIL (wrangler.jsonc vars or a secret).
 */
import type { Env } from "./env";
import { EMAIL, line, text } from "./form";
import { sendEmail } from "./mail";
import { num } from "./env";
import { bump, json, plainHeaders, sha256 } from "./util";

// EDIT: what the page and the confirmation email say about the visit. Change any of these and deploy;
// the page (public/hand-update.html) reads them from /api/hand-update/info. Plain friendly words, no em dashes.
export const VISIT = {
  /** What it costs. */
  price: "Free",
  /** How it's done. */
  where: "Done remotely: you stay with your car and your laptop, I connect and do the rest. We agree a time by email.",
  /** Who can book. */
  area: "Anywhere with Wi-Fi for the car. Your car and your laptop need to be on the same Wi-Fi network.",
  /** How long it takes. */
  length: "About 30 minutes, with the car in Park and switched on.",
  /** What to have ready. */
  bring: ["A laptop (Mac or Windows) on the same Wi-Fi as your car.", "Driftwood already installed. If it isn't yet, you'll need a Driftwood Shell install key first."],
  /** The Shell guide, linked next to "what to bring". */
  shellLink: "https://oceanlive.org/driftwood-shell",
  /** Set to false to close the form (the page then says so and the API refuses new requests). */
  open: true,
};

/** What they need. The ids are what the page sends (the radio values in hand-update.html). */
export const NEEDS: Record<string, string> = {
  "car-data": "Car data upgrade for Driftwood",
  other: "Something else",
};

export const STATUSES = ["new", "scheduled", "done", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const LABEL = "Driftwood car data upgrade";
/** Confirmation emails per address per day, so the form can't be used to flood someone's inbox. */
const CONFIRMS_PER_EMAIL_PER_DAY = 3;
/** Confirmation emails per day across all addresses, so rotating networks can't turn the form into a mailer. */
const CONFIRMS_PER_DAY = 50;

export interface HandRequest {
  name: string;
  email: string;
  area: string;
  times: string;
  need: string;
  notes: string;
  version: string;
  heard: string;
}

export type Checked = { ok: true; value: HandRequest } | { ok: false; error: string };

export function check(body: Record<string, unknown>): Checked {
  const name = line(body.name, 100);
  if (!name) return { ok: false, error: "Enter your name." };
  const email = line(body.email, 254).toLowerCase();
  if (!EMAIL.test(email)) return { ok: false, error: "Enter a valid email address." };
  const area = line(body.area, 100);
  if (!area) return { ok: false, error: "Tell me where you are." };
  const times = text(body.times, 500);
  if (!times) return { ok: false, error: "Tell me which days and times suit you." };
  const need = String(body.need ?? "").trim();
  if (!Object.prototype.hasOwnProperty.call(NEEDS, need)) return { ok: false, error: "Choose what you need." };
  return {
    ok: true,
    value: {
      name, email, area, times, need,
      notes: text(body.notes, 1000),
      version: line(body.version, 40),
      heard: line(body.heard, 200),
    },
  };
}

const isOpen = () => VISIT.open !== false;

/** GET /api/hand-update/info */
export function info(): Response {
  return json({ open: isOpen(), visit: VISIT, needs: NEEDS });
}

/** Free text with no blank lines, so the mail service can't turn a link on its own into a branded button. */
const tight = (s: string) => s.replace(/\n\s*\n+/g, "\n");

function ownerEmail(r: HandRequest, id: number, env: Env) {
  return {
    subject: `Car data upgrade request: ${r.name}, ${r.area}`,
    text: [
      `${r.name} reserved a spot for the Driftwood car data upgrade (request ${id}).`,
      [
        `Name: ${r.name}`,
        `Email: ${r.email}`,
        `City or area: ${r.area}`,
        `Needs: ${NEEDS[r.need]}`,
        `Driftwood version: ${r.version || "not given"}`,
        `Heard about it: ${r.heard || "not given"}`,
      ].join("\n"),
      `Days and times that suit them:\n${tight(r.times)}`,
      r.notes ? `Notes:\n${tight(r.notes)}` : "",
      `Reply to them at ${r.email} to agree a time and place. Mark it scheduled or done in the admin page:`,
      `${env.SITE_URL}/admin`,
    ].filter(Boolean).join("\n\n"),
  };
}

/**
 * The visitor's confirmation. Anyone can type any address into the form, so this repeats nothing they typed
 * (no name, area, times or notes): only fixed text and the choice label, so it can't carry someone else's message.
 */
function visitorEmail(r: HandRequest) {
  return {
    subject: "Your Driftwood car data upgrade request",
    text: [
      "Hi,",
      "Thanks for asking for the Driftwood car data upgrade. I'll email you soon to agree a day and time, and send the short laptop steps. Nothing is booked until we've agreed on it.",
      `What you asked for: ${NEEDS[r.need]}`,
      [`${VISIT.price}. ${VISIT.length}`, `Have ready: ${VISIT.bring.join(" ")}`, `About the Shell key: ${VISIT.shellLink}`].join("\n"),
      "Changed your mind, or need to change something? Just reply to this email.",
    ].join("\n\n"),
  };
}

/** POST /api/hand-update (index.ts has already checked the method, the origin and the body's shape). */
export async function reserve(env: Env, ctx: ExecutionContext, req: Request, body: Record<string, unknown>, now: number): Promise<Response> {
  if (!isOpen()) return json({ error: "Car data upgrades are closed for now. Please check back later." }, 403);
  // Honeypot: people never see this field, so anything in it is a bot. Answer as if it worked.
  if (String(body.website ?? "").trim()) return json({ ok: true, emailed: true });

  const checked = check(body);
  if (!checked.ok) return json({ error: checked.error }, 400);
  const r = checked.value;

  const ip = req.headers.get("CF-Connecting-IP");
  if (ip && (await bump(env.DB, `hand:${await sha256(`hardware:${ip}`)}`, HOUR, now)) > num(env.PER_IP_PER_HOUR, 5)) {
    return json({ error: "Too many requests from this network. Please try again in an hour." }, 429);
  }

  const row = await env.DB.prepare(
    `INSERT INTO hand_updates (created_at, updated_at, name, email, area, times, need, notes, version, heard)
     VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) RETURNING id`,
  ).bind(now, r.name, r.email, r.area, r.times, r.need, r.notes, r.version, r.heard).first<{ id: number }>();
  const id = row?.id ?? 0;

  // The owner always hears about it (in the background: the visitor doesn't wait for it).
  ctx.waitUntil(sendEmail(env, { label: LABEL, to: env.ADMIN_EMAIL, ...ownerEmail(r, id, env) })
    .then((x) => { if (!x.ok) console.error("hand update notice not sent", x.error); }));

  // The visitor gets a short confirmation, a few per address per day at most.
  let emailed = false;
  if (
    (await bump(env.DB, `hand-mail:${await sha256(`hardware:${r.email}`)}`, DAY, now)) <= CONFIRMS_PER_EMAIL_PER_DAY &&
    (await bump(env.DB, "hand-mail:all", DAY, now)) <= CONFIRMS_PER_DAY
  ) {
    const sent = await sendEmail(env, { label: LABEL, to: r.email, ...visitorEmail(r) });
    emailed = sent.ok;
    if (!sent.ok) console.error("hand update confirmation not sent", sent.error);
  }
  return json({ ok: true, emailed });
}

interface Row {
  id: number;
  created_at: number;
  updated_at: number;
  name: string;
  email: string;
  area: string;
  times: string;
  need: string;
  notes: string;
  version: string;
  heard: string;
  status: Status;
}

const shape = (r: Row) => ({
  id: r.id, createdAt: r.created_at, updatedAt: r.updated_at, name: r.name, email: r.email, area: r.area, times: r.times,
  need: r.need, needLabel: NEEDS[r.need] ?? r.need, notes: r.notes, version: r.version, heard: r.heard, status: r.status,
});

/** CSV for a spreadsheet. Cells a spreadsheet would run as a formula are prefixed with '. */
export function toCsv(rows: Row[]): string {
  const cell = (v: unknown) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const iso = (ms: number) => new Date(ms).toISOString();
  const lines = [["id", "created_at", "status", "name", "email", "area", "times", "need", "notes", "version", "heard", "updated_at"].join(",")];
  for (const r of rows) {
    lines.push([r.id, iso(r.created_at), r.status, r.name, r.email, r.area, r.times, NEEDS[r.need] ?? r.need, r.notes, r.version, r.heard, iso(r.updated_at)].map(cell).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

/** GET /api/admin/hand-updates */
export async function list(env: Env, url: URL, now: number): Promise<Response> {
  const { results } = await env.DB.prepare("SELECT * FROM hand_updates ORDER BY created_at DESC, id DESC").all<Row>();
  if (url.searchParams.get("format") === "csv") {
    return new Response(toCsv(results), {
      headers: plainHeaders({
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="driftwood-hand-updates-${new Date(now).toISOString().slice(0, 10)}.csv"`,
      }),
    });
  }
  return json({ requests: results.map(shape), statuses: STATUSES, needs: NEEDS });
}

const idFrom = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : 0);

/** POST /api/admin/hand-updates/status */
export async function setStatus(env: Env, body: Record<string, unknown>, now: number): Promise<Response> {
  const id = idFrom(body.id);
  const status = String(body.status ?? "");
  if (!id) return json({ error: "Which request?" }, 400);
  if (!(STATUSES as readonly string[]).includes(status)) return json({ error: `Status is one of: ${STATUSES.join(", ")}.` }, 400);
  const r = await env.DB.prepare("UPDATE hand_updates SET status = ?2, updated_at = ?3 WHERE id = ?1").bind(id, status, now).run();
  if (!r.meta.changes) return json({ error: "That request isn't there any more." }, 404);
  return json({ ok: true, id, status });
}

/** POST /api/admin/hand-updates/delete */
export async function remove(env: Env, body: Record<string, unknown>): Promise<Response> {
  const id = idFrom(body.id);
  if (!id) return json({ error: "Which request?" }, 400);
  const r = await env.DB.prepare("DELETE FROM hand_updates WHERE id = ?1").bind(id).run();
  return json({ ok: true, deleted: r.meta.changes > 0 });
}
