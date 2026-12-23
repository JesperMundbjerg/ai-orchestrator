# The flora's one atlas, painted with numpy: leaf clusters, a spruce bough, a palm frond, bark and
# rock. Used by scripts/blender/flora.py. Everything is drawn at SS times its size and averaged down.
# A Cell holds sRGB colour, coverage and a tangent-space normal (x right, y up); fixed seeds only.
import math

import numpy as np

SIZE = 1024
SS = 3
# x, y, width, height in the 1024 px atlas, y down.
CELLS = {
    "bough": (0, 0, 512, 256),
    "pine_side": (512, 0, 128, 256),
    "oak_side": (640, 0, 256, 256),
    "bark_oak": (896, 0, 128, 256),
    "leaf_a": (0, 256, 320, 320),
    "leaf_b": (320, 256, 320, 320),
    "leaf_birch": (640, 256, 256, 320),
    "bark_pine": (896, 256, 128, 256),
    "bark_birch": (896, 512, 128, 256),
    "bark_palm": (896, 768, 128, 256),
    "frond": (0, 576, 512, 128),
    "rock": (0, 704, 320, 320),
    "grass": (512, 576, 192, 128),
    "reeds": (640, 704, 160, 256),
    "pine_top": (320, 704, 160, 160),
    "oak_top": (480, 704, 160, 160),
}


def srgb(hex_):
    return np.array([int(hex_[i:i + 2], 16) / 255 for i in (1, 3, 5)])


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def noise(w, h, cells, rng, octaves=4, gain=0.5, stretch=1.0):
    """Fractal value noise, periodic both ways, about 0..1. `stretch` lengthens it downwards."""
    out, amp, total = np.zeros((h, w)), 1.0, 0.0
    for o in range(octaves):
        nx = max(1, int(cells * 2 ** o))
        ny = max(1, int(round(cells * 2 ** o * h / w / stretch)))
        grid = rng.random((ny, nx))
        x, y = np.arange(w) / w * nx, np.arange(h) / h * ny
        ix, iy = x.astype(int), y.astype(int)
        u, v = smooth(0, 1, x - ix), smooth(0, 1, y - iy)[:, None]
        a, b = grid[iy % ny], grid[(iy + 1) % ny]
        row = lambda g: g[:, ix % nx] * (1 - u) + g[:, (ix + 1) % nx] * u
        out += amp * (row(a) * (1 - v) + row(b) * v)
        total += amp
        amp *= gain
    return out / total


def relief(height, strength):
    """Tangent normals from a height field (periodic), y up."""
    gx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * strength
    gy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * strength
    n = np.dstack([-gx, gy, np.ones_like(height)])
    return n / np.linalg.norm(n, axis=2, keepdims=True)


