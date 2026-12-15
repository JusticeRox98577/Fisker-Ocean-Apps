// Writes /calculators, /roadmap, /driftwood/report, /community (shells), /about and /press, and copies the press kit files into
// public/press/. Facts come from the owner guide (ask-proxy/knowledge/ocean-guide.md), the site's
// own colours and fonts (public/styles.css) and the committed README; the calculators only do
// arithmetic on what the visitor types and say what they assume.
// Usage (from site/): node tools/build-more.mjs
// The press kit source files live outside the repository (OceanLiveV3/play-assets and badge);
// when they aren't there, the copies already in public/press/ are kept.
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { PUB, REPO, GUIDE_URL, ACCOUNT, esc, path, page, docHero, docPage, crumbs, guideBullet, md } from "./site-layout.mjs";

// ── Numbers the calculators default to, quoted from the guide ──
const trims = guideBullet("The car", "Trims:");
const sportKwh = Number((trims.match(/Sport:\*\*[^*]*?about ([\d.]+) kWh usable/) || [])[1]);
const awdKwh = Number((trims.match(/Ultra\*\*[^*]*?\*\*Extreme\*\*[\s\S]*?about ([\d.]+) kWh usable/) || [])[1]);
if (!(sportKwh > 0 && awdKwh > 0)) throw new Error("usable capacities not found in the guide");
// Just the two "assumes about … kWh usable" sub-bullets of "Trims:", as a list (md renders "\n* " items).
const capacityBullets = trims.split("\n* ").slice(1).filter((x) => /kWh usable/.test(x)).map((x) => `\n* ${x}`).join("");
if (capacityBullets.split("\n* ").length !== 3) throw new Error("expected two capacity bullets under Trims: in the guide");
const charging = guideBullet("The car", "Charging: CCS1");
const acKw = Number((charging.match(/AC charging up to about ([\d.]+) kW/) || [])[1]);
if (!(acKw > 0)) throw new Error("AC charging power not found in the guide");
const twelve = guideBullet("Sleep and the 12 V battery", "What the app says about 12 V voltage");
for (const v of ["12.4 V or more is healthy", "Under 12.0 V the car may", "Over 13.2 V"]) if (!twelve.includes(v)) throw new Error(`12V threshold "${v}" not in the guide`);
const twelveBasics = guideBullet("The car", "The Ocean has a conventional 12 V battery");
const adapterDrain = guideBullet("Sleep and the 12 V battery", "Leaving an OBD adapter plugged in");

let count = 0;
const write = (o) => { page(o); count++; };

