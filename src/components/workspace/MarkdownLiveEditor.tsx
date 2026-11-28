"use client";

import * as React from "react";
import {
  Annotation,
  type ChangeDesc,
  Compartment,
  type EditorSelection,
  EditorState,
  type Line,
  type Range,
  StateEffect,
  StateField,
  type Text,
  Transaction,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
  keymap,
  placeholder as placeholderExtension,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { findNoteLinks, normalizeNoteTitle, type NoteLinkMatch } from "@/lib/note-links";

// Textarea-like handle, so the notepad's selection / insertion logic works unchanged on CodeMirror
export interface MarkdownEditorHandle {
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly value: string;
  readonly hasFocus: boolean;
  setSelectionRange(start: number, end: number): void;
  focus(): void;
  // Viewport rect around the current selection, or null when it isn't on screen
  getSelectionCoords(): { left: number; right: number; top: number; bottom: number } | null;
}

interface MarkdownLiveEditorProps {
  value: string;
  onChange: (value: string, cursorPos: number) => void;
  onKeyDown?: (e: KeyboardEvent) => void;
  onSelectionChange?: () => void;
  onContextMenu?: (e: MouseEvent) => void;
  onToggleTask?: (lineStart: number) => void;
  // When given, every task line ends with a small "⋯" button; tapping it calls this with the
  // task line's start offset and the button's viewport rect (to anchor a menu). The caret and
  // focus are left untouched.
  onTaskMenu?: (lineStart: number, anchor: { left: number; right: number; top: number; bottom: number }) => void;
  // [[Note Title]] links render as chips only when onOpenLink is given; linkTitles holds the
  // normalized titles that exist, so missing targets can be shown differently
  linkTitles?: Set<string>;
  onOpenLink?: (title: string) => void;
  onScroll?: () => void;
  placeholder?: string;
  readOnly?: boolean;
  // Built-in undo/redo. Off by default: the notepad runs its own undo stack for notes.
  withHistory?: boolean;
  handleRef?: React.Ref<MarkdownEditorHandle>;
  className?: string;
}

// Line rules shared with the notepad's task / list handling
export const MD_TASK_PREFIX = /^(\s*)(-\s*\[([ xX])?\]\s?)/;
const MD_BULLET_PREFIX = /^(\s*)([-*•])(\s)/;
const MD_ORDERED_PREFIX = /^(\s*)(\d{1,9}[.)])(\s)/;
// H1-H4 get their own sizes; H5/H6 render like H4
const MD_HEADING_PREFIX = /^(#{1,6})\s/;
const MD_HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const MD_QUOTE_PREFIX = /^>\s?/;
const MD_CALLOUT_START = /^>\s?(💡|🤖|⚠|📌)/u;

// Marks transactions that only mirror the `value` prop, so they aren't echoed back through onChange
const syncFromProps = Annotation.define<boolean>();
// Asks the live preview to rebuild without a document change (link targets or props changed)
const refreshPreview = StateEffect.define<null>();

// CodeMirror keeps "\n" breaks only ("\r\n" and a lone "\r" both become "\n"), so the value is
// normalised the same way before it is compared with or diffed against the document.
const normalizeLineBreaks = (text: string) => (text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text);

// A value with "\r" breaks differs from the document until its first edit (onChange then hands
// the parent "\n" text). Meanwhile every offset exchanged with the parent is translated into
// the parent's own string, which the parent indexes directly. Valid only while the document is
// exactly the one synced from `value`.
interface LineBreakMap {
  value: string;
  doc: Text;
  crlf: number[]; // document offsets of the breaks that are "\r\n" (two chars) in `value`
}

function lineBreakMap(value: string, doc: Text): LineBreakMap | null {
  if (!value.includes("\r")) return null;
  const crlf: number[] = [];
  for (let i = value.indexOf("\r\n"); i >= 0; i = value.indexOf("\r\n", i + 2)) crlf.push(i - crlf.length);
  return { value, doc, crlf };
}

function toValueOffset(map: LineBreakMap | null, doc: Text, pos: number) {
  if (!map || map.doc !== doc) return pos;
  let lo = 0;
  let hi = map.crlf.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (map.crlf[mid] < pos) lo = mid + 1;
    else hi = mid;
  }
  return pos + lo;
}

function toDocOffset(map: LineBreakMap | null, doc: Text, pos: number) {
  if (!map || map.doc !== doc) return pos;
  // The k-th "\r\n" starts at value offset crlf[k] + k
  let lo = 0;
  let hi = map.crlf.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (map.crlf[mid] + mid < pos) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && map.crlf[lo - 1] + lo === pos) return map.crlf[lo - 1]; // between "\r" and "\n"
  return pos - lo;
}

const SAFE_URL = /^(https?:\/\/|mailto:)/i;
const LINK_TITLE = "Ctrl+click (⌘+click on Mac) to open";

function openExternal(url: string) {
  if (SAFE_URL.test(url)) window.open(url, "_blank", "noopener,noreferrer");
}

function touches(selection: EditorSelection, from: number, to: number) {
  for (const range of selection.ranges) if (range.from <= to && range.to >= from) return true;
  return false;
}

// Runs onTap for a mouse press or a finger tap on a widget without moving the caret or focusing
// the editor (so the mobile keyboard stays down). Taps are handled on touchend, which is
// cancelled so the browser never synthesizes the mousedown / click that would focus the editor.
// "click" mode suits buttons that open menus: the click is stopped from reaching window-level
// "click outside closes menus" listeners.
function bindTap(el: HTMLElement, onTap: () => void, mouseOn: "mousedown" | "click" = "mousedown") {
  let touch: { x: number; y: number; time: number } | null = null;
  let lastTouchTap = 0;
  const afterTouch = () => Date.now() - lastTouchTap < 800;

  el.addEventListener(
    "touchstart",
    (e) => {
      const t = e.touches.length === 1 ? e.touches[0] : null;
      touch = t ? { x: t.clientX, y: t.clientY, time: Date.now() } : null;
    },
    { passive: true }
  );
  el.addEventListener("touchcancel", () => (touch = null), { passive: true });
  el.addEventListener("touchend", (e) => {
    const start = touch;
    touch = null;
    const t = e.changedTouches[0];
    // Not cancelable means the touch turned into a scroll
    if (!start || !t || !e.cancelable) return;
    if (Math.abs(t.clientX - start.x) > 10 || Math.abs(t.clientY - start.y) > 10 || Date.now() - start.time > 600) return;
    e.preventDefault();
    lastTouchTap = Date.now();
    onTap();
  });
  el.addEventListener("mousedown", (e) => {
    e.preventDefault();
    if (mouseOn === "mousedown" && e.button === 0 && !afterTouch()) onTap();
  });
  if (mouseOn === "click") {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!afterTouch()) onTap();
    });
  }
}

type WidgetAction = (view: EditorView, dom: HTMLElement) => void;

interface PreviewHooks {
  toggleTask: WidgetAction;
  openTaskMenu: WidgetAction;
  taskMenuEnabled: () => boolean;
  linksEnabled: () => boolean;
  linkExists: (title: string) => boolean;
  openLink: (title: string) => void;
}

class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly onToggle: WidgetAction
  ) {
    super();
  }

  eq(other: CheckboxWidget) {
    return other.checked === this.checked;
  }

  toDOM(view: EditorView) {
    const box = document.createElement("span");
    box.className = this.checked ? "cm-md-checkbox cm-md-checkbox-checked" : "cm-md-checkbox";
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(this.checked));
    box.title = this.checked ? "Mark incomplete" : "Mark completed";
    if (this.checked) {
      box.innerHTML =
        '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
    }
    bindTap(box, () => this.onToggle(view, box));
    return box;
  }

  ignoreEvent() {
    return true;
  }
}

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }

  toDOM() {
    const dot = document.createElement("span");
    dot.className = "cm-md-bullet";
    return dot;
  }
}

// Trailing "⋯" on task lines (only when the parent passes onTaskMenu)
class TaskMenuWidget extends WidgetType {
  constructor(readonly open: WidgetAction) {
    super();
  }

  eq() {
    return true;
  }