class Cell:
    def __init__(self, w, h):
        self.w, self.h = w, h
        self.W, self.H = w * SS, h * SS
        self.rgb = np.zeros((self.H, self.W, 3))
        self.a = np.zeros((self.H, self.W))
        self.n = np.zeros((self.H, self.W, 3))
        self.n[..., 2] = 1

    def leaf(self, x, y, angle, length, width, colour, lobes=0.0, fold=0.45, tilt=(0.0, 0.0), rib=0.09, taper=0.8):
        """One leaf from its stalk (x, y), in cell pixels, over what is already there."""
        x, y, length, width = x * SS, y * SS, length * SS, width * SS
        c, s = math.cos(angle), math.sin(angle)
        r = width + 1
        xs, ys = sorted((x, x + c * length)), sorted((y, y + s * length))
        x0, x1 = max(0, int(xs[0] - r)), min(self.W, int(xs[1] + r) + 1)
        y0, y1 = max(0, int(ys[0] - r)), min(self.H, int(ys[1] + r) + 1)
        if x0 >= x1 or y0 >= y1:
            return
        gx, gy = np.meshgrid(np.arange(x0, x1) + 0.5 - x, np.arange(y0, y1) + 0.5 - y)
        u, v = (gx * c + gy * s) / length, -gx * s + gy * c
        inside = (u > 0) & (u < 1)
        q = np.clip(u, 1e-4, 1)
        half = width * np.sin(np.pi * q ** taper)
        if lobes:
            half = half * (1 + lobes * np.cos(q * 7 * math.pi))
        m = inside & (np.abs(v) < np.maximum(half, 0))
        if not m.any():
            return
        t = np.clip(v / np.maximum(half, 1e-3), -1, 1)
        shade = 1 + rib * np.exp(-(v / max(1.0, width * 0.13)) ** 2) - 0.10 * np.abs(t) + 0.10 * (u - 0.5) + 0.05 * np.sign(v)
        self.rgb[y0:y1, x0:x1][m] = np.clip(colour * shade[..., None], 0, 1)[m]
        # Folded along its rib: each half leans its own way.
        lean = np.sign(v) * fold
        nx, ny = -s * lean + tilt[0], -(c * lean) + tilt[1]
        n = np.dstack([nx, ny, np.ones_like(nx)])
        self.n[y0:y1, x0:x1][m] = (n / np.linalg.norm(n, axis=2, keepdims=True))[m]
        self.a[y0:y1, x0:x1][m] = 1

    def blade(self, x, lean, height, width, colour, bend=1.8):
        """A blade of grass or reed from the cell's foot, `lean` pixels over at its tip; darker at its foot."""
        x, lean, height, width = x * SS, lean * SS, height * SS, width * SS
        top = max(0, int(self.H - height))
        t = (self.H - np.arange(top, self.H) - 0.5) / height
        mid = x + lean * t ** bend
        half = width * (1 - t ** 2.2) * (0.7 + 0.3 * t)
        gx = np.arange(self.W)[None, :] + 0.5
        d = (gx - mid[:, None]) / np.maximum(half, 1e-3)[:, None]
        m = np.abs(d) < 1
        shade = (0.62 + 0.45 * t)[:, None] * (1 + 0.10 * np.sign(d) + 0.10 * np.exp(-(d / 0.25) ** 2))
        self.rgb[top:][m] = np.clip(colour * shade[..., None], 0, 1)[m]
        n = np.dstack([d * 0.5, np.zeros_like(d), np.ones_like(d)])
        self.n[top:][m] = (n / np.linalg.norm(n, axis=2, keepdims=True))[m]
        self.a[top:][m] = 1

    def twig(self, points, r0, r1, colour):
        for i in range(len(points) - 1):
            (ax, ay), (bx, by) = points[i], points[i + 1]
            d = math.hypot(bx - ax, by - ay)
            r = r0 + (r1 - r0) * i / max(1, len(points) - 1)
            self.leaf(ax, ay, math.atan2(by - ay, bx - ax), d * 1.12, r, colour, fold=0.5, rib=0.1, taper=0.5)

    def done(self):
        """Averaged down, the colour carried out under the cut so no edge goes dark."""
        def down(m):
            return m.reshape(self.h, SS, self.w, SS, -1).mean((1, 3))
        a = down(self.a[..., None])
        rgb = down(self.rgb * self.a[..., None])
        n = down(self.n * self.a[..., None])
        colour, known = rgb / np.maximum(a, 1e-3), a > 1e-3
        fill, weight = rgb, a
        for k in (1, 2, 4, 8, 16, 32, 64):
            for ax in (0, 1):
                fill = (fill + np.roll(fill, k, ax) + np.roll(fill, -k, ax)) / 3
                weight = (weight + np.roll(weight, k, ax) + np.roll(weight, -k, ax)) / 3
            use = ~known & (weight > 1e-3)
            colour = np.where(use, fill / np.maximum(weight, 1e-6), colour)
            known = known | use
        n[..., 2] += 1e-3 + (1 - a[..., 0])
        n /= np.linalg.norm(n, axis=2, keepdims=True)
        return np.clip(colour, 0, 1), a[..., 0], n


