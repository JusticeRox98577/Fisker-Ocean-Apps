# Driftwood brand

Approved by the owner on 2026-12-15 (concept canvas "Driftwood brand concept"). Every Ocean Live surface follows
this: the launcher on the car screen, the phone apps, oceanlive.org and hardware.oceanlive.org.

## Names

Ocean Live stays the company and the website. The launcher family is Driftwood.

| New name | Was | What it is |
| --- | --- | --- |
| Driftwood | Nova | The launcher app on the car's centre screen |
| Driftwood OS | Nova OS | The car-screen system image |
| Driftwood Harbor | SuperNova | The box between the car computer and the screens |
| Driftwood Core | Nova Core | The main board inside Driftwood Harbor |
| Driftwood Buoy | Nova Light | The LTE and car-data plug-in |
| Driftwood Shell | Nova Pico | The USB install key |
| Driftwood Setup | Nova Setup | The first-install app |

Rules:
- Rename what people see: app names, titles, labels, help text, page text, emails, store listings.
- Never rename machine identifiers that installed devices depend on: Android application IDs
  (`org.oceanlive.nova`, `org.oceanlive.novaswitch`, ...), update-server targets (`app-icc`, `app-icc-public`,
  `nrf-nova`, ...), API paths, headers, database columns, secrets, signing keys. Renaming them breaks updates.
- Old public URLs keep working: a renamed page redirects from its old path.
- Write "Driftwood" (capital D), never "DriftWood" or "driftwood" in text.

## Colours

| Name | Hex | Use |
| --- | --- | --- |
| Deep sea | `#0b4f6c` | Main colour: primary buttons, the dark band, the logo disc |
| Lagoon | `#2c8fa6` | Links, secondary buttons, selected states |
| Sea foam | `#7fd6cb` | Highlights, progress, the logo's front wave |
| Sunshine | `#ffc861` | Accent only: the sun, one key figure, alerts that need attention |
| Coral | `#ff7a59` | Warnings and destination markers |
| Sand | `#f3dcb0` | Warm panels, the footer |
| Shell | `#fbf4e6` | Light background |
| Ink | `#0e2a36` | Text on light grounds (headlines may use `#071f2a`) |
| Muted ink | `#4b6b77` | Secondary text on white or Shell only |

Night (dark theme): ground `#062a3a`, cards `#0d3b4f`, chips `#145068`, text `#eaf6f5`, muted text `#a9cdd2`.
Sunshine and Sea foam stay the same at night.

Readability (owner feedback: text must be easy to read):
- Body text is Ink on Shell or white, or white on Deep sea. Never text directly on the sky gradient, waves or
  photos: put it on a solid or 92%-opaque Shell panel.
- Minimum 4.5:1 contrast for all text, including small grey labels. Body text 17-18 px on the web, 18 px or more
  on the car screen. No text under 13 px.

## Type

- Headings: **Sora** 700 (Google Fonts, OFL). Titles tight (line-height 1.05), no tracking tricks.
- Body and labels: **Nunito Sans** 400/600/700 (Google Fonts, OFL).
- Android apps bundle the font files (no network fonts); the websites load them from Google Fonts with
  system-ui fallbacks.

## Shapes and scenery

- Rounded: cards 20-28 px radius, buttons fully rounded (pill) or 18 px.
- The beach scene: a sky gradient `#8fd6ee` → `#dff3f8` → `#f8e3bd`, a sun (`#ffc861` with a 25% halo), three wave
  bands (`#5cb8c9`, `#2c8fa6`, `#0b4f6c`) and a sand strip (`#f3dcb0` / `#ead0a0`). Waves are smooth cubic curves,
  never zigzags. The scene sits at the top of a screen or page, waves along its bottom edge, text on a panel.
- No emoji icons; simple stroke icons.

## Logo

A Deep sea disc with a Sunshine sun at upper right, a Sea foam wave and a Shell wave below it, then the word
"Driftwood" in Sora 700. SVG (96 × 96):

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">
  <circle cx="48" cy="48" r="46" fill="#0b4f6c"/>
  <circle cx="62" cy="34" r="12" fill="#ffc861"/>
  <path d="M10 58 C 22 50, 34 66, 48 58 S 74 50, 86 58" stroke="#7fd6cb" stroke-width="7" fill="none" stroke-linecap="round"/>
  <path d="M16 72 C 28 65, 40 79, 52 72 S 72 65, 82 72" stroke="#fbf4e6" stroke-width="6" fill="none" stroke-linecap="round"/>
</svg>
```

The same mark is the app icon (on a Shell or Deep sea square with rounded corners).

The phone and watch apps have their own icon (approved by the owner on 2026-12-22): the sun with its halo over two
layered waves, filling the whole square. Its drawings and the script that makes every size are in `brand/app-icon/`.
