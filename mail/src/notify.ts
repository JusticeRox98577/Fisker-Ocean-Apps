/**
 * Sending for other Ocean Live Workers, over a service binding (never reachable from the internet).
 * The hardware beta (hardware/) uses it for its sign-in links and tester invitations, so it needs no
 * Resend key of its own.
 *
 *   env.MAIL.send({ from: "justice@oceanlive.org", to: "someone@example.com", subject, text, label? })
 *
 * The text is sent as is, plus the branded HTML version every oceanlive.org email gets (src/letter.ts).
 * Optional: `replyTo` (one address replies go to) and `attachments` (at most MAX_NOTICE_FILES files,
 * MAX_NOTICE_BYTES together). The site's Nova report form (site/src/report.js) uses both. An older
 * caller that sends neither is unchanged.
 *
 * It goes through the same path as webmail: `from` must be a mailbox here, the same sending limits
 * apply, and a copy is kept in that mailbox's Sent folder. One recipient per email.
 *
 * NOTICE_PER_DAY (wrangler.jsonc) can also give a sender its own daily cap, e.g. "nova@oceanlive.org=20"
 * for the site's report form, so a flood from one caller stops at its cap and leaves the rest of the shared
 * daily budget (SEND_PER_DAY) for the others, such as the hardware beta's sign-in emails.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import type { Env } from "./env";
import { num } from "./env";
import { bump } from "./limits";
import { sendMail } from "./send";
import { canonicalAddress, isValidAddress, oneLine } from "./util";

/** Files per notice, and their bytes together (well under Resend's 40 MB after base64). */
export const MAX_NOTICE_FILES = 5;
const DAY_MS = 24 * 3600 * 1000;
export const MAX_NOTICE_BYTES = 15 * 1024 * 1024;

export interface NoticeAttachment {
  filename: string;
  contentType: string;
  content: ArrayBuffer | Uint8Array;
}

export interface Notice {
  from: string;
  to: string;
  subject: string;
  text: string;
  /** The small tag at the top right of the branded email, e.g. "Nova beta" (optional). */
  label?: string;
  /** One address replies go to (Reply-To), e.g. the person who filled in a form (optional). */
  replyTo?: string;
  /** Files to attach (optional). */
  attachments?: NoticeAttachment[];
}

export type NoticeResult = { ok: true } | { ok: false; error: string };

export async function sendNotice(env: Env, notice: Notice, now = Date.now()): Promise<NoticeResult> {
  const from = canonicalAddress(String(notice?.from ?? ""));
  const box = from ? await env.DB.prepare("SELECT 1 AS ok FROM mailboxes WHERE address = ?1").bind(from).first() : null;
  if (!box) return { ok: false, error: `${String(notice?.from ?? "")} isn't a mailbox on mail.oceanlive.org.` };
  const to = String(notice.to ?? "").trim();
  if (!isValidAddress(to)) return { ok: false, error: "Send to one valid address." };
  const subject = String(notice.subject ?? "").trim();
  const text = String(notice.text ?? "");
  if (!subject || !text.trim()) return { ok: false, error: "A notice needs a subject and text." };

  let replyTo: string | undefined;
  if (notice.replyTo !== undefined && notice.replyTo !== null && notice.replyTo !== "") {
    replyTo = String(notice.replyTo).trim();
    if (!isValidAddress(replyTo)) return { ok: false, error: "replyTo must be one valid address." };
  }
  const files: { filename: string; contentType: string; bytes: Uint8Array }[] = [];
  if (notice.attachments !== undefined) {
    if (!Array.isArray(notice.attachments) || notice.attachments.length > MAX_NOTICE_FILES) {
      return { ok: false, error: `At most ${MAX_NOTICE_FILES} attachments.` };
    }
    let total = 0;
    for (const a of notice.attachments) {
      const c = a?.content;
      const bytes = c instanceof Uint8Array ? c : c instanceof ArrayBuffer ? new Uint8Array(c) : null;
      if (!bytes || !bytes.byteLength) return { ok: false, error: "An attachment is empty or not bytes." };
      total += bytes.byteLength;
      if (total > MAX_NOTICE_BYTES) return { ok: false, error: "Attachments are too large together." };
      const name = oneLine(a.filename, 120) || "attachment";
      const type = /^[\w.+-]+\/[\w.+-]+$/.test(String(a.contentType ?? "")) ? String(a.contentType) : "application/octet-stream";
      files.push({ filename: name, contentType: type, bytes });
    }
  }

  const form = new FormData();
  form.set("to", to);
  form.set("subject", subject.slice(0, 300));
  form.set("text", text.slice(0, 50_000));
  if (notice.label) form.set("label", String(notice.label).slice(0, 40));

  const cap = senderCaps(env.NOTICE_PER_DAY).get(from);
  if (cap !== undefined && (await bump(env.DB, `notice:${from}:day`, DAY_MS, now)) > cap) {
    return { ok: false, error: `${from} has sent its ${cap} notices for today.` };
  }

  const res = await sendMail(
    new Request("https://mail.oceanlive.org/api/send", { method: "POST", body: form }),
    env,
    { mailbox: from, csrf: "", tokenHash: "" },
    now,
    { replyTo, files },
  );
  if (res.ok) return { ok: true };
  const out = (await res.json().catch(() => ({}))) as { error?: string };
  return { ok: false, error: out.error || `Sending failed (${res.status}).` };
}

/** "a@oceanlive.org=20, b@oceanlive.org=5" -> Map(address -> daily cap). Bad entries are ignored. */
export function senderCaps(value: string | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const part of String(value ?? "").split(",")) {
    const [addr, n] = part.split("=").map((x) => x.trim());
    const address = canonicalAddress(addr ?? "");
    if (address && n) out.set(address, num(n, 0) || 0);
  }
  return out;
}

export class Notify extends WorkerEntrypoint<Env> {
  async send(notice: Notice): Promise<NoticeResult> {
    return sendNotice(this.env, notice);
  }
}
