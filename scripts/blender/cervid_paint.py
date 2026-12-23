# Procedural fur for the wilds' cervids (scripts/blender/cervid.py): one 2048 px atlas painted per
# texel with numpy, deterministic for a seed. The mesh's triangles are rasterised into UV space so
# every texel knows where it is on the animal (rest position, normal, which part, how much of each
# body region from the skin weights, ambient occlusion); the coat's colour is a function of that.
# Strands are white noise smeared along the coat's flow (line integral convolution); their
# relief becomes the normal map. No photo pixels.
#
# Images are rows bottom-up (row 0 is UV v = 0), as Blender stores pixels.
import numpy as np


def srgb(hex_colour):
    h = hex_colour.lstrip("#")
    return np.array([int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)])


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    t = np.asarray(t)[..., None] if np.ndim(t) else t
    return a * (1 - t) + b * t


class Texels:
    """Per-texel attributes interpolated from the mesh, and the mask of covered texels."""

    def __init__(self, size):
        self.size = size
        self.mask = np.zeros((size, size), dtype=bool)
        self.part = np.full((size, size), -1, dtype=np.int16)
        self.attrs = {}
        self.flow = np.zeros((size, size, 2))

    def rasterise(self, uv, faces, face_part, vertex_attrs, face_flow):
        """uv: (F, 3, 2) per triangle corner in 0..1; faces: (F, 3) vertex indices; vertex_attrs:
        name -> (V, k); face_flow: (F, 2) per face, a unit direction in texel space."""
        s = self.size
        for name, a in vertex_attrs.items():
            self.attrs[name] = np.zeros((s, s, a.shape[1]))
        P = uv * s - 0.5
        for f, (i0, i1, i2) in enumerate(faces):
            a, b, c = P[f, 0], P[f, 1], P[f, 2]
            x0, x1 = int(np.floor(min(a[0], b[0], c[0]))) - 1, int(np.ceil(max(a[0], b[0], c[0]))) + 1
            y0, y1 = int(np.floor(min(a[1], b[1], c[1]))) - 1, int(np.ceil(max(a[1], b[1], c[1]))) + 1
            x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, s - 1), min(y1, s - 1)
            if x1 < x0 or y1 < y0:
                continue
            X, Y = np.meshgrid(np.arange(x0, x1 + 1), np.arange(y0, y1 + 1))
            d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
            if abs(d) < 1e-12:
                continue
            w0 = ((b[1] - c[1]) * (X - c[0]) + (c[0] - b[0]) * (Y - c[1])) / d
            w1 = ((c[1] - a[1]) * (X - c[0]) + (a[0] - c[0]) * (Y - c[1])) / d
            w2 = 1 - w0 - w1
            # Conservative by half a texel, so edges are covered; later triangles do not overwrite.
            e = 0.5 / max(1.0, np.sqrt(abs(d)))
            inside = (w0 >= -e) & (w1 >= -e) & (w2 >= -e)
            ys, xs = Y[inside], X[inside]
            free = ~self.mask[ys, xs]
            ys, xs = ys[free], xs[free]
            if not len(ys):
                continue
            W = np.stack([w0[inside][free], w1[inside][free], w2[inside][free]], axis=1)
            W = np.clip(W, 0, 1)
            W /= W.sum(axis=1, keepdims=True)
            for name, va in vertex_attrs.items():
                self.attrs[name][ys, xs] = W @ np.stack([va[i0], va[i1], va[i2]])
            self.mask[ys, xs] = True
            self.part[ys, xs] = face_part[f]
            self.flow[ys, xs] = face_flow[f]

    def bleed(self, images, steps=12):
        """Grow each image past the covered texels by `steps` texels (no seams at mip levels)."""
        mask = self.mask.copy()
        for _ in range(steps):
            grown = mask.copy()
            acc = [np.zeros_like(im) for im in images]
            cnt = np.zeros(mask.shape)
            for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                m = np.roll(mask, (dy, dx), axis=(0, 1))
                new = m & ~mask
                cnt += new
                for k, im in enumerate(images):
                    acc[k] += np.where(new[..., None] if im.ndim == 3 else new, np.roll(im, (dy, dx), axis=(0, 1)), 0)
                grown |= m
            fill = grown & ~mask
            for k, im in enumerate(images):
                c = np.maximum(cnt, 1)
                im[fill] = (acc[k] / (c[..., None] if im.ndim == 3 else c))[fill]
            mask = grown
        return images


