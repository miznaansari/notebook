// Smart format: suggestions for tidying a note's markdown, found by rules (instant, offline).
// Pasted or freshly typed lines are checked for task lines that could be checkboxes, lines that
// read as headings, bullets pasted from other apps ("•", "1)") and runs of blank lines. Each
// suggestion is a set of text changes the user accepts or dismisses; a kind can also be set to
// apply by itself on paste, or turned off.

export type SuggestionKind = "checklist" | "heading" | "list" | "tidy";
export const SUGGESTION_KINDS: SuggestionKind[] = ["checklist", "heading", "list", "tidy"];

export type SuggestionMode = "ask" | "auto" | "off";
export type SmartFormatSettings = Record<SuggestionKind, SuggestionMode>;

export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

export interface FormatSuggestion {
  id: string;
  kind: SuggestionKind;
  label: string;
  // Lines changed (lines removed, for tidy)
  count: number;
  // Ascending, non-overlapping, in the text that was analysed
  changes: TextChange[];
  // One per group of lines; a dismissed group isn't suggested again for this note
  signatures: string[];
  preview: { before: string; after: string }[];
}

export interface Scope {
  from: number;
  to: number;
}

// ---------------------------------------------------------------------------------------------
// Lines

type LineKind =
  | "blank"
  | "code"
  | "heading"
  | "quote"
  | "table"
  | "rule"
  | "task" // "- [ ] ..." already
  | "glyph" // "☐ ...", "[ ] ...", "✓ ...": a task written another way
  | "number" // "1. ..."
  | "other-number" // "1) ...", "(1) ...", "1 - ..."
  | "bullet" // "- ...", "* ...", "+ ..."
  | "other-bullet" // "• ...", "– ...", "→ ..."
  | "text";

interface LineInfo {
  index: number;
  start: number;
  end: number; // before the line break
  text: string;
  kind: LineKind;
  indent: string;
  body: string; // the text after any list marker
  number?: string;
  done: boolean;
}

