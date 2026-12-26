// プレビュー内の数式 (KaTeX) と Mermaid 図をブラウザ側で描画する。
// どちらもサイズが大きいので、文書中に出てきたときに初めて読み込む。
const KATEX_URL = "./vendor/katex.js";
const MERMAID_URL = "./vendor/mermaid.js";

let katexPromise;
let mermaidPromise;
const isDark = () => document.documentElement.dataset.scheme === "dark";

function loadKatex() {
  katexPromise ??= import(KATEX_URL).then((m) => m.default);
  return katexPromise;
}

function loadMermaid() {
  mermaidPromise ??= import(MERMAID_URL).then(({ default: mermaid }) => {
    configureMermaid(mermaid);
    return mermaid;
  });
  return mermaidPromise;
}
function configureMermaid(mermaid) {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict", // 図の中のスクリプトやクリック処理を無効化
    theme: isDark() ? "dark" : "default",
  });
}
// 配色が変わったら、前の色で描いた図を捨てる
window.addEventListener("theme-changed", () => {
  svgCache.clear();
  lastSvgByIndex = [];
  mermaidPromise?.then(configureMermaid);
});

async function renderMath(root) {
  const nodes = root.querySelectorAll(".math");
  if (!nodes.length) return;
  const katex = await loadKatex();
  for (const el of nodes) {
    if (!el.isConnected) continue;
    const displayMode = el.classList.contains("block") || el.classList.contains("display");
    const tex = el.textContent.trim();
    el.dataset.tex = tex; // 選択箇所との対応づけに使う
    katex.render(tex, el, {
      displayMode,
      throwOnError: false, // 書きかけの式は赤字で表示するだけにする
      output: "htmlAndMathml",
    });
  }
}

// 同じ図を打鍵のたびに描き直さないよう、ソース → SVG をキャッシュする
const svgCache = new Map();
// 編集中の図は、新しい SVG ができるまで直前の SVG を表示しておく（ちらつき防止）
let lastSvgByIndex = [];
let idCounter = 0;

async function renderMermaid(root) {
  const nodes = [...root.querySelectorAll("div.mermaid")];
  if (!nodes.length) { lastSvgByIndex = []; return; }

  const sources = nodes.map((el) => el.textContent);
  nodes.forEach((el, i) => {
    const cached = svgCache.get(sources[i]);
    if (cached) el.innerHTML = cached;
    else if (lastSvgByIndex[i]) { el.innerHTML = lastSvgByIndex[i]; el.classList.add("pending"); }
    else el.classList.add("pending");
  });

  const mermaid = await loadMermaid();
  const nextLast = [];
  for (const [i, el] of nodes.entries()) {
    const src = sources[i];
    let svg = svgCache.get(src);
    if (!svg) {
      const id = `mermaid-${++idCounter}`;
      try {
        ({ svg } = await mermaid.render(id, src));
        svgCache.set(src, svg);
        if (svgCache.size > 100) svgCache.delete(svgCache.keys().next().value);
      } catch (e) {
        document.getElementById(`d${id}`)?.remove(); // 失敗時に残る一時要素を掃除
        if (el.isConnected) showError(el, e);
        nextLast[i] = lastSvgByIndex[i];
        continue;
      }
    }
    nextLast[i] = svg;
    if (el.isConnected) {
      el.innerHTML = svg;
      el.classList.remove("pending");
    }
  }
  lastSvgByIndex = nextLast;
}

function showError(el, error) {
  el.classList.remove("pending");
  el.classList.add("error");
  const msg = String(error?.message ?? error).split("\n").slice(0, 3).join("\n");
  el.textContent = `Mermaid の構文エラー:\n${msg}`;
}

/** プレビューの innerHTML 更新直後に呼ぶ。描画が終わると resolve する。 */
export async function enhancePreview(root) {
  const results = await Promise.allSettled([renderMath(root), renderMermaid(root)]);
  for (const r of results) {
    if (r.status === "rejected") console.error("プレビュー拡張の描画に失敗:", r.reason);
  }
}
