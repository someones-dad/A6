// HTML プレビューの枠の中で、ページより先に動かす補助。preview.py が 1 行にまとめて差し込む。
// 1 行になるので、文の終わりには必ずセミコロンを付け、コメントは行の先頭にだけ書くこと。
(() => {
  const key = 'md-editor-scroll:' + location.pathname;
  const send = (type, text) => parent.postMessage({ source: 'md-editor-preview', type, text: String(text) }, '*');

  // ---- エラーを知らせる ----
  addEventListener('error', (e) => {
    const where = e.lineno ? '（' + e.lineno + ' 行目）' : '';
    send('error', e.message ? e.message + where : '読み込めません: ' + (e.target.src || e.target.href || ''));
  }, true);
  addEventListener('unhandledrejection', (e) => send('error', e.reason));
  const original = console.error;
  console.error = (...args) => { send('error', args.join(' ')); original.apply(console, args); };

  // ---- 元の位置を示す属性を読み取って消す。ページの script が動く前に呼ばれる ----
  const POSITION = 'data-md-editor-pos';
  const MARK = 'data-md-editor-mark';
  const byPosition = new Map();
  const take = (el) => {
    const pos = el.getAttribute(POSITION);
    if (pos === null) return;
    byPosition.set(Number(pos), el);
    el.removeAttribute(POSITION);
  };
  const takeAll = (root) => root.querySelectorAll('[' + POSITION + ']').forEach(take);
  takeAll(document);
  const observer = new MutationObserver((records) => {
    for (const { addedNodes } of records) {
      for (const node of addedNodes) {
        if (node.nodeType === 1) { take(node); takeAll(node); }
      }
    }
  });
  observer.observe(document, { childList: true, subtree: true });

  // ---- エディタで選択している箇所を光らせる ----
  const NAME = 'md-editor-selection';
  let sheet = null;
  let marked = [];
  const clear = () => {
    if (window.CSS && CSS.highlights) CSS.highlights.delete(NAME);
    for (const el of marked) el.removeAttribute(MARK);
    marked = [];
  };
  const prepare = () => {
    if (sheet) return;
    sheet = new CSSStyleSheet();
    const rules = [
      '::highlight(' + NAME + ') { background-color: #ffd54a; color: #221b00; }',
      '[' + MARK + '] { outline: 3px solid rgba(255, 170, 0, 0.9) !important; outline-offset: 1px !important; }',
    ];
    for (const rule of rules) { try { sheet.insertRule(rule); } catch {} }
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  };
  const findText = ({ pos, after, skip, text, a, b }) => {
    const el = byPosition.get(pos);
    let node = el && (after ? el.nextSibling : el.firstChild);
    for (let i = 0; i < skip && node; i++) node = node.nextSibling;
    if (!node || node.nodeType !== 3 || !text.endsWith(node.data)) return null;
    const dropped = text.length - node.data.length;
    const range = document.createRange();
    range.setStart(node, Math.max(a - dropped, 0));
    range.setEnd(node, Math.max(b - dropped, 0));
    return range;
  };
  const highlight = ({ texts, elements, scroll }) => {
    clear();
    const ranges = [];
    const boxes = new Set();
    const addBox = (el) => {
      if (el && el.isConnected && el.getClientRects().length) boxes.add(el);
    };
    for (const t of texts) {
      const range = findText(t);
      const el = byPosition.get(t.pos);
      if (range) ranges.push(range);
      // script が中身を書き換えたときは、文字の代わりに要素を示す
      else if (el) {
        const holder = t.after ? el.parentElement : el;
        if (holder !== document.body) addBox(holder);
      }
    }
    for (const { pos, only } of elements) {
      const el = byPosition.get(pos);
      if (el && (only || !el.textContent.trim() || el.matches('img, svg, video, audio, canvas, iframe, input, select, textarea'))) addBox(el);
    }
    if (!ranges.length && !boxes.size) return;
    prepare();
    if (window.Highlight && CSS.highlights) {
      if (ranges.length) CSS.highlights.set(NAME, new Highlight(...ranges));
    } else {
      for (const range of ranges) addBox(range.startContainer.parentElement);
    }
    marked = [...boxes];
    for (const el of marked) el.setAttribute(MARK, '');
    if (!scroll) return;
    const all = [...ranges, ...marked];
    const visible = (x) => {
      const r = x.getBoundingClientRect();
      return r.bottom >= 0 && r.top <= innerHeight && r.right >= 0 && r.left <= innerWidth;
    };
    if (all.some(visible)) return;
    const target = all[0].startContainer ? all[0].startContainer.parentElement : all[0];
    target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  };
  addEventListener('message', (e) => {
    if (e.source !== parent || !e.data || e.data.source !== 'md-editor') return;
    e.stopImmediatePropagation();
    highlight(e.data);
  });

  // ---- 更新してもスクロール位置を保つ ----
  addEventListener('scroll', () => {
    try { sessionStorage.setItem(key, scrollX + ',' + scrollY); } catch {}
  }, { passive: true });
  addEventListener('load', () => {
    observer.disconnect();
    takeAll(document);
    try {
      const saved = (sessionStorage.getItem(key) || '').split(',');
      if (saved.length === 2) scrollTo({ left: Number(saved[0]), top: Number(saved[1]), behavior: 'instant' });
    } catch {}
    send('load', document.title);
  });
  document.currentScript.remove();
})();
