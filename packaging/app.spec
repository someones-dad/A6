# PyInstaller の設定（Mac / Windows 共通）。使い方は README.md を参照。
import sys
from pathlib import Path

ROOT = Path(SPECPATH).parent
sys.path[:0] = [str(ROOT), SPECPATH]
from app import __version__
import notices

NAME = "Mitsuba"
ICON = str(ROOT / "packaging" / "icon.png")  # Pillow が各 OS の形式に変換する

a = Analysis(
    [str(ROOT / "packaging" / "launch.py")],
    pathex=[str(ROOT)],
    datas=[(str(ROOT / "static"), "static"), (str(ROOT / "LICENSE"), ".")],
    excludes=["tkinter", "pytest", "_pytest", "PIL"],
)
# 同梱した第三者ライブラリのライセンス一覧を作り、アプリに入れる
NOTICES = Path(workpath) / "THIRD_PARTY_LICENSES.txt"
NOTICES.write_text(notices.collect([*a.pure, *a.binaries, *a.datas]), encoding="utf-8")
a.datas.append((NOTICES.name, str(NOTICES), "DATA"))

pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, exclude_binaries=True, name=NAME, console=False, icon=ICON, upx=False)
coll = COLLECT(exe, a.binaries, a.datas, name=NAME, upx=False)

if sys.platform == "darwin":
    app = BUNDLE(
        coll,
        name=f"{NAME}.app",
        icon=ICON,
        # 改名前（Markdown Editor）の識別子のまま。変えると OS が別のアプリとみなし、
        # 「既定のアプリ」などの設定が引き継がれない
        bundle_identifier="io.github.someones-dad.markdown-editor",
        version=__version__,
        info_plist={
            # Finder の「このアプリケーションで開く」に出す。txt のほか、md や py などの文字ファイルも含む。
            # Alternate: 入れただけでは既定のアプリにならず、使う人が選んだときだけ切り替わる
            "CFBundleDocumentTypes": [
                {
                    "CFBundleTypeName": "テキスト",
                    "CFBundleTypeRole": "Editor",
                    "LSHandlerRank": "Alternate",
                    "LSItemContentTypes": ["public.plain-text"],
                }
            ],
            "CFBundleDevelopmentRegion": "ja",
            "NSHumanReadableCopyright": "© 2026 someones-dad. MIT License",
            # HTML プレビューを http://localhost から読み込むため
            "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
            "NSDocumentsFolderUsageDescription": "書いた文書を「書類」フォルダに保存します。",
        },
    )