// ── /calculators ──
write({
  file: "calculators.html",
  title: "Charging and 12V calculators · Ocean Live",
  description: "Work out how long a Fisker Ocean charge takes and what it costs, and check what a 12V battery voltage means, using the figures in Ocean Live's owner guide.",
  canonical: "https://oceanlive.org/calculators",
  scripts: '<script type="module" src="/js/calculators.js"></script>',
  body: docPage(docHero("Calculators", "Charging and 12V calculators", "Rough numbers from what you type in. Ocean Live itself measures what your own car does."), `
    ${crumbs([["/", "Home"], [null, "Calculators"]])}
    <ul class="toc" aria-label="Calculators">
      <li><a href="#charge">Charging time and cost</a></li>
      <li><a href="#twelve">12V battery check</a></li>
    </ul>

    <h2 id="charge">Charging time and cost</h2>
    <p class="calc-nojs">The calculators need JavaScript. The sums are written out under <a href="#charge-assumptions">What it assumes</a>, if you'd rather do them by hand.</p>
    <form class="calc" id="charge-calc" data-calc="charge" novalidate>
      <div class="calc-grid">
        <div class="field">
          <label for="c-model">Car</label>
          <select id="c-model" class="calc-input">
            <option value="${awdKwh}">Ultra, Extreme or One (about ${awdKwh} kWh usable)</option>
            <option value="${sportKwh}">Sport (about ${sportKwh} kWh usable)</option>
            <option value="custom">My own figure</option>
          </select>
        </div>
        <div class="field">
          <label for="c-kwh">Usable battery (kWh)</label>
          <input id="c-kwh" class="calc-input" type="number" inputmode="decimal" min="1" max="200" step="0.1" value="${awdKwh}">
        </div>
        <div class="field">
          <label for="c-start">Start charge (%)</label>
          <input id="c-start" class="calc-input" type="number" inputmode="numeric" min="0" max="100" step="1" value="20">
        </div>
        <div class="field">
          <label for="c-end">End charge (%)</label>
          <input id="c-end" class="calc-input" type="number" inputmode="numeric" min="0" max="100" step="1" value="80">
        </div>
        <div class="field">
          <label for="c-kw">Average charging power (kW)</label>
          <input id="c-kw" class="calc-input" type="number" inputmode="decimal" min="0.5" max="400" step="0.1" value="${acKw}">
        </div>
        <div class="field">
          <label for="c-loss">Charging losses (%)</label>
          <input id="c-loss" class="calc-input" type="number" inputmode="decimal" min="0" max="50" step="1" value="0">
        </div>
        <div class="field">
          <label for="c-price">Price per kWh</label>
          <input id="c-price" class="calc-input" type="number" inputmode="decimal" min="0" max="10" step="0.01" placeholder="Your price">
        </div>
        <div class="field">
          <label for="c-cur">Currency symbol</label>
          <input id="c-cur" class="calc-input" type="text" maxlength="4" value="$" autocomplete="off">
        </div>
      </div>
      <output class="calc-out" for="c-kwh c-start c-end c-kw c-loss c-price" aria-live="polite"></output>
    </form>
    <h3 id="charge-assumptions">What it assumes</h3>
    <ul>
      <li>Energy into the battery = usable battery × (end % − start %). The default capacities are the ones Ocean Live assumes (from the <a href="${GUIDE_URL}" rel="noopener">owner guide</a>): ${md(capacityBullets)}</li>
      <li>Energy from the charger = energy into the battery ÷ (1 − losses). Losses are 0 unless you enter a figure: some energy is always lost as heat, and how much varies, so the real cost is a bit higher.</li>
      <li>Time = energy from the charger ÷ the average power you enter. Real charging isn't constant: ${md(charging.slice(charging.indexOf("DC fast charging")))} On AC, the guide says the Ocean charges at up to about ${acKw} kW on a suitable charger, so a bigger AC charger won't be faster than that.</li>
      <li>Cost = energy from the charger × your price per kWh (shown once you enter a price). Prices and fees vary by charger and network; nothing here knows your tariff.</li>
      <li>Your own numbers: the app's ${path("Trips")} tab shows each charge's curve, average power and cost, and ${path("Battery", "Battery health")} measures your car's usable capacity.</li>
    </ul>

    <h2 id="twelve">12V battery check</h2>
    <p>${md(twelveBasics)}</p>
    <form class="calc" id="twelve-calc" data-calc="twelve" novalidate>
      <div class="calc-grid">
        <div class="field">
          <label for="t-volts">12V reading (volts)</label>
          <input id="t-volts" class="calc-input" type="number" inputmode="decimal" min="0" max="20" step="0.01" placeholder="12.55">
        </div>
        <fieldset class="field">
          <legend>When was it read?</legend>
          <label class="choice"><input type="radio" name="t-when" value="rest" checked> At rest, after the car slept</label>
          <label class="choice"><input type="radio" name="t-when" value="awake"> While the car was awake or charging</label>
        </fieldset>
      </div>
      <output class="calc-out" for="t-volts" aria-live="polite"></output>
    </form>
    <h3 id="twelve-meaning">What the voltages mean</h3>
    <p>From the owner guide: ${md(twelve.replace(/^What the app says about 12 V voltage:\s*/, ""))}</p>
    <div class="table-wrap">
      <table>
        <thead><tr><th scope="col">Reading</th><th scope="col">What it means</th></tr></thead>
        <tbody>
          <tr><td>12.4 V or more, at rest</td><td>Healthy</td></tr>
          <tr><td>Under 12.4 V, at rest</td><td>The 12V battery is weak or something draws power while parked</td></tr>
          <tr><td>Under 12.0 V</td><td>The car may not wake up</td></tr>
          <tr><td>Over 13.2 V</td><td>The car's DC-DC converter is charging the 12V, normal while it's awake</td></tr>
        </tbody>
      </table>
    </div>
    <p>${md(adapterDrain)} Ocean Live's 12V screen and <strong>Watch 12V while the car sleeps</strong> read this for you: see <a href="/glossary/12v-resting-voltage">12V resting voltage</a>.</p>
    <p class="file-meta">These calculators run in your browser and send nothing anywhere. Not a dealer diagnosis.</p>`),
});