def vary(colour, rng, light=0.12, warm=0.05):
    k = 1 + (rng.random() - 0.5) * 2 * light
    w = (rng.random() - 0.5) * 2 * warm
    return np.clip(colour * k * np.array([1 + w * 1.6, 1 + w * 0.3, 1 - w * 1.5]), 0, 1)


def cluster(name, seed, dark, light, count, length, width, lobes, droop=0.0):
    """A well-filled spray of leaves: twigs out of the middle, the deepest leaves drawn first and darkest."""
    _, _, w, h = CELLS[name]
    rng = np.random.default_rng(seed)
    cell = Cell(w, h)
    cx, cy = w / 2, h / 2
    phase = rng.random(4) * 6.28

    def rim(a):
        # An uneven outline with a few bays, so a card's edge never reads as a disc or a square.
        return 0.76 + 0.09 * math.sin(3 * a + phase[0]) + 0.09 * math.sin(5 * a + phase[1]) + 0.07 * math.sin(9 * a + phase[2])

    for i in range(11):
        a = i / 11 * 2 * math.pi + rng.normal() * 0.15
        pts = [(cx + math.cos(a + 0.12 * k) * w * 0.4 * k / 4, cy + math.sin(a + 0.12 * k) * h * 0.4 * k / 4) for k in range(5)]
        cell.twig(pts, 3.2, 1.2, srgb("#5a4a35"))
    for i in range(count):
        depth = i / count
        a = rng.random() * 2 * math.pi
        # Thinning towards the rim, where single leaves stick out and sky shows between them.
        d = rng.random() ** 0.62 * rim(a) * (1.0 if i % 5 else 1.12)
        ll = length * (0.75 + 0.5 * rng.random())
        reach = (min(w, h) / 2 - 5) * d
        aspect = (w / min(w, h), h / min(w, h))
        x, y = cx + math.cos(a) * reach * aspect[0], cy + math.sin(a) * reach * aspect[1]
        turn = a + rng.normal() * 0.65
        if droop:
            turn = turn * (1 - droop) + (math.pi / 2 + rng.normal() * 0.5) * droop
        # Its tip at (x, y), so the outline is made of leaf tips.
        colour = vary(dark + (light - dark) * (0.15 + 0.85 * depth) * (0.8 + 0.2 * rng.random()), rng)
        cell.leaf(x - math.cos(turn) * ll, y - math.sin(turn) * ll, turn, ll, width * (0.85 + 0.3 * rng.random()), colour,
                  lobes=lobes, tilt=(rng.normal() * 0.25, rng.normal() * 0.25))
    return cell.done()


