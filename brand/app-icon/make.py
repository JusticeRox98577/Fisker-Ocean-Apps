#!/usr/bin/env python3
"""Draws every app icon from the SVGs in this folder: python3 brand/app-icon/make.py (needs rsvg-convert and Pillow).

light, dark and tinted are the iPhone's three versions. Android gets the light one in layers: its icons are 108 dp with
only the middle 72 dp showing, so 1024 units stand for those 72 dp and the drawing carries on past every edge.
"""
import io, re, subprocess
from pathlib import Path
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
LIGHT = (HERE / "light.svg").read_text()
SCALES = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}


def draw(svg, size):
    out = subprocess.run(["rsvg-convert", "-w", str(size), "-h", str(size)], input=svg.encode(), stdout=subprocess.PIPE, check=True)
    return Image.open(io.BytesIO(out.stdout)).convert("RGBA")


def one(pattern):
    found = re.findall(pattern, LIGHT, re.S)
    assert len(found) == 1, (pattern, len(found))
    return found[0]


def layer(body):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-256 -256 1536 1536">{one(r"<defs>.*?</defs>")}{body}</svg>'


# The three wave outlines, carried on to the edges of Android's bigger canvas.
BACK, SHADE, FRONT, SEA = [d for d in re.findall(r'<path d="([^"]+)"', LIGHT)]
BACK = BACK.replace("1230 640 V 1024", "1230 640 C 1378 640, 1472 530, 1620 530 V 1400")
SHADE, FRONT = [d.replace("M -190 780", "M -560 676 C -420 676, -337 780, -190 780").replace("V 1024 H -190", "V 1400 H -560") for d in (SHADE, FRONT)]
SEA = SEA.replace("M -190 896", "M -560 808 C -420 808, -337 896, -190 896").replace("V 1024 H -190", "V 1400 H -560")
SUN = "".join(re.findall(r"<circle[^>]*/>", LIGHT))

background = layer('<linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="1024"><stop offset="0" stop-color="#0b4f6c"/>'
                   '<stop offset="1" stop-color="#2c8fa6"/></linearGradient><rect x="-256" y="-256" width="1536" height="1536" fill="url(#g)"/>')
foreground = layer(f'{SUN}<path d="{BACK}" fill="url(#foam)"/><path d="{SHADE}" transform="translate(0 -24)" fill="#0b4f6c" fill-opacity="0.22"/>'
                   f'<path d="{FRONT}" fill="#fbf4e6"/><path d="{SEA}" fill="url(#sea)"/>')
# One colour for Android's themed icons, where only the transparency counts: sun, back wave (lighter), front wave.
mono = layer(f'<mask id="b"><path d="{BACK}" fill="#fff"/><path d="{FRONT}" transform="translate(0 -34)" fill="#000"/></mask>'
             f'<mask id="f"><path d="{FRONT}" fill="#fff"/><path d="{SEA}" fill="#000"/></mask>'
             '<circle cx="664" cy="322" r="160" fill="#fff"/>'
             '<rect x="-256" y="-256" width="1536" height="1536" fill="#fff" fill-opacity="0.6" mask="url(#b)"/>'
             '<rect x="-256" y="-256" width="1536" height="1536" fill="#fff" mask="url(#f)"/>')


def shaped(size, round_):
    """The ready-made icon for places that don't use the layers: 44 of 48 dp, a circle or a rounded square."""
    k, big = 4, size * 4
    inner = round(big * 44 / 48)
    art, mask, edge = draw(LIGHT, inner), Image.new("L", (inner, inner), 0), (big - inner) // 2
    radius = inner // 2 if round_ else round(inner * 0.225)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, inner - 1, inner - 1), radius, fill=255)
    out = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    out.paste(art, (edge, edge), mask)
    return out.resize((size, size), Image.LANCZOS)


ios = ROOT / "ios/OceanLive/Assets.xcassets/AppIcon.appiconset"
for name in ("light", "dark", "tinted"):
    draw((HERE / f"{name}.svg").read_text(), 1024).convert("RGB").save(ios / f"Icon-{name}.png", optimize=True)
draw(LIGHT, 1024).convert("RGB").save(ROOT / "ios/OceanLiveWatch/Assets.xcassets/AppIcon.appiconset/Icon-Watch-1024.png", optimize=True)

for app in ("app", "wear"):
    for density, scale in SCALES.items():
        res = ROOT / f"android/{app}/src/main/res/mipmap-{density}"
        for name, svg in (("background", background), ("foreground", foreground), ("monochrome", mono)):
            draw(svg, round(108 * scale)).save(res / f"ic_launcher_{name}.png", optimize=True)
        shaped(round(48 * scale), False).save(res / "ic_launcher.png", optimize=True)
        shaped(round(48 * scale), True).save(res / "ic_launcher_round.png", optimize=True)