  toDOM(view: EditorView) {
    const button = document.createElement("span");
    button.className = "cm-md-taskmenu";
    button.setAttribute("role", "button");
    button.setAttribute("aria-label", "Task actions");
    button.title = "Task actions";
    button.innerHTML =
      '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>';
    bindTap(button, () => this.open(view, button), "click");
    return button;
  }

  ignoreEvent() {
    return true;
  }
}

// Small "open" arrow that stands in for the hidden "](url)" of a markdown link; the tap target
// for opening links on touch screens (desktop can also Ctrl/Cmd+click the link text)
class LinkIconWidget extends WidgetType {
  constructor(readonly url: string) {
    super();
  }

  eq(other: LinkIconWidget) {
    return other.url === this.url;
  }

  toDOM() {
    const icon = document.createElement("span");
    icon.className = "cm-md-link-icon";
    icon.setAttribute("role", "link");
    icon.setAttribute("aria-label", `Open ${this.url}`);
    icon.title = this.url;
    icon.innerHTML =
      '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>';
    bindTap(icon, () => openExternal(this.url), "click");
    return icon;
  }

  ignoreEvent() {
    return true;
  }
}

class HrWidget extends WidgetType {
  eq() {
    return true;
  }

  toDOM() {
    const rule = document.createElement("span");
    rule.className = "cm-md-hr";
    return rule;
  }

  // Let clicks through so the caret lands on the line (which reveals the raw "---")
  ignoreEvent() {
    return false;
  }
}

// [[Note Title]] chip; dashed when no note has that title yet
class NoteLinkWidget extends WidgetType {
  constructor(
    readonly title: string,
    readonly exists: boolean,
    readonly open: (title: string) => void
  ) {
    super();
  }

  eq(other: NoteLinkWidget) {
    return other.title === this.title && other.exists === this.exists;
  }

  toDOM() {
    const chip = document.createElement("span");
    chip.className = this.exists ? "cm-md-link" : "cm-md-link cm-md-link-missing";
    chip.textContent = this.title;
    chip.title = this.exists ? `Open "${this.title}"` : `Create note "${this.title}"`;
    chip.setAttribute("role", "link");
    bindTap(chip, () => this.open(this.title));
    return chip;
  }

  ignoreEvent() {
    return true;
  }
}

const bulletWidget = new BulletWidget();
const hiddenMarks = Decoration.replace({});
const bulletMarker = Decoration.replace({ widget: bulletWidget });
const hrMarker = Decoration.replace({ widget: new HrWidget() });
const doneText = Decoration.mark({ class: "cm-md-done" });
const syntaxMark = Decoration.mark({ class: "cm-md-syntax" });
const orderedMark = Decoration.mark({ class: "cm-md-ol" });

const contentMarks: Record<string, Decoration> = {
  "cm-md-strong": Decoration.mark({ class: "cm-md-strong" }),
  "cm-md-em": Decoration.mark({ class: "cm-md-em" }),
  "cm-md-strike": Decoration.mark({ class: "cm-md-strike" }),
  "cm-md-hl": Decoration.mark({ class: "cm-md-hl" }),
  "cm-md-u": Decoration.mark({ class: "cm-md-u" }),
  "cm-md-code-inline": Decoration.mark({ class: "cm-md-code-inline", attributes: { spellcheck: "false" } }),
};

// Line decorations are cached by class + attributes; they're identical across rebuilds
const lineDecos = new Map<string, Decoration>();
function lineDeco(cls: string, attributes?: Record<string, string>) {
  const key = attributes ? `${cls}|${JSON.stringify(attributes)}` : cls;
  let deco = lineDecos.get(key);
  if (!deco) {
    deco = Decoration.line(attributes ? { class: cls, attributes } : { class: cls });
    lineDecos.set(key, deco);
  }
  return deco;
}

// Hanging indent for list and task lines: the leading whitespace is hidden and replaced by
// padding (INDENT_EM per two-space level), and wrapped lines align with the item's text rather
// than its bullet / checkbox / number. Marker widths must match the theme below.
const INDENT_EM = 1.5;
const BULLET_WIDTH = "20px"; // .cm-md-bullet: 4px + 6px + 10px
const CHECKBOX_WIDTH = "23px"; // .cm-md-checkbox: 15px + 8px
const ORDERED_WIDTH = "1.6em"; // .cm-md-ol min-width
function listLine(indent: string, markerWidth: string) {
  let columns = 0;
  for (const ch of indent) columns += ch === "\t" ? 2 : 1;
  const level = Math.floor(columns / 2);
  return lineDeco("cm-md-li", {
    style: `padding-left: calc(16px + ${level * INDENT_EM}em + ${markerWidth}); text-indent: calc(-1 * ${markerWidth})`,
  });
}

// ---------------------------------------------------------------------------------------------
// Inline markdown (per line, no parser dependency). Offsets are relative to the line text.

interface InlineSpan {
  from: number; // whole span, markers included
  to: number;
  contentFrom: number;
  contentTo: number;
  cls: string;
  marks: [number, number][]; // marker ranges, hidden unless the selection touches the span
  url?: string; // [text](url) links
}

interface InlineParse {
  spans: InlineSpan[];
  noteLinks: NoteLinkMatch[];
}

