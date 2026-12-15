// Static checks for public/: every local reference resolves to a file, in-page anchors exist,
// the CSP hash matches the inline import map, and nothing loads from a third party (the CSP's
// connect-src is 'self' only and every fetch is same-origin). Also checks that src/worker.js
// serves the APK downloads with their headers.
// Usage (from site/): node tools/check-site.mjs
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, dirname, relative, resolve, extname } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { NAV } from "./site-layout.mjs";

const ROOT = fileURLToPath(new URL("../public/", import.meta.url));
const files = [];
(function walk(d) { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : files.push(p); } })(ROOT);
const rel = (p) => relative(ROOT, p).split("\\").join("/");
let problems = 0, checked = 0;
const fail = (where, msg) => { problems++; console.log(`FAIL ${where}: ${msg}`); };

// Map a site URL path to a file the static-assets Worker would serve.
function resolveUrl(path) {
  const clean = decodeURIComponent(path.split("#")[0].split("?")[0]);
  if (clean === "" || clean === "/") return join(ROOT, "index.html");
  const p = join(ROOT, clean);
  if (existsSync(p) && statSync(p).isFile()) return p;
  if (existsSync(p + ".html")) return p + ".html";
  if (existsSync(join(p, "index.html"))) return join(p, "index.html");
  return null;
}
const ids = new Map();
const idsOf = (file) => {
  if (!ids.has(file)) ids.set(file, new Set([...readFileSync(file, "utf8").matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
  return ids.get(file);
};
function checkRef(where, url, base) {
  if (/^(mailto:|tel:|data:|javascript:)/.test(url)) return;
  if (/^https?:\/\//.test(url)) return;
  // The launcher's fixed download URL: served by src/worker.js from R2 (the nova channel), never in public/.
  if (url === "/downloads/nova/OceanLive-Nova.apk") return;
  checked++;
  let target;
  if (url.startsWith("#")) target = base;
  else if (url.startsWith("/")) target = resolveUrl(url);
  else target = resolveUrl("/" + rel(resolve(dirname(base), url.split("#")[0])));
  if (!target) return fail(where, `${url} does not resolve`);
  const hash = url.includes("#") ? url.split("#")[1] : "";
  if (hash && target.endsWith(".html") && !idsOf(target).has(hash)) fail(where, `${url}: no id="${hash}" in ${rel(target)}`);
}

// HTML: src, href, import map, inline styles/scripts, third-party loads. Links (never loads) may also
// go to the account page and the status page, which are separate Workers.
const ALLOWED_LINKS = /^https:\/\/(github\.com|play\.google\.com|sketchfab\.com|creativecommons\.org|www\.anthropic\.com|threejs\.org|www\.kicad\.org|gsap\.com|oceanlive\.org|account\.oceanlive\.org|status\.oceanlive\.org|hardware\.oceanlive\.org|preorder\.oceanlive\.org|testflight\.apple\.com|groups\.google\.com)\//;
for (const f of files.filter((f) => f.endsWith(".html"))) {
  const html = readFileSync(f, "utf8");
  const where = rel(f);
  for (const m of html.matchAll(/\s(src|href)="([^"]+)"/g)) {
    const [, attr, url] = m;
    if (/^https?:/.test(url)) {
      const tag = html.slice(html.lastIndexOf("<", m.index), m.index + 1);
      const loads = attr === "src" || /<link[^>]*rel="(stylesheet|preload|modulepreload|icon)"/.test(tag + html.slice(m.index, html.indexOf(">", m.index)));
      if (loads) fail(where, `third-party resource ${url}`);
      else if (!ALLOWED_LINKS.test(url)) fail(where, `unexpected external link ${url}`);
      continue;
    }
    checkRef(where, url, f);
  }
  if (/\sstyle="/.test(html)) fail(where, "inline style attribute (blocked by the CSP)");
  if (/<style[\s>]/.test(html)) fail(where, "inline <style> (blocked by the CSP)");
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/type="(application\/ld\+json)"/.test(m[1])) continue;
    if (/type="importmap"/.test(m[1])) {
      const hash = "sha256-" + createHash("sha256").update(m[2]).digest("base64");
      const headers = readFileSync(join(ROOT, "_headers"), "utf8");
      if (!headers.includes(`'${hash}'`)) fail(where, `import map hash ${hash} is not in the CSP`);
      for (const [k, v] of Object.entries(JSON.parse(m[2]).imports)) {
        if (k.endsWith("/")) { if (!existsSync(join(ROOT, v))) fail(where, `import map ${k} -> ${v} missing`); }
        else checkRef(where + " importmap", v, f);
      }
      continue;
    }
    fail(where, "inline script (blocked by the CSP)");
  }
  if (/@(gmail|googlemail)\.com/i.test(html)) fail(where, "personal email address");
  if (!/not affiliated with or endorsed by Fisker Inc\./.test(html)) fail(where, "missing the Fisker disclaimer");
  if (!html.includes('href="/credits"')) fail(where, "no link to /credits");
  if (!html.includes("security/advisories/new")) fail(where, "no Report a vulnerability link");
  if (/SECURITY\.md" rel="noopener">Report a vulnerability/.test(html)) fail(where, "Report a vulnerability points at SECURITY.md");
}

// JS modules: static imports, dynamic imports, fetch and loaded scripts.
// src/report.js holds the Driftwood report endpoint that src/worker.js routes to.
const workerSrc = ["worker.js", "report.js"].map((f) => readFileSync(fileURLToPath(new URL(`../src/${f}`, import.meta.url)), "utf8")).join("\n");
// The import map (three.js) is on the pages with 3D (/inside); all of them carry the same one.
const importMap = (() => {
  for (const f of files.filter((f) => f.endsWith(".html"))) {
    const m = readFileSync(f, "utf8").match(/<script type="importmap">([\s\S]*?)<\/script>/);
    if (m) return JSON.parse(m[1]).imports;
  }
  return {};
})();
function resolveSpecifier(spec, from) {
  if (spec.startsWith("/")) return join(ROOT, spec);
  if (spec.startsWith(".")) return resolve(dirname(from), spec);
  for (const [k, v] of Object.entries(importMap)) {
    if (k.endsWith("/") ? spec.startsWith(k) : spec === k) return join(ROOT, k.endsWith("/") ? v + spec.slice(k.length) : v);
  }
  return null;
}
for (const f of files.filter((f) => f.endsWith(".js") && !rel(f).startsWith("vendor/gsap/"))) {
  const src = readFileSync(f, "utf8");
  const where = rel(f);
  const specs = [
    ...[...src.matchAll(/(?:^|[;\s}])(?:import|export)\s*(?:[^'"`;]*?from\s*)?["']([^"']+)["']/g)].map((m) => m[1]),
    ...[...src.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]),
  ];
  for (const s of specs) {
    checked++;
    const target = resolveSpecifier(s, f);
    if (!target || !existsSync(target)) fail(where, `import "${s}" does not resolve`);
  }
  // /api/ paths are answered by src/worker.js, not by a file: each one a page uses must be one it forwards.
  for (const m of src.matchAll(/["'](\/api\/[^"'?#]*)["']/g)) {
    checked++;
    if (!workerSrc.includes(`"${m[1]}"`)) fail(where, `${m[1]} is not an endpoint in src/worker.js`);
  }
  for (const m of src.matchAll(/(?:fetch|loadModel|load)\(\s*["'](\/[^/"'][^"']*)["']/g)) {
    if (m[1].startsWith("/api/")) continue; // checked above
    // /downloads/ is served by src/worker.js from R2 (checked below) and is never in public/.
    if (m[1].startsWith("/downloads/")) {
      if (m[1].startsWith("/downloads/preview/")) fail(where, `the pages must not use the preview channel (${m[1]})`);
      continue;
    }
    checked++;
    if (!resolveUrl(m[1])) fail(where, `${m[1]} does not resolve`);
  }
  // Same origin only: no fetch to a full or protocol-relative URL, and no GitHub API any more.
  for (const m of src.matchAll(/fetch\(\s*["'`]((?:https?:)?\/\/[^"'`]+)["'`]/g)) fail(where, `fetch to another origin ${m[1]}`);
  if (!rel(f).startsWith("vendor/") && /api\.github\.com/.test(src)) fail(where, "uses the GitHub API (the site makes no third-party requests)");
}

// CSP: no third-party connections.
const headers = readFileSync(join(ROOT, "_headers"), "utf8");
{
  const csp = (headers.match(/Content-Security-Policy:([^\n]*)/) || [])[1] || "";
  const connect = ((csp.match(/connect-src([^;]*)/) || [])[1] || "").trim();
  if (connect !== "'self'") fail("_headers", `connect-src must be 'self' only, got "${connect}"`);
}

// Downloads: src/worker.js serves both channels from R2 and sets their headers itself (_headers is never
// applied to a Worker's responses), so wrangler.jsonc must send /downloads/* to it, and the files must not
// be in public/. Each download path is asked for here, with a stand-in bucket.
{
  const APK = "application/vnd.android.package-archive";
  const config = readFileSync(fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)), "utf8");
  if (!config.includes('"/downloads/*"')) fail("wrangler.jsonc", "run_worker_first does not send /downloads/* to src/worker.js");
  if (!/"binding":\s*"DOWNLOADS",\s*"bucket_name":\s*"ocean-live-downloads"/.test(config)) fail("wrangler.jsonc", "no DOWNLOADS binding to the ocean-live-downloads bucket");
  if (/^\/downloads/m.test(headers)) fail("_headers", "has a /downloads rule; src/worker.js sets the download headers");
  if (existsSync(join(ROOT, "downloads"))) fail("downloads", "public/downloads/ must not exist: the APKs are in R2");
  const { default: worker } = await import("../src/worker.js");
  const objects = new Map();
  const apk = Buffer.from("PK\x03\x04 check-site");
  for (const [channel, prefix] of [["stable", "/downloads/"], ["preview", "/downloads/preview/"]]) {
    const files = {};
    for (const [key, file] of [["android", "OceanLive-Android.apk"], ["wear", "OceanLive-Wear.apk"]]) {
      const object = `${channel}/b1-0123abcd/${file}`;
      objects.set(object, apk);
      files[key] = { name: file, path: prefix + file, size: apk.length, sha256: createHash("sha256").update(apk).digest("hex"), object };
    }
    objects.set(`${channel}/latest.json`, Buffer.from(JSON.stringify({ version: "1.0.0", short: "1", build: 1, commit: "0123abcd", files })));
  }
  const obj = (k) => objects.has(k) ? { size: objects.get(k).length, etag: "e", httpEtag: '"e"', body: new Response(objects.get(k)).body, text: async () => objects.get(k).toString("utf8") } : null;
  const env = { DOWNLOADS: { get: async (k) => obj(k), head: async (k) => obj(k) }, ASSETS: { fetch: async () => new Response("not found", { status: 404 }) } };
  for (const prefix of ["/downloads/", "/downloads/preview/"]) {
    for (const [file, type] of [["OceanLive-Android.apk", APK], ["OceanLive-Wear.apk", APK], ["latest.json", "application/json"]]) {
      checked++;
      const res = await worker.fetch(new Request("https://oceanlive.org" + prefix + file), env);
      const got = `${res.status} ${res.headers.get("Content-Type")} ${res.headers.get("Cache-Control")}`;
      if (res.status !== 200 || !(res.headers.get("Content-Type") || "").startsWith(type) || res.headers.get("Cache-Control") !== "no-cache") fail("src/worker.js", `${prefix + file} answers ${got}`);
      if (type === APK && !(res.headers.get("Content-Disposition") || "").startsWith("attachment")) fail("src/worker.js", `${prefix + file} is not sent as an attachment`);
      await res.arrayBuffer();
    }
  }
}

// CSS url(...)
for (const f of files.filter((f) => f.endsWith(".css"))) {
  for (const m of readFileSync(f, "utf8").matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
    if (m[1].startsWith("data:") || m[1].startsWith("#")) continue;
    if (/^https?:/.test(m[1])) { fail(rel(f), `third-party url ${m[1]}`); continue; }
    checkRef(rel(f), m[1], f);
  }
}

// The document pages are written by tools/build-pages.mjs: public/ must match what it writes, or the next
// build-all would undo a hand edit (it once nearly dropped the pre-order and Stripe sections of the privacy policy).
// The same for the shell around the hand-written pages (tools/build-shell.mjs).
for (const tool of ["build-pages", "build-shell"]) {
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL(`${tool}.mjs`, import.meta.url))], {
      env: { ...process.env, PAGES_CHECK: "1" },
      encoding: "utf8",
    });
  } catch (e) {
    for (const line of String(e.stdout ?? "").split("\n").filter((l) => l.startsWith("STALE"))) fail(tool, line.slice(6));
    if (!String(e.stdout ?? "").includes("STALE")) fail(tool, String(e.stderr || e.message).trim().split("\n")[0]);
  }
}

// Readability (brand/driftwood.md): no text smaller than 13px in the site's own stylesheets, body copy 17px+.
for (const f of files.filter((f) => f.endsWith(".css"))) {
  const css = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of css.matchAll(/font(?:-size)?:\s*(?:[0-9]{3}\s+)?([0-9.]+)(px|rem|em)\b/g)) {
    const px = m[2] === "px" ? Number(m[1]) : Number(m[1]) * 16;
    checked++;
    if (m[2] !== "em" && px < 13) fail(rel(f), `text smaller than 13px: "${m[0]}"`);
  }
  // Body copy (paragraphs, list items, help and consent lines) is 17px or more. Labels, tags and the
  // small print inside the phone and car-screen mock-ups may be smaller (still 13px or more).
  const MOCKUP = /\.(fault|tile|mock|seg|watch|scan|ring|chip|graph|carscreen|stat|figure|dl-head)\b/;
  const BODY = /(^|[\s>+~,])(p|li)\b|-(help|consent|meta|status|error|note)\b|\.list-nojs|\.report-files|\.notice/;
  for (const r of css.matchAll(/([^{}@;]+)\{([^{}]*)\}/g)) {
    const sel = r[1].trim();
    const fs = r[2].match(/font(?:-size)?:\s*(?:[0-9]{3}\s+)?([0-9.]+)(px|rem)\b/);
    if (!fs || MOCKUP.test(sel) || !BODY.test(sel) || /::?(before|after|marker)/.test(sel)) continue;
    const px = fs[2] === "px" ? Number(fs[1]) : Number(fs[1]) * 16;
    if (px < 17) fail(rel(f), `body text under 17px: "${sel} { ${fs[0]} }"`);
  }
}

// One main navigation: the hand-written home page lists the same labels, in the same order, as the
// generated pages (NAV in tools/site-layout.mjs).
{
  const home = readFileSync(join(ROOT, "index.html"), "utf8");
  const list = home.slice(home.indexOf('<ul class="nav-links"'), home.indexOf("</ul>", home.indexOf('<ul class="nav-links"')));
  const labels = [...list.matchAll(/<li>\s*<a [^>]*>([^<]+)<\/a>/g)].map((m) => m[1].trim());
  checked++;
  if (labels.join("|") !== NAV.map(([, l]) => l).join("|")) fail("index.html", `main navigation differs from NAV in site-layout.mjs: ${labels.join(", ")}`);
}

// Sizes worth watching.
const size = (p) => statSync(join(ROOT, p)).size;
console.log(`model ${size("models/ocean.glb")} bytes, three ${size("vendor/three/three.module.min.js")} bytes`);
if (existsSync(join(ROOT, "models/ocean-source.glb"))) fail("models", "ocean-source.glb must not be in public/");
if (size("models/ocean.glb") > 600 * 1024) fail("models", "ocean.glb is over 600 KB");
console.log(`${files.length} files, ${checked} references checked, ${problems} problem(s)`);
process.exit(problems ? 1 : 0);
