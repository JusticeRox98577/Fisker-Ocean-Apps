// Wraps the hand-written pages in the shared page shell (tools/site-layout.mjs): head, header, the beach at
// the top, and the footer. Each page's own content is what sits inside its <main> in public/, so edit that
// there; this only rewrites the parts around it, so the shell and the beach never drift from the generated
// pages. The home page (public/index.html) and the launcher demo (public/launcher.html, its own layout)
// are not touched.
// Usage (from site/): node tools/build-shell.mjs (build-all.mjs runs it before build-index.mjs)
import { readFileSync } from "node:fs";
import { PUB, page, docHero } from "./site-layout.mjs";

const PAGES = ["driftwood.html", "driftwood-guide.html", "driftwood-shell.html", "plan.html", "inside.html"];

const attr = (html, re, what, file) => {
  const m = html.match(re);
  if (!m) throw new Error(`${file}: no ${what}`);
  return m[1];
};
// The text of an element as written (it is already HTML-escaped in the page).
const inner = (html, tag) => {
  const m = html.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
  return m ? m[1].trim() : "";
};

for (const file of PAGES) {
  const html = readFileSync(new URL(file, PUB), "utf8").replace(/\r\n?/g, "\n");
  const head = html.slice(html.indexOf("<head>"), html.indexOf("</head>"));
  const title = attr(head, /<title>([^<]*)<\/title>/, "title", file);
  const description = attr(head, /<meta name="description" content="([^"]*)">/, "description", file);
  const canonical = attr(head, /<link rel="canonical" href="([^"]*)">/, "canonical", file);
  const noindex = /<meta name="robots" content="noindex">/.test(head);
  // Extra stylesheets and an import map go before app.js; the page's own scripts after it.
  const extraHead = [...head.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].filter((m) => m[1] !== "/styles.css").map((m) => m[0]);
  const importMap = head.match(/<script type="importmap">[\s\S]*?<\/script>/);
  if (importMap) extraHead.push(importMap[0]);
  const scripts = [...head.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/g)].filter((m) => m[1] !== "/app.js").map((m) => m[0]);

  let main = html.slice(html.indexOf('<main id="main">') + '<main id="main">'.length, html.indexOf("</main>"));
  if (main.length === html.length || !main.trim()) throw new Error(`${file}: no <main id="main">`);
  // The page's hero (the old drafting one or the beach one), rebuilt from its eyebrow, title and first line.
  const hero = main.match(/<section class="(?:beach )?doc-hero">[\s\S]*?<\/section>/);
  if (!hero) throw new Error(`${file}: no doc-hero section`);
  const h = hero[0];
  const eyebrow = (h.match(/<div class="eyebrow">([\s\S]*?)<\/div>/) || [])[1];
  const h1 = inner(h, "h1");
  const sub = inner(h, "p");
  if (!eyebrow || !h1 || !sub) throw new Error(`${file}: hero needs an eyebrow, an h1 and a p`);
  main = main.replace(h, docHero(eyebrow.trim(), h1, sub));

  page({ file, title, description, canonical, noindex, body: main, head: extraHead.join("\n"), scripts: scripts.join("\n") });
}