const ASCII_PUNCT = /[!-\/:-@\[-`{-~]/;
const UNICODE_PUNCT = new RegExp("[\\p{P}\\p{S}]", "u");
// Sticky: matched in place at lastIndex (no slicing per candidate link)
const LINK_TAIL = /\(\s*(<[^<>\n]*>|[^\s()<>]*(?:\([^\s()<>]*\)[^\s()<>]*)*)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/y;

// Per-character roles while parsing a line
const PLAIN = 0;
const ESCAPED = 1; // backslash-escaped punctuation: literal
const CODE = 2; // inside an inline code span
const ATOM = 3; // inside a [[note link]] chip
const SYNTAX = 4; // link brackets / url, <u> tags

const SPACE = 0;
const PUNCT = 1;
const OTHER = 2;
function charKind(ch: string) {
  if (/\s/.test(ch)) return SPACE;
  return ASCII_PUNCT.test(ch) || UNICODE_PUNCT.test(ch) ? PUNCT : OTHER;
}

function allPlain(kinds: Uint8Array, from: number, to: number) {
  for (let i = from; i < to; i++) if (kinds[i] !== PLAIN) return false;
  return true;
}

function hasKind(kinds: Uint8Array, from: number, to: number, a: number, b: number) {
  for (let i = from; i < to; i++) if (kinds[i] === a || kinds[i] === b) return true;
  return false;
}

interface Delimiter {
  ch: string;
  pos: number; // start of the unused part of the run
  len: number; // unused length
  size: number; // original run length
  open: boolean;
  close: boolean;
}

// CommonMark-style delimiter runs for *, _, ~~ and == within one context (the line's top level,
// or the text of one [link]). Characters of other contexts count as letters; the context's
// edges count as whitespace.
function scanEmphasis(
  text: string,
  from: number,
  to: number,
  context: number,
  kinds: Uint8Array,
  contexts: Uint16Array,
  spans: InlineSpan[]
) {
  const kindAt = (i: number) => {
    if (i < from || i >= to) return SPACE;
    if (kinds[i] !== PLAIN || contexts[i] !== context) return OTHER;
    return charKind(text[i]);
  };
  const usable = (i: number) => kinds[i] === PLAIN && contexts[i] === context;

  const delimiters: Delimiter[] = [];
  for (let i = from; i < to; ) {
    const ch = text[i];
    if (!usable(i) || (ch !== "*" && ch !== "_" && ch !== "~" && ch !== "=")) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < to && text[j] === ch && usable(j)) j++;
    const size = j - i;
    const before = kindAt(i - 1);
    const after = kindAt(j);
    const left = after !== SPACE && (after !== PUNCT || before !== OTHER);
    const right = before !== SPACE && (before !== PUNCT || after !== OTHER);
    let open = false;
    let close = false;
    if (ch === "*") {
      open = left;
      close = right;
    } else if (ch === "_") {
      // No intraword underscores (snake_case stays literal)
      open = left && (!right || before === PUNCT);
      close = right && (!left || after === PUNCT);
    } else if (size === 2) {
      open = left;
      close = right;
    }
    if (open || close) delimiters.push({ ch, pos: i, len: size, size, open, close });
    i = j;
  }

  // Linear-time matching as in CommonMark: spent / skipped delimiters are unlinked from a
  // doubly linked list, and a failed opener search records how far down it looked per closer
  // kind ("openers_bottom") so later closers of that kind never rescan the same delimiters.
  const count = delimiters.length;
  const prev = new Int32Array(count);
  const next = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    prev[i] = i - 1;
    next[i] = i + 1;
  }
  const unlink = (i: number) => {
    if (prev[i] >= 0) next[prev[i]] = next[i];
    if (next[i] < count) prev[next[i]] = prev[i];
  };
  const bottoms = new Map<string, number>();

  for (let ci = 0; ci < count; ci++) {
    const closer = delimiters[ci];
    if (!closer.close) continue;
    const emphasis = closer.ch === "*" || closer.ch === "_";
    // Everything that decides whether an opener fits this closer: char, can-open, size mod 3
    const kind = emphasis ? `${closer.ch}${closer.open ? 1 : 0}${closer.size % 3}` : closer.ch;
    const bottom = bottoms.get(kind) ?? -1;
    while (closer.len > 0) {
      let oi = prev[ci];
      for (; oi > bottom; oi = prev[oi]) {
        const o = delimiters[oi];
        if (o.ch !== closer.ch || !o.open) continue;
        // CommonMark "rule of 3"
        const either = o.close || closer.open;
        if (emphasis && either && (o.size + closer.size) % 3 === 0 && (o.size % 3 !== 0 || closer.size % 3 !== 0)) {
          continue;
        }
        break;
      }
      if (oi <= bottom) {
        bottoms.set(kind, Math.max(bottom, prev[ci]));
        break;
      }
      const opener = delimiters[oi];
      const used = closer.ch === "~" || closer.ch === "=" ? 2 : opener.len >= 2 && closer.len >= 2 ? 2 : 1;
      const openFrom = opener.pos + opener.len - used;
      const cls =
        closer.ch === "~" ? "cm-md-strike" : closer.ch === "=" ? "cm-md-hl" : used === 2 ? "cm-md-strong" : "cm-md-em";
      spans.push({
        from: openFrom,
        to: closer.pos + used,
        contentFrom: openFrom + used,
        contentTo: closer.pos,
        cls,
        marks: [
          [openFrom, openFrom + used],
          [closer.pos, closer.pos + used],
        ],
      });
      opener.len -= used;
      closer.pos += used;
      closer.len -= used;
      // Delimiters between the pair can no longer match anything
      next[oi] = ci;
      prev[ci] = oi;
      if (opener.len === 0) unlink(oi);
    }
    if (closer.len === 0 || !closer.open) unlink(ci);
  }
}

// CodeMirror stores each level of overlapping decorations as another layer, built recursively,
// so absurd nesting ("*a *a *a … a* a* a*" thousands deep) would overflow the stack. Spans
// deeper than this stay raw text; real notes never get close.
const MAX_INLINE_NESTING = 24;
function limitNesting(spans: InlineSpan[], length: number) {
  if (spans.length <= MAX_INLINE_NESTING) return spans;
  // Linear check first: overlap depth per position via a difference array
  const delta = new Int32Array(length + 1);
  for (const span of spans) {
    delta[span.from]++;
    delta[span.to]--;
  }
  let depth = 0;
  let deepest = 0;
  for (let i = 0; i < length; i++) deepest = Math.max(deepest, (depth += delta[i]));
  if (deepest <= MAX_INLINE_NESTING) return spans;
  const sorted = [...spans].sort((a, b) => a.from - b.from || b.to - a.to);
  const kept = new Set<InlineSpan>();
  let openEnds: number[] = [];
  for (const span of sorted) {
    openEnds = openEnds.filter((end) => end > span.from);
    if (openEnds.length >= MAX_INLINE_NESTING) continue;
    openEnds.push(span.to);
    kept.add(span);
  }
  return kept.size === spans.length ? spans : spans.filter((span) => kept.has(span));
}

// Parses text[start, end) into styled spans. Precedence: backslash escapes and `code` first
// (nothing is styled inside code), then [[note links]], [text](url) links, <u> tags, and
// finally emphasis. Marker ranges never overlap each other.
function parseInline(text: string, start: number, end: number, withNoteLinks: boolean): InlineParse {
  const spans: InlineSpan[] = [];
  const noteLinks: NoteLinkMatch[] = [];
  if (end <= start) return { spans, noteLinks };
  const kinds = new Uint8Array(text.length);
  const contexts = new Uint16Array(text.length);

  // 1. Escapes and code spans (a run of N backticks closes at the next run of exactly N).
  // A size whose search already failed has no closer further right either, so it isn't
  // searched again (keeps lines full of stray backticks linear).
  const closerless = new Set<number>();
  for (let i = start; i < end; ) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < end && ASCII_PUNCT.test(text[i + 1])) {
      kinds[i + 1] = ESCAPED;
      i += 2;
      continue;
    }
    if (ch !== "`") {
      i++;
      continue;
    }
    let runEnd = i;
    while (runEnd < end && text[runEnd] === "`") runEnd++;
    const size = runEnd - i;
    let close = -1;
    for (let k = closerless.has(size) ? end : runEnd; k < end; ) {
      if (text[k] !== "`") {
        k++;
        continue;
      }
      let m = k;
      while (m < end && text[m] === "`") m++;
      if (m - k === size) {
        close = k;
        break;
      }
      k = m;
    }
    if (close < 0) {
      closerless.add(size);
      kinds.fill(ESCAPED, i, runEnd); // unmatched backticks are literal
      i = runEnd;
      continue;
    }
    spans.push({
      from: i,
      to: close + size,
      contentFrom: runEnd,
      contentTo: close,
      cls: "cm-md-code-inline",
      marks: [
        [i, runEnd],
        [close, close + size],
      ],
    });
    kinds.fill(CODE, i, close + size);
    i = close + size;
  }

  // 2. [[Note links]] (rendered as chips by the caller)
  if (withNoteLinks) {
    for (const link of findNoteLinks(text)) {
      if (link.from < start || link.to > end || hasKind(kinds, link.from, link.to, CODE, CODE)) continue;
      noteLinks.push(link);
      kinds.fill(ATOM, link.from, link.to);
    }
  }

  // 3. [text](url) links; images (![alt](src)) stay raw. The link text is its own context.
  const linkTexts: [number, number][] = [];
  for (let i = start; i < end; i++) {
    if (text[i] !== "[" || kinds[i] !== PLAIN || (i > start && text[i - 1] === "!" && kinds[i - 1] === PLAIN)) continue;
    let j = i + 1;
    while (j < end && !((text[j] === "]" || text[j] === "[") && kinds[j] === PLAIN)) j++;
    if (j >= end || text[j] !== "]" || j === i + 1 || text[j + 1] !== "(") continue;
    LINK_TAIL.lastIndex = j + 1;
    const tail = LINK_TAIL.exec(text);
    if (!tail || j + 1 + tail[0].length > end) continue;
    const linkEnd = j + 1 + tail[0].length;
    if (hasKind(kinds, j, linkEnd, CODE, ATOM)) continue;
    let url = tail[1];
    if (url.startsWith("<")) url = url.slice(1, -1);
    linkTexts.push([i + 1, j]);
    contexts.fill(linkTexts.length, i + 1, j);
    kinds[i] = SYNTAX;
    kinds.fill(SYNTAX, j, linkEnd);
    spans.push({
      from: i,
      to: linkEnd,
      contentFrom: i + 1,
      contentTo: j,
      cls: "cm-md-url",
      marks: [
        [i, i + 1],
        [j, linkEnd],
      ],
      url,
    });
    i = linkEnd - 1;
  }

  // 4. <u>underline</u> (both tags in the same context). A context whose search failed has no
  // usable </u> further right, so later <u> in it aren't searched again.
  const underlineless = new Set<number>();
  for (let i = start; i + 3 <= end; i++) {
    if (!text.startsWith("<u>", i) || !allPlain(kinds, i, i + 3) || underlineless.has(contexts[i])) continue;
    let close = -1;
    for (let k = text.indexOf("</u>", i + 3); k >= 0 && k + 4 <= end; k = text.indexOf("</u>", k + 1)) {
      if (contexts[k] === contexts[i] && contexts[k + 3] === contexts[i] && allPlain(kinds, k, k + 4)) {
        close = k;
        break;
      }
    }
    if (close < 0) underlineless.add(contexts[i]);
    if (close <= i + 3) continue;
    kinds.fill(SYNTAX, i, i + 3);
    kinds.fill(SYNTAX, close, close + 4);
    spans.push({
      from: i,
      to: close + 4,
      contentFrom: i + 3,
      contentTo: close,
      cls: "cm-md-u",
      marks: [
        [i, i + 3],
        [close, close + 4],
      ],
    });
    i = close + 3;
  }

  // 5. Emphasis, per context
  scanEmphasis(text, start, end, 0, kinds, contexts, spans);
  linkTexts.forEach(([from, to], index) => scanEmphasis(text, from, to, index + 1, kinds, contexts, spans));

  return { spans: limitNesting(spans, text.length), noteLinks };
}