// ── /roadmap ──
write({
  file: "roadmap.html",
  title: "Roadmap · Ocean Live",
  description: "What's planned for Ocean Live, what's being worked on and what's done, with how many owners voted for each.",
  canonical: "https://oceanlive.org/roadmap",
  scripts: '<script type="module" src="/js/roadmap.js"></script>',
  body: docPage(docHero("Roadmap", "What's coming to Ocean Live", "Planned, in progress and done. Owners vote for what matters most to them."), `
    ${crumbs([["/", "Home"], [null, "Roadmap"]])}
    <div class="callout">
      <p><strong>Vote with your Ocean Live account.</strong> Sign in at <a href="${ACCOUNT}roadmap" rel="noopener">account.oceanlive.org</a> to vote for the items you want (one vote per item; you can take it back). Have an idea that isn't here? Tell "Any questions?" in the app, or <a href="${REPO}/issues/new/choose" rel="noopener">open an issue</a>.</p>
    </div>
    <div class="roadmap" data-roadmap>
      <p class="roadmap-status" role="status" aria-live="polite">Loading the roadmap…</p>
      <section class="roadmap-col" data-status="in_progress" aria-labelledby="rm-progress" hidden>
        <h2 id="rm-progress">In progress</h2>
        <ul class="roadmap-list"></ul>
      </section>
      <section class="roadmap-col" data-status="planned" aria-labelledby="rm-planned" hidden>
        <h2 id="rm-planned">Planned</h2>
        <ul class="roadmap-list"></ul>
      </section>
      <section class="roadmap-col" data-status="done" aria-labelledby="rm-done" hidden>
        <h2 id="rm-done">Done</h2>
        <ul class="roadmap-list"></ul>
      </section>
    </div>
    <p class="calc-nojs">The roadmap list needs JavaScript. What's already shipped is on <a href="/releases">Releases</a>.</p>
    <p class="file-meta">Items and vote counts come from the Ocean Live server. Plans can change. What's already out: <a href="/releases">Releases</a>.</p>`),
});

