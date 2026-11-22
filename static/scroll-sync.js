// エディタとプレビューの双方向スクロール同期。
//
// プレビューの各ブロックには、サーバ側で元の行番号 (data-line) が付いている。
// 「行番号 → プレビュー上の y 座標」の対応点を集めて折れ線で補間し、
// 同じ折れ線を両方向（行 → y、y → 行）に使うので、行き来してもずれない。
//
// 片方を動かすともう片方の scroll イベントも発生するため、そのままだと
// 互いに動かし合ってしまう。最後に利用者が操作したペイン（owner）の
// スクロールだけを相手に伝えることで、このループを防ぐ。

const TOP_MARGIN = 12; // 見出しが画面の端に貼りつかないよう少し余白をとる

/**
 * @param {{
 *   editorEl: HTMLElement,
 *   preview: HTMLElement,
 *   lineCount: () => number,
 *   scrollEditorToLine: (line: number) => void,
 * }} opts
 */
export function createScrollSync({ editorEl, preview, lineCount, scrollEditorToLine }) {
  let owner = "editor";
  let editorLine = 0; // エディタ最上部に見えている行（小数）
  let frame;

  const claim = (name) => () => { owner = name; };
  for (const ev of ["wheel", "touchstart", "pointerdown", "keydown", "focusin"]) {
    editorEl.addEventListener(ev, claim("editor"), { passive: true });
    preview.addEventListener(ev, claim("preview"), { passive: true });
  }

  /** 行番号 → y の対応点（行・y ともに単調増加）。先頭と末尾に番兵を置く */
  function points() {
    const base = preview.getBoundingClientRect().top - preview.scrollTop;
    const seen = new Map();
    for (const el of preview.querySelectorAll("[data-line]")) {
      const line = Number(el.dataset.line);
      if (!seen.has(line)) seen.set(line, el.getBoundingClientRect().top - base);
    }
    const list = [{ line: 0, top: 0 }];
    for (const [line, top] of [...seen].sort((a, b) => a[0] - b[0])) {
      const last = list[list.length - 1];
      // 脚注のように表示順と行順が食い違う要素は、補間を乱すので除外
      if (line > last.line && top >= last.top) list.push({ line, top });
    }
    const lastEl = preview.lastElementChild;
    const end = lastEl ? lastEl.getBoundingClientRect().bottom - base : 0;
    const total = lineCount();
    const last = list[list.length - 1];
    if (total > last.line && end >= last.top) list.push({ line: total, top: end });
    return list;
  }

  // 折れ線の上で key 側の値 v に対応する、もう一方の値を求める
  function interpolate(list, v, key, other) {
    let i = 1;
    while (i < list.length && list[i][key] <= v) i++;
    const a = list[i - 1];
    const b = list[i];
    if (!b) return a[other];
    const span = b[key] - a[key];
    return a[other] + (span > 0 ? (v - a[key]) / span : 0) * (b[other] - a[other]);
  }

  /** エディタ → プレビュー。force: true なら owner に関係なく合わせる（再描画後など） */
  function fromEditor(line, { force = false } = {}) {
    editorLine = line;
    if (owner !== "editor" && !force) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (line <= 0) { preview.scrollTop = 0; return; }
      preview.scrollTop = interpolate(points(), line, "line", "top") - TOP_MARGIN;
    });
  }

  // プレビュー → エディタ
  preview.addEventListener("scroll", () => {
    if (owner !== "preview") return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const atBottom = preview.scrollTop + preview.clientHeight >= preview.scrollHeight - 1;
      const line = preview.scrollTop <= 0
        ? 0
        : atBottom
          ? lineCount()
          : interpolate(points(), preview.scrollTop + TOP_MARGIN, "top", "line");
      editorLine = line;
      scrollEditorToLine(line);
    });
  }, { passive: true });

  return {
    fromEditor,
    /** プレビューを再描画したあとに呼び、今のエディタ位置に合わせ直す */
    refresh: () => fromEditor(editorLine, { force: true }),
  };
}
