// Publishes the Android APKs to oceanlive.org's downloads: files in the R2 bucket ocean-live-downloads,
// which src/worker.js serves at fixed URLs. The site itself is not deployed. Layout and steps:
// tools/downloads-lib.mjs.
//
// Channels:  stable  -> /downloads/OceanLive-Android.apk, /downloads/OceanLive-Wear.apk, /downloads/latest.json
//            preview -> the same under /downloads/preview/ (unlisted; never used by the pages)
//            nova    -> /downloads/nova/OceanLive-Nova.apk, /downloads/nova/latest.json (the Nova launcher for
//                       AI boxes and Pulse units; published by the Oceanlive-nova repository's release workflow)
//
// Usage (from the repository root or site/; Node 20+, no dependencies):
//   node site/tools/downloads.mjs publish --channel stable|preview --android <apk> --wear <apk> \
//        --version <x.y.z> --build <n> --commit <sha>    upload a build and switch the channel to it. Refused when
//                                    an APK isn't signed with Ocean Live's release key, or the build is older than
//                                    the channel's (--allow-older to go back on purpose)
//   node site/tools/downloads.mjs publish --channel nova --nova <apk> --version <x.y.z> --build <n> --commit <sha>
//                                    the same for the Driftwood launcher
//   node site/tools/downloads.mjs seed [--base <origin>] [--skip <channel>]
//                                    copy each channel R2 doesn't have yet from the downloads deployed in
//                                    public/ the old way; --skip leaves a channel out (the Android workflow
//                                    skips the one it publishes next)
//   node site/tools/downloads.mjs check                   read-only: fail unless R2 has a valid stable
//                                                          channel (run before every deploy of the site)
//   add --dry-run to publish or seed to check (and for seed, fetch and verify) everything without calling wrangler.
// Wrangler reads CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID from the environment. seed reads the live site at
// --base, or at DOWNLOADS_ORIGIN from the environment (below); without either it only checks that R2 has the channels.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { DownloadsError, checkApk, checkChannel, checkR2, checkSigner, die, publish, seed } from "./downloads-lib.mjs";

const WRANGLER = "wrangler@4.162.0";
const BUCKET = "ocean-live-downloads";
// Where seed reads the live site's downloads. oceanlive.org's bot protection turns GitHub's computers away, so the
// workflow gives the site's workers.dev address (the same files, outside that protection) in DOWNLOADS_ORIGIN, from the
// secret of that name. It isn't written here, as this repository is public, and it is never printed.
const PUBLIC = "https://oceanlive.org";
const LIVE = (process.env.DOWNLOADS_ORIGIN || "").trim().replace(/\/+$/, "");
const TRY_MS = 4 * 60 * 1000; // for one try: the largest file takes well under a minute
const NOT_FOUND = /The specified key does not exist/;

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const warn = (msg) => console.log(`::warning::${msg}`);

// R2 through wrangler (--remote: wrangler 4 works on a local copy otherwise). Each call is tried up to
// three times; a missing key is an answer, not a failure.
function wranglerR2(dir) {
  let n = 0;
  const win = process.platform === "win32";
  function run(what, args, capture) {
    let r, why;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const argv = ["--yes", WRANGLER, ...args, "--remote"];
      // On Windows npx is a .cmd file, which only starts through the shell.
      r = spawnSync("npx", win ? argv.map((a) => `"${a}"`) : argv, {
        cwd: dir,
        shell: win,
        encoding: "utf8",
        stdio: capture ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"],
        timeout: TRY_MS,
        maxBuffer: 16 * 1024 * 1024,
      });
      // Taking too long is a failed try like any other; not starting at all won't get better.
      const late = r.error && r.error.code === "ETIMEDOUT";
      if (r.error && !late) die(`could not start wrangler for ${what}: ${r.error.message}`);
      if (r.status === 0 || (capture && NOT_FOUND.test(r.stdout + r.stderr))) return r;
      why = late ? `no answer in ${TRY_MS / 60000} minutes` : `exit ${r.status}`;
      if (attempt < 3) {
        console.log(`${what} failed (${why}), trying again`);
        sleep(2000 * attempt);
      }
    }
    if (capture) process.stderr.write(r.stderr || "");
    die(`${what} failed (${why})`);
  }
  return {
    async get(key) {
      const file = join(dir, `get-${++n}`);
      const r = run(`reading ${key}`, ["r2", "object", "get", `${BUCKET}/${key}`, "--file", file], true);
      if (r.status !== 0) return null;
      const buf = readFileSync(file);
      rmSync(file, { force: true });
      return buf;
    },
    async put(key, buf, type) {
      const file = join(dir, `put-${++n}`);
      writeFileSync(file, buf);
      run(`uploading ${key}`, ["r2", "object", "put", `${BUCKET}/${key}`, "--file", file, "--content-type", type], false);
      rmSync(file, { force: true });
    },
    async delete(key) {
      run(`deleting ${key}`, ["r2", "object", "delete", `${BUCKET}/${key}`], false);
    },
  };
}

// A dry run never reaches R2; publish and seed don't call it then, and this makes sure.
const refuse = async () => die("a dry run must not touch R2");
const noR2 = { get: refuse, put: refuse, delete: refuse };

