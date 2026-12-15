/**
 * The sign-in code email: subject, plain text and HTML in five languages.
 *
 * The HTML is "bulletproof" email markup: table layout, inline styles, no web fonts, no scripts, no tracking,
 * one hosted image (the Driftwood beach-scene banner, made by Ocean Live, so no credit line) whose cell is Shell
 * so it still looks designed with images blocked. It is the light Driftwood design (brand/driftwood.md): Shell
 * and white paper, a Deep sea band, Ink text (all text pairs are >= 4.5:1). It asks for light mode only;
 * Outlook desktop gets solid-colour fallbacks.
 */

export type EmailLang = "en" | "de" | "nl" | "fr" | "es";

export interface SignInEmail {
  subject: string;
  text: string;
  html: string;
}

interface Strings {
  subject: (code: string) => string;
  preheader: (m: number) => string;
  label: string;
  heading: string;
  intro: string;
  sentence: (code: string) => string;
  expiry: (m: number) => string;
  digits: string;
  chips: (m: number) => [string, string, string];
  ignore: string;
  sentBecause: string;
  footer: string;
  /** Plain-text body lines before the code. */
  textIntro: string;
}

const NBSP = " ";

// Subjects start with the code on purpose: it can be read (and autofilled on iOS/Android) straight from the
// notification without opening the mail. The trade-off is that the code shows on lock screens, watches and
// inbox lists. The body's first text line holds it too, so a code-free subject would hide little from previews,
// and the code is single use and expires in minutes.
const STRINGS: Record<EmailLang, Strings> = {
  en: {
    subject: (c) => `${c} is your Ocean Live code`,
    preheader: (m) => `Enter it in the app to sign in. It works for ${m} minutes.`,
    label: "Sign-in code",
    heading: "Here's your sign-in code",
    intro: "Enter this code in Ocean Live.",
    sentence: (c) => `Your Ocean Live sign-in code is ${c}.`,
    expiry: (m) => `It works for ${m} minutes.`,
    digits: "6 digits",
    chips: (m) => [`Expires in ${m} min`, "Single use", "Never share it"],
    ignore: "Didn't ask for this? You can ignore this email — nobody can sign in without the code.",
    sentBecause: "Sent because someone entered this address in Ocean Live.",
    footer: "Ocean Live · independent app for the Fisker Ocean · oceanlive.org",
    textIntro: "Your Ocean Live sign-in code is:",
  },
  de: {
    subject: (c) => `${c} ist dein Ocean-Live-Code`,
    preheader: (m) => `Gib ihn in der App ein, um dich anzumelden. Er gilt ${m} Minuten.`,
    label: "Anmeldecode",
    heading: "Hier ist dein Anmeldecode",
    intro: "Gib diesen Code in Ocean Live ein.",
    sentence: (c) => `Dein Anmeldecode für Ocean Live ist ${c}.`,
    expiry: (m) => `Er gilt ${m} Minuten.`,
    digits: "6 Ziffern",
    chips: (m) => [`Gilt ${m} Min.`, "Nur einmal gültig", "Niemals weitergeben"],
    ignore: "Nicht angefordert? Dann kannst du diese E-Mail ignorieren – ohne den Code kann sich niemand anmelden.",
    sentBecause: "Du bekommst diese E-Mail, weil jemand diese Adresse in Ocean Live eingegeben hat.",
    footer: "Ocean Live · unabhängige App für den Fisker Ocean · oceanlive.org",
    textIntro: "Dein Anmeldecode für Ocean Live:",
  },
  nl: {
    subject: (c) => `${c} is je Ocean Live-code`,
    preheader: (m) => `Vul hem in de app in om in te loggen. Hij werkt ${m} minuten.`,
    label: "Inlogcode",
    heading: "Hier is je inlogcode",
    intro: "Vul deze code in Ocean Live in.",
    sentence: (c) => `Je inlogcode voor Ocean Live is ${c}.`,
    expiry: (m) => `Hij werkt ${m} minuten.`,
    digits: "6 cijfers",
    chips: (m) => [`Verloopt na ${m} min`, "Eenmalig te gebruiken", "Deel hem nooit"],
    ignore: "Niet aangevraagd? Dan kun je deze e-mail negeren – zonder de code kan niemand inloggen.",
    sentBecause: "Verstuurd omdat iemand dit adres in Ocean Live heeft ingevuld.",
    footer: "Ocean Live · onafhankelijke app voor de Fisker Ocean · oceanlive.org",
    textIntro: "Je inlogcode voor Ocean Live:",
  },
  fr: {
    subject: (c) => `${c} est votre code Ocean Live`,
    preheader: (m) => `Saisissez-le dans l'application pour vous connecter. Il est valable ${m} minutes.`,
    label: "Code de connexion",
    heading: "Voici votre code de connexion",
    intro: "Saisissez ce code dans Ocean Live.",
    sentence: (c) => `Votre code de connexion Ocean Live est ${c}.`,
    expiry: (m) => `Il est valable ${m} minutes.`,
    digits: "6 chiffres",
    chips: (m) => [`Expire dans ${m} min`, "Usage unique", "Ne le partagez jamais"],
    ignore: `Vous ne l'avez pas demandé${NBSP}? Ignorez simplement cet e-mail${NBSP}: personne ne peut se connecter sans le code.`,
    sentBecause: "Envoyé parce que quelqu'un a saisi cette adresse dans Ocean Live.",
    footer: "Ocean Live · application indépendante pour le Fisker Ocean · oceanlive.org",
    textIntro: "Votre code de connexion Ocean Live :",
  },
  es: {
    subject: (c) => `${c} es tu código de Ocean Live`,
    preheader: (m) => `Introdúcelo en la app para entrar. Sirve durante ${m} minutos.`,
    label: "Código de acceso",
    heading: "Aquí tienes tu código",
    intro: "Introduce este código en Ocean Live.",
    sentence: (c) => `Tu código para entrar en Ocean Live es ${c}.`,
    expiry: (m) => `Sirve durante ${m} minutos.`,
    digits: "6 dígitos",
    chips: (m) => [`Caduca en ${m} min`, "Un solo uso", "No lo compartas"],
    ignore: "¿No lo has pedido? Puedes ignorar este correo: nadie puede entrar sin el código.",
    sentBecause: "Te llega porque alguien escribió esta dirección en Ocean Live.",
    footer: "Ocean Live · app independiente para el Fisker Ocean · oceanlive.org",
    textIntro: "Tu código para entrar en Ocean Live:",
  },
};