const FENCE = /^\s*(```|~~~)/;
const MD_HEADING = /^\s{0,3}#{1,6}\s/;
const QUOTE = /^\s*>/;
const TABLE = /^\s*\|.*\|\s*$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const MD_TASK = /^(\s*)[-*+]\s*\[([ xX]?)\]\s?(.*)$/;
const GLYPH_DONE = /^(\s*)(?:[-*+•●▪◦–—]\s*)?(?:\[[xX✓✔]\]|☑️?|✅|✔️?|✓)\s*(.*)$/u;
const GLYPH_OPEN = /^(\s*)(?:[-*+•●▪◦–—]\s*)?(?:\[\s?\]|☐|□|⬜|◻|❏|❑|○)\s*(.*)$/u;
const MD_NUMBER = /^(\s*)(\d{1,3})\.\s+(.*)$/;
const OTHER_NUMBER = /^(\s*)(?:\((\d{1,3})\)|(\d{1,3})\)|(\d{1,3})\s?[-–]\s|(\d{1,3})\.(?=[^\s\d.]))\s*(.*)$/;
const MD_BULLET = /^(\s*)[-*+]\s+(.*)$/;
const OTHER_BULLET = /^(\s*)[•●▪◦‣∙◆◇■▸▹►▶➤➢→⁃–—]\s*(.*)$/u;
const DONE_TAIL = /\s*(?:✅|✔️?|✓|☑️?|\((?:done|completed|ho gaya|ho gya)\)|\[(?:done)\])\s*$/iu;

function readLines(text: string): LineInfo[] {
  const lines: LineInfo[] = [];
  let start = 0;
  let inFence = false;
  const raw = text.split("\n");
  raw.forEach((line, index) => {
    const end = start + line.length;
    const info: LineInfo = { index, start, end, text: line, kind: "text", indent: "", body: line.trim(), done: false };
    let m: RegExpMatchArray | null;
    if (FENCE.test(line)) {
      info.kind = "code";
      inFence = !inFence;
    } else if (inFence) info.kind = "code";
    else if (!line.trim()) info.kind = "blank";
    else if (MD_HEADING.test(line)) info.kind = "heading";
    else if (QUOTE.test(line)) info.kind = "quote";
    else if (TABLE.test(line)) info.kind = "table";
    else if (RULE.test(line)) info.kind = "rule";
    else if ((m = line.match(MD_TASK))) {
      Object.assign(info, { kind: "task", indent: m[1], body: m[3], done: m[2].toLowerCase() === "x" });
    } else if ((m = line.match(GLYPH_DONE))) {
      Object.assign(info, { kind: "glyph", indent: m[1], body: m[2], done: true });
    } else if ((m = line.match(GLYPH_OPEN))) {
      Object.assign(info, { kind: "glyph", indent: m[1], body: m[2] });
    } else if ((m = line.match(MD_NUMBER))) {
      Object.assign(info, { kind: "number", indent: m[1], number: m[2], body: m[3] });
    } else if ((m = line.match(OTHER_NUMBER))) {
      Object.assign(info, { kind: "other-number", indent: m[1], number: m[2] ?? m[3] ?? m[4] ?? m[5], body: m[6] });
    } else if ((m = line.match(MD_BULLET))) {
      Object.assign(info, { kind: "bullet", indent: m[1], body: m[2] });
    } else if ((m = line.match(OTHER_BULLET))) {
      Object.assign(info, { kind: "other-bullet", indent: m[1], body: m[2] });
    }
    if (info.kind !== "task" && info.kind !== "code" && DONE_TAIL.test(info.body)) info.done = true;
    info.body = info.body.trim();
    lines.push(info);
    start = end + 1;
  });
  return lines;
}

const LISTISH: LineKind[] = ["task", "glyph", "number", "other-number", "bullet", "other-bullet"];
const isListish = (line: LineInfo) => LISTISH.includes(line.kind);
const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;
const normalize = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 80);

// ---------------------------------------------------------------------------------------------
// What reads as a task, a heading

const ACTION_VERBS = new Set(
  (
    "add fix update create check call send review test deploy implement remove delete write prepare schedule follow " +
    "discuss confirm share setup set make build design verify resolve integrate upload change move email mail meet ask " +
    "finalize finalise complete finish plan book pay submit handle migrate refactor improve optimize optimise debug " +
    "investigate research document configure install connect sync approve clean merge release publish contact reply " +
    "remind collect arrange organize organise draft edit read buy order get start stop enable disable rename replace " +
    "upgrade restart launch close assign coordinate inform notify request ping push run validate correct revise " +
    "translate record print sign renew register cancel reschedule shortlist hire interview onboard train track monitor " +
    "estimate compare analyse analyze explore try clarify align escalate demo present ship deliver polish look find " +
    "talk give take sort tweak bump fill pick"
  ).split(" ")
);
const HINGLISH_TASK =
  /\b(karna|karni|karne|karo|krna|krni|kro|kardo|kar\s+do|karwana|karwa\s+do|bhejna|bhejni|bhej\s+do|bhejo|banana|banani|bana\s+do|banao|dekhna|dekh\s+lo|dekho|lagana|laga\s+do|hatana|hata\s+do|puchna|poochna|pucho|milna|lena\s+hai|dena\s+hai|de\s+do)\b/i;
const TASK_WORDS =
  /\b(todo|to-do|task|pending|asap|urgent|deadline|eod|follow[- ]?up|action item|by (today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|eod|eow)|kal tak|aaj hi)\b/i;
const TASK_CONTEXT =
  /\b(tasks?|to-?dos?|action items?|next steps?|pending|kaam|work items?|checklist|follow[- ]?ups?|deliverables?|bugs?|issues?|fixes)\b/i;

function isTaskText(body: string): boolean {
  const first = body
    .trim()
    .split(/\s+/)[0]
    ?.toLowerCase()
    .replace(/[^a-z]/g, "");
  return (!!first && ACTION_VERBS.has(first)) || HINGLISH_TASK.test(body) || TASK_WORDS.test(body);
}

// The heading a line would become, or null. "Login module:", "LOGIN MODULE", "**Login module**",
// and a short title right above a list all count.
function headingFor(lines: LineInfo[], i: number): string | null {
  const line = lines[i];
  if (line.kind !== "text") return null;
  const text = line.text.trim();
  if (text.length > 70 || /\?$/.test(text) || /^\d{1,2}[:.]\d{2}\b/.test(text)) return null;

  // Something must follow (allowing one blank line), and it must not be a heading itself
  let next = i + 1;
  if (lines[next]?.kind === "blank") next++;
  const following = lines[next];
  if (!following || following.kind === "blank" || following.kind === "heading" || following.kind === "code") return null;
  const startsSection = i === 0 || lines[i - 1].kind === "blank" || lines[i - 1].kind === "heading";

  const bold = text.match(/^(\*\*|__)(.+?)\1:?$/);
  if (bold) return bold[2].trim() || null;
  if (wordCount(text) > 9) return null;
  if (/:$/.test(text) && !/[.!?]\s/.test(text) && text.length >= 3) {
    const title = text.slice(0, -1).trim();
    return title && !/:/.test(title) ? title : null;
  }
  if (!startsSection) return null;
  const letters = text.replace(/[^A-Za-z]/g, "");
  if (letters.length >= 3 && letters === letters.toUpperCase() && wordCount(text) <= 6 && !/[.,;]$/.test(text)) {
    return text;
  }
  // "Payment module" above "- ..." lines
  if (
    isListish(following) &&
    wordCount(text) <= 6 &&
    text.length <= 50 &&
    /^[\p{Lu}\p{N}]/u.test(text) &&
    !/[.,;!?]$/.test(text)
  ) {
    return text;
  }
  return null;
}

// The nearest line above (skipping one blank) says the lines below are tasks: "Tasks:", "## To do"
function underTaskHeading(lines: LineInfo[], i: number, headings: Map<number, string>): boolean {
  let above = i - 1;
  if (lines[above]?.kind === "blank") above--;
  const line = lines[above];
  if (!line) return false;
  const title = line.kind === "heading" ? line.text : headings.get(above) ?? (/:$/.test(line.text.trim()) ? line.text : null);
  return !!title && TASK_CONTEXT.test(title);
}

// ---------------------------------------------------------------------------------------------
// Analysis

export function analyzeFormatting(
  text: string,
  scope: Scope,
  options: { includeTidy: boolean; kinds: ReadonlySet<SuggestionKind>; dismissed: ReadonlySet<string> }
): FormatSuggestion[] {
  const lines = readLines(text);
  const inScope = lines.filter((l) => l.end >= scope.from && l.start <= scope.to);
  if (inScope.length === 0) return [];
  const first = inScope[0].index;
  const last = inScope[inScope.length - 1].index;

  // Headings first: a heading line is never also a task
  const headings = new Map<number, string>();
  for (let i = first; i <= last; i++) {
    const title = headingFor(lines, i);
    if (title) headings.set(i, title);
  }

  // Runs of list-like or short lines, broken by blank lines, headings and other blocks
  const groups: LineInfo[][] = [];
  let group: LineInfo[] = [];
  for (let i = first; i <= last; i++) {
    const line = lines[i];
    const member =
      !headings.has(i) &&
      (isListish(line) ||
        (line.kind === "text" && wordCount(line.body) <= 16 && line.body.length <= 160 && !/:$/.test(line.body)));
    if (member) group.push(line);
    else if (group.length) {
      groups.push(group);
      group = [];
    }
  }
  if (group.length) groups.push(group);

  const suggestions: FormatSuggestion[] = [];
  const claimed = new Set<number>();

  // Checkboxes
  if (options.kinds.has("checklist")) {
    const units: { signature: string; lines: LineInfo[] }[] = [];
    for (const g of groups) {
      const toChange = g.filter((l) => l.kind !== "task");
      if (toChange.length === 0) continue;
      const signature = `checklist:${normalize(g[0].body)}`;
      if (options.dismissed.has(signature)) continue;
      const taskLike = g.filter((l) => l.kind === "task" || l.kind === "glyph" || l.done || isTaskText(l.body)).length;
      const context = underTaskHeading(lines, g[0].index, headings);
      const qualifies =
        g.some((l) => l.kind === "glyph") ||
        (g.length >= 2 && taskLike / g.length >= 0.6) ||
        (context && (g.length >= 2 || isListish(g[0])));
      if (qualifies) units.push({ signature, lines: toChange });
    }
    const changed = units.flatMap((u) => u.lines);
    if (changed.length > 0) {
      changed.forEach((l) => claimed.add(l.index));
      suggestions.push(
        build(
          "checklist",
          changed.length === 1 ? "Turn this line into a checkbox" : `Turn ${changed.length} lines into checkboxes`,
          units.map((u) => u.signature),
          changed.map((l) => ({
            from: l.start,
            to: l.end,
            insert: `${l.indent}- [${l.done ? "x" : " "}] ${l.body.replace(DONE_TAIL, "").trim()}`,
          }))
        )
      );
    }
  }

  // Headings
  if (options.kinds.has("heading")) {
    const picked = [...headings].filter(([i, title]) => !options.dismissed.has(`heading:${normalize(title)}`) && !claimed.has(i));
    if (picked.length > 0) {
      picked.forEach(([i]) => claimed.add(i));
      suggestions.push(
        build(
          "heading",
          picked.length === 1 ? `Make “${truncate(picked[0][1], 32)}” a heading` : `Make ${picked.length} lines headings`,
          picked.map(([, title]) => `heading:${normalize(title)}`),
          picked.map(([i, title]) => ({ from: lines[i].start, to: lines[i].end, insert: `## ${title}` }))
        )
      );
    }
  }

  // Bullets from other apps ("•", "–", "1)") as markdown lists
  if (options.kinds.has("list")) {
    const units: { signature: string; lines: LineInfo[] }[] = [];
    for (const g of groups) {
      const run = g.filter((l) => (l.kind === "other-bullet" || l.kind === "other-number") && !claimed.has(l.index));
      if (run.length === 0) continue;
      const signature = `list:${normalize(run[0].body)}`;
      if (!options.dismissed.has(signature)) units.push({ signature, lines: run });
    }
    const changed = units.flatMap((u) => u.lines);
    if (changed.length > 0) {
      changed.forEach((l) => claimed.add(l.index));
      suggestions.push(
        build(
          "list",
          changed.length === 1 ? "Format this line as a list item" : `Format ${changed.length} lines as a list`,
          units.map((u) => u.signature),
          changed.map((l) => ({
            from: l.start,
            to: l.end,
            insert: `${l.indent}${l.kind === "other-number" ? `${l.number}.` : "-"} ${l.body}`,
          }))
        )
      );
    }
  }

  // Extra blank lines (pasted text only: blank lines the user typed are theirs)
  if (options.includeTidy && options.kinds.has("tidy")) {
    const changes: TextChange[] = [];
    let removed = 0;
    for (let i = first; i <= last; i++) {
      if (lines[i].kind !== "blank" || lines[i - 1]?.kind !== "blank") continue;
      // Drop this blank line and its break; the blank line before it stays
      let j = i;
      while (j + 1 <= last && lines[j + 1].kind === "blank") j++;
      const end = j + 1 < lines.length ? lines[j + 1].start : lines[j].end;
      const start = j + 1 < lines.length ? lines[i].start : lines[i - 1].end;
      changes.push({ from: start, to: end, insert: "" });
      removed += j - i + 1;
      i = j;
    }
    const signature = `tidy:${normalize(lines[first].body)}:${removed}`;
    if (removed > 0 && !options.dismissed.has(signature)) {
      suggestions.push(
        build("tidy", removed === 1 ? "Remove an extra blank line" : `Remove ${removed} extra blank lines`, [signature], changes, removed)
      );
    }
  }

  return suggestions;

  function build(
    kind: SuggestionKind,
    label: string,
    signatures: string[],
    changes: TextChange[],
    count = changes.length
  ): FormatSuggestion {
    const sorted = changes.filter((c) => text.slice(c.from, c.to) !== c.insert).sort((a, b) => a.from - b.from);
    return {
      id: `${kind}|${signatures.join("|")}`,
      kind,
      label,
      count,
      changes: sorted,
      signatures,
      preview:
        kind === "tidy"
          ? []
          : sorted.slice(0, 3).map((c) => ({ before: text.slice(c.from, c.to).trim(), after: c.insert.trim() })),
    };
  }
}

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// ---------------------------------------------------------------------------------------------
// Applying and tracking