// ── /driftwood/report: the Driftwood report form (src/report.js stores and emails each report; js/nova-report.js sends it) ──
// It replaced the GitHub issue form, so photos of a car's screen and contact details stay private.
const opts = (list) => list.map(([v, label]) => `<option value="${v}">${label}</option>`).join("");
write({
  file: "driftwood/report.html",
  title: "Report a Driftwood problem or idea · Ocean Live",
  description: "Tell the Ocean Live team about a problem, an idea or a question about Driftwood, the launcher on the Fisker Ocean's centre screen. Reports are private.",
  canonical: "https://oceanlive.org/driftwood/report",
  scripts: '<script type="module" src="/js/nova-report.js"></script>',
  body: docPage(docHero("Driftwood", "Report a Driftwood problem or idea", "Something not working, an idea, or a question about Driftwood on your Ocean's screen? Tell us here."), `
    ${crumbs([["/", "Home"], ["/driftwood-guide", "Driftwood guide"], [null, "Report a problem or idea"]])}
    <div class="summary-box" id="privacy-note">
      <h2>Before you start</h2>
      <ul>
        <li><strong>Only the Ocean Live team sees your report.</strong> It isn't posted anywhere public. It's emailed to the team and kept for 12 months, then deleted.</li>
        <li><strong>Please don't include your VIN, your car's remote ID, or any keys or passwords</strong>, in the text or in a photo.</li>
        <li>Your Discord username lets us find you on the Ocean Live Discord to ask follow-up questions. An email address is optional: add one only if you'd like a reply by email.</li>
        <li>Details are in the <a href="/privacy#nova-reports">privacy policy</a>.</li>
      </ul>
    </div>

    <form class="report-form" data-report novalidate aria-label="Driftwood report">
      <fieldset>
        <legend>About you</legend>
        <div class="report-field">
          <label class="list-label" for="r-discord">Your Discord username <span class="report-req">required</span></label>
          <input class="list-input" id="r-discord" name="discord" type="text" required minlength="2" maxlength="40" autocomplete="username" autocapitalize="off" spellcheck="false" placeholder="oceanfan42" aria-describedby="r-discord-help">
          <p class="report-help" id="r-discord-help">So we can find you on Discord and ask follow-up questions.</p>
        </div>
        <div class="report-field">
          <label class="list-label" for="r-email">Email for a reply (optional)</label>
          <input class="list-input" id="r-email" name="email" type="email" maxlength="254" autocomplete="email" inputmode="email" autocapitalize="off" spellcheck="false" aria-describedby="r-email-help">
          <p class="report-help" id="r-email-help">Only if you'd like an answer by email. It's used for nothing else.</p>
        </div>
      </fieldset>

      <fieldset>
        <legend>Your report</legend>
        <div class="report-field">
          <label class="list-label" for="r-kind">What kind of report? <span class="report-req">required</span></label>
          <select class="list-input report-select" id="r-kind" name="kind" required>
            <option value="">Choose…</option>${opts([["problem", "Something doesn't work"], ["idea", "Idea or request"], ["question", "Question"]])}
          </select>
        </div>
        <div class="report-field">
          <label class="list-label" for="r-what">What happened, or what would you like? <span class="report-req">required</span></label>
          <textarea class="list-input report-text" id="r-what" name="what" required minlength="10" maxlength="5000" rows="6" aria-describedby="r-what-help"></textarea>
          <p class="report-help" id="r-what-help">What did you expect, and what happened instead?</p>
        </div>
        <div class="report-field">
          <label class="list-label" for="r-steps">How to make it happen again (optional)</label>
          <textarea class="list-input report-text" id="r-steps" name="steps" maxlength="3000" rows="4" placeholder="1. Start the car&#10;2. Open Media on Driftwood&#10;3. …"></textarea>
        </div>
        <div class="report-field">
          <label class="list-label" for="r-photos">Photos or screenshots (optional)</label>
          <input class="report-file" id="r-photos" name="photos" type="file" multiple accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" aria-describedby="r-photos-help">
          <p class="report-help" id="r-photos-help">Up to 3 pictures (JPEG, PNG, WebP or HEIC), 5 MB each. A photo of the screen is fine. Large photos are made smaller before sending, and the location and camera details hidden in a photo are removed.</p>
          <ul class="report-files" aria-live="polite"></ul>
        </div>
      </fieldset>

      <fieldset>
        <legend>Your setup</legend>
        <div class="report-grid">
          <div class="report-field">
            <label class="list-label" for="r-version">Driftwood version <span class="report-req">required</span></label>
            <select class="list-input report-select" id="r-version" name="version" required aria-describedby="r-version-help">
              <option value="">Choose…</option>${opts([["2.0", "2.0 (public)"], ["1.0.0", "1.0.0"], ["0.1.x", "0.1.x (test build)"], ["unsure", "Not sure"]])}
            </select>
            <p class="report-help" id="r-version-help">At the bottom of Driftwood's Settings, for example "2.0 (build 72)".</p>
          </div>
          <div class="report-field">
            <label class="list-label" for="r-build">Build number <span class="report-req">required</span></label>
            <input class="list-input" id="r-build" name="build" type="text" required maxlength="7" inputmode="numeric" pattern="[0-9]+" autocomplete="off" placeholder="72" aria-describedby="r-build-help">
            <p class="report-help" id="r-build-help">The number in brackets after the version.</p>
          </div>
          <div class="report-field">
            <label class="list-label" for="r-os">Car software (OS) version <span class="report-req">required</span></label>
            <select class="list-input report-select" id="r-os" name="os" required aria-describedby="r-os-help">
              <option value="">Choose…</option>${opts([["2.1", "2.1"], ["2.2", "2.2"], ["2.2.3", "2.2.3"], ["2.5", "2.5"], ["2.5.2", "2.5.2"], ["2.6", "2.6"], ["2.6.1", "2.6.1"], ["2.7", "2.7"], ["other", "Other or not sure"]])}
            </select>
            <p class="report-help" id="r-os-help">Settings, then About, on the car's screen.</p>
          </div>
          <div class="report-field">
            <label class="list-label" for="r-installed">How did you install Driftwood? <span class="report-req">required</span></label>
            <select class="list-input report-select" id="r-installed" name="installed" required>
              <option value="">Choose…</option>${opts([["adb", "adb from a computer"], ["coastplay", "CoastPlay"], ["autokit", "AutoKit"], ["usb_key", "Driftwood Setup USB key / Driftwood Shell"], ["switch", "Moved automatically from a test build (Driftwood Switch)"], ["someone_else", "Someone else installed it"], ["unsure", "Not sure"]])}
            </select>
          </div>
          <div class="report-field">
            <label class="list-label" for="r-platform">Where does Driftwood run? (optional)</label>
            <select class="list-input report-select" id="r-platform" name="platform">
              <option value="">Choose…</option>${opts([["centre_screen", "Centre screen"], ["ai_box", "AI box"], ["pulse", "Pulse"], ["harbor", "Driftwood Harbor"]])}
            </select>
          </div>
          <div class="report-field">
            <label class="list-label" for="r-source">Car data (optional)</label>
            <select class="list-input report-select" id="r-source" name="source" aria-describedby="r-source-help">
              <option value="">Choose…</option>${opts([["both", "Both (recommended): head unit and OBD adapter"], ["head_unit", "Head unit"], ["obd", "OBD adapter"], ["demo", "Demo car"]])}
            </select>
            <p class="report-help" id="r-source-help">In Driftwood's Settings, under Car data.</p>
          </div>
        </div>
        <div class="report-field">
          <label class="list-label" for="r-icc">ICC app string (optional)</label>
          <input class="list-input" id="r-icc" name="icc_app" type="text" maxlength="100" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="ICC390D51-APK-1.1.51-RC193" aria-describedby="r-icc-help">
          <p class="report-help" id="r-icc-help">From the car's debug menu, if you know it.</p>
        </div>
        <div class="report-field">
          <label class="list-label" for="r-others">Other apps you use with Driftwood (optional)</label>
          <input class="list-input" id="r-others" name="others" type="text" maxlength="300" autocomplete="off" placeholder="CoastPlay 26.12.13, CarPlay" aria-describedby="r-others-help">
          <p class="report-help" id="r-others-help">For example CoastPlay and its version, CarPlay or Android Auto, Pulse.</p>
        </div>
        <div class="report-field">
          <label class="list-label" for="r-feedback">Feedback or report number (optional)</label>
          <input class="list-input" id="r-feedback" name="feedback_no" type="text" maxlength="20" autocomplete="off" placeholder="263" aria-describedby="r-feedback-help">
          <p class="report-help" id="r-feedback-help">If an app gave you a number when you sent feedback.</p>
        </div>
      </fieldset>

      <div class="list-hp" aria-hidden="true">
        <label for="r-hp">Leave this empty</label>
        <input id="r-hp" name="hp_nr" type="text" tabindex="-1" autocomplete="off">
      </div>
      <div class="report-send">
        <button class="btn btn-primary" type="submit">Send report</button>
        <p class="list-consent">Sent only to the Ocean Live team. No VIN, keys or passwords, please. <a href="/privacy#nova-reports">Privacy policy</a>.</p>
      </div>
      <p class="list-status" role="status" aria-live="polite" tabindex="-1"></p>
    </form>

    <div class="report-done callout" data-report-done hidden tabindex="-1">
      <h2>Thanks, your report is in</h2>
      <p>Your report number is <strong class="report-number" data-report-number></strong>.</p>
      <p>If you talk about it on the Ocean Live Discord, quote this number so we can match it to your report. We may reach out there with questions.</p>
      <p><a href="/driftwood/report" data-report-again>Send another report</a> · <a href="/driftwood-guide">Driftwood user guide</a></p>
    </div>
    <p class="list-nojs">The report form needs JavaScript. Without it, ask on the Ocean Live Discord instead.</p>`),
});

