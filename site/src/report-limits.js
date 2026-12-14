// The Nova report form's rate limits and duplicate check (src/report.js), in one Durable Object
// (ReportLimits, bound as REPORT_LIMITS, one instance named "nova-reports", SQLite storage).
//
// Why a Durable Object: one instance handles one request at a time, and every count below is a single
// synchronous SQL statement (INSERT ... ON CONFLICT ... RETURNING), so requests sent all at once can't
// all read the same old count and slip under the limit, as a read-then-write counter in R2 could.
//
// The network (IPv4 address, or IPv6 /64) is only ever kept as a SHA-256 hash with a random salt that
// this object makes on first use and keeps in its own storage: the salt never leaves it, and it isn't
// any other secret. Counters are deleted when their window ends (on the next request, and by the daily
// cron through the "clean" op).
//
// Ops (POST JSON to the stub, see call() in src/report.js), every limit given by the caller:
//   {op:"check", network, now, tryMax, ipMax, dayMax}
//       before the body is read: counts the attempt (every POST, valid or not) for the network, and
//       looks at the report counts without adding to them. -> {limited: "" | "network" | "day"}
//   {op:"report", network, token, number, now, ipMax, dayMax, email, emailMax}
//       a valid report about to be stored: a token seen before answers {duplicate: "<its number>"};
//       else counts the report (network per hour, all per UTC day), keeps the token for a day, and,
//       when email is true, counts the email. -> {limited} or {ok:true, email:true|false}
//   {op:"release", token}     the report couldn't be stored: forget the token so a retry stores it.
//   {op:"clean", now}         delete ended counters and tokens. -> {deleted}

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS counters (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS tokens (token TEXT PRIMARY KEY, number TEXT NOT NULL, expires_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)",
];

async function sha256hex(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

const rows = (cursor) => [...cursor];

export class ReportLimits {
  constructor(ctx) {
    this.sql = ctx.storage.sql;
    for (const q of SCHEMA) this.sql.exec(q);
  }

  async fetch(request) {
    let req;
    try {
      req = await request.json();
    } catch {
      return Response.json({ error: "bad request" }, { status: 400 });
    }
    try {
      return Response.json(await this.run(req));
    } catch (e) {
      return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }
  }

  salt() {
    const row = rows(this.sql.exec("SELECT v FROM meta WHERE k = 'salt'"))[0];
    if (row) return row.v;
    const v = [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, "0")).join("");
    this.sql.exec("INSERT OR IGNORE INTO meta (k, v) VALUES ('salt', ?)", v);
    return rows(this.sql.exec("SELECT v FROM meta WHERE k = 'salt'"))[0].v;
  }

  /** Adds one to a fixed-window counter and returns the new count (one statement: atomic). */
  bump(key, windowMs, now) {
    return rows(this.sql.exec(
      `INSERT INTO counters (key, count, reset_at) VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN reset_at <= ? THEN 1 ELSE count + 1 END,
         reset_at = CASE WHEN reset_at <= ? THEN excluded.reset_at ELSE reset_at END
       RETURNING count`,
      key, now + windowMs, now, now,
    ))[0].count;
  }

  peek(key, now) {
    const row = rows(this.sql.exec("SELECT count FROM counters WHERE key = ? AND reset_at > ?", key, now))[0];
    return row ? row.count : 0;
  }

  clean(now) {
    const a = rows(this.sql.exec("DELETE FROM counters WHERE reset_at <= ? RETURNING key", now)).length;
    const b = rows(this.sql.exec("DELETE FROM tokens WHERE expires_at <= ? RETURNING token", now)).length;
    return a + b;
  }

  async run(req) {
    const now = Number(req.now) || Date.now();
    const limit = (v, fallback) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback);
    // The only await: the hash. Everything after it is synchronous, so no other request runs in between.
    const net = req.network ? (await sha256hex(`report-ip:${this.salt()}:${req.network}`)).slice(0, 32) : "";
    const day = `day:${new Date(now).toISOString().slice(0, 10)}`;
    const emailDay = `email:${new Date(now).toISOString().slice(0, 10)}`;

    if (req.op === "clean") return { deleted: this.clean(now) };
    this.clean(now);

    if (req.op === "check") {
      if (net && this.bump(`try:${net}`, HOUR_MS, now) > limit(req.tryMax, 20)) return { limited: "network" };
      if (net && this.peek(`ip:${net}`, now) >= limit(req.ipMax, 5)) return { limited: "network" };
      if (this.peek(day, now) >= limit(req.dayMax, 100)) return { limited: "day" };
      return { limited: "" };
    }

    if (req.op === "report") {
      const token = typeof req.token === "string" ? req.token : "";
      if (token) {
        const seen = rows(this.sql.exec("SELECT number FROM tokens WHERE token = ? AND expires_at > ?", token, now))[0];
        if (seen) return { duplicate: seen.number };
      }
      if (net && this.bump(`ip:${net}`, HOUR_MS, now) > limit(req.ipMax, 5)) return { limited: "network" };
      if (this.bump(day, 2 * DAY_MS, now) > limit(req.dayMax, 100)) return { limited: "day" };
      if (token) this.sql.exec("INSERT OR REPLACE INTO tokens (token, number, expires_at) VALUES (?, ?, ?)", token, String(req.number), now + DAY_MS);
      const email = !!req.email && this.bump(emailDay, 2 * DAY_MS, now) <= limit(req.emailMax, 20);
      return { ok: true, email };
    }

    if (req.op === "release") {
      if (typeof req.token === "string" && req.token) this.sql.exec("DELETE FROM tokens WHERE token = ?", req.token);
      return { ok: true };
    }

    return { error: "unknown op" };
  }
}
