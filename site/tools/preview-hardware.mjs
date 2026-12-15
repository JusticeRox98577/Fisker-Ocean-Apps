// Private preview only (wrangler.preview.jsonc): copies hardware/public into public/hardware-preview/ so the
// hardware pages can be looked at on the preview Worker. Their root paths (/styles.css, /app.js, url(/fonts/...))
// are pointed at the copy. Forms and /api calls don't work there (no hardware Worker behind them).
// Usage (from site/, in the preview deploy command only): node tools/preview-hardware.mjs
import { cpSync, rmSync, readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";

const src = new URL("../../hardware/public/", import.meta.url).pathname;
const dst = new URL("../public/hardware-preview/", import.meta.url).pathname;
rmSync(dst, { recursive: true, force: true });
cpSync(src, dst, { recursive: true });

const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
let n = 0;
for (const f of walk(dst)) {
  if (!/\.(html|css)$/.test(f)) continue;
  const before = readFileSync(f, "utf8");
  const after = before
    .replace(/\b(href|src)="\/(?!\/|hardware-preview\/)/g, '$1="/hardware-preview/')
    .replace(/url\(\s*(['"]?)\/(?!\/|hardware-preview\/)/g, "url($1/hardware-preview/");
  if (after !== before) { writeFileSync(f, after); n++; }
}
console.log(`hardware preview: copied to public/hardware-preview, ${n} file(s) repointed`);

// Keep the preview self-contained: links to the live hardware/pre-order sites go to the copy above, links to
// the live oceanlive.org go to the preview's own root. Only this build's files change; git is untouched.
const site = new URL("../public/", import.meta.url).pathname;
let m = 0;
for (const f of walk(site)) {
  if (!/\.(html|js)$/.test(f)) continue;
  const before = readFileSync(f, "utf8");
  const after = before
    .replace(/https:\/\/(?:hardware|preorder)\.oceanlive\.org\//g, "/hardware-preview/")
    .replace(/https:\/\/(?:www\.)?oceanlive\.org\//g, "/");
  if (after !== before) { writeFileSync(f, after); m++; }
}
console.log(`preview: ${m} file(s) now link inside the preview`);
