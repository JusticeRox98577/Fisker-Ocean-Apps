// Builds the email banner (sign-in code, mailing list and every branded email) in the Driftwood look
// (brand/driftwood.md): the beach scene with a sky gradient, the sun with its halo, three smooth wave bands
// and a sand strip. No text and no third-party artwork, so the emails need no credit line.
//   node scripts/build-email-header.mjs
// Writes site/public/email/header.svg (source) and header.png (1120x400, 2x of the 560px email column).
// Uses sharp, which is already installed as a wrangler dependency. The PNG is served from
// https://oceanlive.org/email/header.png once the site is live. (site/tools/email-header-png.mjs renders the
// same SVG with the same settings, for when only the SVG was edited.)
import { writeFileSync, mkdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const here = dirname(fileURLToPath(import.meta.url));
const site = resolve(here, "../../site/public");
const outDir = resolve(site, "email");

const W = 1120, H = 400;

// Smooth wave band: cubic curves through `y` with amplitude `a`, `n` crests across the width, filled down to
// the bottom edge. Never zigzags (brand rule).
function wave(y, a, n, flip) {
  const step = W / n;
  const at = (i) => (y + ((i + flip) % 2 ? a : -a)).toFixed(1);
  let d = `M0 ${at(0)}`;
  for (let i = 0; i < n; i++) {
    const x0 = i * step, mid = (x0 + step / 2).toFixed(1);
    d += ` C ${mid} ${at(i)}, ${mid} ${at(i + 1)}, ${(x0 + step).toFixed(1)} ${at(i + 1)}`;
  }
  return `${d} V${H} H0 Z`;
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<!-- Ocean Live email banner: the Driftwood beach scene (brand/driftwood.md). Made by Ocean Live; no text. -->
<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#8fd6ee"/>
    <stop offset=".55" stop-color="#dff3f8"/>
    <stop offset="1" stop-color="#f8e3bd"/>
  </linearGradient>
</defs>
<rect width="${W}" height="${H}" fill="url(#sky)"/>

<!-- the sun with a 25% halo -->
<circle cx="862" cy="128" r="86" fill="#ffc861" fill-opacity=".25"/>
<circle cx="862" cy="128" r="58" fill="#ffc861"/>

<!-- three wave bands, back to front -->
<path d="${wave(236, 12, 4, 0)}" fill="#5cb8c9"/>
<path d="${wave(268, 13, 5, 1)}" fill="#2c8fa6"/>
<path d="${wave(302, 12, 4, 1)}" fill="#0b4f6c"/>
<!-- foam lines on the front waves -->
<path d="M120 300 C 170 288, 220 312, 270 300" stroke="#7fd6cb" stroke-width="7" fill="none" stroke-linecap="round"/>
<path d="M640 322 C 690 310, 740 334, 790 322" stroke="#fbf4e6" stroke-width="6" fill="none" stroke-linecap="round"/>

<!-- the sand strip -->
<path d="${wave(350, 6, 3, 0)}" fill="#ead0a0"/>
<path d="${wave(364, 5, 4, 1)}" fill="#f3dcb0"/>
</svg>
`;

mkdirSync(outDir, { recursive: true });
writeFileSync(resolve(outDir, "header.svg"), svg);
await sharp(Buffer.from(svg), { density: 72 })
  .png({ palette: true, colors: 160, dither: 0.8, effort: 10, compressionLevel: 9 })
  .toFile(resolve(outDir, "header.png"));
const kb = statSync(resolve(outDir, "header.png")).size / 1024;
console.log(`header.png ${W}x${H}, ${kb.toFixed(1)} KB`);
if (kb > 120) process.exitCode = 1;
