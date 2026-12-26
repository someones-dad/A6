// テキストエディタ用の CodeMirror。言語はファイル名から判定し、必要な言語定義だけを読み込む。
import {
  EditorState, EditorView, Compartment, basicSetup, keymap, indentWithTab, indentUnit,
  HighlightStyle, LanguageDescription, languages, syntaxHighlighting, tags as t,
} from "./vendor/codemirror.js";
import { codeTags, searchTarget, selectionsOf, theme } from "./editor.js";

const highlight = HighlightStyle.define([
  ...codeTags,
  { tag: t.heading, color: "var(--cm-heading)", fontWeight: "600" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: [t.link, t.url], color: "var(--cm-link)" },
  { tag: [t.meta, t.processingInstruction], color: "var(--cm-mark)" },
]);

// ライブラリの一覧にない拡張子
const EXTRA = {
  Python: /\.(pyi|pyx)$|^(SConstruct|wscript)$/i,
  Shell: /\.(zsh|command|bats)$|^\.(bashrc|bash_profile|zshrc|zprofile|profile|envrc)$/i,
  JSON: /\.(jsonc|json5|ipynb|geojson|webmanifest)$|^\.(prettierrc|eslintrc)$/i,
  "Properties files": /\.(cfg|conf|env)$|^\.(env.*|gitconfig|editorconfig)$/i,
  XML: /\.(plist|xhtml|csproj)$/i,
  Ruby: /^(Gemfile|Rakefile|Podfile)$/,
};

export const languageNames = languages.map((l) => l.name).sort((a, b) => a.localeCompare(b));

/** ファイル名から言語名を求める。分からなければ null（色分けなし） */
export function detectLanguage(filename) {
  for (const [name, pattern] of Object.entries(EXTRA)) if (pattern.test(filename)) return name;
  // 拡張子が大文字（.PY など）でも判定できるようにする
  return (LanguageDescription.matchFilename(languages, filename)
    ?? LanguageDescription.matchFilename(languages, filename.toLowerCase()))?.name ?? null;
}

const TAB_LANGUAGES = ["Go"];
const FOUR_SPACES = ["Python", "Java", "C", "C++", "C#", "Rust", "PHP", "Kotlin", "Swift", "PowerShell"];

/** 既存の行からインデントの単位を推定し、手がかりがなければ言語の慣習に従う */
export function detectIndent(text, language) {
  const widths = {};
  let tabs = 0;
  let spaces = 0;
  let previous = 0;
  for (const line of text.split("\n", 2000)) {
    if (!line.trim()) continue;
    const lead = line.match(/^[ \t]*/)[0];
    if (lead.includes("\t")) { tabs++; continue; }
    if (lead) spaces++;
    const step = lead.length - previous;
    if (step >= 2 && step <= 8) widths[step] = (widths[step] ?? 0) + 1;
    previous = lead.length;
  }
  if (tabs > spaces) return "\t";
  const best = Object.entries(widths).sort((a, b) => b[1] - a[1])[0];
  if (best) return " ".repeat(Number(best[0]));
  if (TAB_LANGUAGES.includes(language)) return "\t";
  return " ".repeat(FOUR_SPACES.includes(language) ? 4 : 2);
}

/**
 * @param {HTMLElement} parent
 * @param {{ onChange: () => void, onCursor: (line: number, column: number) => void, onSelect?: () => void }} handlers
 */
export function createCodeEditor(parent, { onChange, onCursor, onSelect = () => {} }) {
  const languageSlot = new Compartment();
  const indentSlot = new Compartment();
  const wrapSlot = new Compartment();
  let request = 0;

  const extensions = [
    basicSetup,
    keymap.of([indentWithTab]),
    syntaxHighlighting(highlight),
    theme,
    languageSlot.of([]),
    indentSlot.of([]),
    wrapSlot.of([]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) onChange();
      if (update.docChanged || update.selectionSet) { reportCursor(update.state); onSelect(); }
    }),
  ];
  function reportCursor(state) {
    const { head } = state.selection.main;
    const line = state.doc.lineAt(head);
    onCursor(line.number, head - line.from + 1);
  }
  const view = new EditorView({ parent, state: EditorState.create({ extensions }) });

  return {
    getText: () => view.state.doc.toString(),
    /** 別の文書に入れ替える。「元に戻す」の履歴も新しくなる */
    setText(text) {
      view.setState(EditorState.create({ doc: text, extensions }));
      view.scrollDOM.scrollTop = 0;
      reportCursor(view.state);
    },
    /** 言語を切り替える。name が null なら色分けなし */
    async setLanguage(name, indent) {
      const mine = ++request;
      const description = languages.find((l) => l.name === name);
      const support = description ? await description.load() : [];
      if (mine !== request) return; // 読み込み中に別のファイルへ切り替わった
      const prose = !name || name === "Markdown";
      view.dispatch({
        effects: [
          languageSlot.reconfigure(support),
          indentSlot.reconfigure([
            indentUnit.of(indent),
            EditorState.tabSize.of(indent === "\t" ? 4 : indent.length),
          ]),
          // 文章は折り返し、コードは折り返さない
          wrapSlot.reconfigure(prose ? EditorView.lineWrapping : []),
        ],
      });
    },
    /** 「元に戻す」の履歴やカーソル位置を含む状態。restore で戻せる */
    snapshot: () => ({ state: view.state, scroll: view.scrollDOM.scrollTop }),
    restore({ state, scroll }) {
      view.setState(state);
      view.scrollDOM.scrollTop = scroll;
      reportCursor(view.state);
    },
    selections: () => selectionsOf(view.state),
    focus: () => view.focus(),
    target: searchTarget(view),
  };
}
