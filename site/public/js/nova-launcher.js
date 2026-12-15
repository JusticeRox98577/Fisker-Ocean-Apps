// /driftwood: version, size and SHA-256 of the Driftwood launcher from /downloads/nova/latest.json
// (written by site/tools/downloads.mjs, served by src/worker.js). Without it the button is hidden and
// the page says the first release is on its way.
(function () {
  var a = document.getElementById("nova-dl");
  var meta = document.getElementById("nova-meta");
  if (!a || !meta || !window.fetch) return;
  function notYet() {
    if (a.parentNode) a.parentNode.removeChild(a);
    meta.textContent = "The first release is on its way. Check back soon.";
  }
  fetch("/downloads/nova/latest.json", { cache: "no-cache", credentials: "omit" })
    .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function (rel) {
      var f = rel && rel.files && rel.files.nova;
      if (!f || f.path !== "/downloads/nova/OceanLive-Nova.apk" || !/^[0-9a-f]{64}$/.test(f.sha256) || !(f.size > 0)) return notYet();
      var version = typeof rel.short === "string" && /^\d+(\.\d+)+$/.test(rel.short) ? rel.short : "";
      var name = typeof f.name === "string" && /^[\w.-]+\.apk$/.test(f.name) ? f.name : "OceanLive-Nova.apk";
      a.setAttribute("download", name);
      a.textContent = "Download the Driftwood launcher" + (version ? " " + version : "");
      meta.textContent = name + " · " + (f.size / 1048576).toFixed(1) + " MB · signed with the official Ocean Live key · Android 11 or newer";
      var d = document.createElement("details");
      d.className = "file-hash";
      var s = document.createElement("summary");
      s.textContent = "SHA-256 " + f.sha256.slice(0, 12) + "…";
      var code = document.createElement("code");
      code.textContent = f.sha256;
      d.appendChild(s);
      d.appendChild(code);
      meta.insertAdjacentElement("afterend", d);
    })
    .catch(notYet);
})();
