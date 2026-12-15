// Driftwood demo (/launcher): the five spaces (Home, Drive, Media, Car, Apps) with sample data, by day or by
// night, sideways or upright. Nothing here talks to a car.
(() => {
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const stage = $("#stage"), fit = $("#fit"), page = $(".screen");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Fit the screen to the window's width (readable text), not its height: when the upright screen is taller
  // than the window, the page scrolls instead of shrinking the screen and its text.
  // On a phone the 720-wide upright screen would shrink its text below 13 px (brand/driftwood.md), so there the
  // upright screen gets narrower instead ("phone": one column, the dock without the cabin, each space scrolls)
  // and is shown at a scale that keeps its smallest text (16 px) at 13 px or more.
  const narrow = matchMedia("(max-width: 700px)");
  const PHONE_SCALE = 0.82, PHONE_PAD = 24;
  function scale() {
    fit.style.height = ""; page.classList.remove("tall");
    stage.style.width = ""; stage.style.height = "";
    const phone = portrait() && fit.clientWidth / (720 + PHONE_PAD) < PHONE_SCALE;
    stage.classList.toggle("phone", phone);
    if (phone) {
      const w = Math.floor(fit.clientWidth / PHONE_SCALE) - PHONE_PAD;
      const s = fit.clientWidth / (w + PHONE_PAD);
      const h = Math.max(760, Math.min(1280, Math.floor((innerHeight - 24) / s) - PHONE_PAD));
      stage.style.width = w + "px"; stage.style.height = h + "px";
      page.classList.add("tall"); fit.style.height = Math.ceil((h + PHONE_PAD) * s) + "px";
      stage.style.transform = `scale(${s})`;
      return place();
    }
    const w = stage.offsetWidth + 48, h = stage.offsetHeight + 48;
    const byW = Math.min(fit.clientWidth / w, 1.3), byH = fit.clientHeight / h;
    let s = Math.min(byW, byH);
    // Too tall for the window: fit the width and let the page scroll. Too wide (a phone with the screen
    // sideways): fit the width and drop the empty space above and below the screen.
    if ((byH < byW && byH < 0.9) || byW < byH) { s = Math.min(byW, 1); page.classList.add("tall"); fit.style.height = Math.ceil(h * s) + "px"; }
    stage.style.transform = `scale(${s})`;
    place();
  }
  addEventListener("resize", scale);

  // the clock and a greeting for the time of day
  function tick() {
    const d = new Date();
    $("#clock").textContent = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(/\s?[AP]M/i, "");
  }
  tick(); setInterval(tick, 10000);

  // toast
  let tt;
  function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(tt); tt = setTimeout(() => t.classList.remove("show"), 2600); }

  // the dock: five spaces, the highlight (blob) slides to the open one
  const views = { home: 0, drive: 1, media: 2, car: 3, apps: 4 };
  let cur = "home";
  const portrait = () => stage.classList.contains("portrait");
  // the highlight sits on the open space's key, whatever the dock's layout
  function place() {
    const key = $(`#dock .keys button[data-view="${cur}"]`), blob = $("#blob");
    blob.style.width = key.offsetWidth + "px"; blob.style.height = key.offsetHeight + "px";
    blob.style.transform = `translate(${key.offsetLeft}px, ${key.offsetTop}px)`;
  }
  function go(v, seg) {
    $$("#dock .keys button").forEach((b) => {
      const on = b.dataset.view === v;
      b.classList.toggle("on", on);
      if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
    $$(".view").forEach((el) => el.classList.toggle("on", el.id === v));
    cur = v;
    place();
    if (seg) segment(v, seg);
  }
  // segment chips inside a space: tabs, each with its pane (an unknown one opens the first)
  function segment(v, seg) {
    const view = $("#" + v), tabs = $$(".chips button", view);
    if (!tabs.some((b) => b.dataset.seg === seg)) seg = tabs[0].dataset.seg;
    tabs.forEach((b) => {
      const on = b.dataset.seg === seg;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    });
    $$(".seg", view).forEach((p) => p.classList.toggle("on", p.dataset.pane === seg));
  }
  $$("#dock .keys button").forEach((b) => b.addEventListener("click", () => go(b.dataset.view)));
  $$(".view").forEach((view) => {
    const tabs = $$(".chips button", view);
    if (!tabs.length) return;
    tabs.forEach((b) => {
      const pane = $(`.seg[data-pane="${b.dataset.seg}"]`, view);
      b.id = `tab-${view.id}-${b.dataset.seg}`;
      pane.id = `pane-${view.id}-${b.dataset.seg}`;
      b.setAttribute("aria-controls", pane.id);
      pane.setAttribute("role", "tabpanel");
      pane.setAttribute("aria-labelledby", b.id);
      b.addEventListener("click", () => segment(view.id, b.dataset.seg));
      // Left and Right (and Home and End) move between the tabs, like any tab list
      b.addEventListener("keydown", (e) => {
        const i = tabs.indexOf(b), n = tabs.length;
        const to = { ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        segment(view.id, tabs[to].dataset.seg);
        tabs[to].focus();
      });
    });
    segment(view.id, (tabs.find((b) => b.getAttribute("aria-selected") === "true") || tabs[0]).dataset.seg);
  });

  // what the buttons do: open a space, say something, or say it needs Driftwood Harbor
  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-go], [data-toast], [data-harbor], [data-park]");
    if (!el || !stage.contains(el)) return;
    if (el.dataset.go) go(el.dataset.go, el.dataset.seg);
    else if (el.dataset.harbor) toast(`${el.dataset.harbor} needs Driftwood Harbor`);
    else if ("park" in el.dataset) toast("Video opens when you're in Park.");
    else toast(el.dataset.toast);
  });

  // the cabin temperature, pinned in the dock and on Car → Climate: Driftwood only saves it on the centre screen
  let temp = 70;
  $$("[data-temp-step]").forEach((b) => b.addEventListener("click", () => {
    temp = Math.max(60, Math.min(84, temp + Number(b.dataset.tempStep)));
    $$("[data-temp]").forEach((t) => (t.textContent = `${temp}°`));
    toast("Saved. The car's own buttons set the temperature until Driftwood Harbor");
  }));

  // music: play and pause, and the time moving on
  let pos = 72, playing = true;
  const PAUSE = '<svg viewBox="0 0 24 24"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>';
  const PLAY = '<svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>';
  function showTime() {
    $$("[data-tnow]").forEach((t) => (t.textContent = `${Math.floor(pos / 60)}:${String(pos % 60).padStart(2, "0")}`));
    $$(".prog i").forEach((p) => (p.style.width = `${(pos / 205) * 100}%`));
  }
  setInterval(() => { if (playing) { pos = (pos + 1) % 206; showTime(); } }, 1000);
  showTime();
  $$("[data-play]").forEach((b) => b.addEventListener("click", () => {
    playing = !playing;
    $$("[data-play]").forEach((x) => { x.innerHTML = playing ? PAUSE : PLAY; x.setAttribute("aria-label", playing ? "Pause" : "Play"); });
  }));

  // apps
  const APPS = [
    ["CoastPlay", "#2c8fa6", '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/>'],
    ["Spotify", "#0b4f6c", '<path d="M6 9.5c4-1.3 8.5-1 12 1M7 13c3.3-1 6.7-.7 9.5.8M8 16.3c2.6-.7 5-.5 7.2.6"/>'],
    ["YouTube Music", "#ff7a59", '<circle cx="12" cy="12" r="8"/><path d="m10 9 5 3-5 3z"/>'],
    ["Waze", "#7fd6cb", '<path d="M5 16a7 7 0 1 1 14-3c0 3-2 5-5 5H9"/><circle cx="9" cy="19" r="1.5"/><circle cx="15" cy="19" r="1.5"/>', 1],
    ["Google Maps", "#ffc861", '<path d="M12 21s-6-6-6-11a6 6 0 0 1 12 0c0 5-6 11-6 11z"/><circle cx="12" cy="10" r="2.2"/>', 1],
    ["Pocket Casts", "#2c8fa6", '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>'],
    ["ABRP", "#0b4f6c", '<path d="M4 19c2-6 6-10 16-14"/><path d="M4 19h16"/>'],
    ["Organic Maps", "#7fd6cb", '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/>', 1],
    ["Jellyfin", "#ff7a59", '<path d="M12 4 4 19h16z"/>'],
    ["Weather", "#ffc861", '<path d="M7 18a4 4 0 0 1 0-8 5 5 0 0 1 9.6-1.4A3.5 3.5 0 1 1 17 18z"/>', 1],
    ["Firefox", "#2c8fa6", '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4a12 12 0 0 1 0 16"/>'],
    ["Ocean Live", "#0b4f6c", '<circle cx="12" cy="12" r="3"/><path d="M4 12a8 8 0 0 1 16 0M7 12a5 5 0 0 1 10 0"/>'],
  ];
  const grid = $("#appgrid");
  APPS.forEach(([n, c, p, light]) => {
    const b = document.createElement("button");
    b.className = "app";
    b.innerHTML = `<i${light ? ' class="light"' : ""}><svg viewBox="0 0 24 24">${p}</svg></i>${n}`;
    b.firstChild.style.background = c;
    b.dataset.toast = n === "Jellyfin" ? "Video opens when you're in Park." : `Opening ${n}`;
    grid.append(b);
  });

  // day and night
  const night = $("#night");
  function setNight(on) {
    stage.classList.toggle("night", on);
    night.setAttribute("aria-pressed", String(on));
    night.querySelector("span").textContent = on ? "Day" : "Night";
    $("[data-greet]").textContent = on ? "Good evening" : "Good morning";
  }
  night.addEventListener("click", () => setNight(!stage.classList.contains("night")));

  // turn the screen, like the Ocean's own display: sideways, or upright with a bottom bar
  const turn = $("#turn");
  function setTurn(p) {
    stage.classList.toggle("portrait", p);
    turn.setAttribute("aria-pressed", String(p));
    turn.querySelector("span").textContent = p ? "Turn the screen sideways" : "Turn the screen upright";
    scale(); go(cur);
  }
  turn.addEventListener("click", () => {
    const p = !portrait();
    if (reduce) return setTurn(p);
    stage.classList.add("turning");
    setTimeout(() => { setTurn(p); requestAnimationFrame(() => stage.classList.remove("turning")); }, 230);
  });

  // ?night and ?upright open the demo that way (handy for links and screenshots)
  const q = new URLSearchParams(location.search);
  setNight(q.has("night"));
  // On a narrow window (a phone) the demo opens upright, where its text stays readable; ?sideways overrides.
  setTurn(q.has("upright") || (!q.has("sideways") && narrow.matches));
  if (q.get("space") in views) go(q.get("space"), q.get("seg") || undefined);
})();
