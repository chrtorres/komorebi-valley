#!/usr/bin/env python3
"""Generate the Valley's tileable surface maps (package V2).

Every map is periodic by construction (spectral noise and wrapped Voronoi cells), so tiles have
no seams. Per surface kind this writes two files into src/assets/surfaces/:

  <kind>-albedo.webp  RGB colour *multiplier*: linear value / 2, so 128 is 1.0 (mean ~1.0)
  <kind>-nr.webp      R,G = tangent-space normal x,y (0.5 = flat), B = roughness (0..1)

and one manifest.json with the metres each tile spans, which the shader turns into texel density.
Maps are ordinary lossless/lossy WebP: no KTX2 encoder is installed on the workstation (see
DEVELOPMENT.md "Surfaces").

Usage:  python3 tools/make_surface_maps.py [--size 1024] [--out src/assets/surfaces]
Needs numpy and Pillow. Output is deterministic for a given size.
"""
import argparse
import hashlib
import json
import os

import numpy as np
from PIL import Image

TAU = 2 * np.pi


class Maker:
    def __init__(self, n):
        self.n = n
        self.fx = np.fft.fftfreq(n) * n  # cycles per tile
        self.FX, self.FY = np.meshgrid(self.fx, self.fx)
        self.u = (np.arange(n) + 0.5) / n
        self.U, self.V = np.meshgrid(self.u, self.u)

    def rng(self, name, salt=0):
        digest = hashlib.sha256(f"{name}:{salt}".encode()).digest()
        return np.random.default_rng(int.from_bytes(digest[:8], "little"))

    def noise(self, rng, beta, lo=0.0, hi=None, stretch=(1.0, 1.0), angle=0.0):
        """Periodic Gaussian noise with a 1/f^beta spectrum, zero mean and unit deviation."""
        c, s = np.cos(angle), np.sin(angle)
        fx = (self.FX * c + self.FY * s) / stretch[0]
        fy = (-self.FX * s + self.FY * c) / stretch[1]
        f = np.hypot(fx, fy)
        f[0, 0] = 1.0
        amp = f ** (-beta / 2)
        amp[0, 0] = 0.0
        amp[f < lo] = 0.0
        if hi is not None:
            amp *= np.exp(-((f / hi) ** 4))
        field = np.fft.ifft2(np.fft.fft2(rng.standard_normal((self.n, self.n))) * amp).real
        return (field - field.mean()) / (field.std() + 1e-9)

    def voronoi(self, rng, cells, jitter=0.9):
        """Periodic Worley noise on a cells x cells lattice: (F1, F2, cell id) in cell units."""
        n = self.n
        points = (np.stack(np.meshgrid(np.arange(cells), np.arange(cells)), -1)
                  + 0.5 + (rng.random((cells, cells, 2)) - 0.5) * jitter)
        ids = rng.random((cells, cells))
        gx = self.U * cells
        gy = self.V * cells
        cx = np.floor(gx).astype(int)
        cy = np.floor(gy).astype(int)
        f1 = np.full((n, n), 9.0)
        f2 = np.full((n, n), 9.0)
        cid = np.zeros((n, n))
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                ix = (cx + dx) % cells
                iy = (cy + dy) % cells
                px = points[iy, ix, 0] + (cx + dx - ix)
                py = points[iy, ix, 1] + (cy + dy - iy)
                d = np.hypot(gx - px, gy - py)
                closer = d < f1
                f2 = np.where(closer, f1, np.minimum(f2, d))
                cid = np.where(closer, ids[iy, ix], cid)
                f1 = np.where(closer, d, f1)
        return f1, f2, cid

    def normals(self, height, slope_rms):
        """Tangent-space normal x,y from a height field (wrapped central differences), scaled so
        the surface slope (rise over run) has the requested RMS."""
        dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * 0.5 * self.n
        dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * 0.5 * self.n
        gain = slope_rms / np.sqrt((dx * dx + dy * dy).mean())
        dx, dy = dx * gain, dy * gain
        inv = 1.0 / np.sqrt(dx * dx + dy * dy + 1.0)
        return -dx * inv, dy * inv  # +y up in image space matches three's glTF convention

    def save(self, out, kind, albedo, height, slope_rms, rough):
        mean = albedo.reshape(-1, 3).mean(0)
        albedo = albedo / mean  # exact unit mean per channel: the base colour stays the base colour
        a = np.clip(albedo / 2, 0, 1)
        Image.fromarray((a * 255 + 0.5).astype(np.uint8), "RGB").save(
            os.path.join(out, f"{kind}-albedo.webp"), quality=90, method=6)
        nx, ny = self.normals(height, slope_rms)
        nr = np.stack([nx * 0.5 + 0.5, ny * 0.5 + 0.5, np.clip(rough, 0, 1)], -1)
        Image.fromarray((nr * 255 + 0.5).astype(np.uint8), "RGB").save(
            os.path.join(out, f"{kind}-nr.webp"), lossless=True, method=6)
        return {
            "meanAlbedo": [round(float(x), 4) for x in mean],
            "normalSlopeRms": round(float(np.sqrt((nx ** 2 + ny ** 2).mean())), 4),
            "roughnessMean": round(float(np.clip(rough, 0, 1).mean()), 4),
        }