def bough(seed):
    """A spruce bough from its base (left) to its tip: side twigs of needles, wide at the base."""
    _, _, w, h = CELLS["bough"]
    rng = np.random.default_rng(seed)
    cell = Cell(w, h)
    dark, light, tip = srgb("#35523a"), srgb("#64875a"), srgb("#93ad6c")
    mid = h / 2

    def needles(x0, y0, x1, y1, tone):
        d = math.hypot(x1 - x0, y1 - y0)
        a = math.atan2(y1 - y0, x1 - x0)
        n = int(d / 1.25)
        for i in range(n):
            t = i / max(1, n - 1)
            px, py = x0 + (x1 - x0) * t, y0 + (y1 - y0) * t
            for side in (-1, 1, 0):
                if side == 0 and i % 2:
                    continue
                ll = (13.5 if side else 10) * (1 - 0.35 * t) * (0.8 + 0.4 * rng.random())
                na = a + side * (0.72 - 0.25 * t) + rng.normal() * 0.14
                k = np.clip(tone + rng.normal() * 0.13, 0, 1)
                colour = dark + (light - dark) * k
                if t > 0.78:
                    colour = colour + (tip - colour) * (t - 0.78) * 2.6
                cell.leaf(px, py, na, ll, 1.35, vary(colour, rng, 0.08, 0.03), fold=0.25, tilt=(math.cos(na) * 0.25, -math.sin(na) * 0.25), rib=0.05, taper=0.6)

    bark = srgb("#5b4531")
    cell.twig([(2 + i * (w - 40) / 12, mid + math.sin(i * 0.7) * 2) for i in range(13)], 4.0, 1.2, bark)
    twigs = []
    for i in range(23):
        t = (i + 0.3) / 23
        for side in (-1, 1):
            out = (h / 2 - 9) * (0.55 + 0.45 * smooth(0, 0.16, t)) * (1 - t ** 1.7 * 0.86) * (0.82 + 0.26 * rng.random())
            twigs.append((t, side, out))
    order = rng.permutation(len(twigs))
    for j, k in enumerate(order):
        t, side, out = twigs[k]
        x0 = 6 + t * (w - 62)
        lean = 0.95 - 0.35 * t + rng.normal() * 0.06
        x1, y1 = min(w - 8, x0 + math.cos(lean) * out / math.sin(lean)), mid + side * out
        tone = 0.15 + 0.7 * j / len(order)
        # Two or three offshoots, then the twig over them.
        for q in (0.35, 0.62):
            bx, by = x0 + (x1 - x0) * q, mid + (y1 - mid) * q
            oa = math.atan2(y1 - mid, x1 - x0) - side * 0.62
            ol = out * 0.36 * (1.1 - q)
            needles(bx, by, min(w - 8, bx + math.cos(oa) * ol), by + math.sin(oa) * ol, tone * 0.8)
        needles(x0, mid, x1, y1, tone)
    needles(4, mid, w - 14, mid, 0.85)
    return cell.done()


def frond(seed):
    """A palm frond from its base (left): a rib with long leaflets either side."""
    _, _, w, h = CELLS["frond"]
    rng = np.random.default_rng(seed)
    cell = Cell(w, h)
    dark, light = srgb("#3b6a2c"), srgb("#86a94c")
    mid = h / 2
    for i in range(64):
        t = i / 63
        x = 26 + t * (w - 74)
        for side in (-1, 1):
            a = side * (1.12 - 0.72 * t) + rng.normal() * 0.05
            out = (h / 2 - 5) * (0.6 + 0.4 * smooth(0, 0.2, t)) * (1 - 0.55 * t ** 3)
            ll = min(out / max(0.25, abs(math.sin(a))), 74)
            cell.leaf(x, mid, a, ll, 4.1, vary(dark + (light - dark) * (0.3 + 0.7 * rng.random()), rng, 0.08), fold=0.4, rib=0.2, taper=0.55)
    cell.twig([(2 + i * (w - 40) / 10, mid) for i in range(11)], 4.5, 1.5, srgb("#a3a65e"))
    return cell.done()


def grass(seed):
    """A tuft of meadow grass, some of it dry."""
    _, _, w, h = CELLS["grass"]
    rng = np.random.default_rng(seed)
    cell = Cell(w, h)
    green, light, dry = srgb("#6b8745"), srgb("#a3ba68"), srgb("#c8bd84")
    n = 74
    for i in range(n):
        x = w / 2 + (rng.random() - 0.5) * w * 0.36
        side = (x - w / 2) / (w * 0.18)
        colour = dry if rng.random() < 0.16 else green + (light - green) * (i / n)
        cell.blade(x, side * 50 + rng.normal() * 12, (h - 5) * (0.45 + 0.55 * rng.random()) * (1 - 0.25 * abs(side)), 2.3 + rng.random() * 0.9, vary(colour, rng, 0.08))
    return cell.done()