function readApk(path, flag) {
  const src = resolve(path);
  if (!existsSync(src) || !statSync(src).isFile()) die(`--${flag} ${src} does not exist`);
  const buf = readFileSync(src);
  checkApk(buf, src);
  checkSigner(buf, src);
  return buf;
}

// Fetches a file of the site as deployed (the old static downloads); null for a 404.
function liveFetcher(base) {
  return async (path) => {
    if (!base) die(`the address to read ${path} from isn't set. On GitHub, add the repository secret DOWNLOADS_ORIGIN (https:// and the site Worker's workers.dev address). On your own computer, add --base ${PUBLIC}`);
    let last;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        // Cache-busting query: the live copy, not one an edge or proxy kept.
        const r = await fetch(base + path + "?v=" + Date.now(), { headers: { "Cache-Control": "no-cache" }, redirect: "error" });
        if (r.status === 404) return null;
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return Buffer.from(await r.arrayBuffer());
      } catch (e) {
        last = e;
        if (attempt < 3) await new Promise((ok) => setTimeout(ok, 2000 * attempt));
      }
    }
    // only the public address is named: the other one stays out of logs
    die(`could not fetch ${base === PUBLIC ? base + path : path + " from the site"}: ${last.message}. Nothing copied.`);
  };
}

let code = 0;
const tmp = mkdtempSync(join(tmpdir(), "ol-downloads-"));
try {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      strict: true,
      options: {
        channel: { type: "string" },
        android: { type: "string" },
        wear: { type: "string" },
        nova: { type: "string" },
        version: { type: "string" },
        build: { type: "string" },
        commit: { type: "string" },
        base: { type: "string" },
        skip: { type: "string" },
        "allow-older": { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
      },
    });
  } catch (e) {
    die(e.message);
  }
  const { values: opt, positionals } = parsed;
  const [command, ...extra] = positionals;
  if (extra.length) die(`unexpected argument "${extra[0]}"`);
  const dryRun = opt["dry-run"];
  if (opt["allow-older"] && command !== "publish") die("--allow-older is for publish only");
  const r2 = dryRun ? noR2 : wranglerR2(tmp);
  const tokenNote = () => {
    if (!dryRun && !process.env.CLOUDFLARE_API_TOKEN) console.log("CLOUDFLARE_API_TOKEN is not set: wrangler will use its own login, if any.");
  };

  if (command === "publish") {
    if (opt.base || opt.skip) die(`--${opt.base ? "base" : "skip"} is for seed only`);
    if (!opt.channel) die("publish needs --channel");
    checkChannel(opt.channel);
    const nova = opt.channel === "nova";
    const need = nova ? ["nova"] : ["android", "wear"];
    for (const k of [...need, "version", "build", "commit"]) if (!opt[k]) die(`publish --channel ${opt.channel} needs --${k}`);
    for (const k of nova ? ["android", "wear"] : ["nova"]) if (opt[k]) die(`--${k} is not used by the ${opt.channel} channel`);
    const apks = Object.fromEntries(need.map((k) => [k, readApk(opt[k], k)]));
    tokenNote();
    const info = await publish({
      r2,
      channel: opt.channel,
      apks,
      version: opt.version,
      build: opt.build,
      commit: opt.commit,
      allowOlder: opt["allow-older"],
      dryRun,
      warn,
    });
    console.log(dryRun ? "Dry run: nothing uploaded." : `Published ${info.version} build ${info.build} to the ${opt.channel} channel.`);
  } else if (command === "seed") {
    for (const k of ["channel", "android", "wear", "nova", "version", "build", "commit"]) if (opt[k]) die(`--${k} is for publish only`);
    const base = opt.base || LIVE;
    if (base && !/^(https:\/\/[^/]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(base)) die(`${opt.base ? "--base" : "DOWNLOADS_ORIGIN"} must be an https origin (or http://localhost for testing)`);
    // Another origin is for testing the fetch and verify steps only: never copy its files into R2.
    if (base && ![LIVE, PUBLIC].includes(base) && !dryRun) die(`--base ${base} is only allowed with --dry-run`);
    if (opt.skip) checkChannel(opt.skip);
    tokenNote();
    const done = await seed({ r2, fetchLive: liveFetcher(base), skip: opt.skip ? [opt.skip] : [], dryRun, warn });
    const summary = Object.entries(done).map(([channel, what]) => `${channel} ${what}`).join(", ");
    console.log(`Seed done: ${summary}.${dryRun ? " Dry run: nothing uploaded." : ""}`);
  } else if (command === "check") {
    for (const k of ["channel", "android", "wear", "nova", "version", "build", "commit", "base", "skip"]) if (opt[k]) die(`--${k} is not used by check`);
    if (dryRun) die("check only reads R2; it has no --dry-run");
    tokenNote();
    await checkR2({ r2, warn });
    console.log("R2 has the stable downloads, so the site can be deployed.");
  } else {
    die(`the first argument must be publish, seed or check${command ? `, not "${command}"` : ""} (usage at the top of site/tools/downloads.mjs)`);
  }
} catch (e) {
  console.error(`::error::downloads: ${e instanceof DownloadsError ? e.message : e.stack || e}`);
  code = 1;
} finally {
  // Never leave APK copies behind.
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(code);
