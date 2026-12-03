"""Rasterize the Harness Bus mark into the PNG assets in assets/.

Run from anywhere:  python assets/logo/build.py

Geometry lives in a 64x64 unit grid, identical to assets/logo.svg. Shapes are drawn
without anti-aliasing at SS x the output size, then box-filtered down through
premultiplied alpha, so edges stay clean and transparent corners do not fringe.
"""
import shutil
from pathlib import Path
from PIL import Image, ImageDraw

ASSETS = Path(__file__).resolve().parents[1]
SS = 8  # supersampling factor

LIGHT = {"ink": (31, 30, 29), "accent": (193, 95, 60)}
DARK = {"ink": (243, 241, 234), "accent": (217, 119, 87)}
TILE = {"bg": (31, 30, 29), "ink": (250, 249, 245), "accent": (224, 130, 95)}

# (box, rounded corners tl/tr/br/bl, radius) in 64-unit coordinates
FULL = {
    "pillars": [
        ((11, 6, 22, 25), (True, True, False, False), 4),
        ((42, 6, 53, 25), (True, True, False, False), 4),
        ((11, 39, 22, 58), (False, False, True, True), 4),
        ((42, 39, 53, 58), (False, False, True, True), 4),
    ],
    "bar": ((3, 28.5, 61, 35.5), 3.5),
}
SIMPLE = {
    "pillars": [
        ((10, 6, 23, 58), (True, True, True, True), 4.5),
        ((41, 6, 54, 58), (True, True, True, True), 4.5),
    ],
    "bar": ((1, 27, 63, 37), 5),
}


def render(size, palette, mark=FULL, scale=1.0, bg=None, radius=0.0):
    """Return an RGBA image of size x size px.

    scale shrinks the 64-unit mark around its centre; bg fills the canvas and
    radius (as a fraction of the side) rounds that background's corners.
    """
    n = size * SS
    k = n / 64.0
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if bg is not None:
        fill = bg + (255,)
        if radius > 0:
            d.rounded_rectangle((0, 0, n - 1, n - 1), radius=radius * n, fill=fill)
        else:
            d.rectangle((0, 0, n - 1, n - 1), fill=fill)

    def box(b):
        x0, y0, x1, y1 = b
        return (
            (32 + (x0 - 32) * scale) * k,
            (32 + (y0 - 32) * scale) * k,
            (32 + (x1 - 32) * scale) * k,
            (32 + (y1 - 32) * scale) * k,
        )

    for b, corners, r in mark["pillars"]:
        d.rounded_rectangle(box(b), radius=r * scale * k, fill=palette["ink"] + (255,), corners=corners)
    b, r = mark["bar"]
    d.rounded_rectangle(box(b), radius=r * scale * k, fill=palette["accent"] + (255,))
    return img.convert("RGBa").resize((size, size), Image.LANCZOS).convert("RGBA")


def main():
    jobs = [
        ("logo.png", dict(size=512, palette=LIGHT)),
        ("logo-dark.png", dict(size=512, palette=DARK)),
        ("favicon-32.png", dict(size=32, palette=TILE, scale=0.70, bg=TILE["bg"], radius=0.22)),
        ("favicon-64.png", dict(size=64, palette=TILE, scale=0.70, bg=TILE["bg"], radius=0.22)),
        ("apple-touch-icon.png", dict(size=180, palette=TILE, scale=0.66, bg=TILE["bg"])),
        ("icon-512.png", dict(size=512, palette=TILE, scale=0.66, bg=TILE["bg"], radius=0.22)),
    ]
    for name, kw in jobs:
        path = ASSETS / name
        render(**kw).save(path, optimize=True)
        print(f"{name:22} {path.stat().st_size:>7} bytes")

    # The dashboard serves its icons from packages/web/public; keep them identical to assets/.
    public = ASSETS.parent / "packages" / "web" / "public"
    public.mkdir(parents=True, exist_ok=True)
    for name in ("favicon.svg", "favicon-32.png", "apple-touch-icon.png"):
        shutil.copyfile(ASSETS / name, public / name)
        print(f"public/{name:15} synced")


if __name__ == "__main__":
    main()