/** The email language for an Accept-Language header (first tag only, English otherwise). */
export function emailLang(acceptLanguage: string): EmailLang {
  const lang = acceptLanguage.slice(0, 2).toLowerCase();
  return lang in STRINGS ? (lang as EmailLang) : "en";
}

// Served by the site (site/public/email/header.png). Deploy the site first and check this URL returns
// 200 with Content-Type image/png before deploying the worker, or every sign-in email links a missing image.
export const HEADER_IMAGE = "https://oceanlive.org/email/header.png";
/** The app icon (rounded, 96 px PNG for 32 px display). Served from the website like the banner. */
export const LOGO_IMAGE = "https://oceanlive.org/icons/logo-rounded-96.png";
const SITE = "https://oceanlive.org";

// The banner's car is derived from a CC BY 4.0 model; the licence asks for title, author, source, licence
// and a note that it was changed.
// Palette (Driftwood, brand/driftwood.md). Contrast: Ink #0e2a36 14.9:1 and Muted ink #4b6b77 5.8:1 on white,
// 5.3:1 on Shell; Deep sea #0b4f6c (links, the code box border) 8.6:1 on white; white 8.6:1 and Sea foam 5.4:1 on Deep sea.
const C = {
  page: "#fbf4e6",   // Shell: around the email and the footer
  paper: "#fbf4e6",  // behind the banner while it loads
  panel: "#ffffff",  // the body
  deep: "#0b4f6c",   // Deep sea: the top band, links
  head: "#071f2a",
  ink: "#0e2a36",
  muted: "#4b6b77",
  foam: "#7fd6cb",   // Sea foam: label on the band, the note bar
  lagoon: "#2c8fa6", // the light bar
  sand: "#f3dcb0",   // the strip above the footer
  line: "#e2d6bf",
};

const SANS = "'Sora','Nunito Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const BODY = "'Nunito Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,'Roboto Mono','Liberation Mono','Courier New',monospace";

export function esc(s: string | number): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Builds the sign-in email for a 6-digit code that works for `minutes`. */
export function signInEmail(lang: EmailLang, code: string, minutes: number): SignInEmail {
  const t = STRINGS[lang] ?? STRINGS.en;
  const subject = t.subject(code);
  const text = [
    t.textIntro,
    "",
    code,
    "",
    `${t.expiry(minutes)} ${t.chips(minutes).slice(1).join(". ")}.`,
    "",
    t.ignore,
    "",
    "--",
    t.sentBecause,
    t.footer.replace("oceanlive.org", SITE),
    "",
  ].join("\n");
  return { subject, text, html: html(lang, t, code, minutes) };
}

