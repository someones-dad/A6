"""Markdown → 安全な HTML への変換。

- markdown-it-py で CommonMark + 表/取り消し線/タスクリスト/脚注 に対応
- Pygments でコードブロックをハイライト
- 数式 ($…$, $$…$$) と ```mermaid は目印の要素だけ出力し、描画はブラウザ側で行う
- 各ブロック要素に元の行番号 (data-line) を付与し、同期スクロールに使う
- nh3 でサニタイズし、XSS の原因になるタグ・属性を除去
"""
from __future__ import annotations

from html import escape

import nh3
from markdown_it import MarkdownIt
from markdown_it.rules_core import StateCore
from mdit_py_plugins.dollarmath import dollarmath_plugin
from mdit_py_plugins.footnote import footnote_plugin
from mdit_py_plugins.tasklists import tasklists_plugin
from pygments import highlight as pygments_highlight
from pygments.formatters import HtmlFormatter
from pygments.lexers import get_lexer_by_name
from pygments.util import ClassNotFound

_FORMATTER = HtmlFormatter(nowrap=True)


def _highlight(code: str, lang: str, _attrs: str) -> str:
    """コードブロックの中身を Pygments の <span> 列にする。<pre> はつけない。"""
    if not lang:
        return escape(code)
    try:
        lexer = get_lexer_by_name(lang)
    except ClassNotFound:
        return escape(code)
    return pygments_highlight(code, lexer, _FORMATTER)


def _source_line_rule(state: StateCore) -> None:
    """ブロックの開始トークンに data-line="元の行番号(0始まり)" を付与する。"""
    for token in state.tokens:
        if token.map and token.nesting >= 0 and token.type != "inline":
            token.attrSet("data-line", str(token.map[0]))


def _line_attr(token) -> str:
    line = token.attrGet("data-line")
    return f' data-line="{line}"' if line is not None else ""


def _render_math_block(self, tokens, idx, options, env) -> str:
    """$$ … $$ を <div class="math block"> にする（KaTeX はブラウザ側で描画）。"""
    token = tokens[idx]
    return f'<div class="math block"{_line_attr(token)}>{escape(token.content)}</div>\n'


def _build_parser() -> MarkdownIt:
    md = (
        MarkdownIt("commonmark", {"html": True, "highlight": _highlight})
        .enable(["table", "strikethrough"])
        .use(tasklists_plugin)
        .use(footnote_plugin)
        # 「$5 と $10」のような金額を数式と誤認しないよう、Pandoc と同じ規則にする
        .use(dollarmath_plugin, allow_space=False, allow_digits=False, double_inline=True)
    )
    md.core.ruler.push("source_line", _source_line_rule)

    # 数式ブロック: 標準の出力には data-line が付かないので差し替える
    md.add_render_rule("math_block", _render_math_block)
    md.add_render_rule("math_block_label", _render_math_block)
    # 文中の $$…$$ は <p> の中に置けるよう <span> にする（標準は <div> で HTML が崩れる）
    md.add_render_rule(
        "math_inline_double",
        lambda self, tokens, idx, options, env: (
            f'<span class="math display">{escape(tokens[idx].content)}</span>'
        ),
    )

    # ```mermaid は <div class="mermaid"> にし、ブラウザ側で図に変換する
    default_fence = md.renderer.rules["fence"]

    def render_fence(self, tokens, idx, options, env) -> str:
        token = tokens[idx]
        if token.info.strip().split(" ")[0].lower() == "mermaid":
            return f'<div class="mermaid"{_line_attr(token)}>{escape(token.content)}</div>\n'
        return default_fence(tokens, idx, options, env)

    md.add_render_rule("fence", render_fence)
    return md


_MD = _build_parser()

_ALLOWED_TAGS = set(nh3.ALLOWED_TAGS) | {"input", "section", "details", "summary"}
_ALLOWED_ATTRS = {
    "*": {"class", "id", "data-line"},
    "a": {"href", "title"},
    "img": {"src", "alt", "title", "width", "height"},
    "input": {"type", "checked", "disabled"},
    "td": {"style"},
    "th": {"style"},
    "ol": {"start"},
    "details": {"open"},
}


def render(markdown: str) -> str:
    raw_html = _MD.render(markdown)
    return nh3.clean(
        raw_html,
        tags=_ALLOWED_TAGS,
        attributes=_ALLOWED_ATTRS,
        filter_style_properties={"text-align"},
        url_schemes={"http", "https", "mailto"},
    )


def pygments_css() -> str:
    """プレビュー内コードブロック用の CSS（ライト/ダーク両方）。"""
    scope = ".markdown-body pre code"
    # 背景色はプレビュー側の CSS に任せ、トークンの色だけを使う
    light = "\n".join(HtmlFormatter(style="default").get_token_style_defs(scope))
    dark_scope = f':root[data-scheme="dark"] {scope}'
    dark = "\n".join(HtmlFormatter(style="github-dark").get_token_style_defs(dark_scope))
    return f"{light}\n{dark}\n"
