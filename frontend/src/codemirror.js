export { EditorView, basicSetup } from "codemirror";
export { EditorState, Compartment } from "@codemirror/state";
export { keymap } from "@codemirror/view";
export { indentWithTab } from "@codemirror/commands";
export { markdown, markdownLanguage } from "@codemirror/lang-markdown";
export { languages } from "@codemirror/language-data";
export {
  HighlightStyle, syntaxHighlighting, LanguageDescription, indentUnit, ensureSyntaxTree, syntaxTree,
} from "@codemirror/language";
export { tags } from "@lezer/highlight";