// ── /community and /community/<id>: owner notes approved on admin.oceanlive.org ──
// These two files are shells: src/worker.js fills them on every request with the approved notes from the
// Ocean Live server (GET /knowledge through the ASK binding), between the <!--notes--> markers and in the
// __NOTE_*__ tokens. Without the server, the list page shows the fallback text that's here.
const NOTE_CAVEAT = "Reported by Fisker Ocean owners and reviewed by Ocean Live before it appears here. Notes may be incomplete; where one disagrees with the <a href=\"" + GUIDE_URL + "\" rel=\"noopener\">owner guide</a>, go with the guide. They are also used in \"Any questions?\" answers.";
write({
  file: "community.html",
  title: "Community notes · Ocean Live",
  description: "Fault code meanings, fixes, tips and car facts shared by Fisker Ocean owners and reviewed by Ocean Live.",
  canonical: "https://oceanlive.org/community",
  body: docPage(docHero("Community", "Notes from Ocean owners", "Fault code meanings, fixes and car facts owners shared in \"Any questions?\", reviewed before they appear."), `
    ${crumbs([["/", "Home"], [null, "Community notes"]])}
    <div class="callout"><p>${NOTE_CAVEAT}</p></div>
    <!--notes--><p>The notes aren't available right now. Try again later, or see <a href="/codes">Fault codes</a> and <a href="/help">Help</a>.</p><!--/notes-->
    <h2 id="share">Share what you know</h2>
    <p>Tell "Any questions?" in the app what a fault code meant on your car, a fix that worked or a fact about the Ocean. It's sent to Ocean Live for review and appears here only once it's approved, without your name. See the <a href="/privacy#sharing">privacy policy</a>.</p>`),
});
write({
  file: "community/note.html",
  title: "__NOTE_TITLE__ · Ocean Live community notes",
  description: "__NOTE_DESCRIPTION__",
  canonical: "https://oceanlive.org/community/__NOTE_ID__",
  body: docPage(docHero("__NOTE_KIND__", "__NOTE_TITLE__", "A note from an Ocean owner, reviewed by Ocean Live."), `
    ${crumbs([["/", "Home"], ["/community", "Community notes"], [null, "__NOTE_TITLE__"]])}
    <!--note--><p>This note isn't available.</p><!--/note-->
    <div class="callout"><p>${NOTE_CAVEAT}</p></div>
    <p class="file-meta">More: <a href="/community">all community notes</a>, <a href="/codes">fault codes</a>, <a href="/glossary">glossary</a>.</p>`),
});

