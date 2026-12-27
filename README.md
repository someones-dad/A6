# Mitsuba

左で書いて右で確認する、Mac / Windows 用の Markdown / HTML / テキストエディタ。
上部のタブで 3 つの機能を切り替える。ネット接続は不要。
**MIT ライセンス**。商用・非商用を問わず無料で使える（[ライセンス](#ライセンス)）。

- **Markdown**: 数式（KaTeX）、Mermaid 図、画像の貼り付け、双方向の同期スクロール
- **HTML**: HTML と、そこから読み込む CSS / JavaScript を並べて編集し、右側に表示する
- **テキスト**: 任意のテキストファイルの編集。拡張子から言語を判定して色分けする（Python、JavaScript、HTML、SQL など 140 以上）。文字コード（UTF-8 / Shift_JIS / UTF-16）と改行は元のまま保存する

左側のファイル一覧（`Ctrl+B` / `Cmd+B` で開閉）から選んだファイルは、種類に合ったタブで開く。
ファイルやフォルダを右クリックすると、パスをコピーできる（選んで `Ctrl+C` / `Cmd+C` でも可）。
配色とデザイン（文字の大きさや余白）は、右上の「表示」で切り替える。

Markdown と HTML では、左で選択した箇所が右の表示でも光る。
アプリ版は、前回閉じたときのウィンドウの大きさで開く。

HTML と CSS の変更はすぐ表示に反映される。JavaScript の変更は、書きかけのコードで固まるのを防ぐため、
保存するか「更新」（`Ctrl+Enter` / `Cmd+Enter`）を押したときに反映される。
プレビューの JavaScript はアプリ本体から切り離して動かすが、外部との通信はできるので、信頼できない HTML は開かないこと。

## 検索

項目と動きは Notepad++ にならう。結果は画面の下に並び、選ぶとその場所を開く。

| 機能 | Mac | Windows |
|---|---|---|
| 検索 | `Cmd+F` | `Ctrl+F` |
| 置換 | `Cmd+Option+F` | `Ctrl+H` |
| フォルダ内検索 | `Cmd+Shift+F` | `Ctrl+Shift+F` |
| 次 / 前を検索 | `F3` / `Shift+F3` | 同じ |
| 次 / 前の結果を開く | `F4` / `Shift+F4` | 同じ |

- **条件**: 単語単位、大文字と小文字の区別、検索モード（標準 / 拡張 / 正規表現）。正規表現は JavaScript の書き方
- **ファイルの種類**: 空白で区切って並べる。`*.py *.txt`、除くファイル `!*.log`、除くフォルダ `!\build`（直下だけ）、`!+\node_modules`（すべての階層）
- **対象外**: 10MB を超えるファイル、文字データ以外、クラウドにあって未ダウンロードのファイル。件数を結果に表示する
- 一致が 10,000 件に達したら、そこで打ち切る

ファイル一覧のフォルダを右クリックして「このフォルダ内を検索」を選んでもよい。

## 使う

配布用の zip を展開し、Mac は `Mitsuba.app`、Windows は `Mitsuba.exe` を開く。
Windows ではフォルダごと置いておくこと（exe だけを移動すると動かない）。

- **Markdown の文書の保存先**: 「書類（ドキュメント）」フォルダの中の `Mitsuba`。改名前（v1.5.0 まで）の `Markdown Editor` フォルダがあれば、それを使い続ける。`Mitsuba` に変えたいときは、アプリを終了してからフォルダ名を変える
- **Mac**: Apple シリコン用。Intel Mac には未対応
- **Windows**: Edge WebView2 ランタイムが必要（Windows 11 には標準で入っている）
- **初回の警告**: 開発元の署名がないため、OS の警告が出る
  - Mac: 「システム設定」→「プライバシーとセキュリティ」→「このまま開く」
  - Windows: 「詳細情報」→「実行」

### txt をダブルクリックで開く

一度だけ、OS 側で既定のアプリを選ぶ。以後は txt がテキストタブで開く。

- **Mac**: Finder で txt を選び `Cmd+I` →「このアプリケーションで開く」で `Mitsuba` を選び、「すべてを変更…」を押す
- **Windows**: txt を右クリック →「プログラムから開く」→「別のプログラムを選択」→「PC でアプリを選択する」で `Mitsuba.exe` を選び、「常に使う」を押す

Mac は開いているウィンドウに表示し、Windows はファイルごとに新しいウィンドウを開く。

## 開発

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements-desktop.txt
.venv/bin/python -m app           # ブラウザで開く（http://127.0.0.1:8000、文書は docs/）
.venv/bin/python -m app.desktop   # 専用ウィンドウで開く
.venv/bin/python -m pytest
```

## アプリをビルドする

PyInstaller は実行した OS 用のアプリしか作れない。

- **手元の OS 用**: `.venv/bin/pyinstaller --noconfirm packaging/app.spec` → `dist/`
- **両方**: GitHub の Actions タブで「アプリのビルド」を実行する。`v1.0.0` のようなタグを push すると Releases に公開される

`static/vendor/` は外部ライブラリをまとめたもの。更新するときは `frontend/` で `npm ci && npm run build` を実行する。

## ライセンス

[MIT License](LICENSE)。商用利用、改変、再配布は自由。再配布するときは、著作権表示とライセンス文を残すこと。無保証。

使用しているライブラリには、それぞれのライセンス（MIT、BSD、ISC、Apache-2.0、MPL-2.0、SIL OFL 1.1 など）が適用される。

- **配布用アプリ**: 「表示」→「Mitsuba について」に、同梱したライブラリの著作権表示がある。ビルド時に `packaging/notices.py` が作り、GPL やライセンス不明のものが混ざるとビルドを止める
- **このリポジトリ**: `static/vendor/` に含む JavaScript とフォントの分は [LICENSES.txt](static/vendor/LICENSES.txt)