// ---------------------------------------------------------------------------------------------
// Multi-line structure: fenced code blocks and tables. Kept in a StateField so the fence state
// above the viewport is known, and so tables can be drawn as block widgets (which a ViewPlugin
// may not provide). Rescanned only when an edit touches a line that could change the structure;
// other edits just map the known blocks.

interface FenceBlock {
  from: number; // start of the opening fence line
  to: number; // end of the closing fence line (end of doc when unclosed)
  closed: boolean;
}

interface TableBlock {
  from: number; // start of the header row
  to: number; // end of the last row
  sepFrom: number; // start of the |---| row
}

interface BlockMap {
  fences: FenceBlock[];
  tables: TableBlock[];
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/;
const TABLE_ROW = /^\s*\|/;
const TABLE_DELIMITER_CELL = /^:?-+:?$/;
const STRUCTURE_HINT = /```|~~~|\|/;

interface TableCell {
  text: string;
  from: number; // trimmed cell content, relative to the row text
  to: number;
}

function splitCells(row: string): TableCell[] {
  const start = row.indexOf("|") + 1;
  let end = row.length;
  while (end > start && /\s/.test(row[end - 1])) end--;
  if (end > start && row[end - 1] === "|" && row[end - 2] !== "\\") end--;
  const cells: TableCell[] = [];
  let cellStart = start;
  for (let i = start; i <= end; i++) {
    if (i < end && (row[i] !== "|" || row[i - 1] === "\\")) continue;
    let a = cellStart;
    let b = i;
    while (a < b && /\s/.test(row[a])) a++;
    while (b > a && /\s/.test(row[b - 1])) b--;
    cells.push({ text: row.slice(a, b), from: a, to: b });
    cellStart = i + 1;
  }
  return cells;
}

function scanBlocks(doc: Text): BlockMap {
  const fences: FenceBlock[] = [];
  const tables: TableBlock[] = [];
  let fence: { from: number; mark: string; size: number } | null = null;
  let header: { to: number; from: number; cols: number } | null = null;
  let table: TableBlock | null = null;
  let pos = 0;

  for (const text of doc.iterLines()) {
    const from = pos;
    const to = pos + text.length;
    pos = to + 1;

    if (fence) {
      const close = FENCE_CLOSE.exec(text);
      if (close && close[1][0] === fence.mark && close[1].length >= fence.size) {
        fences.push({ from: fence.from, to, closed: true });
        fence = null;
      }
      continue;
    }
    const open = FENCE_OPEN.exec(text);
    if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
      if (table) tables.push(table);
      table = null;
      header = null;
      fence = { from, mark: open[1][0], size: open[1].length };
      continue;
    }
    if (TABLE_ROW.test(text)) {
      if (table) {
        table.to = to;
        continue;
      }
      const cells = splitCells(text);
      if (header && header.to + 1 === from && cells.length === header.cols && cells.every((c) => TABLE_DELIMITER_CELL.test(c.text))) {
        table = { from: header.from, to, sepFrom: from };
        header = null;
        continue;
      }
      header = { from, to, cols: cells.length };
      continue;
    }
    if (table) tables.push(table);
    table = null;
    header = null;
  }
  if (fence) fences.push({ from: fence.from, to: doc.length, closed: false });
  if (table) tables.push(table);
  return { fences, tables };
}

// Whether an edit touched (before or after) a line that could open/close a fence or belong to a table
function structureTouched(tr: Transaction) {
  const before = tr.startState.doc;
  const after = tr.newDoc;
  let touched = false;
  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (touched) return;
    if (toA - fromA > 5000 || toB - fromB > 5000) {
      touched = true;
      return;
    }
    touched =
      STRUCTURE_HINT.test(before.sliceString(before.lineAt(fromA).from, before.lineAt(toA).to)) ||
      STRUCTURE_HINT.test(after.sliceString(after.lineAt(fromB).from, after.lineAt(toB).to));
  });
  return touched;
}

function mapBlocks(blocks: BlockMap, changes: ChangeDesc): BlockMap {
  return {
    fences: blocks.fences.map((f) => ({ from: changes.mapPos(f.from, -1), to: changes.mapPos(f.to, 1), closed: f.closed })),
    tables: blocks.tables.map((t) => ({
      from: changes.mapPos(t.from, -1),
      to: changes.mapPos(t.to, 1),
      sepFrom: changes.mapPos(t.sepFrom, -1),
    })),
  };
}

function findBlock<T extends { from: number; to: number }>(blocks: readonly T[], pos: number): T | null {
  let lo = 0;
  let hi = blocks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const block = blocks[mid];
    if (pos < block.from) hi = mid - 1;
    else if (pos > block.to) lo = mid + 1;
    else return block;
  }
  return null;
}

// A table shows its raw source while the selection touches it (never in read-only mode)
function tableRevealed(table: TableBlock, selection: EditorSelection, readOnly: boolean) {
  return !readOnly && touches(selection, table.from, table.to);
}

// Renders a table cell's inline markdown as DOM (markers dropped, styles applied)
function renderInline(parent: HTMLElement, text: string) {
  const { spans, noteLinks } = parseInline(text, 0, text.length, true);
  const cuts = new Set<number>([0, text.length]);
  const hidden: [number, number][] = [];
  for (const span of spans) {
    cuts.add(span.contentFrom);
    cuts.add(span.contentTo);
    for (const mark of span.marks) {
      hidden.push(mark);
      cuts.add(mark[0]);
      cuts.add(mark[1]);
    }
  }
  for (const link of noteLinks) {
    cuts.add(link.from);
    cuts.add(link.to);
  }
  const points = [...cuts].sort((a, b) => a - b);
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i];
    const b = points[i + 1];
    const link = noteLinks.find((l) => l.from <= a && b <= l.to);
    if (link) {
      if (a === link.from) {
        const chip = document.createElement("span");
        chip.className = "cm-md-link";
        chip.textContent = link.title;
        parent.appendChild(chip);
      }
      continue;
    }
    if (hidden.some(([x, y]) => x <= a && b <= y)) continue;
    const classes = spans.filter((s) => s.contentFrom <= a && b <= s.contentTo).map((s) => s.cls);
    const chunk = text.slice(a, b);
    if (classes.length) {
      const el = document.createElement("span");
      el.className = classes.join(" ");
      el.textContent = chunk;
      parent.appendChild(el);
    } else {
      parent.appendChild(document.createTextNode(chunk));
    }
  }
}

// A |table| drawn as a grid while the caret is elsewhere. Clicking or tapping a cell puts the
// caret at the end of that cell's source text, which reveals the raw rows for editing.
class TableWidget extends WidgetType {
  constructor(readonly source: string) {
    super();
  }

  eq(other: TableWidget) {
    return other.source === this.source;
  }

  get estimatedHeight() {
    return this.source.split("\n").length * 30;
  }

  toDOM(view: EditorView) {
    const lines = this.source.split("\n");
    const align = splitCells(lines[1] ?? "").map(({ text }) => {
      const left = text.startsWith(":");
      const right = text.endsWith(":");
      return left && right ? "center" : right ? "right" : left ? "left" : "";
    });

    const block = document.createElement("div");
    block.className = "cm-md-table-block";
    const scroller = document.createElement("div");
    scroller.className = "cm-md-table-scroll";
    const table = document.createElement("table");
    table.className = "cm-md-table";
    const head = document.createElement("thead");
    const body = document.createElement("tbody");

    let offset = 0;
    lines.forEach((line, index) => {
      const rowStart = offset;
      offset += line.length + 1;
      if (index === 1) return;
      const cells = splitCells(line);
      const row = document.createElement("tr");
      align.forEach((cellAlign, col) => {
        const cell = cells[col];
        const el = document.createElement(index === 0 ? "th" : "td");
        if (cellAlign) el.style.textAlign = cellAlign;
        el.dataset.mdOffset = String(rowStart + (cell ? cell.to : line.length));
        if (cell) renderInline(el, cell.text);
        row.appendChild(el);
      });
      (index === 0 ? head : body).appendChild(row);
    });
    table.append(head, body);
    scroller.appendChild(table);
    block.appendChild(scroller);

    const enter = (target: EventTarget | null) => {
      const cell = target instanceof Element ? target.closest<HTMLElement>("[data-md-offset]") : null;
      const { tables } = view.state.field(previewField).blocks;
      const at = view.posAtDOM(block);
      const doc = view.state.doc;
      const owner =
        findBlock(tables, at) ??
        tables.find((t) => doc.sliceString(t.from, t.to) === this.source) ??
        null;
      if (!owner) return;
      const pos = Math.min(owner.from + Number(cell?.dataset.mdOffset ?? 0), owner.to);
      view.dispatch({ selection: { anchor: pos }, userEvent: "select.pointer" });
      view.focus();
    };

    let touch: { x: number; y: number } | null = null;
    block.addEventListener(
      "touchstart",
      (e) => {
        const t = e.touches.length === 1 ? e.touches[0] : null;
        touch = t ? { x: t.clientX, y: t.clientY } : null;
      },
      { passive: true }
    );
    block.addEventListener("touchend", (e) => {
      const start = touch;
      touch = null;
      const t = e.changedTouches[0];
      if (!start || !t || !e.cancelable || view.state.readOnly) return;
      if (Math.abs(t.clientX - start.x) > 10 || Math.abs(t.clientY - start.y) > 10) return;
      e.preventDefault();
      enter(e.target);
    });
    block.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || view.state.readOnly) return;
      // Leave the table's own horizontal scrollbar alone
      if (e.target === scroller && e.offsetY > scroller.clientHeight) return;
      e.preventDefault();
      enter(e.target);
    });
    return block;
  }

  ignoreEvent() {
    return true;
  }
}

function tableDecorations(doc: Text, selection: EditorSelection, readOnly: boolean, blocks: BlockMap): DecorationSet {
  if (!blocks.tables.length) return Decoration.none;
  const ranges: Range<Decoration>[] = [];
  for (const table of blocks.tables) {
    if (tableRevealed(table, selection, readOnly)) continue;
    const widget = new TableWidget(doc.sliceString(table.from, table.to));
    ranges.push(Decoration.replace({ widget, block: true }).range(table.from, table.to));
  }
  return Decoration.set(ranges);
}

interface PreviewState {
  blocks: BlockMap;
  tables: DecorationSet;
}

const previewField = StateField.define<PreviewState>({
  create(state) {
    const blocks = scanBlocks(state.doc);
    return { blocks, tables: tableDecorations(state.doc, state.selection, state.readOnly, blocks) };
  },
  update(value, tr) {
    let blocks = value.blocks;
    if (tr.docChanged) blocks = structureTouched(tr) ? scanBlocks(tr.newDoc) : mapBlocks(blocks, tr.changes);
    const readOnly = tr.reconfigured ? tr.state.readOnly : tr.startState.readOnly;
    if (blocks === value.blocks && !tr.selection && readOnly === tr.startState.readOnly) return value;
    return { blocks, tables: tableDecorations(tr.newDoc, tr.newSelection, readOnly, blocks) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.tables),
});

// ---------------------------------------------------------------------------------------------
// Live preview for the visible lines

type CalloutTone = "amber" | "violet" | "red" | "blue";
const CALLOUT_TONES: Record<string, CalloutTone> = { "💡": "amber", "🤖": "violet", "⚠": "red", "📌": "blue" };

function calloutTone(text: string): CalloutTone | null {
  const match = MD_CALLOUT_START.exec(text);
  return match ? CALLOUT_TONES[match[1]] : null;
}

// Tone of the quote line `lineNo`: the nearest callout start at or above it within the same run
// of ">" lines (null for a plain quote, undefined when the line isn't a quote)
function quoteToneAt(doc: Text, lineNo: number): CalloutTone | null | undefined {
  if (lineNo < 1 || !doc.line(lineNo).text.startsWith(">")) return undefined;
  for (let n = lineNo; n >= 1 && lineNo - n < 2000; n--) {
    const text = doc.line(n).text;
    if (!text.startsWith(">")) return null;
    const tone = calloutTone(text);
    if (tone) return tone;
  }
  return null;
}

// Collects one build's decorations. Replacements are checked for overlap at the end (CodeMirror
// rejects overlapping replace ranges); atomic ones are also returned so the caret steps over them.
class DecorationCollector {
  private readonly ranges: Range<Decoration>[] = [];
  private readonly replaces: { from: number; to: number; deco: Decoration; atomic: boolean }[] = [];

  at(pos: number, deco: Decoration) {
    this.ranges.push(deco.range(pos));
  }

  mark(from: number, to: number, deco: Decoration) {
    if (from < to) this.ranges.push(deco.range(from, to));
  }

  replace(from: number, to: number, deco: Decoration, atomic = false) {
    if (from < to) this.replaces.push({ from, to, deco, atomic });
  }

  finish() {
    const atomic: Range<Decoration>[] = [];
    this.replaces.sort((a, b) => a.from - b.from || b.to - a.to);
    let end = -1;
    for (const r of this.replaces) {
      if (r.from < end) continue;
      end = r.to;
      this.ranges.push(r.deco.range(r.from, r.to));
      if (r.atomic) atomic.push(r.deco.range(r.from, r.to));
    }
    return { decorations: Decoration.set(this.ranges, true), atomic: Decoration.set(atomic, true) };
  }
}

function addInline(
  out: DecorationCollector,
  lineFrom: number,
  { spans, noteLinks }: InlineParse,
  selection: EditorSelection | null,
  hooks: PreviewHooks
) {
  const touched = selection === null ? [] : spans.filter((s) => touches(selection, lineFrom + s.from, lineFrom + s.to));
  spans.forEach((span) => {
    // Markers show while the selection touches the span or any span enclosing it
    const revealed = touched.some((outer) => outer.from <= span.from && span.to <= outer.to);
    const safeUrl = span.url !== undefined && SAFE_URL.test(span.url) ? span.url : null;
    const content =
      span.url === undefined
        ? contentMarks[span.cls]
        : Decoration.mark({
            class: "cm-md-url",
            attributes: safeUrl ? { "data-md-url": safeUrl, title: LINK_TITLE } : undefined,
          });
    out.mark(lineFrom + span.contentFrom, lineFrom + span.contentTo, content);
    span.marks.forEach(([from, to], index) => {
      if (revealed) out.mark(lineFrom + from, lineFrom + to, syntaxMark);
      else if (safeUrl && index === 1) out.replace(lineFrom + from, lineFrom + to, Decoration.replace({ widget: new LinkIconWidget(safeUrl) }));
      else out.replace(lineFrom + from, lineFrom + to, hiddenMarks);
    });
  });
  for (const link of noteLinks) {
    const widget = new NoteLinkWidget(link.title, hooks.linkExists(link.title), hooks.openLink);
    out.replace(lineFrom + link.from, lineFrom + link.to, Decoration.replace({ widget }), true);
  }
}

// Builds the live-preview decorations for visible lines: headings, quotes / callouts, rules,
// lists (bullets become dots, tasks become checkboxes, with hanging indents), fenced code,
// raw table rows while being edited, inline styles with their markers hidden unless the
// selection touches them, [text](url) links and [[note links]] chips.
function buildDecorations(view: EditorView, hooks: PreviewHooks) {
  const { state } = view;
  const { doc, selection } = state;
  const { blocks } = state.field(previewField);
  const reveal = !state.readOnly;
  const linksEnabled = hooks.linksEnabled();
  const taskMenu = hooks.taskMenuEnabled()
    ? Decoration.widget({ widget: new TaskMenuWidget(hooks.openTaskMenu), side: 2 })
    : null;
  const out = new DecorationCollector();
  const caretOn = (line: Line) => reveal && touches(selection, line.from, line.to);
  const inline = (line: Line, from: number, to = line.length) =>
    addInline(out, line.from, parseInline(line.text, from, to, linksEnabled), reveal ? selection : null, hooks);
  let lastQuote: { number: number; tone: CalloutTone | null } | null = null;
  let nextLineFrom = 0;

  for (const range of view.visibleRanges) {
    for (let pos = Math.max(range.from, nextLineFrom); pos <= range.to; ) {
      const line = doc.lineAt(pos);
      pos = nextLineFrom = line.to + 1;
      const text = line.text;

      // Fenced code: monospace block, dim fences, no inline styling
      const fence = findBlock(blocks.fences, line.from);
      if (fence) {
        const first = line.from === fence.from;
        const last = line.to >= fence.to;
        let cls = "cm-md-codeblock";
        if (first) cls += " cm-md-codeblock-first";
        if (last) cls += " cm-md-codeblock-last";
        if (first || (last && fence.closed)) cls += " cm-md-fence";
        out.at(line.from, lineDeco(cls, { spellcheck: "false" }));
        continue;
      }

      // Tables: drawn by the TableWidget unless the caret is inside; then raw rows with dim pipes
      const table = findBlock(blocks.tables, line.from);
      if (table) {
        if (!tableRevealed(table, selection, state.readOnly)) continue;
        const separator = line.from === table.sepFrom;
        out.at(line.from, lineDeco(separator ? "cm-md-table-row cm-md-table-sep" : "cm-md-table-row"));
        if (separator) continue;
        for (let i = 0; i < text.length; i++) {
          if (text[i] === "|" && text[i - 1] !== "\\") out.mark(line.from + i, line.from + i + 1, syntaxMark);
        }
        // Each cell parsed on its own (its edges act as whitespace either way)
        for (const cell of splitCells(text)) {
          const parsed = parseInline(cell.text, 0, cell.text.length, linksEnabled);
          addInline(out, line.from + cell.from, parsed, reveal ? selection : null, hooks);
        }
        continue;
      }

      const heading = MD_HEADING_PREFIX.exec(text);
      if (heading) {
        const bodyStart = heading[0].length;
        out.at(line.from, lineDeco(`cm-md-h${Math.min(heading[1].length, 4)}`));
        out.replace(line.from, line.from + bodyStart, hiddenMarks, true);
        inline(line, bodyStart);
        continue;
      }

      if (MD_HR.test(text)) {
        if (caretOn(line)) out.mark(line.from, line.to, syntaxMark);
        else out.replace(line.from, line.to, hrMarker);
        continue;
      }

      const task = MD_TASK_PREFIX.exec(text);
      if (task) {
        const indent = task[1].length;
        const bodyStart = indent + task[2].length;
        const checked = task[3] === "x" || task[3] === "X";
        out.at(line.from, listLine(task[1], CHECKBOX_WIDTH));
        out.replace(line.from, line.from + indent, hiddenMarks, true);
        out.replace(line.from + indent, line.from + bodyStart, Decoration.replace({ widget: new CheckboxWidget(checked, hooks.toggleTask) }), true);
        if (checked) out.mark(line.from + bodyStart, line.to, doneText);
        if (taskMenu) out.at(line.to, taskMenu);
        inline(line, bodyStart);
        continue;
      }

      const bullet = MD_BULLET_PREFIX.exec(text);
      if (bullet) {
        const indent = bullet[1].length;
        const bodyStart = bullet[0].length;
        out.at(line.from, listLine(bullet[1], BULLET_WIDTH));
        out.replace(line.from, line.from + indent, hiddenMarks, true);
        out.replace(line.from + indent, line.from + bodyStart, bulletMarker, true);
        inline(line, bodyStart);
        continue;
      }

      const ordered = MD_ORDERED_PREFIX.exec(text);
      if (ordered) {
        const indent = ordered[1].length;
        const bodyStart = ordered[0].length;
        out.at(line.from, listLine(ordered[1], ORDERED_WIDTH));
        out.replace(line.from, line.from + indent, hiddenMarks, true);
        out.mark(line.from + indent, line.from + bodyStart, orderedMark);
        inline(line, bodyStart);
        continue;
      }

      if (text.startsWith(">")) {
        // Callouts: a "> 💡/🤖/⚠️/📌" line plus the ">" lines after it read as one coloured box
        const prevTone: CalloutTone | null | undefined =
          lastQuote && lastQuote.number === line.number - 1 ? lastQuote.tone : quoteToneAt(doc, line.number - 1);
        const tone: CalloutTone | null = calloutTone(text) ?? prevTone ?? null;
        lastQuote = { number: line.number, tone };
        let cls = "cm-md-quote";
        if (tone) {
          const next = line.number < doc.lines ? doc.line(line.number + 1).text : "";
          const nextTone = next.startsWith(">") ? (calloutTone(next) ?? tone) : undefined;
          cls = `cm-md-callout cm-md-callout-${tone}`;
          if (prevTone !== tone) cls += " cm-md-callout-first";
          if (nextTone !== tone) cls += " cm-md-callout-last";
        }
        out.at(line.from, lineDeco(cls));
        let bodyStart = MD_QUOTE_PREFIX.exec(text)![0].length;
        if (caretOn(line)) out.mark(line.from, line.from + bodyStart, syntaxMark);
        else out.replace(line.from, line.from + bodyStart, hiddenMarks);
        // Simple list markers inside a quote (visual only)
        const rest = text.slice(bodyStart);
        const quotedBullet = MD_BULLET_PREFIX.exec(rest);
        const quotedNumber = quotedBullet ? null : MD_ORDERED_PREFIX.exec(rest);
        if (quotedBullet) {
          const markerFrom = line.from + bodyStart + quotedBullet[1].length;
          bodyStart += quotedBullet[0].length;
          out.replace(markerFrom, line.from + bodyStart, bulletMarker, true);
        } else if (quotedNumber) {
          const markerFrom = line.from + bodyStart + quotedNumber[1].length;
          bodyStart += quotedNumber[0].length;
          out.mark(markerFrom, line.from + bodyStart, orderedMark);
        }
        inline(line, bodyStart);
        continue;
      }

      inline(line, 0);
    }
  }

  return out.finish();
}

const editableExtensions = (readOnly: boolean) => [
  EditorView.editable.of(!readOnly),
  EditorState.readOnly.of(readOnly),
];

const MONO = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace";
const NO_TOUCH_CHROME = {
  userSelect: "none",
  WebkitUserSelect: "none",
  WebkitTouchCallout: "none",
  WebkitTapHighlightColor: "transparent",
};

const editorTheme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "transparent", color: "#111827" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.625", overflow: "auto", overflowX: "hidden" },
  // Extra room at the end so the last lines can scroll above an on-screen keyboard
  ".cm-content": { padding: "16px 0 48px", caretColor: "#111827" },
  "@media (max-width: 768px), (pointer: coarse)": { ".cm-content": { paddingBottom: "40vh" } },
  ".cm-line": { padding: "0 16px" },
  ".cm-placeholder": { color: "#9ca3af", whiteSpace: "pre-line" },

  // Headings
  ".cm-md-h1": { fontSize: "1.65em", fontWeight: "800", lineHeight: "1.3", padding: "0.35em 16px 0.1em", color: "#030712" },
  ".cm-md-h2": { fontSize: "1.35em", fontWeight: "700", lineHeight: "1.35", padding: "0.3em 16px 0.05em", color: "#1e1b4b" },
  ".cm-md-h3": { fontSize: "1.15em", fontWeight: "700", lineHeight: "1.4", padding: "0.2em 16px 0", color: "#1f2937" },
  ".cm-md-h4": { fontSize: "1.05em", fontWeight: "700", lineHeight: "1.45", padding: "0.15em 16px 0", color: "#374151" },

  // Lists and tasks
  ".cm-md-checkbox": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    boxSizing: "border-box",
    width: "15px",
    height: "15px",
    marginRight: "8px",
    verticalAlign: "-2px",
    border: "2px solid #9ca3af",
    borderRadius: "4px",
    backgroundColor: "#ffffff",
    color: "#ffffff",
    cursor: "pointer",
    textIndent: "0",
    ...NO_TOUCH_CHROME,
  },
  // Invisible ~29px tap area around the 15px box
  ".cm-md-checkbox::before": { content: '""', position: "absolute", inset: "-9px" },
  ".cm-md-checkbox:hover": { borderColor: "#3B82F6", backgroundColor: "#eff6ff" },
  ".cm-md-checkbox.cm-md-checkbox-checked": { borderColor: "#3B82F6", backgroundColor: "#3B82F6" },
  ".cm-md-bullet": {
    display: "inline-block",
    width: "6px",
    height: "6px",
    margin: "0 10px 0 4px",
    verticalAlign: "middle",
    borderRadius: "9999px",
    backgroundColor: "#3B82F6",
  },
  ".cm-md-ol": {
    display: "inline-block",
    minWidth: "1.6em",
    textIndent: "0",
    color: "#3B82F6",
    fontWeight: "600",
    fontVariantNumeric: "tabular-nums",
  },
  ".cm-md-done": { textDecoration: "line-through", color: "#9ca3af" },
  ".cm-md-taskmenu": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    width: "28px",
    height: "1.25em",
    marginLeft: "4px",
    verticalAlign: "-0.25em",
    borderRadius: "6px",
    color: "#9CA3AF",
    cursor: "pointer",
    textIndent: "0",
    textDecoration: "none",
    ...NO_TOUCH_CHROME,
  },
  ".cm-md-taskmenu::before": { content: '""', position: "absolute", inset: "-6px 0" },
  ".cm-md-taskmenu:hover": { color: "#3B82F6", backgroundColor: "#EFF6FF" },
  // With a mouse it stays faint until the row is hovered; touch screens always see it
  "@media (hover: hover)": {
    ".cm-md-taskmenu": { color: "#D1D5DB" },
    ".cm-line:hover .cm-md-taskmenu": { color: "#6B7280" },
    ".cm-line .cm-md-taskmenu:hover": { color: "#3B82F6", backgroundColor: "#EFF6FF" },
  },

  // Inline styles
  ".cm-md-syntax": { color: "#9CA3AF" },
  ".cm-md-strong": { fontWeight: "700" },
  ".cm-md-em": { fontStyle: "italic" },
  ".cm-md-strike": { textDecoration: "line-through", color: "#6B7280" },
  ".cm-md-u": { textDecoration: "underline", textUnderlineOffset: "2px" },
  ".cm-md-hl": { backgroundColor: "#FEF08A", borderRadius: "2px" },
  ".cm-md-code-inline": {
    fontFamily: MONO,
    fontSize: "0.875em",
    padding: "0.1em 0.3em",
    borderRadius: "4px",
    backgroundColor: "#F3F4F6",
    color: "#DC2626",
  },
  ".cm-md-url": {
    color: "#2563EB",
    textDecoration: "underline",
    textDecorationColor: "#93C5FD",
    textUnderlineOffset: "2px",
  },
  ".cm-md-link-icon": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    width: "1.1em",
    height: "1.1em",
    marginLeft: "2px",
    verticalAlign: "-0.15em",
    borderRadius: "4px",
    color: "#3B82F6",
    cursor: "pointer",
    textIndent: "0",
    ...NO_TOUCH_CHROME,
  },
  ".cm-md-link-icon::before": { content: '""', position: "absolute", inset: "-8px" },
  ".cm-md-link-icon:hover": { backgroundColor: "#EFF6FF" },
  ".cm-md-link": {
    display: "inline-block",
    maxWidth: "100%",
    padding: "0 6px",
    margin: "0 1px",
    lineHeight: "1.45",
    borderRadius: "6px",
    border: "1px solid #BFDBFE",
    backgroundColor: "#EFF6FF",
    color: "#2563EB",
    fontWeight: "600",
    textDecoration: "none",
    textIndent: "0",
    whiteSpace: "normal",
    overflowWrap: "anywhere",
    cursor: "pointer",
    WebkitTapHighlightColor: "transparent",
  },
  ".cm-md-link:hover": { backgroundColor: "#DBEAFE", borderColor: "#3B82F6" },
  ".cm-md-link.cm-md-link-missing": {
    border: "1px dashed #9CA3AF",
    backgroundColor: "transparent",
    color: "#6B7280",
  },

  // Quotes and callouts (lines use horizontal margins only; vertical space is padding)
  ".cm-md-quote": { margin: "0 16px", padding: "0 12px", borderLeft: "3px solid #D1D5DB", color: "#4B5563" },
  ".cm-md-callout": { margin: "0 16px", padding: "0 12px", borderLeft: "4px solid transparent" },
  ".cm-md-callout-first": { paddingTop: "6px", borderTopRightRadius: "8px" },
  ".cm-md-callout-last": { paddingBottom: "6px", borderBottomRightRadius: "8px" },
  ".cm-md-callout-amber": { backgroundColor: "#FFFBEB", borderLeftColor: "#F59E0B", color: "#78350F" },
  ".cm-md-callout-violet": { backgroundColor: "#F5F3FF", borderLeftColor: "#8B5CF6", color: "#4C1D95" },
  ".cm-md-callout-red": { backgroundColor: "#FEF2F2", borderLeftColor: "#EF4444", color: "#7F1D1D" },
  ".cm-md-callout-blue": { backgroundColor: "#EFF6FF", borderLeftColor: "#3B82F6", color: "#1E3A8A" },

  // Horizontal rule
  ".cm-md-hr": {
    display: "inline-block",
    width: "100%",
    height: "0",
    verticalAlign: "middle",
    borderTop: "2px solid #E5E7EB",
  },

  // Fenced code
  ".cm-md-codeblock": {
    margin: "0 16px",
    padding: "0 12px",
    backgroundColor: "#F3F4F6",
    fontFamily: MONO,
    fontSize: "0.875em",
    color: "#1F2937",
  },
  ".cm-md-codeblock-first": { paddingTop: "6px", borderTopLeftRadius: "6px", borderTopRightRadius: "6px" },
  ".cm-md-codeblock-last": { paddingBottom: "6px", borderBottomLeftRadius: "6px", borderBottomRightRadius: "6px" },
  ".cm-md-fence": { color: "#9CA3AF" },

  // Tables: raw rows while editing, a grid otherwise
  ".cm-md-table-row": { fontFamily: MONO, fontSize: "0.875em" },
  ".cm-md-table-sep": { color: "#9CA3AF" },
  ".cm-md-table-block": { padding: "4px 16px", whiteSpace: "normal", cursor: "text" },
  // width 0 + min-width 100% keeps a wide table from widening the editor; it scrolls instead
  ".cm-md-table-scroll": { width: "0", minWidth: "100%", overflowX: "auto" },
  ".cm-md-table": { borderCollapse: "collapse", fontSize: "0.95em", lineHeight: "1.5" },
  ".cm-md-table th, .cm-md-table td": {
    border: "1px solid #E5E7EB",
    padding: "4px 10px",
    textAlign: "left",
    verticalAlign: "top",
    minWidth: "3em",
  },
  ".cm-md-table th": { backgroundColor: "#F9FAFB", fontWeight: "600", color: "#111827" },
});

// Free-typing Markdown editor with live preview (CodeMirror 6). The document stays plain
// markdown text, so offsets match the note content string one-to-one.
export function MarkdownLiveEditor({
  value,
  onChange,
  onKeyDown,
  onSelectionChange,
  onContextMenu,
  onToggleTask,
  onTaskMenu,
  linkTitles,
  onOpenLink,
  onScroll,
  placeholder,
  readOnly = false,
  withHistory = false,
  handleRef,
  className,
}: MarkdownLiveEditorProps) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const viewRef = React.useRef<EditorView | null>(null);
  const initialValueRef = React.useRef(value);
  const placeholderRef = React.useRef(placeholder);
  const withHistoryRef = React.useRef(withHistory);
  const readOnlyRef = React.useRef(readOnly);
  const [editableCompartment] = React.useState(() => new Compartment());
  const callbacksRef = React.useRef({
    onChange,
    onKeyDown,
    onSelectionChange,
    onContextMenu,
    onToggleTask,
    onTaskMenu,
    onScroll,
    onOpenLink,
  });
  const linkTitlesRef = React.useRef(linkTitles);
  const lineBreaksRef = React.useRef<LineBreakMap | null>(null);
  const hasTaskMenu = Boolean(onTaskMenu);

  React.useLayoutEffect(() => {
    callbacksRef.current = { onChange, onKeyDown, onSelectionChange, onContextMenu, onToggleTask, onTaskMenu, onScroll, onOpenLink };
  });

  React.useLayoutEffect(() => {
    const hooks: PreviewHooks = {
      toggleTask: (view, dom) => {
        const line = view.state.doc.lineAt(view.posAtDOM(dom));
        callbacksRef.current.onToggleTask?.(toValueOffset(lineBreaksRef.current, view.state.doc, line.from));
      },
      openTaskMenu: (view, dom) => {
        const line = view.state.doc.lineAt(view.posAtDOM(dom));
        const rect = dom.getBoundingClientRect();
        const lineStart = toValueOffset(lineBreaksRef.current, view.state.doc, line.from);
        callbacksRef.current.onTaskMenu?.(lineStart, { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
      },
      taskMenuEnabled: () => Boolean(callbacksRef.current.onTaskMenu),
      linksEnabled: () => Boolean(callbacksRef.current.onOpenLink),
      linkExists: (title) => linkTitlesRef.current?.has(normalizeNoteTitle(title)) ?? false,
      openLink: (title) => callbacksRef.current.onOpenLink?.(title),
    };

    const livePreview = ViewPlugin.fromClass(
      class {
        decorations: DecorationSet;
        atomic: DecorationSet;

        constructor(view: EditorView) {
          ({ decorations: this.decorations, atomic: this.atomic } = buildDecorations(view, hooks));
        }

        update(update: ViewUpdate) {
          if (
            update.docChanged ||
            update.viewportChanged ||
            update.selectionSet ||
            update.startState.readOnly !== update.state.readOnly ||
            update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshPreview)))
          ) {
            ({ decorations: this.decorations, atomic: this.atomic } = buildDecorations(update.view, hooks));
          }
        }
      },
      {
        decorations: (plugin) => plugin.decorations,
        provide: (plugin) =>
          EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomic ?? Decoration.none),
      }
    );

    const view = new EditorView({
      parent: containerRef.current!,
      state: EditorState.create({
        doc: normalizeLineBreaks(initialValueRef.current),
        extensions: [
          previewField,
          livePreview,
          editorTheme,
          EditorView.lineWrapping,
          withHistoryRef.current ? [history(), keymap.of(historyKeymap)] : [],
          keymap.of(defaultKeymap),
          editableCompartment.of(editableExtensions(readOnlyRef.current)),
          placeholderRef.current ? placeholderExtension(placeholderRef.current) : [],
          EditorView.contentAttributes.of({ spellcheck: "true", "aria-label": "Markdown note editor" }),
          EditorView.domEventHandlers({
            keydown: (e) => {
              callbacksRef.current.onKeyDown?.(e);
              return e.defaultPrevented;
            },
            contextmenu: (e) => {
              callbacksRef.current.onContextMenu?.(e);
              return e.defaultPrevented;
            },
            // Ctrl/Cmd+click on a rendered [text](url) opens it
            mousedown: (e) => {
              if (e.button !== 0 || !(e.ctrlKey || e.metaKey)) return false;
              const target = e.target instanceof Element ? e.target : (e.target as Node | null)?.parentElement;
              const url = target?.closest("[data-md-url]")?.getAttribute("data-md-url");
              if (!url || !SAFE_URL.test(url)) return false;
              openExternal(url);
              return true;
            },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.some((tr) => tr.annotation(syncFromProps))) {
              callbacksRef.current.onChange(update.state.doc.toString(), update.state.selection.main.head);
            }
            if (update.selectionSet) {
              callbacksRef.current.onSelectionChange?.();
            }
          }),
        ],
      }),
    });
    viewRef.current = view;

    const handleScroll = () => callbacksRef.current.onScroll?.();
    view.scrollDOM.addEventListener("scroll", handleScroll);

    return () => {
      view.scrollDOM.removeEventListener("scroll", handleScroll);
      view.destroy();
      viewRef.current = null;
    };
  }, [editableCompartment]);

  // Re-render link chips when notes are added, renamed, or deleted
  React.useLayoutEffect(() => {
    linkTitlesRef.current = linkTitles;
    viewRef.current?.dispatch({ effects: refreshPreview.of(null) });
  }, [linkTitles]);

  // Add / remove the task "⋯" buttons when onTaskMenu is given or taken away
  React.useLayoutEffect(() => {
    viewRef.current?.dispatch({ effects: refreshPreview.of(null) });
  }, [hasTaskMenu]);

  React.useLayoutEffect(() => {
    viewRef.current?.dispatch({ effects: editableCompartment.reconfigure(editableExtensions(readOnly)) });
  }, [readOnly, editableCompartment]);

  // Mirror outside changes (formatting, undo, AI edits, note switch) into the editor as a
  // minimal change, so CodeMirror maps the caret through it instead of resetting it. Line
  // breaks are normalised first: a "\r\n" note matches its document and is never reported
  // through onChange just for being opened.
  React.useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const next = normalizeLineBreaks(value);
    const current = view.state.doc.toString();
    if (current !== next) {
      let start = 0;
      while (start < current.length && start < next.length && current[start] === next[start]) start++;
      let endCurrent = current.length;
      let endNext = next.length;
      while (endCurrent > start && endNext > start && current[endCurrent - 1] === next[endNext - 1]) {
        endCurrent--;
        endNext--;
      }

      view.dispatch({
        changes: { from: start, to: endCurrent, insert: next.slice(start, endNext) },
        annotations: [syncFromProps.of(true), Transaction.addToHistory.of(false)],
      });
    }
    lineBreaksRef.current = lineBreakMap(value, view.state.doc);
  }, [value]);

  // Offsets and text here are in the parent's string (see LineBreakMap): identical to the
  // document except for a "\r\n" note that hasn't been edited yet
  React.useImperativeHandle(
    handleRef,
    () => ({
      get selectionStart() {
        const view = viewRef.current;
        return view ? toValueOffset(lineBreaksRef.current, view.state.doc, view.state.selection.main.from) : 0;
      },
      get selectionEnd() {
        const view = viewRef.current;
        return view ? toValueOffset(lineBreaksRef.current, view.state.doc, view.state.selection.main.to) : 0;
      },
      get value() {
        const view = viewRef.current;
        if (!view) return "";
        const map = lineBreaksRef.current;
        return map && map.doc === view.state.doc ? map.value : view.state.doc.toString();
      },
      get hasFocus() {
        return viewRef.current?.hasFocus ?? false;
      },
      setSelectionRange(start: number, end: number) {
        const view = viewRef.current;
        if (!view) return;
        const { doc } = view.state;
        const toDoc = (pos: number) => Math.max(0, Math.min(toDocOffset(lineBreaksRef.current, doc, pos), doc.length));
        view.dispatch({ selection: { anchor: toDoc(start), head: toDoc(end) }, scrollIntoView: true });
      },
      focus() {
        viewRef.current?.focus();
      },
      getSelectionCoords() {
        const view = viewRef.current;
        if (!view) return null;
        const { from, to } = view.state.selection.main;
        const start = view.coordsAtPos(from, 1);
        const end = view.coordsAtPos(to, -1);
        if (!start || !end) return null;
        const scroller = view.scrollDOM.getBoundingClientRect();
        if (end.bottom < scroller.top || start.top > scroller.bottom) return null;
        return {
          left: Math.min(start.left, end.left),
          right: Math.max(start.right, end.right),
          top: Math.max(start.top, scroller.top),
          bottom: Math.min(end.bottom, scroller.bottom),
        };
      },
    }),
    []
  );

  return <div ref={containerRef} className={className} />;
}