// ── /about ──
write({
  file: "about.html",
  title: "About Ocean Live",
  description: "Ocean Live is an independent, owner-made app for the Fisker Ocean: who makes it, what it does, and how to get in touch.",
  canonical: "https://oceanlive.org/about",
  body: docPage(docHero("About", "About Ocean Live", "An independent app for the Fisker Ocean, made by an Ocean owner."), `
    ${crumbs([["/", "Home"], [null, "About"]])}
    <h2 id="what">What it is</h2>
    <p>Ocean Live shows battery, 12V, trips and fault codes for the Fisker Ocean, read from the car through a Bluetooth OBD adapter. There's an Android app with a Wear OS app, widget and Android Auto, and an iPhone app with an Apple Watch app, widgets, a charging Live Activity and CarPlay. Both phone apps have the same features.</p>
    <ul>
      <li><strong>Live</strong>: charge, range, power, and the current charge or drive.</li>
      <li><strong>Battery</strong>: battery health measured from your own charging, cells, temperatures, insulation resistance and a shareable report.</li>
      <li><strong>12V</strong>: the 12V history and an optional watch while the car sleeps, without keeping the car awake.</li>
      <li><strong>Trips</strong>: drives, charges, charging curves and costs.</li>
      <li><strong>Faults</strong>: fault codes from 39 modules, with descriptions when known. See <a href="/codes">Fault codes</a>.</li>
      <li><strong>"Any questions?"</strong>: ask about your Ocean or the app; answers come from an owner guide, web search and Ocean Live's GitHub, and can be wrong.</li>
    </ul>
    <p>Ocean Live also makes <a href="/driftwood">Driftwood</a> (formerly Nova), the launcher that runs on the Ocean's centre screen, AI boxes and Pulse units, and Driftwood Harbor, and is building Driftwood hardware: see <a href="/plan">the plan</a>.</p>
    <p>More in <a href="/help">Help</a> and on the <a href="/">home page</a>.</p>

    <h2 id="who">Who makes it</h2>
    <p>Ocean Live is made by Ocean Live LLC, a small Washington company started by an independent Fisker Ocean owner, for other owners. It isn't made by Fisker, a dealer or a workshop.</p>
    <div class="callout sand">
      <p>Ocean Live is not affiliated with or endorsed by Fisker Inc. "Fisker" and "Fisker Ocean" are trademarks of their respective owners and are used only to describe the car the app works with.</p>
    </div>

    <h2 id="principles">How it works</h2>
    <ul>
      <li>No ads and no tracking. What the app reads from your car stays on your phone, apart from what you choose to send (see the <a href="/privacy">privacy policy</a>).</li>
      <li>${md(guideBullet("Sleep and the 12 V battery", "Ocean Live stops talking to the car"))}</li>
      <li>The source is public on <a href="${REPO}" rel="noopener">GitHub</a> under the Ocean Live <a href="${REPO}/blob/main/LICENSE" rel="noopener">licence</a>.</li>
    </ul>

    <h2 id="contact">Contact</h2>
    <p>Email <a href="mailto:justice@oceanlive.org">justice@oceanlive.org</a>, or <a href="${REPO}/issues/new/choose" rel="noopener">open an issue on GitHub</a> (issues are public). For a security problem, <a href="${REPO}/security/advisories/new" rel="noopener">report a vulnerability</a> privately. Writing about Ocean Live? See the <a href="/press">press kit</a>.</p>
    <p class="file-meta">Service status: <a href="https://status.oceanlive.org/" rel="noopener">status.oceanlive.org</a>. What's new: <a href="/releases">Releases</a>. What's next: <a href="/roadmap">Roadmap</a>.</p>`),
});

// ── /press: copy the kit, then the page ──
const OCEANLIVE = new URL("../../../../OceanLiveV3/", import.meta.url);
const KIT = [
  ["play-assets/play-icon-512.png", "ocean-live-icon-512.png", "App icon", "512 × 512 PNG"],
  ["badge/early-supporter-badge-512.png", "early-supporter-badge-512.png", "Early supporter badge", "512 × 512 PNG"],
  ["badge/early-supporter-badge.svg", "early-supporter-badge.svg", "Early supporter badge", "SVG"],
];
// Drawn for this site in the Driftwood look and kept in public/press/ (not copied from elsewhere).
const OWN = ["ocean-live-feature-graphic-1024x500.png", "ocean-live-feature-graphic.svg", "driftwood-mark.svg", "driftwood-mark-shell-512.png", "driftwood-mark-deep-512.png"];
const PRESS = new URL("press/", PUB);
mkdirSync(PRESS, { recursive: true });
for (const [from, to] of KIT) {
  const src = new URL(from, OCEANLIVE);
  if (existsSync(src)) copyFileSync(src, new URL(to, PRESS));
  if (!existsSync(new URL(to, PRESS))) throw new Error(`press kit file missing: ${to} (from ${from})`);
}
for (const f of OWN) if (!existsSync(new URL(f, PRESS))) throw new Error(`press kit file missing: ${f}`);
const kb = (f) => Math.round(statSync(new URL(f, PRESS)).size / 1024);

