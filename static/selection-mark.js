// Markdown エディタで選択している箇所を、プレビュー側で光らせる。
//
// サーバはブロック単位の行番号 (data-line) しか付けないので、文字の対応はここで求める。
// 原文から記号（**, #, リンク先など）を除いた文字列は、表示されている文字列とほぼ同じになる。
// 両方をブロックの先頭から順に突き合わせ、「表示中の文字 → 原文の位置」を決める。
// 数式・図・画像には対応する文字がないので、全体を枠で示す。

const NAME = "editor-selection";
const MARK = "selection-mark";
const LOOKAHEAD = 300; // 食い違ったとき、原文を何文字先まで探すか
const isSpace = (c) => /\s/.test(c);

/**
 * @param {{ preview: HTMLElement, editor: {
 *   getText: () => string,
 *   selections: () => {from: number, to: number}[],
 *   syntax: (from: number, to: number) => {hidden: number[][], images: number[][]},
 * } }} opts
 */
export function createSelectionMark({ preview, editor }) {
  let rendered = null; // プレビューに表示中の原文
  let timer;

  function clear() {
    globalThis.CSS?.highlights?.delete(NAME);
    for (const el of preview.querySelectorAll(`.${MARK}`)) el.classList.remove(MARK);
  }

  function update({ scroll = false } = {}) {
    clear();
    const selections = editor.selections();
    if (!selections.length) return;
    const text = editor.getText();
    if (text !== rendered) return; // 描画待ち。終わると rendered() から呼ばれる
    const { ranges, elements } = findMarks(preview, text, selections, editor.syntax);
    if (globalThis.Highlight && CSS.highlights) {
      if (ranges.length) CSS.highlights.set(NAME, new Highlight(...ranges));
    } else {
      for (const r of ranges) r.startContainer.parentElement.classList.add(MARK);
    }
    for (const el of elements) el.classList.add(MARK);
    // 文書順に並んでいるので、両端だけ見れば足りる
    if (scroll) reveal([ranges[0], ranges.at(-1), elements[0], elements.at(-1)].filter(Boolean));
  }

  /** 光らせた箇所がまったく見えていなければ、見える位置まで動かす */
  function reveal(marks) {
    if (!marks.length) return;
    const view = preview.getBoundingClientRect();
    const boxes = marks.map((m) => m.getBoundingClientRect());
    const top = Math.min(...boxes.map((b) => b.top));
    const bottom = Math.max(...boxes.map((b) => b.bottom));
    if (bottom < view.top || top > view.bottom) preview.scrollTop += top - view.top - view.height / 3;
  }

  return {
    /** 選択が変わったとき */
    changed() {
      clearTimeout(timer);
      timer = setTimeout(() => update({ scroll: true }), 60);
    },
    /** プレビューを描画し終えたとき */
    rendered(text) {
      rendered = text;
      update();
    },
  };
}

function findMarks(preview, text, selections, syntax) {
  const ranges = [];
  const elements = [];
  const selected = (from, to) => selections.some((s) => s.from < to && s.to > from);

  const lineStarts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lineStarts.push(i + 1);
  const blocks = [...preview.querySelectorAll("[data-line]")];
  const lines = [...new Set(blocks.map((b) => Number(b.dataset.line)))].sort((a, b) => a - b);
  // ブロックの範囲は、次のブロックが始まる行の手前まで
  const regions = new Map(lines.map((line, i) => [
    line, [lineStarts[line] ?? text.length, lineStarts[lines[i + 1]] ?? text.length],
  ]));

  for (const block of blocks) {
    const [from, to] = regions.get(Number(block.dataset.line));
    if (!selected(from, to)) continue;
    if (block.matches(".math, .mermaid")) {
      if (selections.some((s) => text.slice(Math.max(s.from, from), Math.min(s.to, to)).trim())) elements.push(block);
      continue;
    }
    const units = visibleUnits(block);
    if (!units.length) continue;
    align(units, text, from, to, syntax(from, to));
    collect(units, selected, ranges, elements);
  }
  return { ranges, elements };
}

/** ブロック自身が表示している文字と部品を順に並べる。入れ子のブロックの中身は含めない */
function visibleUnits(block) {
  const units = [];
  const walk = (parent) => {
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        const { data } = node;
        for (let i = 0; i < data.length; i++) if (!isSpace(data[i])) units.push({ char: data[i], node, offset: i });
      } else if (node.nodeType !== Node.ELEMENT_NODE || node.dataset.line !== undefined) {
        continue;
      } else if (node.matches(".math, img")) {
        units.push({ element: node });
      } else if (!node.matches(".footnote-ref, .footnote-backref")) {
        walk(node);
      }
    }
  };
  walk(block);
  return units;
}

/** 各 unit に、対応する原文の範囲 from / to を付ける（見つからなければ付けない） */
function align(units, text, start, end, { hidden, images }) {
  const source = []; // 記号と空白を除いた原文の、各文字の位置
  let h = 0;
  for (let pos = start; pos < end; pos++) {
    while (h < hidden.length && hidden[h][1] <= pos) h++;
    if (h < hidden.length && hidden[h][0] <= pos) { pos = hidden[h][1] - 1; continue; }
    if (!isSpace(text[pos])) source.push(pos);
  }
  let p = 0;
  let last = start; // ここまで対応が決まった原文の位置
  const matches = (at, i) => {
    for (let k = 0; k < 3; k++) {
      const unit = units[i + k];
      if (!unit?.char) return k > 0;
      if (text[source[at + k]] !== unit.char) return false;
    }
    return true;
  };
  units.forEach((unit, i) => {
    if (unit.element) {
      const range = unit.element.matches("img")
        ? images.find(([from]) => from >= last)
        : findMath(text, unit.element.dataset.tex, last, end);
      if (!range) return;
      [unit.from, unit.to] = range;
      last = range[1];
      while (p < source.length && source[p] < last) p++;
      return;
    }
    if (text[source[p]] !== unit.char) {
      let at = p + 1;
      const limit = Math.min(source.length, p + LOOKAHEAD);
      while (at < limit && !matches(at, i)) at++;
      if (at >= limit) return; // 原文にない文字
      p = at;
    }
    unit.from = source[p];
    unit.to = last = source[p] + 1;
    p++;
  });
}

function findMath(text, tex, from, end) {
  const at = tex ? text.indexOf(tex, from) : -1;
  return at >= 0 && at < end ? [at - 1, at + tex.length + 1] : null;
}

/** 選択範囲に入る文字を、続いているものはまとめて Range にする */
function collect(units, selected, ranges, elements) {
  let first = null;
  let last = null;
  const flush = () => {
    if (first) {
      const range = document.createRange();
      range.setStart(first.node, first.offset);
      range.setEnd(last.node, last.offset + 1);
      ranges.push(range);
    }
    first = last = null;
  };
  for (const unit of units) {
    if (unit.from === undefined) continue;
    const on = selected(unit.from, unit.to);
    if (unit.element) {
      flush();
      if (on) elements.push(unit.element);
      continue;
    }
    if (!on || (last && last.node !== unit.node)) flush();
    if (!on) continue;
    first ??= unit;
    last = unit;
  }
  flush();
}
