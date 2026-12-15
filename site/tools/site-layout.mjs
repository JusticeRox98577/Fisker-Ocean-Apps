// The shared page shell for every generated page on oceanlive.org: head, header with the main
// navigation, and the footer (copied from public/index.html so the two never drift apart).
// Used by build-pages.mjs, build-reference.mjs, build-releases.mjs, build-more.mjs and
// build-index.mjs. The home page (public/index.html) is written by hand.
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";

export const PUB = new URL("../public/", import.meta.url);
export const REPO = "https://github.com/JusticeRox98577/Fisker-Ocean-Apps";
export const GUIDE_URL = `${REPO}/blob/main/ask-proxy/knowledge/ocean-guide.md`;
export const ACCOUNT = "https://account.oceanlive.org/";
// The Driftwood mark (brand/driftwood.md): a Deep sea disc, the sun and two waves.
export const LOGO = `<span class="brand-logo"><img src="/img/driftwood-mark.svg" width="38" height="38" alt="" decoding="async"></span>`;

// The beach (brand/driftwood.md, "Shapes and scenery"): the sun at the upper right and the wave bands with
// the sand strip along the bottom of a .beach section. Text never sits on them: it goes on a .shell-panel.
export const BEACH_SUN = `<svg class="beach-sun" viewBox="0 0 220 220" aria-hidden="true" focusable="false"><circle cx="110" cy="110" r="108" fill="#ffc861" opacity=".25"/><circle cx="110" cy="110" r="74" fill="#ffc861"/></svg>`;
export const BEACH_WAVES = `<svg class="beach-waves" viewBox="0 0 1440 200" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <path class="w1" d="M-40 62 C 160 34, 340 92, 540 62 S 900 32, 1080 62 S 1320 92, 1480 60 V200 H-40 Z" fill="#5cb8c9"/>
    <path class="w2" d="M-40 98 C 180 72, 380 122, 600 96 S 960 70, 1160 100 S 1380 118, 1480 94 V200 H-40 Z" fill="#2c8fa6"/>
    <path d="M0 132 C 220 108, 420 154, 660 130 S 1000 110, 1220 134 S 1380 148, 1440 132 V200 H0 Z" fill="#0b4f6c"/>
    <path d="M0 162 C 260 144, 520 180, 820 160 S 1240 144, 1440 160 V200 H0 Z" fill="#ead0a0"/>
    <path d="M0 172 C 260 156, 520 190, 820 170 S 1240 154, 1440 170 V200 H0 Z" fill="#f3dcb0"/>
    <path d="M0 190 C 300 180, 600 198, 900 188 S 1300 182, 1440 190 V200 H0 Z" fill="#fbf4e6"/>
  </svg>`;

export const index = readFileSync(new URL("index.html", PUB), "utf8");
const footer = index.slice(index.indexOf('<footer class="site-footer">'), index.indexOf("</footer>") + "</footer>".length);
if (!footer.startsWith("<footer")) throw new Error("footer not found in index.html");

export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const path = (...steps) => `<span class="path">${steps.map((s) => `<span>${s}</span>`).join("<i>→</i>")}</span>`;

// The main navigation on every page. The home page (written by hand) uses the same labels in the same order,
// with in-page anchors where a section is on the home page; tools/check-site.mjs checks the two match.
export const NAV = [
  ["/driftwood", "Driftwood"],
  ["/#app", "Phone app"],
  ["/#family", "Hardware"],
  ["/help", "Help"],
  ["/codes", "Fault codes"],
  ["/driftwood/report", "Report a problem"],
  ["/site-index", "All pages"],
];

// A breadcrumb for the top of a sheet: [[href, label], ..., [null, current label]].
export const crumbs = (list) => `<nav class="crumbs" aria-label="Breadcrumb"><ol>${list.map(([href, label]) => href ? `<li><a href="${href}">${label}</a></li>` : `<li aria-current="page">${label}</li>`).join("")}</ol></nav>`;

