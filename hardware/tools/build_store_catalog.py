#!/usr/bin/env python3
"""Builds the Nova store catalog (src/appstore.ts) from F-Droid's index.

Keeps the newest version of each app that installs on the Ocean's ICC: Android 8.1 (API 27) and an
x86_64 processor, so the APK must have no native code or include x86_64/x86. One short record per app;
the car downloads the whole list once (about 1 MB) and searches it locally.

    python3 build_store_catalog.py index-v2.json catalog.json
    (index-v2.json from https://f-droid.org/repo/index-v2.json)
"""
import json
import sys

REPO = "https://f-droid.org/repo"
API = 27
ABIS = {"x86_64", "x86"}


def text(field):
    if not isinstance(field, dict):
        return ""
    return field.get("en-US") or field.get("en") or next(iter(field.values()), "")


def main(src, dst):
    d = json.load(open(src, encoding="utf-8"))
    apps = []
    for pkg, p in d["packages"].items():
        best = None
        for v in p.get("versions", {}).values():
            m = v["manifest"]
            if m.get("usesSdk", {}).get("minSdkVersion", 1) > API:
                continue
            abis = m.get("nativecode")
            if abis and not (ABIS & set(abis)):
                continue
            if best is None or m["versionCode"] > best["manifest"]["versionCode"]:
                best = v
        if best is None:
            continue
        md, m = p["metadata"], best["manifest"]
        icon = text(md.get("icon"))
        apps.append({
            "p": pkg,
            "n": text(md.get("name")) or pkg,
            "s": text(md.get("summary"))[:120],
            "c": md.get("categories", []),
            "v": m.get("versionName", ""),
            "vc": m["versionCode"],
            "z": best["file"].get("size", 0),
            "h": best["file"].get("sha256", ""),
            "u": REPO + best["file"]["name"],
            "i": REPO + icon["name"] if isinstance(icon, dict) and icon.get("name") else "",
            "t": md.get("lastUpdated", 0),
        })
    apps.sort(key=lambda a: a["n"].lower())
    out = {"built": d.get("repo", {}).get("timestamp", 0), "source": "F-Droid (f-droid.org)", "apps": apps}
    json.dump(out, open(dst, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print(f"{len(apps)} apps")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