def reeds(seed):
    """Reeds, with a few bulrush heads."""
    _, _, w, h = CELLS["reeds"]
    rng = np.random.default_rng(seed)
    cell = Cell(w, h)
    green, light = srgb("#627a42"), srgb("#a2b066")
    for i in range(34):
        x = w / 2 + (rng.random() - 0.5) * w * 0.38
        side = (x - w / 2) / (w * 0.19)
        cell.blade(x, side * 34 + rng.normal() * 8, (h - 8) * (0.5 + 0.42 * rng.random()), 2.9, vary(green + (light - green) * (i / 34), rng, 0.08), bend=2.2)
        if i % 8 == 5:
            hx, tall = x + rng.normal() * 3, (h - 12) * (0.82 + 0.17 * rng.random())
            cell.blade(hx, 4, tall, 1.3, srgb("#8a9058"), bend=2)
            cell.leaf(hx + 3.4, h - tall + 6, math.pi / 2, 42, 4.6, srgb("#6b482c"), fold=0.8, rib=0.1, taper=0.5)
    return cell.done()


def surface(name, colour, height, strength):
    _, _, w, h = CELLS[name]
    return np.clip(colour, 0, 1), np.ones((h, w)), relief(height, strength)


def mix(a, b, t):
    return a + (b - a) * t[..., None]


def bark_oak(seed, name="bark_oak", low="#54463a", high="#a8967e"):
    """Deep, wandering vertical furrows between corky plates; grey-green algae here and there."""
    _, _, w, h = CELLS[name]
    rng = np.random.default_rng(seed)
    warp = noise(w, h, 3, rng, 3) * 0.9
    x = np.arange(w) / w * 9 + warp * 3.0
    ridge = np.abs(np.sin(x * math.pi)) ** 0.6
    ridge *= 0.72 + 0.28 * smooth(0.32, 0.5, noise(w, h, 7, rng, 2, stretch=0.8))
    fine = noise(w, h, 22, rng, 3, stretch=2.4)
    height = np.clip(ridge * 0.75 + fine * 0.35, 0, 1)
    colour = mix(srgb(low) * np.ones((h, w, 1)), srgb(high), smooth(0.15, 0.95, height))
    colour = mix(colour, srgb("#7c8463"), 0.35 * smooth(0.5, 0.75, noise(w, h, 4, rng, 3)))
    return surface(name, colour, height, 5.0)


def bark_pine(seed):
    """Reddish-brown flakes with dark seams."""
    _, _, w, h = CELLS["bark_pine"]
    rng = np.random.default_rng(seed)
    n1, n2 = noise(w, h, 9, rng, 2, stretch=1.8), noise(w, h, 20, rng, 3, stretch=1.3)
    seams = smooth(0.0, 0.075, np.abs(n1 - 0.5))
    height = seams * 0.7 + n2 * 0.4
    colour = mix(srgb("#4c392c") * np.ones((h, w, 1)), srgb("#a38267"), smooth(0.2, 0.95, height))
    colour = mix(colour, srgb("#9a8d80"), 0.45 * smooth(0.45, 0.7, noise(w, h, 5, rng, 3)))
    return surface("bark_pine", colour, height, 4.5)


def bark_birch(seed):
    """White, peeling in bands, with dark dashes across and a few black diamonds."""
    _, _, w, h = CELLS["bark_birch"]
    rng = np.random.default_rng(seed)
    tone = noise(w, h, 3, rng, 4, stretch=0.4)
    colour = mix(srgb("#cfc6b8") * np.ones((h, w, 1)), srgb("#f1ede4"), smooth(0.3, 0.65, tone))
    height = tone * 0.4
    yy, xx = np.mgrid[0:h, 0:w]
    for _ in range(60):
        x, y, ln, th = rng.random() * w, rng.random() * h, 4 + rng.random() ** 2 * 26, 0.7 + rng.random() * 1.2
        dx = np.abs((xx - x + w / 2) % w - w / 2)
        dy = np.abs((yy - y + h / 2) % h - h / 2)
        m = smooth(1.3, 0.6, (dx / ln) ** 2 + (dy / th) ** 2)
        colour = mix(colour, srgb("#4a4038"), m * 0.8)
        height -= m * 0.2
    for _ in range(5):
        x, y, s = rng.random() * w, rng.random() * h, 7 + rng.random() * 8
        dx = np.abs((xx - x + w / 2) % w - w / 2)
        dy = np.abs((yy - y + h / 2) % h - h / 2)
        m = smooth(1.15, 0.7, dx / (s * 1.5) + dy / s + (noise(w, h, 14, rng, 2) - 0.5) * 0.7)
        colour = mix(colour, srgb("#2b2724"), m)
        height -= m * 0.3
    return surface("bark_birch", colour, height, 3.0)