function html(lang: EmailLang, t: Strings, code: string, minutes: number): string {
  const [chip1, chip2, chip3] = t.chips(minutes);
  const footer = esc(t.footer).replace(
    "oceanlive.org",
    `<a href="${SITE}" style="color:${C.deep};text-decoration:underline">oceanlive.org</a>`,
  );
  // Letter-spacing of the code; the left padding is larger by the same amount so the six glyphs are optically centred.
  const LS = 12;
  // Chips use the "hybrid" pattern so they work without the <style> block (e.g. Gmail app with a non-Gmail
  // account): inline-block boxes at most 160px wide sit three across in the 480px panel and wrap into a
  // centred stack on narrow screens on their own. The media query only widens them to full rows on phones,
  // and Outlook desktop (no inline-block) gets a fixed 3-column table through conditional comments.
  const chip = (glyph: string, label: string) =>
    `<div class="chipw" style="display:inline-block;width:100%;max-width:160px;vertical-align:top">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:0 4px 8px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate">` +
    `<tr><td align="center" bgcolor="${C.page}" style="background-color:${C.page};border:1px solid ${C.line};border-radius:999px;padding:9px 8px;font-family:${BODY};font-size:14px;line-height:18px;color:${C.ink};mso-line-height-rule:exactly">` +
    `<span aria-hidden="true" style="color:${C.deep};font-family:${MONO};font-size:14px">${glyph}</span>${NBSP}<span class="ink">${esc(label)}</span>` +
    `</td></tr></table></td></tr></table></div>`;

  return `<!DOCTYPE html>
<html lang="${esc(lang)}" dir="ltr" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(t.subject(code))}</title>
<!--[if mso]><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml>
<style>body,table,td,p,h1,a,span{font-family:'Segoe UI',Arial,sans-serif !important}.code{font-family:Consolas,'Courier New',monospace !important}</style><![endif]-->
<!-- Two style blocks on purpose: Gmail drops a whole <style> block if it rejects anything in it, so the
     layout rules (plain classes + one media query) are kept apart from the client-hack selectors. -->
<style>
body{margin:0;padding:0;width:100%!important;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}
@media only screen and (max-width:600px){
 .px{padding-left:20px!important;padding-right:20px!important}
 .h1{font-size:25px!important;line-height:32px!important}
 .code{font-size:34px!important;letter-spacing:8px!important;padding-left:8px!important;padding-right:0!important}
 .chipw{display:block!important;max-width:100%!important}
 .band-label{display:block!important;text-align:left!important;padding-top:0!important}
 .band-mark{display:block!important;padding-bottom:6px!important}
}
</style>
<style>
:root{color-scheme:light;supported-color-schemes:light}
a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important}
/* The design is light; pin the colours so clients that recolour in dark mode keep them readable. */
[data-ogsc] .ink{color:${C.ink}!important}
[data-ogsc] .muted{color:${C.muted}!important}
</style>
</head>
<body class="bg-page" style="margin:0;padding:0;background-color:${C.page};word-spacing:normal">
<div role="article" aria-roledescription="email" aria-label="${esc(t.subject(code))}" lang="${esc(lang)}" style="background-color:${C.page}">
<!-- preheader -->
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${C.page}">${esc(t.preheader(minutes))}${"&#8199;&#65279;&#847; ".repeat(40)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.page}" class="bg-page" style="background-color:${C.page}">
<tr><td align="center" style="padding:24px 12px 32px">
<!--[if mso]><table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;margin:0 auto;border-collapse:separate">

<!-- top band: logo and name on Deep sea -->
<tr><td bgcolor="${C.deep}" style="background-color:${C.deep};border-radius:24px 24px 0 0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr>
<td class="px band-mark" valign="middle" style="padding:18px 28px;font-family:${SANS};font-size:17px;line-height:22px;font-weight:700;color:#ffffff;white-space:nowrap"><img src="${LOGO_IMAGE}" width="32" height="32" alt="" style="display:inline-block;width:32px;height:32px;border:0;outline:none;vertical-align:middle;border-radius:16px"><span aria-hidden="true">&nbsp;&nbsp;</span><span>Ocean Live</span></td>
<td class="px band-label" align="right" valign="middle" style="padding:18px 28px 18px 0;font-family:${BODY};font-size:13px;line-height:18px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${C.foam}">${esc(t.label)}</td>
</tr>
</table>
</td></tr>

<!-- hero banner: the beach scene (Shell cell + large ink alt text when images are blocked) -->
<tr><td bgcolor="${C.paper}" align="center" style="background-color:${C.paper};font-size:0;line-height:0">
<img src="${HEADER_IMAGE}" width="560" alt="Ocean Live" style="display:block;width:100%;max-width:560px;height:auto;border:0;outline:none;text-decoration:none;background-color:${C.paper};color:${C.head};font-family:${SANS};font-size:28px;line-height:36px;font-weight:700;text-align:center">
</td></tr>

<!-- light bar: Lagoon to Sea foam -->
<tr><td height="4" bgcolor="${C.lagoon}" style="height:4px;font-size:4px;line-height:4px;mso-line-height-rule:exactly;background-color:${C.lagoon};background-image:linear-gradient(90deg,${C.lagoon},${C.foam} 60%,${C.lagoon})">&nbsp;</td></tr>

<!-- body panel -->
<tr><td class="bg-panel px" bgcolor="${C.panel}" style="background-color:${C.panel};padding:36px 40px 4px">
<h1 class="h1" style="margin:0 0 10px;font-family:${SANS};font-size:30px;line-height:36px;font-weight:700;color:${C.head};mso-line-height-rule:exactly">${esc(t.heading)}</h1>
<p class="ink" style="margin:0 0 26px;font-family:${BODY};font-size:17px;line-height:27px;color:${C.ink}">${esc(t.intro)}</p>

<!-- the code, in a Shell box with a Deep sea border -->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.page}" style="background-color:${C.page};border:2px solid ${C.deep};border-radius:20px;border-collapse:separate">
<tr><td align="center" class="code" style="padding:18px 0 4px ${LS}px;font-family:${MONO};font-size:40px;line-height:48px;font-weight:700;letter-spacing:${LS}px;color:${C.head};font-variant-numeric:tabular-nums;mso-line-height-rule:exactly"><span class="ink">${esc(code)}</span></td></tr>
<tr><td align="center" class="muted" style="padding:0 0 14px;font-family:${BODY};font-size:14px;line-height:18px;letter-spacing:1px;text-transform:uppercase;color:${C.muted}">${esc(t.digits)}</td></tr>
</table>

<p class="muted" style="margin:18px 0 22px;font-family:${BODY};font-size:16px;line-height:25px;color:${C.muted};text-align:center">${esc(t.sentence(code))} ${esc(t.expiry(minutes))}</p>

<!-- spec chips -->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td align="center" style="font-size:0;line-height:0;text-align:center">
<!--[if mso]><table role="presentation" width="480" cellpadding="0" cellspacing="0" border="0"><tr><td width="160" valign="top"><![endif]-->
${chip("&#9719;", chip1)}
<!--[if mso]></td><td width="160" valign="top"><![endif]-->
${chip("1&#215;", chip2)}
<!--[if mso]></td><td width="160" valign="top"><![endif]-->
${chip("&#8856;", chip3)}
<!--[if mso]></td></tr></table><![endif]-->
</td>
</tr></table>
</td></tr>

<!-- not you? -->
<tr><td class="bg-panel px" bgcolor="${C.panel}" style="background-color:${C.panel};padding:20px 40px 34px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td width="3" bgcolor="${C.foam}" style="width:3px;background-color:${C.foam};border-radius:2px;font-size:1px;line-height:1px;mso-line-height-rule:exactly">&nbsp;</td>
<td class="muted" style="padding:2px 0 2px 16px;font-family:${BODY};font-size:16px;line-height:25px;color:${C.muted}">${esc(t.ignore)}</td>
</tr></table>
</td></tr>

<!-- footer, under a strip of sand -->
<tr><td height="6" bgcolor="${C.sand}" style="height:6px;font-size:6px;line-height:6px;mso-line-height-rule:exactly;background-color:${C.sand}">&nbsp;</td></tr>
<tr><td class="px" bgcolor="${C.page}" align="center" style="background-color:${C.page};padding:22px 40px 26px;border-radius:0 0 24px 24px;border:1px solid ${C.line};border-top:0;font-family:${BODY};font-size:14px;line-height:22px;color:${C.muted}">
<p class="muted" style="margin:0 0 6px;font-family:${BODY};font-size:14px;line-height:22px;color:${C.muted}">${footer}</p>
<p class="muted" style="margin:0;font-family:${BODY};font-size:14px;line-height:22px;color:${C.muted}">${esc(t.sentBecause)}</p>
</td></tr>

</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</div>
</body>
</html>`;
}