def norm01(x):
    return (x - x.min()) / (x.max() - x.min() + 1e-9)


def gray(x, tint=(1.0, 1.0, 1.0)):
    return x[..., None] * np.array(tint)


def build(m, kind):
    r = m.rng(kind)
    if kind == "grass":  # humus, short grass and leaf litter
        coarse = m.noise(r, 2.4, hi=40)
        fine = m.noise(r, 1.2, lo=30, hi=240)
        fibres = sum(m.noise(r, 0.8, lo=40, hi=400, stretch=(1, 9), angle=a) for a in (0.3, 1.6, 2.5)) / 3
        clump, _, cid = m.voronoi(r, 26)
        h = 0.25 * coarse + 0.12 * fine + 0.35 * fibres - 0.30 * clump
        lum = 1 + 0.13 * coarse + 0.10 * fine + 0.12 * fibres - 0.18 * (clump - 0.4)
        dry = np.clip(m.noise(r, 3.0, hi=24), 0, None)
        albedo = gray(lum, (1.0, 1.0, 1.0)) * np.stack([1 + 0.10 * dry, 1 + 0.03 * dry, 1 - 0.12 * dry], -1)
        albedo *= (0.92 + 0.16 * cid)[..., None] * np.array([1.0, 1.0, 0.97])
        rough = 0.93 + 0.04 * fine - 0.03 * coarse
        return m.save_args(kind, albedo, h, 0.32, rough)
    if kind == "soil":  # packed earth with pebbles: path wear and the shoulders of the path
        coarse = m.noise(r, 2.6, hi=30)
        grain = m.noise(r, 0.6, lo=60, hi=420)
        f1, f2, cid = m.voronoi(r, 22, 1.0)
        pebble = np.clip(1 - f1 / 0.46, 0, 1) ** 0.5
        crack = np.clip(1 - (f2 - f1) / 0.07, 0, 1) * (cid > 0.55)
        ruts = m.noise(r, 2.0, lo=3, hi=14, stretch=(1, 5))
        h = 0.22 * coarse + 0.10 * grain + 0.38 * pebble - 0.22 * crack + 0.10 * ruts
        lum = 1 + 0.10 * coarse + 0.07 * grain + 0.20 * (cid - 0.5) * pebble - 0.30 * crack
        albedo = gray(lum, (1.0, 0.99, 0.96))
        rough = 0.88 - 0.14 * pebble + 0.05 * crack + 0.03 * grain
        return m.save_args(kind, albedo, h, 0.40, rough)
    if kind == "rock":  # weathered slate: strata, fractures, lichen
        strata = m.noise(r, 2.6, lo=2, hi=18, stretch=(1, 7), angle=0.35)
        coarse = m.noise(r, 2.2, hi=30)
        fine = m.noise(r, 1.1, lo=40, hi=300)
        f1, f2, cid = m.voronoi(r, 9, 1.0)
        crack = np.clip(1 - (f2 - f1) / 0.10, 0, 1) ** 1.4
        plate = (cid - 0.5) * 0.24
        h = 0.30 * strata + 0.20 * coarse + 0.07 * fine + plate - 0.55 * crack
        lichen = np.clip(m.noise(r, 2.6, hi=45) - 0.7, 0, 1.5)
        lum = 1 + 0.12 * strata + 0.08 * coarse + 0.07 * fine + plate - 0.40 * crack
        albedo = gray(lum) * np.stack([1 + 0.10 * lichen, 1 + 0.18 * lichen, 1 - 0.05 * lichen], -1)
        rough = 0.80 + 0.07 * fine - 0.10 * lichen + 0.08 * crack
        return m.save_args(kind, albedo, h, 0.55, rough)
    if kind == "mud":  # wet bank: smooth silt, small stones, standing sheen
        broad = m.noise(r, 3.0, hi=20)
        fine = m.noise(r, 1.4, lo=20, hi=200)
        f1, _, cid = m.voronoi(r, 30, 1.0)
        stone = np.clip(1 - f1 / 0.32, 0, 1) ** 0.6 * (cid > 0.45)
        h = 0.20 * broad + 0.05 * fine + 0.45 * stone
        lum = 1 + 0.10 * broad + 0.05 * fine + 0.28 * (cid - 0.5) * stone
        albedo = gray(lum, (1.0, 0.99, 0.98))
        rough = 0.52 + 0.20 * np.clip(0.5 + 0.35 * broad, 0, 1) + 0.20 * stone  # damp silt: satin, never mirror-glossy
        return m.save_args(kind, albedo, h, 0.22, rough)
    if kind == "stone":  # cut granite: grains, pits, chisel marks
        grain = m.noise(r, 0.9, lo=40, hi=380)
        broad = m.noise(r, 2.4, hi=30)
        f1, f2, cid = m.voronoi(r, 14, 1.0)
        pits = np.clip(1 - f1 / 0.09, 0, 1) * (cid > 0.78)
        chisel = m.noise(r, 1.0, lo=25, hi=300, stretch=(1, 14), angle=0.6)
        mineral = (m.voronoi(r, 60, 1.0)[2] > 0.82).astype(float)
        h = 0.12 * grain + 0.20 * broad + 0.16 * chisel - 0.40 * pits
        lum = 1 + 0.10 * grain + 0.12 * broad + 0.28 * (mineral - 0.18) - 0.30 * pits
        albedo = gray(lum, (1.0, 1.0, 0.98))
        rough = 0.86 - 0.12 * mineral + 0.05 * pits - 0.04 * broad
        return m.save_args(kind, albedo, h, 0.36, rough)
    if kind == "timber":  # weathered cedar: ring grain, fibres, checks
        warp = m.noise(r, 2.8, hi=10)
        rings = np.sin(TAU * (7 * m.U + 0.045 * warp * 7 + 0.6 * m.noise(r, 3.0, hi=6, stretch=(1, 4))))
        fibres = m.noise(r, 0.7, lo=30, hi=420, stretch=(14, 1))
        streak = m.noise(r, 2.2, lo=4, hi=30, stretch=(8, 1))
        crack_src = m.noise(r, 2.0, lo=3, hi=40, stretch=(9, 1))
        check = np.clip(1 - np.abs(crack_src - 1.3) / 0.12, 0, 1)
        h = 0.20 * rings + 0.16 * fibres + 0.10 * streak - 0.55 * check
        lum = 1 + 0.11 * rings + 0.09 * fibres + 0.10 * streak - 0.35 * check
        albedo = gray(lum, (1.03, 1.0, 0.95))
        rough = 0.72 + 0.12 * fibres - 0.08 * rings + 0.14 * check
        return m.save_args(kind, albedo, h, 0.34, rough)
    if kind == "plaster":  # lime plaster: trowel mottling, hairline cracks, pits
        mottle = m.noise(r, 2.6, hi=26)
        trowel = m.noise(r, 2.0, lo=3, hi=22, stretch=(3, 1), angle=0.5)
        fine = m.noise(r, 1.1, lo=30, hi=300)
        f1, f2, cid = m.voronoi(r, 7, 1.0)
        crack = np.clip(1 - (f2 - f1) / 0.035, 0, 1) * (cid > 0.6)
        pits = np.clip(m.noise(r, 0.5, lo=80, hi=440) - 2.1, 0, 1)
        h = 0.18 * mottle + 0.16 * trowel + 0.06 * fine - 0.30 * crack - 0.40 * pits
        lum = 1 + 0.07 * mottle + 0.05 * trowel + 0.04 * fine - 0.35 * crack - 0.25 * pits
        albedo = gray(lum, (1.01, 1.0, 0.97))
        rough = 0.90 + 0.05 * fine - 0.04 * trowel
        return m.save_args(kind, albedo, h, 0.22, rough)
    if kind == "roof":  # kawara: staggered half-round tiles, per-tile tone and chips
        cols, rows = 6, 8
        u = (m.U * cols) % 1.0
        row = np.floor(m.V * rows).astype(int)
        stagger = (row % 2) * 0.5
        uu = (m.U * cols + stagger) % 1.0
        vv = (m.V * rows) % 1.0
        tile_id = (np.floor(m.U * cols + stagger).astype(int) % cols) * 31 + row * 7
        tone = np.random.default_rng(1234).random(cols * 31 + rows * 7 + 64)[tile_id % 300]
        crown = np.cos(TAU * (uu - 0.5)) * 0.5 + 0.5  # half-round across the tile
        overlap = vv ** 0.7  # each course tucks under the next
        chip = np.clip(m.noise(r, 1.4, lo=30, hi=260) - 1.4, 0, 1)
        h = 0.38 * crown * (0.55 + 0.45 * overlap) + 0.45 * overlap - 0.35 * np.exp(-((vv) / 0.05) ** 2) - 0.25 * chip
        soot = np.clip(m.noise(r, 2.6, hi=24) * 0.6, -1, 1)
        lum = 1 + 0.12 * (tone - 0.5) + 0.12 * (crown - 0.5) - 0.25 * np.exp(-((vv) / 0.06) ** 2) + 0.08 * soot - 0.20 * chip
        moss = np.clip(m.noise(r, 3.0, hi=18) - 0.9, 0, 1) * (1 - overlap)
        albedo = gray(lum, (1.0, 1.0, 1.01)) * np.stack([1 - 0.1 * moss, 1 + 0.18 * moss, 1 - 0.1 * moss], -1)
        rough = 0.56 + 0.10 * soot + 0.16 * chip - 0.08 * crown + 0.05 * (tone - 0.5)
        return m.save_args(kind, albedo, h, 0.45, rough)
    raise SystemExit(f"unknown kind {kind}")