// head: extra lines for <head> (stylesheets, an import map), after styles.css.
export function page({ file, title, description, canonical, body, noindex = false, scripts = "", head = "" }) {
  const current = canonical ? new URL(canonical).pathname : "";
  const html = `<!doctype html>
<html lang="en" class="no-js">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title}</title>
<meta name="description" content="${description}">
${canonical ? `<link rel="canonical" href="${canonical}">\n<meta property="og:url" content="${canonical}">\n` : ""}${noindex ? '<meta name="robots" content="noindex">\n' : ""}<meta name="theme-color" content="#fbf4e6">
<meta name="color-scheme" content="light">
<link rel="icon" href="/icons/favicon-32.png" sizes="32x32" type="image/png">
<link rel="icon" href="/icons/favicon-16.png" sizes="16x16" type="image/png">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Ocean Live">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:image" content="https://oceanlive.org/icons/icon-512.png">
<meta property="og:image:width" content="512">
<meta property="og:image:height" content="512">
<meta property="og:image:alt" content="The Ocean Live app icon">
<meta name="twitter:card" content="summary">
<link rel="preload" href="/fonts/sora-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/nunito-sans-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/styles.css">
${head ? `${head}\n` : ""}<script src="/app.js" defer></script>
${scripts ? `${scripts}\n` : ""}</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<div class="progress" aria-hidden="true"><i></i></div>

<header class="site-header" id="top">
  <nav class="wrap nav" aria-label="Main">
    <a class="brand" href="/" aria-label="Ocean Live home">
      ${LOGO}
      Ocean Live
    </a>
    <button class="nav-toggle" type="button" aria-expanded="false" aria-controls="nav-links">Menu</button>
    <ul class="nav-links" id="nav-links">
${NAV.map(([href, label]) => `      <li><a href="${href}"${current === href ? ' aria-current="page"' : ""}>${label}</a></li>`).join("\n")}
      <li class="nav-menu-only"><a href="/#download">Downloads</a></li>
    </ul>
    <a class="btn btn-primary btn-small nav-cta" href="/#download">Downloads</a>
  </nav>
</header>

<main id="main">
${body.trim()}
</main>

${footer}
</body>
</html>
`;
  // Always LF, whatever line endings the checkout (or index.html) has, so pages never end up mixed.
  const out = html.replace(/\r\n?/g, "\n");
  // PAGES_CHECK=1: write nothing, only say (and exit 1) when a page in public/ differs from what this would write,
  // so a page edited by hand can't be quietly undone by the next build (tools/check-site.mjs runs this).
  if (process.env.PAGES_CHECK) {
    const target = new URL(file, PUB);
    if (!existsSync(target) || readFileSync(target, "utf8") !== out) {
      console.log(`STALE ${file}: public/ differs from what the build tools write; port the change into the tool`);
      process.exitCode = 1;
    }
    return;
  }
  mkdirSync(new URL(".", new URL(file, PUB)), { recursive: true });
  writeFileSync(new URL(file, PUB), out);
  console.log("wrote", file, html.length, "bytes");
}

// The top of a document page: a short beach, with the title on a Shell panel.
export const docHero = (eyebrow, h1, sub) => `<section class="beach doc-hero">
  ${BEACH_SUN}
  <div class="wrap narrow">
    <div class="shell-panel">
      <div class="eyebrow">${eyebrow}</div>
      <h1>${h1}</h1>
      <p>${sub}</p>
    </div>
  </div>
  ${BEACH_WAVES}
</section>`;

// A document page body: hero plus one sheet.
export const docPage = (hero, inner) => `
${hero}

<article class="doc">
  <div class="wrap narrow">
    <div class="sheet">
${inner.trim()}
    </div>
  </div>
</article>`;