// Colours and fonts from the site's own stylesheet.
const css = readFileSync(new URL("styles.css", PUB), "utf8");
const token = (name) => { const m = css.match(new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`)); if (!m) throw new Error(`--${name} not in styles.css`); return m[1].toUpperCase(); };
// The Driftwood colours (brand/driftwood.md).
const COLOURS = [["deep", "Deep sea (main colour)"], ["lagoon", "Lagoon (links, selected)"], ["foam", "Sea foam (highlights)"], ["sun", "Sunshine (accent only)"], ["coral", "Coral (warnings)"], ["sand", "Sand (warm panels, footer)"], ["shell", "Shell (background)"], ["ink", "Ink (text)"], ["ink-muted", "Muted ink (secondary text, on white or Shell only)"]]
  .map(([n, label]) => ({ label, hex: token(n), cls: `sw-${n}` }));
// The night (dark) theme, as on the car screen at night (brand/driftwood.md).
const NIGHT = [["night", "Night ground", "#062A3A"], ["night-card", "Night cards", "#0D3B4F"], ["night-chip", "Night chips", "#145068"], ["night-text", "Night text", "#EAF6F5"], ["night-muted", "Night muted text", "#A9CDD2"]]
  .map(([n, label, hex]) => ({ label, hex, cls: `sw-${n}` }));

const SHORT = "Battery, 12V, trips and fault codes for the Fisker Ocean, read from the car through a Bluetooth OBD adapter.";
const DW_SHORT = "Driftwood is the free launcher for the Fisker Ocean's centre screen: five calm spaces for navigation, music, the car and your apps, installed with a USB key and updating itself.";
write({
  file: "press.html",
  title: "Press kit · Ocean Live",
  description: "The Ocean Live press kit: app icon, feature graphic, the Driftwood mark, Early supporter badge, Driftwood names, colours, fonts, descriptions and contact.",
  canonical: "https://oceanlive.org/press",
  body: docPage(docHero("Press", "Press kit", "Logos, artwork, colours, fonts and descriptions for writing about Ocean Live."), `
    ${crumbs([["/", "Home"], ["/about", "About"], [null, "Press kit"]])}
    <ul class="toc" aria-label="Sections">
      <li><a href="#artwork">Artwork</a></li>
      <li><a href="#descriptions">Descriptions</a></li>
      <li><a href="#driftwood-short">Driftwood descriptions</a></li>
      <li><a href="#colours">Colours</a></li>
      <li><a href="#fonts">Fonts</a></li>
      <li><a href="#contact">Contact</a></li>
    </ul>

    <h2 id="artwork">Artwork</h2>
    <div class="press-grid">
      <figure class="press-item">
        <img src="/press/ocean-live-icon-512.png" width="512" height="512" alt="The Ocean Live app icon" loading="lazy" decoding="async">
        <figcaption>Ocean Live phone app icon · <a href="/press/ocean-live-icon-512.png" download>PNG, 512 × 512 (${kb("ocean-live-icon-512.png")} KB)</a></figcaption>
      </figure>
      <figure class="press-item wide">
        <img src="/press/ocean-live-feature-graphic-1024x500.png" width="1024" height="500" alt="The Ocean Live feature graphic" loading="lazy" decoding="async">
        <figcaption>Feature graphic · <a href="/press/ocean-live-feature-graphic-1024x500.png" download>PNG, 1024 × 500 (${kb("ocean-live-feature-graphic-1024x500.png")} KB)</a> · <a href="/press/ocean-live-feature-graphic.svg" download>SVG (${kb("ocean-live-feature-graphic.svg")} KB)</a></figcaption>
      </figure>
      <figure class="press-item">
        <img src="/press/driftwood-mark-shell-512.png" width="512" height="512" alt="The Driftwood mark on Shell" loading="lazy" decoding="async">
        <figcaption>Driftwood mark on Shell · <a href="/press/driftwood-mark-shell-512.png" download>PNG, 512 × 512 (${kb("driftwood-mark-shell-512.png")} KB)</a> · <a href="/press/driftwood-mark.svg" download>SVG</a></figcaption>
      </figure>
      <figure class="press-item">
        <img src="/press/driftwood-mark-deep-512.png" width="512" height="512" alt="The Driftwood mark on Deep sea" loading="lazy" decoding="async">
        <figcaption>Driftwood mark on Deep sea · <a href="/press/driftwood-mark-deep-512.png" download>PNG, 512 × 512 (${kb("driftwood-mark-deep-512.png")} KB)</a></figcaption>
      </figure>
      <figure class="press-item">
        <img src="/press/early-supporter-badge.svg" width="512" height="512" alt="The Early supporter badge" loading="lazy" decoding="async">
        <figcaption>Early supporter badge, for owners who pre-registered or pre-ordered (<a href="/preregistration-terms">terms</a>) · <a href="/press/early-supporter-badge-512.png" download>PNG, 512 × 512</a> · <a href="/press/early-supporter-badge.svg" download>SVG</a></figcaption>
      </figure>
    </div>
    <p>Please don't change the artwork or combine it with Fisker logos. Ocean Live uses no Fisker logos, wordmarks or photos.</p>

    <h2 id="descriptions">Descriptions</h2>
    <h3 id="short">Short</h3>
    <blockquote class="guide-quote"><p>${SHORT}</p></blockquote>
    <h3 id="long">Long</h3>
    <blockquote class="guide-quote">
      <p>Ocean Live is an independent, owner-made app for the Fisker Ocean. Through a Bluetooth OBD adapter it shows live charge, battery health measured from your own charging, a 12V battery monitor, trips and charging costs, and fault codes from 39 modules, with Android Auto, CarPlay, widgets and Wear OS and Apple Watch apps. "Any questions?" answers questions about the car and the app from an owner guide, web search and Ocean Live's GitHub. No ads, no tracking: what the app reads from your car stays on your phone.</p>
      <p>Ocean Live is not affiliated with or endorsed by Fisker Inc.</p>
    </blockquote>
    <p>Name: <strong>Ocean Live</strong> (two words). Platforms: Android, Wear OS, iPhone and Apple Watch. Website: oceanlive.org.</p>
    <p>The car-screen family is <strong>Driftwood</strong> (capital D, one word), formerly Nova: Driftwood (the launcher app), Driftwood OS, Driftwood Harbor (formerly SuperNova; its main board is Driftwood Core), Driftwood Buoy (formerly Nova Light), Driftwood Shell (the USB install key, formerly Nova Pico) and Driftwood Setup.</p>

    <h3 id="driftwood-short">Driftwood, short</h3>
    <blockquote class="guide-quote"><p>${DW_SHORT}</p></blockquote>
    <h3 id="driftwood-long">Driftwood, long</h3>
    <blockquote class="guide-quote">
      <p>Driftwood is Ocean Live's free launcher for the Fisker Ocean's centre screen. It lays the screen out in five calm spaces: Home, Drive, Media, Car and Apps, all usable while you drive. Drive has Driftwood's own navigation, a route planner with charging stops and a charger finder. Media plays music, radio and podcasts; video opens in Park only. Car shows the battery, the 12V and the car's status, reading the car from its head unit and a Bluetooth OBD adapter at the same time.</p>
      <p>It installs on the car's own screen with a Driftwood Shell USB key, runs on Android AI boxes and Pulse units, and comes built into Driftwood Harbor, Ocean Live's own hardware. It updates itself. Driftwood is not affiliated with or endorsed by Fisker Inc.</p>
    </blockquote>

    <h2 id="colours">Colours</h2>
    <ul class="swatches">
${COLOURS.map((c) => `      <li><span class="swatch ${c.cls}" aria-hidden="true"></span><strong>${c.label}</strong> <code>${c.hex}</code></li>`).join("\n")}
    </ul>
    <h3 id="night">Night</h3>
    <p>The dark theme, used at night on the car screen and in the apps. Sunshine and Sea foam stay the same.</p>
    <ul class="swatches">
${NIGHT.map((c) => `      <li><span class="swatch ${c.cls}" aria-hidden="true"></span><strong>${c.label}</strong> <code>${c.hex}</code></li>`).join("\n")}
    </ul>

    <h2 id="fonts">Fonts</h2>
    <ul>
      <li><strong>Sora</strong> (bold) for headings and <strong>Nunito Sans</strong> for text. Both are under the SIL Open Font License (see <a href="/credits#fonts">Credits</a>).</li>
    </ul>

    <h2 id="contact">Contact</h2>
    <p>Email <a href="mailto:justice@oceanlive.org">justice@oceanlive.org</a>. More about who makes Ocean Live: <a href="/about">About</a>.</p>`),
});

console.log(`build-more: ${count} pages, press kit ${KIT.length} files`);
