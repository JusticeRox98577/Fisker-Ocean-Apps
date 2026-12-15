# oceanlive.org design notes

The site follows the Driftwood brand: `brand/driftwood.md` at the repository root (names, colours, type,
the beach scene, the logo and the readability rules). This file only says how `public/styles.css` applies
it. The earlier "Ocean on the drafting table" blueprint design was retired on 15 December 2026.

## Surfaces

- Page ground: Shell `#fbf4e6`. Cards, sheets and panels: white, 20-28 px radius, a soft shadow.
  Inside a `.section.white` / `.flow.white` band the cards turn Shell with a hairline instead.
- The beach (`.beach`, from `BEACH_SUN` and `BEACH_WAVES` in `tools/site-layout.mjs`): the sky gradient,
  the sun at the upper right, three wave bands, the sand strip and a Shell edge, at the top of every page.
  Text in it always sits on `.shell-panel` (92% Shell). Never put text straight on the sky or the waves.
- The Deep sea band (`.band-deep`): white text, Sunshine names (`#ffd27a`) on `#083d54` cards.
- Footer: Sand `#f3dcb0`, text `#2a2114`.
- Phone, car-screen and watch mockups, the 3D stage on /inside and the /launcher demo use Driftwood's night
  colours (ground `#062a3a`, cards `#0d3b4f`, text `#eaf6f5`, muted `#a9cdd2`).

## Text

- Sora 700 for headings (titles line-height 1.05), Nunito Sans for everything else. Self-hosted
  (`public/fonts/`), never from Google: the CSP allows `font-src 'self'` only.
- Body 17 px on phones, 18 px from 768 px. Nothing under 13 px: `tools/check-site.mjs` fails the build if
  a stylesheet sets a smaller size.
- 4.5:1 or better for all text. On light grounds: Ink `#0e2a36` for text, Deep sea `#0b4f6c` for links
  and labels, Muted ink `#4b6b77` only on white or Shell. Lagoon, Sea foam, Sunshine and Coral are never
  text colours on light grounds; errors use `#b0361a`, success `#1c6b4c`.

## Controls

- Buttons are pills, 52 px tall (44 px small): primary Deep sea with Shell text, secondary white with a
  2 px Deep sea border. Focus: a 3 px Lagoon ring.
- Inputs: white, 2 px `#6d8a94` border, 16 px radius, 17 px text.
- Icons: simple stroke icons, no emoji.
