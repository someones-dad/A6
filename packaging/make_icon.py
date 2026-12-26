"""アプリのアイコン packaging/icon.png を作る。デザインを変えたときだけ実行する。"""
from pathlib import Path

from PIL import Image, ImageDraw

S = 1024
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle((100, 100, 924, 924), radius=185, fill="#3c3489")
# 左: 原稿の行、右: 整形後の紙面
d.rounded_rectangle((212, 262, 492, 762), radius=36, fill="#534ab7")
d.rounded_rectangle((532, 262, 812, 762), radius=36, fill="#ffffff")
for y, w in ((330, 130), (420, 200), (490, 170), (560, 200), (630, 110)):
    d.rounded_rectangle((252, y, 252 + w, y + 26), radius=13, fill="#cecbf6")
d.rounded_rectangle((572, 322, 742, 370), radius=14, fill="#3c3489")
for y, w in ((420, 200), (468, 170)):
    d.rounded_rectangle((572, y, 572 + w, y + 20), radius=10, fill="#afa9ec")
d.rounded_rectangle((572, 530, 772, 690), radius=18, fill="#5dcaa5")
img.save(Path(__file__).with_name("icon.png"))