// ── The owner guide (ask-proxy/knowledge/ocean-guide.md), the source of the reference pages ──
export const guide = readFileSync(new URL("../../ask-proxy/knowledge/ocean-guide.md", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

// The lines under a heading, up to the next heading of any level.
export function guideSection(title) {
  const lines = guide.split("\n");
  const start = lines.findIndex((l) => /^#{2,3} /.test(l) && l.replace(/^#+ /, "").trim() === title);
  if (start < 0) throw new Error(`"${title}" not found in ocean-guide.md`);
  const end = lines.findIndex((l, i) => i > start && /^#{1,3} /.test(l));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n").trim();
}

// The top-level "* " bullets of a section, each joined into one line. Nested "  * " bullets stay as
// "\n* item" lines after it, which md() and mdQuote() render as a list.
export function guideBullets(title) {
  const out = [];
  for (const line of guideSection(title).split("\n")) {
    if (/^\* /.test(line)) out.push(line.slice(2).trim());
    else if (/^\s+\* /.test(line) && out.length) out[out.length - 1] += "\n* " + line.trim().slice(2).trim();
    else if (/^\s+\S/.test(line) && out.length) out[out.length - 1] += " " + line.trim();
  }
  return out;
}

// The one bullet in a section that starts with (or, failing that, contains) the given text.
export function guideBullet(title, text) {
  const all = guideBullets(title);
  const hit = all.find((b) => b.startsWith(text)) || all.find((b) => b.includes(text));
  if (!hit) throw new Error(`no bullet with "${text}" under "${title}" in ocean-guide.md`);
  return hit;
}

// Guide markdown (bold, code) to HTML, escaping everything else.
const mdInline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");
const subList = (subs) => (subs.length ? `<ul>${subs.map((x) => `<li>${mdInline(x)}</li>`).join("")}</ul>` : "");
// A guide bullet's text, with any nested bullets as a <ul> after it (fine inside an <li>, not inside a <p>).
export const md = (s) => {
  const [head, ...subs] = s.split("\n* ");
  return mdInline(head) + subList(subs);
};
// A guide bullet as block content: its text in a <p>, nested bullets as a <ul> after the paragraph.
export const mdQuote = (s) => {
  const [head, ...subs] = s.split("\n* ");
  return `<p>${mdInline(head)}</p>${subList(subs)}`;
};

// ── The modules the app scans, from the app's own code (android/.../obd/Pids.kt: Ecus.scanList) ──
// Each: { id, name, restart: "offered" | "safety" | "unsupported" }.
export function scannedModules() {
  const src = readFileSync(new URL("../../android/app/src/main/java/com/justicemw/oceanlive/obd/Pids.kt", import.meta.url), "utf8");
  const defs = new Map();
  for (const m of src.matchAll(/(?:val (\w+) = )?Ecu\("([A-Z0-9_]+)", "([^"]+)", "[0-9A-F]{3}", "[0-9A-F]{3}"([^)]*)\)/g)) {
    const flags = m[4];
    defs.set(m[1] || m[2], {
      id: m[2], name: m[3],
      restart: /safetyCritical = true/.test(flags) ? "safety" : /canRestart = false/.test(flags) ? "unsupported" : "offered",
    });
  }
  const list = src.slice(src.indexOf("val scanList = listOf("));
  const body = list.slice(0, list.indexOf("\n    )"));
  const out = [];
  for (const m of body.matchAll(/Ecu\("([A-Z0-9_]+)"|\b([A-Z]{2,})\b(?=,)/g)) {
    const key = m[1] || m[2];
    const def = defs.get(key) || [...defs.values()].find((d) => d.id === key);
    if (def && !out.includes(def)) out.push(def);
  }
  if (out.length < 30) throw new Error(`only ${out.length} modules parsed from Pids.kt`);
  return out;
}
export const moduleSlug = (id) => id.toLowerCase().replace(/_/g, "-");
export const codeSlug = (code) => code.toLowerCase();