// Applies non-overlapping changes; `caret` follows the text it was in
export function applyChanges(text: string, changes: TextChange[], caret: number): { next: string; caret: number } {
  let next = text;
  for (const c of [...changes].sort((a, b) => b.from - a.from)) {
    next = next.slice(0, c.from) + c.insert + next.slice(c.to);
  }
  return { next, caret: mapThroughChanges(caret, changes) };
}

function mapThroughChanges(pos: number, changes: TextChange[]): number {
  let shift = 0;
  for (const c of [...changes].sort((a, b) => a.from - b.from)) {
    const delta = c.insert.length - (c.to - c.from);
    if (pos >= c.to) shift += delta;
    else if (pos > c.from) {
      // Inside a changed line: keep the same place in its text (markers in front grew or shrank)
      return c.from + shift + Math.max(0, Math.min(c.insert.length, pos - c.from + delta));
    }
  }
  return pos + shift;
}

// Where an edit happened: the text before `from` and after the old / new `to` is unchanged
export function changedRange(previous: string, next: string): { from: number; toPrevious: number; toNext: number } {
  let from = 0;
  const max = Math.min(previous.length, next.length);
  while (from < max && previous[from] === next[from]) from++;
  let tail = 0;
  while (
    tail < max - from &&
    previous[previous.length - 1 - tail] === next[next.length - 1 - tail]
  ) {
    tail++;
  }
  return { from, toPrevious: previous.length - tail, toNext: next.length - tail };
}