def value_noise(shape, cell, rng, octaves=3, gain=0.5):
    """Smooth value noise in -1..1 over an image, features about `cell` texels."""
    h, w = shape
    out, amp, total = np.zeros(shape), 1.0, 0.0
    for o in range(octaves):
        c = max(1.0, cell / (2 ** o))
        gh, gw = int(np.ceil(h / c)) + 2, int(np.ceil(w / c)) + 2
        g = rng.uniform(-1, 1, (gh, gw))
        ys, xs = np.arange(h) / c, np.arange(w) / c
        y0, x0 = np.floor(ys).astype(int), np.floor(xs).astype(int)
        fy, fx = ys - y0, xs - x0
        fy, fx = fy * fy * (3 - 2 * fy), fx * fx * (3 - 2 * fx)
        a = g[y0][:, x0] * (1 - fx) + g[y0][:, x0 + 1] * fx
        b = g[y0 + 1][:, x0] * (1 - fx) + g[y0 + 1][:, x0 + 1] * fx
        out += amp * (a * (1 - fy[:, None]) + b * fy[:, None])
        total += amp
        amp *= gain
    return out / total


def sample(img, y, x):
    """Bilinear sample of a 2-D image at float rows/columns (clamped)."""
    h, w = img.shape
    y = np.clip(y, 0, h - 1.001)
    x = np.clip(x, 0, w - 1.001)
    y0, x0 = y.astype(int), x.astype(int)
    fy, fx = y - y0, x - x0
    return (img[y0, x0] * (1 - fx) * (1 - fy) + img[y0, x0 + 1] * fx * (1 - fy)
            + img[y0 + 1, x0] * (1 - fx) * fy + img[y0 + 1, x0 + 1] * fx * fy)


def strands(flow, length, rng, density=1.0):
    """Hair: white noise smeared along `flow` (texel directions) over ±length texels, with a taper,
    so each strand is a streak along the coat. Returns about 0..1."""
    h, w = flow.shape[:2]
    noise = rng.uniform(0, 1, (h, w)) ** (1.0 / density)
    Y, X = np.mgrid[0:h, 0:w].astype(np.float64)
    acc, wsum = np.zeros((h, w)), 0.0
    n = max(2, int(length))
    for k in range(-n, n + 1):
        t = k / n
        wt = 1 - abs(t) ** 2
        acc += wt * sample(noise, Y + flow[..., 1] * k, X + flow[..., 0] * k)
        wsum += wt
    out = acc / wsum
    # Restore contrast lost to averaging.
    out = (out - out.mean()) / (out.std() + 1e-9)
    return np.clip(0.5 + out * 0.22, 0, 1)


def blur(img, r):
    if r <= 0:
        return img
    out = img.copy()
    for axis in (0, 1):
        acc = np.zeros_like(out)
        for k in range(-r, r + 1):
            acc += np.roll(out, k, axis=axis)
        out = acc / (2 * r + 1)
    return out


def normal_map(height, strength):
    """Tangent-space normals from a height field (texel units), +Y along +v (rows), as glTF wants."""
    dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * 0.5 * strength
    dy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * 0.5 * strength
    n = np.dstack([-dx, -dy, np.ones_like(height)])
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    return n * 0.5 + 0.5


def halved(pixels, kind):
    """A painted map at half its size, each texel the mean of four: exactly what the GPU samples one mip
    level down. Colour is averaged in linear light, normals are made unit length again. Painting stays
    at the full size, so the hairs and feathers keep their shape."""
    p = np.asarray(pixels, dtype=np.float64)
    if kind == "colour":
        p = np.clip(p, 0, 1)
        p = np.where(p <= 0.04045, p / 12.92, ((p + 0.055) / 1.055) ** 2.4)
    elif kind == "normal":
        p = p * 2 - 1
    p = (p[0::2, 0::2] + p[1::2, 0::2] + p[0::2, 1::2] + p[1::2, 1::2]) / 4
    if kind == "colour":
        return np.where(p <= 0.0031308, p * 12.92, 1.055 * p ** (1 / 2.4) - 0.055)
    if kind == "normal":
        return p / np.maximum(np.linalg.norm(p, axis=2, keepdims=True), 1e-9) * 0.5 + 0.5
    return p
