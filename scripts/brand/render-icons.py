"""Render the AMC needle from mark.js. Run python3 scripts/brand/render-icons.py."""
from io import BytesIO
from struct import pack
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

BRAND = Path(__file__).resolve().parent
WEB = BRAND.parents[1] / "website"


def icon(size):
    # appIcon has separate artwork below 64 px. Never shrink the ring into a favicon.
    n = size * 4
    scale = n / 120
    t = np.arange(n, dtype=np.float32) / n
    gradient = np.clip((t[:, None] + .5 * t) / 1.25, 0, 1)
    ground = Image.merge("RGB", tuple(Image.fromarray((a + (b-a) * gradient).round().astype("uint8"))
                                      for a, b in zip((28, 37, 33), (5, 7, 6))))
    mask = Image.new("L", (n, n))
    edge = round(.4 * scale)
    box = (edge, edge, n-edge-1, n-edge-1)
    ImageDraw.Draw(mask).rounded_rectangle(box, round(27.6 * scale), 255)
    draw = ImageDraw.Draw(ground, "RGBA")
    draw.rounded_rectangle(box, round(27.6 * scale), outline=(255, 255, 255, 51), width=round(1.2 * scale))
    if size >= 64:
        draw.ellipse((13*scale, 13*scale, 107*scale, 107*scale), outline=(255, 255, 255, 56), width=round(2*scale))
        top, side, base, middle = 22, 32, 94, 77
    else:
        top, side, base, middle = 20, 30, 96, 78
    for x, color in ((side, "#ffffff"), (120-side, "#4aef79")):
        center = n//2 - int(x < 60)
        draw.polygon([(center, top*scale), (x*scale, base*scale), (center, middle*scale)], color)
    ground.putalpha(mask)
    return ground.resize((size, size), Image.Resampling.LANCZOS)


def template(size):
    image = Image.new("RGBA", (size*6, size*6))
    for x, alpha in ((16, 255), (80, 140)):
        ImageDraw.Draw(image).polygon([(a*size/16, b*size/16) for a, b in [(48, 8), (x, 84), (48, 66)]],
                                      (0, 0, 0, alpha))
    return image.resize((size, size), Image.Resampling.LANCZOS)


def ico(path, sizes):
    images = [icon(n) for n in sizes]
    images[-1].save(path, sizes=[im.size for im in images], append_images=images[:-1])


def main():
    for name, size in (("amc-logo", 400), ("icon-512", 512), ("icon-192", 192),
                       ("apple-touch-icon", 180), ("favicon-32", 32)):
        icon(size).save(WEB / f"{name}.png")
    ico(WEB / "favicon.ico", [16, 32, 48, 64])
    ico(BRAND / "amc-studio.ico", [16, 32, 48, 64, 128, 256])
    for size in (48, 128, 256, 512):
        icon(size).save(BRAND / ("amc-studio.png" if size == 512 else f"amc-studio-{size}.png"))
    template(16).save(BRAND / "NeedleTemplate.png")
    template(32).save(BRAND / "NeedleTemplate@2x.png")
    # PNG-backed ICNS elements. Pillow's stock writer omits the 16 and 32 point 1x slots.
    chunks = []
    for code, size in (("icp4", 16), ("ic11", 32), ("icp5", 32), ("ic12", 64), ("ic07", 128),
                       ("ic13", 256), ("ic08", 256), ("ic14", 512), ("ic09", 512), ("ic10", 1024)):
        data = BytesIO()
        icon(size).save(data, "PNG")
        chunks.append(pack(">4sI", code.encode(), 8 + data.tell()) + data.getvalue())
    body = b"".join(chunks)
    (BRAND / "amc-studio.icns").write_bytes(pack(">4sI", b"icns", len(body)+8) + body)


if __name__ == "__main__":
    main()
