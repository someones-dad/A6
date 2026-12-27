"""アプリのアイコン packaging/icon.png を作る。デザインを変えたときだけ実行する。

三つ葉 = 3 つのタブ。葉の左右の色の違い = 左で書いて右で見る画面。
家紋にならい、葉の境目と葉脈を地の色で抜く。
"""
import math
from pathlib import Path

from PIL import Image, ImageDraw

SIZE = 1024
SCALE = 4  # 大きく描いて縮め、輪郭をなめらかにする
GROUND, DEEP, LIGHT = "#f3e8cb", "#47763a", "#8db352"  # 生成り、松葉、萌黄
CENTER = (512, 692)
LENGTH, WIDTH = 352, 204  # 葉の長さ、ふくらみ
SIDE_ANGLE = 58  # 左右の葉の傾き。小さいほど上を向く

img = Image.new("RGBA", (SIZE * SCALE, SIZE * SCALE), (0, 0, 0, 0))
d = ImageDraw.Draw(img)


def curve(p0, p1, p2, p3, steps=300):
    """3 次ベジェ曲線上の点。"""
    points = []
    for i in range(steps + 1):
        t = i / steps
        k = ((1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t**3)
        points.append(tuple(sum(w * p[axis] for w, p in zip(k, (p0, p1, p2, p3))) for axis in (0, 1)))
    return points


def stroke(points, start, end, color):
    """太さが start から end に変わる線。"""
    for i, (x, y) in enumerate(points):
        r = (start + (end - start) * i / (len(points) - 1)) / 2
        d.ellipse([v * SCALE for v in (x - r, y - r, x + r, y + r)], fill=color)


def draw_leaf(angle, gap, bright):
    """中心から gap 離れて angle 度の向きに伸びる葉を、縁取りと葉脈付きで描く。bright の側（-1 = 左、1 = 右）を明るくする。"""
    c, s = math.cos(math.radians(angle)), math.sin(math.radians(angle))

    def place(*controls):
        """葉の長さを 1 とした座標（根元が原点、上が葉先）の曲線を、アイコン上に置く。"""
        return [
            (CENTER[0] + x * c - (y - gap) * s, CENTER[1] + x * s + (y - gap) * c)
            for x, y in curve(*((x * LENGTH, y * LENGTH) for x, y in controls))
        ]

    w = WIDTH / LENGTH
    halves = {side: place((0, 0), (side * w, 0.06), (side * w, -0.93), (0, -1)) for side in (-1, 1)}
    for points in halves.values():
        stroke(points, 32, 32, GROUND)
    for side, points in halves.items():
        d.polygon([(x * SCALE, y * SCALE) for x, y in points], fill=LIGHT if side == bright else DEEP)
    stroke(place((0, 0), (0, -0.3), (0, -0.6), (0, -0.82)), 17, 7, GROUND)
    for side in (-1, 1):
        for y, length in ((-0.24, 0.27), (-0.47, 0.24)):
            end = side * length
            stroke(place((0, y), (end * 0.4, y - 0.05), (end * 0.8, y - 0.12), (end, y - 0.2)), 13, 6, GROUND)


d.rounded_rectangle([v * SCALE for v in (100, 100, 924, 924)], radius=185 * SCALE, fill=GROUND)
draw_leaf(-SIDE_ANGLE, 66, 1)
draw_leaf(SIDE_ANGLE, 66, -1)
draw_leaf(0, 156, 1)
x0, y0 = CENTER
stroke(curve((x0, y0 - 104), (x0 + 3, y0 - 20), (x0 + 2, y0 + 45), (x0 - 24, y0 + 100)), 20, 36, DEEP)

img.resize((SIZE, SIZE), Image.LANCZOS).save(Path(__file__).with_name("icon.png"))
