"""Generate XANAX Cinema app icon (liquid-glass play triangle) in all
sizes the Tauri bundle needs, plus the in-app logo copy."""
from PIL import Image, ImageChops, ImageDraw, ImageFilter
import os

SS = 2048  # supersampled canvas, downscaled for smooth edges
OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "src-tauri", "icons")
ASSETS_DIR = os.path.join(os.path.dirname(__file__), "..", "src", "assets")


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def vertical_gradient(size, top, bottom):
    img = Image.new("RGB", (1, size))
    for y in range(size):
        img.putpixel((0, y), lerp(top, bottom, y / max(1, size - 1)))
    return img.resize((size, size))


def rounded_mask(size, radius):
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return mask


def build_icon(size=SS):
    radius = int(size * 0.225)
    icon = Image.new("RGBA", (size, size), (0, 0, 0, 0))

    # Background: deep charcoal vertical gradient inside a rounded square.
    bg = vertical_gradient(size, (13, 16, 24), (5, 6, 10)).convert("RGBA")
    icon.paste(bg, (0, 0), rounded_mask(size, radius))

    overlay = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    # Soft cinematic glows behind the triangle (desaturated teal + violet,
    # like an Apple wallpaper gradient seen through dark glass).
    glow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    r1 = size * 0.36
    gd.ellipse(
        [size * 0.08 - r1, size * 0.12 - r1, size * 0.08 + r1, size * 0.12 + r1],
        fill=(96, 186, 170, 95),
    )
    r2 = size * 0.34
    gd.ellipse(
        [size * 0.92 - r2, size * 0.88 - r2, size * 0.92 + r2, size * 0.88 + r2],
        fill=(128, 112, 200, 80),
    )
    glow = glow.filter(ImageFilter.GaussianBlur(size * 0.1))
    overlay.alpha_composite(glow)
    draw = ImageDraw.Draw(overlay)

    # Film perforations along both edges.
    perf_w, perf_h = size * 0.045, size * 0.07
    for x_frac in (0.075, 0.925):
        x0 = size * x_frac - perf_w / 2
        y = size * 0.11
        while y < size * 0.85:
            draw.rounded_rectangle(
                [x0, y, x0 + perf_w, y + perf_h],
                radius=perf_w * 0.35,
                fill=(255, 255, 255, 58),
            )
            y += size * 0.135

    # Play triangle geometry (centered slightly right for optical balance).
    tri = [
        (size * 0.385, size * 0.285),
        (size * 0.385, size * 0.715),
        (size * 0.715, size * 0.5),
    ]
    tri_mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(tri_mask).polygon(tri, fill=255)

    # Drop shadow.
    shadow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).polygon(
        [(x, y + size * 0.022) for x, y in tri], fill=(0, 0, 0, 150)
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(size * 0.018))
    overlay.alpha_composite(shadow)

    # Glass body: vertical white-to-silver gradient clipped to the triangle.
    glass = vertical_gradient(size, (255, 255, 255), (158, 174, 194)).convert("RGBA")
    icon.alpha_composite(glass, dest=(0, 0))
    # Re-clip: the paste above covered everything; rebuild cleanly instead.
    base = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    base.paste(bg, (0, 0), rounded_mask(size, radius))
    base.alpha_composite(overlay)
    body = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    body.paste(glass, (0, 0), tri_mask)
    base.alpha_composite(body)

    # Diagonal glass sheen clipped to the triangle.
    sheen = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sheen)
    sd.polygon(
        [
            (size * 0.385, size * 0.285),
            (size * 0.715, size * 0.5),
            (size * 0.385, size * 0.715),
            (size * 0.545, size * 0.5),
        ],
        fill=(255, 255, 255, 95),
    )
    sheen = sheen.filter(ImageFilter.GaussianBlur(size * 0.006))
    clipped = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    clipped.paste(sheen, (0, 0), tri_mask)
    base.alpha_composite(clipped)

    # Bright glass edge: a crisp light-catching outline around the play.
    edge = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ed = ImageDraw.Draw(edge)
    ed.line(tri + [tri[0]], fill=(255, 255, 255, 210), width=max(3, size // 170), joint="curve")
    edge = edge.filter(ImageFilter.GaussianBlur(max(1, size // 700)))
    edge_clipped = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    edge_clipped.paste(edge, (0, 0), tri_mask)
    base.alpha_composite(edge_clipped)

    # Clip everything (glows included) to the rounded-square silhouette.
    base.putalpha(ImageChops.multiply(base.getchannel("A"), rounded_mask(size, radius)))

    # Crisp inner border like a glass edge catching light.
    border = ImageDraw.Draw(base)
    border.rounded_rectangle(
        [size * 0.006, size * 0.006, size * 0.994, size * 0.994],
        radius=radius,
        outline=(255, 255, 255, 78),
        width=max(2, size // 340),
    )
    return base


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    os.makedirs(ASSETS_DIR, exist_ok=True)
    master = build_icon()

    def resized(px):
        return master.resize((px, px), Image.LANCZOS)

    resized(1024).save(os.path.join(OUT_DIR, "icon.png"))
    resized(512).save(os.path.join(OUT_DIR, "icon-512.png"))
    resized(256).save(os.path.join(OUT_DIR, "icon-256.png"))
    resized(128).save(os.path.join(OUT_DIR, "128x128.png"))
    resized(32).save(os.path.join(OUT_DIR, "32x32.png"))
    resized(256).save(os.path.join(OUT_DIR, "128x128@2x.png"))
    resized(256).save(os.path.join(OUT_DIR, "icon.ico"), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    resized(256).save(os.path.join(ASSETS_DIR, "logo.png"))
    print("icons written to", os.path.normpath(OUT_DIR))


if __name__ == "__main__":
    main()