def bark_palm(seed):
    """Rings of old leaf bases, fibrous."""
    _, _, w, h = CELLS["bark_palm"]
    rng = np.random.default_rng(seed)
    y = np.arange(h)[:, None] / h * 9 + (noise(w, h, 4, rng, 2) - 0.5) * 0.7
    saw = y % 1
    fibre = noise(w, h, 26, rng, 3, stretch=5)
    height = saw * 0.7 + fibre * 0.35
    colour = mix(srgb("#4f4030") * np.ones((h, w, 1)), srgb("#a8926f"), smooth(0.1, 0.95, height))
    return surface("bark_palm", colour, height, 4.0)


def rock(seed):
    """Weathered granite: grains, cracks, dark streaks, pale and ochre lichen in patches."""
    _, _, w, h = CELLS["rock"]
    rng = np.random.default_rng(seed)
    big, mid_, grain = noise(w, h, 3, rng, 5), noise(w, h, 12, rng, 3), rng.random((h, w))
    grain = (grain + np.roll(grain, 1, 0) + np.roll(grain, 1, 1)) / 3
    crack = 1 - smooth(0.0, 0.022, np.abs(noise(w, h, 4, rng, 4) - 0.5))
    crack *= smooth(0.42, 0.56, noise(w, h, 3, rng, 2))
    height = big * 0.9 + mid_ * 0.35 + grain * 0.12 - crack * 0.35
    colour = mix(srgb("#96938d") * np.ones((h, w, 1)), srgb("#d2cdc2"), smooth(0.25, 0.75, big * 0.6 + mid_ * 0.4))
    colour = colour * (0.86 + 0.28 * grain)[..., None]
    colour = mix(colour, srgb("#a39482"), 0.35 * smooth(0.52, 0.72, noise(w, h, 4, rng, 3, stretch=3)))
    colour = mix(colour, srgb("#5a5752"), crack * 0.7)
    yy, xx = np.mgrid[0:h, 0:w]
    edge = (noise(w, h, 18, rng, 3) - 0.5) * 0.9
    for i in range(34):
        x, y, s = rng.random() * w, rng.random() * h, 4 + rng.random() ** 2 * 20
        d = np.hypot((xx - x + w / 2) % w - w / 2, (yy - y + h / 2) % h - h / 2) / s + edge
        m = smooth(1.0, 0.75, d) * (0.6 + 0.4 * smooth(0.2, 0.8, d))
        colour = mix(colour, srgb("#dcdecb" if i % 4 else "#c9a55a") * (0.9 + 0.1 * rng.random()), m * 0.7)
        height = height + m * 0.03
    return surface("rock", colour, height, 3.2)


def paint():
    """name -> (colour h×w×3 sRGB, coverage h×w, normal h×w×3)."""
    oak_dark, oak_light = srgb("#526b38"), srgb("#a5ba6e")
    return {
        "bough": bough(11),
        "leaf_a": cluster("leaf_a", 21, oak_dark, oak_light, 430, 33, 8.6, 0.16),
        "leaf_b": cluster("leaf_b", 22, oak_dark, oak_light, 390, 35, 9.0, 0.16),
        "leaf_birch": cluster("leaf_birch", 23, srgb("#4a6426"), srgb("#a5b955"), 560, 27, 8, 0.0, droop=0.55),
        "frond": frond(31),
        "bark_oak": bark_oak(41),
        "bark_pine": bark_pine(42),
        "bark_birch": bark_birch(43),
        "bark_palm": bark_palm(44),
        "rock": rock(51),
        "grass": grass(61),
        "reeds": reeds(62),
    }
