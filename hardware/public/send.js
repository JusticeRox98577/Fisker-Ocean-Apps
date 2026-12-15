// Send files to Ocean Live (src/send.ts). Each file goes up in parts (the server says how big), 4 at a time,
// each part retried up to 5 times, so a dropped connection only repeats one part.
document.documentElement.classList.replace("no-js", "js");

const $ = (id) => document.getElementById(id);
const MAX = 50 * 1024 ** 3;
const PARALLEL = 4;
let files = [];
let busy = false;

const fmt = (n) => {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i < 2 ? 0 : 1)} ${u[i]}`;
};
const say = (text, kind) => {
  const s = $("status");
  s.textContent = text;
  s.classList.toggle("is-error", kind === "error");
  s.classList.toggle("is-ok", kind === "ok");
};

// Why Send can't be pressed yet (empty when it can).
const hint = (text) => { $("go-hint").textContent = text; };

function row(f) {
  const li = document.createElement("li");
  const top = document.createElement("div");
  top.className = "send-row";
  const name = document.createElement("b");
  name.textContent = f.name;
  const info = document.createElement("span");
  info.className = "small muted";
  info.textContent = f.size > MAX ? "Too big (50 GB max)" : fmt(f.size);
  top.append(name, info);
  const bar = document.createElement("div");
  bar.className = "send-bar";
  bar.append(document.createElement("i"));
  li.append(top, bar);
  return { li, info, fill: bar.firstChild };
}

function setFiles(list) {
  if (busy) return;
  files = [...list].filter((f) => f.size > 0).map((f) => ({ file: f, ...row(f), done: false }));
  $("list").replaceChildren(...files.map((x) => x.li));
  $("go").disabled = !files.some((x) => x.file.size <= MAX);
  hint($("go").disabled ? (files.length ? "These files are too big to send. Choose smaller ones." : "Choose a file to send.") : "");
  say("");
}

$("files").addEventListener("change", (e) => setFiles(e.target.files));
const drop = $("drop");
for (const ev of ["dragenter", "dragover"]) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("is-over"); });
for (const ev of ["dragleave", "drop"]) drop.addEventListener(ev, () => drop.classList.remove("is-over"));
drop.addEventListener("drop", (e) => { e.preventDefault(); setFiles(e.dataTransfer.files); });
window.addEventListener("beforeunload", (e) => { if (busy) { e.preventDefault(); e.returnValue = ""; } });

async function api(url, opts) {
  const res = await fetch(url, { cache: "no-store", ...opts });
  const out = await res.json().catch(() => null);
  if (!res.ok) throw new Error((out && out.error) || `Server error ${res.status}`);
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sendOne(x, from, note) {
  const f = x.file;
  const start = await api("/api/send/start", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: f.name, size: f.size, from, note }),
  });
  const { key, upload, partSize } = start;
  const q = `key=${encodeURIComponent(key)}&upload=${encodeURIComponent(upload)}`;
  const count = Math.ceil(f.size / partSize);
  const sent = new Array(count).fill(0);
  const etags = new Array(count);
  const t0 = Date.now();
  const show = () => {
    const done = sent.reduce((a, b) => a + b, 0);
    const pct = (100 * done) / f.size;
    x.fill.style.width = `${pct.toFixed(1)}%`;
    const secs = (Date.now() - t0) / 1000;
    const rate = secs > 1 ? done / secs : 0;
    const left = rate ? Math.round((f.size - done) / rate) : 0;
    x.info.textContent = `${fmt(done)} of ${fmt(f.size)}${rate ? ` · ${fmt(rate)}/s · ${left > 90 ? `${Math.round(left / 60)} min` : `${left} s`} left` : ""}`;
  };
  // one part with XMLHttpRequest, so its progress can be shown
  const putPart = (i) => new Promise((resolve, reject) => {
    const blob = f.slice(i * partSize, Math.min(f.size, (i + 1) * partSize));
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `/api/send/part?${q}&part=${i + 1}`);
    xhr.upload.onprogress = (e) => { sent[i] = e.loaded; show(); };
    xhr.onload = () => {
      let out = null;
      try { out = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status === 200 && out && out.etag) { sent[i] = blob.size; show(); resolve(out.etag); }
      else reject(new Error((out && out.error) || `Server error ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error("Connection dropped"));
    xhr.send(blob);
  });
  let next = 0;
  const worker = async () => {
    while (next < count) {
      const i = next++;
      for (let attempt = 1; ; attempt++) {
        try { etags[i] = await putPart(i); break; } catch (err) {
          sent[i] = 0;
          if (attempt >= 5) throw err;
          await sleep(1500 * attempt);
        }
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(PARALLEL, count) }, worker));
  } catch (err) {
    fetch(`/api/send/abort?${q}`, { method: "POST" }).catch(() => {});
    throw err;
  }
  await api(`/api/send/finish?${q}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(etags.map((etag, i) => ({ part: i + 1, etag }))),
  });
}

$("send-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (busy) return;
  const from = $("from").value.trim();
  if (!from) { $("from").setAttribute("aria-invalid", "true"); $("from").focus(); return say("Your name or Discord name, please.", "error"); }
  $("from").removeAttribute("aria-invalid");
  const todo = files.filter((x) => !x.done && x.file.size <= MAX);
  if (!todo.length) return say("Choose a file first.", "error");
  busy = true;
  $("go").disabled = true;
  hint("");
  $("files").disabled = true;
  let ok = 0;
  for (const x of todo) {
    x.li.classList.remove("is-error");
    say(`Sending ${x.file.name}…`);
    try {
      await sendOne(x, from, $("note").value);
      x.done = true;
      ok++;
      x.li.classList.add("is-done");
      x.fill.style.width = "100%";
      x.info.textContent = `Sent · ${fmt(x.file.size)}`;
    } catch (err) {
      x.li.classList.add("is-error");
      x.info.textContent = `Not sent: ${err.message}`;
    }
  }
  busy = false;
  $("files").disabled = false;
  const failed = todo.length - ok;
  $("go").disabled = failed === 0;
  hint(failed === 0 ? "To send more, choose other files." : "");
  if (failed) say(`${ok} sent, ${failed} not sent. Press Send to try the failed ones again.`, "error");
  else say(ok === 1 ? "Sent! Thanks, we've got it." : `All ${ok} files sent! Thanks, we've got them.`, "ok");
});