// A range in `previous` moved into `next`
export function mapScope(scope: Scope, previous: string, next: string): Scope | null {
  if (previous === next) return scope;
  const { from, toPrevious, toNext } = changedRange(previous, next);
  const delta = toNext - toPrevious;
  const map = (pos: number) => (pos <= from ? pos : pos >= toPrevious ? pos + delta : toNext);
  const mapped = { from: map(scope.from), to: map(scope.to) };
  return mapped.to >= mapped.from ? mapped : null;
}

// The whole lines from..to touch
export function lineScope(text: string, from: number, to: number): Scope {
  return {
    from: text.lastIndexOf("\n", Math.max(0, from - 1)) + 1,
    to: (() => {
      const end = text.indexOf("\n", to);
      return end === -1 ? text.length : end;
    })(),
  };
}

// The paragraph around the caret (lines up to a blank line either side), with the line above
// when it's what titles it; null when it's a single line
export function blockAround(text: string, caret: number): Scope | null {
  const lines = text.split("\n");
  let offset = 0;
  let at = 0;
  for (let i = 0; i < lines.length; i++) {
    if (caret <= offset + lines[i].length) {
      at = i;
      break;
    }
    offset += lines[i].length + 1;
    at = i;
  }
  let top = at;
  let bottom = at;
  // The caret often sits on the fresh empty line after the block just written
  if (!lines[at].trim() && at > 0 && lines[at - 1].trim()) top = bottom = at - 1;
  while (top > 0 && lines[top - 1].trim() && at - top < 40) top--;
  while (bottom < lines.length - 1 && lines[bottom + 1].trim() && bottom - at < 40) bottom++;
  if (top > 1 && !lines[top - 1].trim() && lines[top - 2].trim()) top -= 2; // the title above a blank line
  if (bottom - top < 1) return null;
  const start = lines.slice(0, top).reduce((n, l) => n + l.length + 1, 0);
  const end = lines.slice(0, bottom + 1).reduce((n, l) => n + l.length + 1, 0) - 1;
  return { from: start, to: end };
}

// ---------------------------------------------------------------------------------------------
// Settings, kept on this device

const SETTINGS_KEY = "notepad:smartFormat";
export const DEFAULT_SMART_FORMAT: SmartFormatSettings = { checklist: "ask", heading: "ask", list: "ask", tidy: "ask" };

export function readSmartFormatSettings(): SmartFormatSettings {
  try {
    const stored = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) || "{}");
    const settings = { ...DEFAULT_SMART_FORMAT };
    for (const kind of SUGGESTION_KINDS) {
      if (stored?.[kind] === "ask" || stored?.[kind] === "auto" || stored?.[kind] === "off") settings[kind] = stored[kind];
    }
    return settings;
  } catch {
    return { ...DEFAULT_SMART_FORMAT };
  }
}

export function writeSmartFormatSettings(settings: SmartFormatSettings) {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Not stored: the choice lasts until the page is reloaded
  }
}