# Metres one tile spans, per kind. Texel density = size / metres: all 1024 px maps land between
# 250 and 1000 px/m, so a 1080p character-scale view (about 1000 px/m on screen at 1.7 m) never
# magnifies a texel past about 3-4 screen pixels and never minifies into shimmer within 5 m.
KINDS = {
    "grass": 3.2, "soil": 2.4, "rock": 4.0, "mud": 2.0,
    "stone": 1.6, "timber": 1.2, "plaster": 2.0, "roof": 1.4,
}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--size", type=int, default=1024)
    parser.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "src", "assets", "surfaces"))
    parser.add_argument("--only", default="")
    args = parser.parse_args()
    os.makedirs(args.out, exist_ok=True)
    maker = Maker(args.size)
    manifest_path = os.path.join(args.out, "manifest.json")
    manifest = json.load(open(manifest_path)) if os.path.exists(manifest_path) else {"kinds": {}}
    manifest["size"] = args.size
    manifest["encoding"] = {
        "albedo": "RGB webp (lossy q90); linear multiplier = value / 255 * 2; mean 1.0",
        "nr": "RGB webp (lossless); R,G = tangent-space normal x,y (0.5 flat), B = roughness",
    }
    wanted = [k for k in KINDS if not args.only or k in args.only.split(",")]
    for kind in wanted:
        def save_args(kind_, albedo, height, slope_rms, rough, _kind=kind):
            return maker.save(args.out, _kind, albedo, height, slope_rms, rough)
        maker.save_args = save_args
        stats = build(maker, kind)
        stats["metres"] = KINDS[kind]
        stats["texelsPerMetre"] = round(args.size / KINDS[kind], 1)
        manifest["kinds"][kind] = stats
        print(kind, stats)
    with open(manifest_path, "w") as f:
        json.dump(manifest, f, indent=2)
        f.write("\n")


if __name__ == "__main__":
    main()
