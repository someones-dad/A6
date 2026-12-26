// CodeMirror 6 のセットアップ。
// アプリ側 (app.js) はこのファイルが公開する関数だけを使うので、
// エディタ実装を差し替えるときはここだけ直せばよい。
import {
  EditorView, basicSetup, keymap, indentWithTab, markdown, markdownLanguage,
  languages, HighlightStyle, syntaxHighlighting, ensureSyntaxTree, syntaxTree, tags as t,
} from "./vendor/codemirror.js";

// プログラミング言語の色分け（テキストエディタと、Markdown のコードブロックで共用）
export const codeTags = [
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.self], color: "var(--cm-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp, t.escape], color: "var(--cm-string)" },
  { tag: t.comment, color: "var(--cm-comment)", fontStyle: "italic" },
  { tag: [t.number, t.bool, t.null, t.atom, t.constant(t.variableName)], color: "var(--cm-number)" },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName)), t.macroName],
    color: "var(--cm-func)",
  },
  { tag: [t.typeName, t.className, t.definition(t.className), t.namespace, t.standard(t.name)], color: "var(--cm-type)" },
  { tag: [t.propertyName, t.attributeName, t.labelName], color: "var(--cm-prop)" },
  { tag: t.tagName, color: "var(--cm-tag)" },
  { tag: t.invalid, color: "var(--danger)" },
];

// 色は CSS 変数で指定し、ライト/ダークは style.css 側で切り替える
const mdHighlight = HighlightStyle.define([
  { tag: t.heading, color: "var(--cm-heading)", fontWeight: "600" },
  { tag: t.heading1, fontSize: "1.25em" },
  { tag: t.heading2, fontSize: "1.12em" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: [t.link, t.url], color: "var(--cm-link)" },
  { tag: t.monospace, color: "var(--cm-code)" },
  // #, **, - などの記号（リストの「-」もここ）
  { tag: [t.processingInstruction, t.contentSeparator, t.meta], color: "var(--cm-mark)" },
  { tag: t.quote, color: "var(--cm-quote)", fontStyle: "italic" },
  // コードブロック内（```python など）は codeTags で色分けする
  ...codeTags,
]);

export const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "var(--code-size)", backgroundColor: "var(--bg)", color: "var(--fg)" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "var(--code-line)" },
  ".cm-content": { caretColor: "var(--fg)", padding: "12px 0" },
  ".cm-gutters": { backgroundColor: "var(--bg-sub)", color: "var(--fg-muted)", borderRight: "1px solid var(--border)" },
  ".cm-activeLine": { backgroundColor: "var(--active-line)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--active-line)" },
  "&.cm-focused .cm-cursor": { borderLeftColor: "var(--fg)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "var(--selection) !important" },
  ".cm-panels": { backgroundColor: "var(--bg-sub)", color: "var(--fg)" },
});

/** 選択中の範囲（カーソルだけの場合は含めない） */
export const selectionsOf = (state) =>
  state.selection.ranges.filter((r) => !r.empty).map(({ from, to }) => ({ from, to }));

/** 検索・置換（find.js）が文書を扱うための窓口 */
export const searchTarget = (view) => ({
  getText: () => view.state.doc.toString(),
  selection: () => {
    const { from, to } = view.state.selection.main;
    return { from, to };
  },
  select(from, to) {
    const { length } = view.state.doc;
    const [anchor, head] = [Math.min(from, length), Math.min(to, length)];
    view.dispatch({
      selection: { anchor, head },
      effects: EditorView.scrollIntoView(anchor, { y: "center" }),
      userEvent: "select.search",
    });
  },
  /** changes: [{ from, to, insert }]。まとめて 1 回の「元に戻す」で戻せる */
  replace: (changes) => view.dispatch({ changes, userEvent: "input.replace" }),
  focus: () => view.focus(),
});

const HIDDEN = new Set([
  "HeaderMark", "QuoteMark", "ListMark", "LinkMark", "EmphasisMark", "StrikethroughMark", "CodeMark", "CodeInfo",
  "TaskMarker", "TableDelimiter", "LinkTitle", "LinkLabel", "LinkReference", "HTMLTag", "Comment", "CommentBlock",
]);
/** from〜to のうち、表示されない記号の範囲 (hidden) と、画像の記法の範囲 (images) */
function markdownSyntax(state, from, to) {
  const hidden = [];
  const images = [];
  (ensureSyntaxTree(state, to, 100) ?? syntaxTree(state)).iterate({
    from,
    to,
    enter(node) {
      const { name } = node;
      if (name === "FencedCode") { // コードの中身は、その言語の構文木になっているので立ち入らない
        for (const mark of ["CodeMark", "CodeInfo"]) {
          for (const n of node.node.getChildren(mark)) hidden.push([n.from, n.to]);
        }
        return false;
      }
      if (name === "LinkReference") { // 脚注の定義 [^1]: … もこの種類になる。本文は表示される
        const mark = state.sliceDoc(node.from, node.to).match(/^\[\^[^\]]*\]:/);
        if (mark) { hidden.push([node.from, node.from + mark[0].length]); return false; }
      }
      if (name === "Image") images.push([node.from, node.to]);
      if (name === "Escape") { hidden.push([node.from, node.from + 1]); return false; }
      const linkTarget = name === "URL" && ["Link", "Image"].includes(node.node.parent?.name);
      if (name !== "Image" && !linkTarget && !HIDDEN.has(name)) return true;
      hidden.push([node.from, node.to]);
      return false;
    },
  });
  return { hidden: hidden.sort((a, b) => a[0] - b[0]), images };
}

const imageFiles = (dataTransfer) =>
  [...(dataTransfer?.files ?? [])].filter((f) => f.type.startsWith("image/"));

/**
 * @param {HTMLElement} parent
 * @param {{
 *   onChange: (text: string) => void,
 *   onSave: () => void,
 *   onScroll: (topLine: number) => void,
 *   onSelect: () => void,
 *   onImageFiles: (files: File[], at: {from: number, to: number}) => void,
 * }} handlers
 */
export function createEditor(parent, { onChange, onSave, onScroll, onSelect, onImageFiles }) {
  const view = new EditorView({
    parent,
    extensions: [
      basicSetup,
      keymap.of([
        indentWithTab,
        { key: "Mod-s", preventDefault: true, run: () => { onSave(); return true; } },
      ]),
      markdown({ base: markdownLanguage, codeLanguages: languages }),
      syntaxHighlighting(mdHighlight),
      EditorView.lineWrapping,
      theme,
      EditorView.updateListener.of((update) => {
        if (update.docChanged) onChange(update.state.doc.toString());
        if (update.docChanged || update.selectionSet) onSelect();
      }),
      // 画像の貼り付け・ドロップ。画像以外（普通のテキスト）は CodeMirror の標準処理に任せる
      EditorView.domEventHandlers({
        paste(event, view) {
          const files = imageFiles(event.clipboardData);
          if (!files.length) return false;
          event.preventDefault();
          const { from, to } = view.state.selection.main;
          onImageFiles(files, { from, to });
          return true;
        },
        drop(event, view) {
          const files = imageFiles(event.dataTransfer);
          if (!files.length) return false;
          event.preventDefault();
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
            ?? view.state.selection.main.head;
          onImageFiles(files, { from: pos, to: pos });
          return true;
        },
      }),
    ],
  });

  // スクロール時、画面最上部に見えている行（0 始まり＋行内の割合）を通知
  view.scrollDOM.addEventListener("scroll", () => {
    const top = view.scrollDOM.scrollTop;
    const block = view.lineBlockAtHeight(top);
    const line = view.state.doc.lineAt(block.from).number - 1;
    const ratio = block.height > 0 ? (top - block.top) / block.height : 0;
    onScroll(line + Math.min(Math.max(ratio, 0), 1));
  });

  return {
    getText: () => view.state.doc.toString(),
    setText(text) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      view.scrollDOM.scrollTop = 0;
    },
    focus: () => view.focus(),
    target: searchTarget(view),
    lineCount: () => view.state.doc.lines,
    /** 0 始まりの行番号（小数部は行内の位置）が画面最上部に来るようスクロールする */
    scrollToLine(line) {
      const doc = view.state.doc;
      if (line >= doc.lines) {
        view.scrollDOM.scrollTop = view.scrollDOM.scrollHeight;
        return;
      }
      const n = Math.max(0, Math.floor(line));
      const block = view.lineBlockAt(doc.line(n + 1).from);
      view.scrollDOM.scrollTop = block.top + block.height * (line - n);
    },
    selections: () => selectionsOf(view.state),
    syntax: (from, to) => markdownSyntax(view.state, from, to),
    /** 現在の選択範囲 */
    selection: () => {
      const { from, to } = view.state.selection.main;
      return { from, to };
    },
    /**
     * text を独立した段落として挿入する。行の途中なら前後に空行を補い、
     * 見出しや段落の一部として結合されないようにする。
     */
    insertBlock(text, { from, to }) {
      const doc = view.state.doc;
      const startLine = doc.lineAt(from);
      const endLine = doc.lineAt(to);
      const before = doc.sliceString(startLine.from, from);
      const after = doc.sliceString(to, endLine.to);
      const prevBlank = startLine.number === 1 || !doc.line(startLine.number - 1).text.trim();
      const nextBlank = endLine.number === doc.lines || !doc.line(endLine.number + 1).text.trim();
      // 同じ行に文字がある → 改行 2 つ / 行は空だが隣の行に文字がある → 改行 1 つ
      const prefix = before.trim() ? "\n\n" : prevBlank ? "" : "\n";
      const suffix = after.trim() ? "\n\n" : nextBlank ? "" : "\n";
      const insert = prefix + text + suffix;
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + prefix.length + text.length },
        scrollIntoView: true,
      });
    },
    /** 文書中の search を最初の 1 か所だけ置き換える。見つからなければ false */
    replaceFirst(search, replacement) {
      const from = view.state.doc.toString().indexOf(search);
      if (from < 0) return false;
      view.dispatch({ changes: { from, to: from + search.length, insert: replacement } });
      return true;
    },
  };
}
