"use client";

import * as React from "react";
import {
  Plus,
  Pin,
  Trash2,
  Copy,
  Download,
  Check,
  Bold,
  Italic,
  List,
  ListOrdered,
  CheckSquare,
  Code,
  Heading,
  Heading1,
  Heading2,
  Heading3,
  FileText,
  Clock,
  Sparkles,
  Tag,
  Save,
  Languages,
  Briefcase,
  CheckCheck,
  Smile,
  Loader2,
  Undo2,
  Redo2,
  Quote,
  Minus,
  Lightbulb,
  Highlighter,
  Strikethrough,
  Search,
  Scissors,
  ChevronLeft,
  ChevronDown,
  ArrowRight,
  Mail,
  WandSparkles,
  Wand,
  CalendarDays,
  History,
  Link2,
  ArrowLeft,
  Ellipsis,
  EllipsisVertical,
  PanelLeftOpen,
  ListPlus,
  Printer,
  Table,
  type LucideIcon,
} from "lucide-react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Tooltip } from "@/components/ui/tooltip";
import { AIMagicButton } from "@/components/ui/ai-magic-button";
import { AiActionMenu, type AiMenuAction, type AiMenuEntry, type AiMenuGroup } from "@/components/ui/ai-action-menu";
import {
  indentWidth,
  ListScanner,
  MarkdownLiveEditor,
  MD_TASK_PREFIX,
  parseListItem,
  type ListLine,
  type MarkdownEditorHandle,
} from "./MarkdownLiveEditor";
import type { WorkspaceTab } from "./WorkspaceHeader";
import { DAILY_BRIEF_ID, getLastNoteId, setLastNoteId } from "@/lib/last-open";
import { useIsPhone, useKeyboardInset } from "@/lib/use-viewport";
import { DailyBriefPanel, useTodayKey } from "./DailyBriefPanel";
import { formatBriefDate, type DailyBriefSummary } from "@/lib/daily-brief";
import { isDefaultNoteTitle, normalizeNoteTitle, relinkNoteTitle } from "@/lib/note-links";
import { NoteLinkPicker, type PickerAnchor } from "./NoteLinkPicker";
import { SmartFormatCard, useSmartFormat } from "./SmartFormatSuggestions";
import { useBriefIndex, useLocalData } from "@/lib/local-db/context";
import { VoiceMicButton } from "@/components/ui/voice-mic-button";
import { cn, formatDate } from "@/lib/utils";
import { toast } from "sonner";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";

export interface NoteItem {
  id: string;
  title: string;
  content: string;
  description?: string | null;
  isPinned: boolean;
  tags?: string | null;
  createdAt: string;
  updatedAt: string;
}

// Lets the workspace open or create notes from outside the module (the mobile sidebar)
export interface NotepadController {
  // A note's id, or DAILY_BRIEF_ID
  openNote: (noteId: string) => void;
  createNote: () => void;
}

interface NotepadModuleProps {
  projectId: string;
  notes: NoteItem[];
  tasks?: any[];
  onTasksChange?: (updatedTasks: any[]) => void;
  onNavigateToTab?: (tab: WorkspaceTab) => void;
  controllerRef?: React.Ref<NotepadController>;
  // The open note's id, or DAILY_BRIEF_ID
  onOpenNoteChange?: (id: string | null) => void;
  // Phones: a note open in the editor takes the whole screen, so the workspace hides its header
  onFullScreenChange?: (fullScreen: boolean) => void;
  // Phones: opens the workspace sidebar, which lists the project's notes
  onOpenNotesSwitcher?: () => void;
}

// Viewport rect that a floating menu or toolbar is placed against
type AnchorRect = { left: number; right: number; top: number; bottom: number };

// Selected text without its surrounding whitespace, and where it is in the note
type SelectionSnapshot = { selectedText: string; start: number; end: number };

interface ContextMenuState {
  anchor: AnchorRect;
  // The AI button that opened the menu (selection toolbar, or the toolbar's AI button for a touch
  // selection): pressing it again closes it
  trigger?: HTMLElement;
  selectedText: string;
  selectionStart: number;
  selectionEnd: number;
}

interface SlashMenuState {
  filterText: string;
  selectedIndex: number;
  slashStartPos: number;
}

interface FloatingBubbleState {
  // Viewport rect of the selection the toolbar points at
  anchor: AnchorRect;
  selectedText: string;
  start: number;
  end: number;
}

// AI submenus shared by the right-click selection menu and the per-task AI menu
const TRANSLATE_MENU: AiMenuGroup = {
  id: "translate",
  label: "Translate",
  icon: Languages,
  items: [
    { id: "hinglish_to_english", label: "Hinglish → English", hint: "Hindi/Hinglish to standard English", icon: Languages },
    { id: "english_to_hinglish", label: "English → Hinglish", hint: "English to natural conversational Hinglish", icon: Languages },
  ],
};

const REWRITE_MENU: AiMenuGroup = {
  id: "rewrite",
  label: "Rewrite",
  icon: WandSparkles,
  items: [
    { id: "grammar", label: "Fix grammar & spelling", hint: "Fix typos, tense & sentence flow", icon: CheckCheck },
    { id: "professional", label: "Professional tone", hint: "Formal executive business tone", icon: Briefcase },
    { id: "english_to_simple", label: "Simplify for client", hint: "Easy, crystal clear explanation", icon: Smile },
    { id: "make_short", label: "Make shorter", hint: "Short, concise & punchy", icon: Scissors },
  ],
};

const SELECTION_MENU: AiMenuEntry[] = [
  TRANSLATE_MENU,
  REWRITE_MENU,
  { id: "summarize", label: "Summarize", hint: "Crisp bullet points summary", icon: FileText },
  "divider",
  { id: "convert_to_checkbox", label: "Convert to task", hint: "Turn into a - [ ] task you can tick off", icon: CheckSquare },
  { id: "execute_task", label: "Generate deliverable", hint: "Email draft, template, or code", icon: Sparkles },
];

const taskMenuEntries = (isEmailTask: boolean): AiMenuEntry[] => [
  TRANSLATE_MENU,
  REWRITE_MENU,
  "divider",
  isEmailTask
    ? { id: "execute_task", label: "Draft email", hint: "Full email template with subject & body", icon: Mail }
    : { id: "execute_task", label: "Generate deliverable", hint: "Draft AI solution or template", icon: Sparkles },
];

// Task lines that read like an email job get "Draft email" as their main AI action
const looksLikeEmailTask = (taskText: string) => /email|template|templete/i.test(taskText);

const SEND_TO_TASKS_ACTION: AiMenuAction = {
  id: "send_to_tasks",
  label: "Send to Tasks board",
  hint: "Add this task to the project's Tasks board",
  icon: ListPlus,
};

// Where a picked [[note link]] goes: a range of the raw markdown
type LinkInsertTarget = { from: number; to: number };

// Editor commands, shared by the slash palette and the ribbon so each has one name and one
// behaviour everywhere. "line" commands set the block type of the current line(s), or turn it
// off when the line already has it; "block" commands insert a block on its own line.
interface EditorCommand {
  id: string;
  title: string;
  description: string;
  icon: LucideIcon;
  color: string;
  action: { kind: "line"; prefix: string } | { kind: "block"; before: string; after: string };
}

const EDITOR_COMMANDS: EditorCommand[] = [
  {
    id: "checkbox",
    title: "Checkbox",
    description: "Task you can tick off (- [ ])",
    icon: CheckSquare,
    color: "text-blue-500 bg-blue-50",
    action: { kind: "line", prefix: "- [ ] " },
  },
  {
    id: "email_template",
    title: "Email task",
    description: "Task to draft a client email with AI",
    icon: Mail,
    color: "text-amber-500 bg-amber-50",
    action: { kind: "line", prefix: "- [ ] create email template: " },
  },
  {
    id: "h1",
    title: "Heading 1",
    description: "Big section title (#)",
    icon: Heading1,
    color: "text-blue-500 bg-blue-50",
    action: { kind: "line", prefix: "# " },
  },
  {
    id: "h2",
    title: "Heading 2",
    description: "Medium section heading (##)",
    icon: Heading2,
    color: "text-indigo-500 bg-indigo-50",
    action: { kind: "line", prefix: "## " },
  },
  {
    id: "h3",
    title: "Heading 3",
    description: "Small section heading (###)",
    icon: Heading3,
    color: "text-purple-500 bg-purple-50",
    action: { kind: "line", prefix: "### " },
  },
  {
    id: "bullet",
    title: "Bullet list",
    description: "List of points (- item)",
    icon: List,
    color: "text-emerald-500 bg-emerald-50",
    action: { kind: "line", prefix: "- " },
  },
  {
    id: "numbered",
    title: "Numbered list",
    description: "Ordered list (1. item)",
    icon: ListOrdered,
    color: "text-amber-500 bg-amber-50",
    action: { kind: "line", prefix: "1. " },
  },
  {
    id: "callout",
    title: "Callout",
    description: "Highlighted note (> 💡)",
    icon: Lightbulb,
    color: "text-amber-600 bg-amber-50",
    action: { kind: "line", prefix: "> 💡 " },
  },
  {
    id: "quote",
    title: "Quote",
    description: "Quoted text, e.g. a client statement (>)",
    icon: Quote,
    color: "text-gray-600 bg-gray-100",
    action: { kind: "line", prefix: "> " },
  },
  {
    id: "code",
    title: "Code block",
    description: "Monospace code snippet (```)",
    icon: Code,
    color: "text-cyan-600 bg-cyan-50",
    action: { kind: "block", before: "```\n", after: "\n```" },
  },
  {
    id: "divider",
    title: "Divider",
    description: "Horizontal rule (---)",
    icon: Minus,
    color: "text-gray-400 bg-gray-50",
    action: { kind: "block", before: "\n---\n", after: "" },
  },
  {
    id: "table",
    title: "Table",
    description: "Small two-column table",
    icon: Table,
    color: "text-teal-600 bg-teal-50",
    action: { kind: "block", before: "| Column 1 | Column 2 |\n| --- | --- |\n| ", after: " |  |" },
  },
];

const commandsById = (...ids: string[]) => ids.map((id) => EDITOR_COMMANDS.find((cmd) => cmd.id === id)!);
const [BULLET_COMMAND, NUMBERED_COMMAND, CHECKBOX_COMMAND] = commandsById("bullet", "numbered", "checkbox");

// Block marker a line can start with, after its indentation: heading, task, bullet, numbered
// item, quote or callout
const LINE_MARKER = /^(\s*)(#{1,6}\s+|[-*•]\s*\[[ xX]?\]\s*|[-*•]\s+|\d+[.)]\s+|>\s*(?:(?:💡|🤖|⚠️|📌)\s*)?)?/u;

// Compares markers by kind, so "- [x] " counts as a checkbox and "3. " as a numbered list
const markerKind = (marker: string) =>
  marker.replace(/\s+/g, "").replace(/\[[xX]?\]/, "[]").replace(/^\d+([.)])/, "1$1").replace(/^[*•]/, "-");

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

type TextEdit = { next: string; selection: [number, number] };

// A selection ending just after a line break (a triple-click selects the line with its break)
// ends on the line before
const selectionEndOnLine = (text: string, from: number, to: number) => (to > from && text[to - 1] === "\n" ? to - 1 : to);

// Whether the caret (with nothing selected) still sits after a typed "/filter" starting at slashStart
const caretInSlashCommand = (text: string, slashStart: number, selFrom: number, selTo: number) =>
  selFrom === selTo && selFrom > slashStart && /^\/[a-zA-Z0-9_-]*$/.test(text.slice(slashStart, selFrom));

// The edit an editor command makes to the note. `typed` is the "/filter" text to remove first (slash
// palette). Line commands apply to every line the selection touches.
function commandEdit(
  original: string,
  selFrom: number,
  selTo: number,
  action: EditorCommand["action"],
  typed?: { from: number; to: number }
): TextEdit {
  let text = original;
  let from = selFrom;
  let to = selTo;
  if (typed) {
    const typedFrom = clamp(Math.min(typed.from, typed.to), 0, original.length);
    const typedTo = clamp(Math.max(typed.from, typed.to), 0, original.length);
    text = original.slice(0, typedFrom) + original.slice(typedTo);
    from = typedFrom;
    to = typedFrom;
  }
  to = selectionEndOnLine(text, from, to);
  const lineStart = text.lastIndexOf("\n", from - 1) + 1;
  const nextBreak = text.indexOf("\n", to);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;

  if (action.kind === "block") {
    // Blocks go on their own line, wrapping the selection if there is one
    const { before, after } = action;
    const selected = text.slice(from, to);
    const lead = text.slice(lineStart, from).trim() ? "\n" : "";
    const trail = text.slice(to, lineEnd).trim() ? "\n" : "";
    const start = from + lead.length + before.length;
    return {
      next: text.slice(0, from) + lead + before + selected + after + trail + text.slice(to),
      selection: [start, start + selected.length],
    };
  }

  const { prefix } = action;
  const lines = text.slice(lineStart, lineEnd).split("\n");
  const parsed = lines.map((line) => {
    const [, indent, marker = ""] = line.match(LINE_MARKER)!;
    const rest = line.slice(indent.length);
    // A prefix longer than a marker (the email task) is matched whole
    const hasPrefix = prefix.length > marker.length && rest.startsWith(prefix);
    return {
      indent,
      body: rest.slice(hasPrefix ? prefix.length : marker.length),
      same: hasPrefix || (marker !== "" && markerKind(marker) === markerKind(prefix)),
    };
  });
  // The first line decides: when it already has this block type, the command turns it off.
  // Lists keep their nesting; headings and quotes start at the margin. Numbered lists count up.
  const turnOff = parsed[0].same;
  const keepIndent = turnOff || /^[-*•\d]/.test(prefix);
  let number = 0;
  const newLines = parsed.map(({ indent, body }, idx) => {
    if (lines.length > 1 && !lines[idx].trim()) return lines[idx];
    const linePrefix = turnOff ? "" : /^\d/.test(prefix) ? prefix.replace(/^\d+/, String(++number)) : prefix;
    return (keepIndent ? indent : "") + linePrefix + body;
  });
  const replacement = newLines.join("\n");
  const next = text.slice(0, lineStart) + replacement + text.slice(lineEnd);
  if (lines.length > 1) return { next, selection: [lineStart, lineStart + replacement.length] };

  // One line: keep the caret on the same text
  const oldLead = lines[0].length - parsed[0].body.length;
  const newLead = newLines[0].length - parsed[0].body.length;
  const map = (pos: number) => lineStart + clamp(pos - lineStart - oldLead + newLead, newLead, newLines[0].length);
  return { next, selection: [map(from), map(to)] };
}

// ---------------------------------------------------------------------------------------------
// List editing: Enter, Tab / Shift+Tab, Backspace and numbering, as pure text transforms. Items
// and their nesting levels are read with the editor's list model (parseListItem / ListScanner).

type TextChange = { from: number; to: number; insert: string };

interface ListLineInfo extends ListLine {
  fence: number; // a fenced code line's opening fence line, else -1
}

const leadingSpace = (line: string) => /^[ \t]*/.exec(line)![0];

// Fenced code is found at any indent here (CommonMark allows it inside list items), so code is
// never taken for list items
function analyzeLines(lines: string[]): ListLineInfo[] {
  const scanner = new ListScanner();
  let fence = -1;
  return lines.map((text, i) => {
    const line = scanner.next(text);
    if (line.kind === "fence") fence = i;
    return { ...line, fence: line.kind === "fence" || line.kind === "code" ? fence : -1 };
  });
}

// Where a list ends: a line that isn't part of one (CommonMark: text at the margin, or code fenced at the margin)
const endsList = (info: ListLineInfo, line: string) =>
  info.kind === "text" || (info.kind === "fence" && !leadingSpace(line));

const lineIndexAt = (text: string, pos: number) => {
  let count = 0;
  for (let i = text.indexOf("\n"); i !== -1 && i < pos; i = text.indexOf("\n", i + 1)) count++;
  return count;
};

const lineStarts = (lines: string[]) => {
  const starts: number[] = [];
  let pos = 0;
  for (const line of lines) {
    starts.push(pos);
    pos += line.length + 1;
  }
  return starts;
};

// Applies sorted, non-overlapping changes. A position after a change moves with the text after
// it; one inside a replaced range stays within the replacement.
function applyChanges(text: string, changes: TextChange[], selection: [number, number]): TextEdit {
  let next = "";
  let last = 0;
  for (const change of changes) {
    next += text.slice(last, change.from) + change.insert;
    last = change.to;
  }
  next += text.slice(last);
  const map = (pos: number) => {
    let delta = 0;
    for (const change of changes) {
      if (pos <= change.from) break;
      if (pos >= change.to) {
        delta += change.insert.length - (change.to - change.from);
        continue;
      }
      return change.from + delta + Math.min(pos - change.from, change.insert.length);
    }
    return pos + delta;
  };
  return { next, selection: [map(selection[0]), map(selection[1])] };
}

// The lines after item i that move with it: its children, and text and code indented under it
function subtreeEnd(lines: string[], info: ListLineInfo[], i: number) {
  const { level, item } = info[i];
  let end = i + 1;
  for (let j = i + 1; j < lines.length; j++) {
    const line = info[j];
    if (line.kind === "blank") continue;
    const belongs =
      line.kind === "item"
        ? line.level > level
        : line.kind === "code"
          ? line.fence > i
          : (line.kind === "continuation" || line.kind === "fence") && indentWidth(leadingSpace(lines[j])) > item!.width;
    if (!belongs) break;
    end = j + 1;
  }
  return end;
}

// Tab / Shift+Tab with the selection starting on a list item: each item the selection touches moves
// one level deeper / up, with everything under it. An item goes at most one level deeper than the
// item above it; a top-level item can't go up (only loses stray indentation). A moved numbered item
// is numbered 1, and renumberLists then gives it its place in its new list. null when the
// selection doesn't start on a list item.
function listIndentEdit(text: string, selFrom: number, selTo: number, outdent: boolean): TextEdit | null {
  const lines = text.split("\n");
  const info = analyzeLines(lines);
  const first = lineIndexAt(text, selFrom);
  const last = lineIndexAt(text, selectionEndOnLine(text, selFrom, selTo));
  if (info[first].kind !== "item") return null;

  // Levels and indents as the earlier moves leave them
  const levels = info.map((line) => line.level);
  const indents = lines.map(leadingSpace);
  const starts = lineStarts(lines);
  const changes: TextChange[] = [];
  // Replaces line j's indent (and, given digits, a numbered item's number). Each line moves once.
  const setIndent = (j: number, indent: string, digits?: string) => {
    const cut = digits === undefined ? indents[j].length : info[j].item!.numberTo;
    changes.push({ from: starts[j], to: starts[j] + cut, insert: indent + (digits ?? "") });
    indents[j] = indent;
  };
  // Nearest item above line i, not crossing the start of its list
  const itemAbove = (i: number, accept: (level: number) => boolean) => {
    for (let k = i - 1; k >= 0; k--) {
      if (endsList(info[k], lines[k])) return -1;
      if (info[k].kind === "item" && accept(levels[k])) return k;
    }
    return -1;
  };

  for (let i = first, end = first; i <= last; i++) {
    if (info[i].kind !== "item" || i < end) continue;
    end = subtreeEnd(lines, info, i);
    const item = info[i].item!;
    const level = levels[i];
    let indent: string;
    if (outdent) {
      if (level === 0) {
        if (!indents[i]) continue;
        indent = "";
      } else {
        // Its parent's indent: it becomes the parent's next sibling
        const parent = itemAbove(i, (l) => l === level - 1);
        if (parent < 0) continue;
        indent = indents[parent];
      }
    } else {
      const above = itemAbove(i, () => true);
      if (above < 0 || levels[above] < level) continue;
      // Line up with its sibling-to-be, else indent to the new parent's text column (as moved so far)
      const near = itemAbove(i, (l) => l <= level + 1);
      if (near < 0) continue;
      const parent = info[near].item!;
      indent =
        levels[near] === level + 1
          ? indents[near]
          : " ".repeat(indentWidth(indents[near]) + parent.childColumn - parent.width);
    }
    const delta = indentWidth(indent) - indentWidth(indents[i]);
    setIndent(i, indent, item.ordered ? "1" : undefined);
    levels[i] += outdent ? -1 : 1;
    for (let j = i + 1; j < end; j++) {
      if (!lines[j].trim()) continue;
      setIndent(j, " ".repeat(Math.max(0, indentWidth(indents[j]) + delta)));
      if (info[j].kind === "item") levels[j] += outdent ? -1 : 1;
    }
  }
  if (!changes.length) return { next: text, selection: [selFrom, selTo] };
  return applyChanges(text, changes, [selFrom, selTo]);
}

// Enter in a list item's text: the text after the caret becomes the next item at the same level
// (a new task is unticked, a number counts on). Enter on an empty item moves it up a level, or at
// the top level removes its marker and leaves an empty line. Every marker (bullet, number,
// checkbox) is drawn in the gutter, so a caret before it counts as at the start of the text. null
// when it isn't a list item's Enter.
function listEnterEdit(text: string, selFrom: number, selTo: number): TextEdit | null {
  const lines = text.split("\n");
  const index = lineIndexAt(text, selFrom);
  const info = analyzeLines(lines)[index];
  if (info.kind !== "item") return null;
  const item = info.item!;
  const lineText = lines[index];
  const lineStart = text.lastIndexOf("\n", selFrom - 1) + 1;
  const offset = Math.max(selFrom - lineStart, item.textStart);
  if (selFrom === selTo && !lineText.slice(item.textStart).trim()) {
    if (info.level > 0) return listIndentEdit(text, selFrom, selTo, true);
    return { next: text.slice(0, lineStart) + text.slice(lineStart + lineText.length), selection: [lineStart, lineStart] };
  }
  const marker = item.task
    ? "- [ ] "
    : item.ordered
      ? `${item.number + 1}${item.delimiter} `
      : `${item.bullet === "•" ? "-" : item.bullet} `;
  const insert = `\n${item.indent}${marker}`;
  const from = lineStart + offset;
  const to = Math.max(from, selTo);
  const caret = from + insert.length;
  return { next: text.slice(0, from) + insert + text.slice(to), selection: [caret, caret] };
}

// Backspace with the caret at the very start of an item's text: a nested item moves up a level, a
// top-level one loses its marker and keeps its text. The line is never joined to the one above
// (a second Backspace does that). null when the caret isn't there.
function listBackspaceEdit(text: string, selFrom: number, selTo: number): TextEdit | null {
  if (selFrom !== selTo) return null;
  const lines = text.split("\n");
  const index = lineIndexAt(text, selFrom);
  const info = analyzeLines(lines)[index];
  if (info.kind !== "item") return null;
  const item = info.item!;
  const lineStart = text.lastIndexOf("\n", selFrom - 1) + 1;
  const offset = selFrom - lineStart;
  if (offset > item.textStart) return null;
  if (info.level > 0) return listIndentEdit(text, selFrom, selTo, true);
  return {
    next: text.slice(0, lineStart) + lines[index].slice(item.textStart) + text.slice(lineStart + lines[index].length),
    selection: [lineStart, lineStart],
  };
}

// Shortcuts typed at the start of a line (after any indent) and turned into a block by the space
// after them. "- ", "1. ", "1) ", "# " and "> " need none: they already are Markdown.
const SPACE_SHORTCUTS: Record<string, string> = {
  "*": "- ",
  "[]": "- [ ] ",
  "[ ]": "- [ ] ",
  "[x]": "- [x] ",
  "[X]": "- [x] ",
  "/--checkbox": "- [ ] ",
  "/checkbox": "- [ ] ",
  "/task": "- [ ] ",
};

// The edit a space shortcut makes when `text` is `previous` with one space typed before `caret`,
// or null. Works from the typed text rather than the key, as phone keyboards send no key event
// for the space bar. Never inside fenced code.
function spaceShortcutEdit(previous: string, text: string, caret: number): TextEdit | null {
  if (text.length !== previous.length + 1 || caret < 1 || text[caret - 1] !== " ") return null;
  const lineStart = text.lastIndexOf("\n", caret - 2) + 1;
  const typed = text.slice(lineStart, caret - 1);
  const indent = leadingSpace(typed);
  const replacement = SPACE_SHORTCUTS[typed.slice(indent.length)];
  if (!replacement) return null;
  if (text.slice(0, caret - 1) + text.slice(caret) !== previous) return null;
  const lines = text.split("\n");
  const kind = analyzeLines(lines)[lineIndexAt(text, lineStart)].kind;
  if (kind === "code" || kind === "fence") return null;
  const next = text.slice(0, lineStart) + indent + replacement + text.slice(caret);
  const at = lineStart + indent.length + replacement.length;
  return { next, selection: [at, at] };
}

// Cheap test run on every edit: false when the edit can't have changed how any list is numbered,
// e.g. typing in an item's text or an ordinary line, so most keystrokes skip renumbering
function listEditMayRenumber(previous: string, text: string) {
  if (previous === text) return false;
  const max = Math.min(previous.length, text.length);
  let p = 0;
  while (p < max && previous.charCodeAt(p) === text.charCodeAt(p)) p++;
  let s = 0;
  while (s < max - p && previous.charCodeAt(previous.length - 1 - s) === text.charCodeAt(text.length - 1 - s)) s++;
  const oldEnd = previous.length - s;
  const newEnd = text.length - s;
  if (previous.slice(p, oldEnd).includes("\n") || text.slice(p, newEnd).includes("\n")) return true;
  // One line changed: the same line in both texts
  const lineStart = text.lastIndexOf("\n", p - 1) + 1;
  const lineEnd = (t: string, from: number) => {
    const at = t.indexOf("\n", from);
    return at === -1 ? t.length : at;
  };
  const oldLine = previous.slice(lineStart, lineEnd(previous, oldEnd));
  const newLine = text.slice(lineStart, lineEnd(text, newEnd));
  const oldItem = parseListItem(oldLine);
  const newItem = parseListItem(newLine);
  if (oldItem || newItem) {
    // Typing in an item's text leaves its marker, and so the numbering, alone
    return !(oldItem && newItem && p - lineStart >= oldItem.textStart && p - lineStart >= newItem.textStart);
  }
  // Other lines matter when they turn blank / not, indented / not (ending a list or not), or into a fence
  const shape = (line: string) =>
    !line.trim() ? "blank" : /^[ \t]*(```|~~~)/.test(line) ? "fence" : /^[ \t]/.test(line) ? "indented" : "text";
  return shape(oldLine) !== shape(newLine);
}

interface NumberedList {
  index: number;
  start: number;
  delimiter: string;
  items: number[]; // line indexes
  blankAfter: boolean; // a blank line came after its last item's content
}

// Splits the numbered items into lists (rules at renumberLists). startOf gives a new list's start
// number from its first item's line.
function numberedLists(lines: string[], info: ListLineInfo[], startOf: (line: number) => number) {
  const lists: NumberedList[] = [];
  const listOf = new Int32Array(lines.length).fill(-1);
  // Per level: the open numbered list, or "bullets" while that level holds bullets / tasks
  let open: (NumberedList | "bullets")[] = [];
  const markBlank = (blank: boolean, upTo = open.length) => {
    for (let l = 0; l < upTo; l++) {
      const list = open[l];
      if (list !== "bullets") list.blankAfter = blank;
    }
  };
  info.forEach((line, j) => {
    if (endsList(line, lines[j])) {
      open = [];
    } else if (line.kind === "blank") {
      markBlank(true);
    } else if (line.kind === "continuation") {
      markBlank(false);
    } else if (line.kind === "item") {
      const item = line.item!;
      const level = line.level;
      open.length = Math.min(open.length, level + 1);
      // Content under an item continues the lists above it
      markBlank(false, level);
      const current = open[level];
      if (!item.ordered) {
        open[level] = "bullets";
        return;
      }
      let list: NumberedList;
      if (
        current &&
        current !== "bullets" &&
        current.delimiter === item.delimiter &&
        !(current.blankAfter && item.number <= current.start)
      ) {
        list = current;
        list.items.push(j);
        list.blankAfter = false;
      } else {
        list = { index: lists.length, start: startOf(j), delimiter: item.delimiter, items: [j], blankAfter: false };
        lists.push(list);
        open[level] = list;
      }
      listOf[j] = list.index;
    }
  });
  return { lists, listOf };
}

const MAX_LIST_NUMBER = 999999999;

// Keeps numbered lists counting 1, 2, 3... after an edit. A list is a run of numbered items at one
// nesting level under one parent, with one delimiter ("1." or "1)", which is kept). An item of
// another kind or delimiter at that level ends it, as does the end of the whole list (a line at
// the margin that isn't an item). A nested list counts on its own and restarts under each parent;
// the parent continues its count after it.
//
// Blank lines: CommonMark keeps items separated by blank lines one ("loose") list. Here that holds
// unless the item after the blank line is numbered no higher than the list's start: "1. a / blank /
// 3. b" is one list and becomes 1, 2 (an item deleted from a loose list renumbers the rest), but
// "1. a / blank / 1. b" is two lists, so a new list typed a line below an old one starts at 1
// instead of continuing it.
//
// A list keeps the number its first item starts at (a list started at 5 counts 5, 6, 7). With the
// text from before the edit (`previous`), only the lists next to the changed lines are renumbered,
// and stale start numbers are told from deliberate ones: when the first items of a list were
// deleted, it starts where the old list started; when a line put into a top-level list splits it,
// the lower part keeps counting from its own first number. Lines that were fenced code before the
// edit, and lines that aren't numbered items, are never changed. Running it again changes nothing.
function renumberLists(text: string, selection: [number, number], previous?: string): TextEdit {
  const unchanged: TextEdit = { next: text, selection };
  if (previous !== undefined && !listEditMayRenumber(previous, text)) return unchanged;
  const lines = text.split("\n");
  const info = analyzeLines(lines);
  if (!info.some((line) => line.item?.ordered)) return unchanged;

  // Lines the edit changed, as a line-level diff: lines before changedFrom and from changedTo on are
  // the old lines from 0 and from oldChangedTo on
  let changedFrom = 0;
  let changedTo = lines.length;
  let oldChangedTo = 0;
  let old: { info: ListLineInfo[]; lists: NumberedList[]; listOf: Int32Array } | null = null;
  if (previous !== undefined) {
    const oldLines = previous.split("\n");
    while (changedFrom < lines.length && changedFrom < oldLines.length && lines[changedFrom] === oldLines[changedFrom]) {
      changedFrom++;
    }
    let same = 0;
    while (
      same < lines.length - changedFrom &&
      same < oldLines.length - changedFrom &&
      lines[lines.length - 1 - same] === oldLines[oldLines.length - 1 - same]
    ) {
      same++;
    }
    changedTo = lines.length - same;
    oldChangedTo = oldLines.length - same;
    const oldInfo = analyzeLines(oldLines);
    old = { info: oldInfo, ...numberedLists(oldLines, oldInfo, (j) => oldInfo[j].item!.number) };
  }
  const oldIndex = (j: number) => (!old ? j : j < changedFrom ? j : j >= changedTo ? j - changedTo + oldChangedTo : -1);
  const oldUnchanged = (k: number) => k < changedFrom || k >= oldChangedTo;

  const startOf = (j: number) => {
    const number = info[j].item!.number;
    const k = oldIndex(j);
    if (!old || k < 0 || old.listOf[k] < 0) return number;
    const list = old.lists[old.listOf[k]];
    if (list.items[0] === k) return number;
    const split = list.items.some((other) => other < k && oldUnchanged(other));
    return split && info[j].level === 0 ? number : list.start;
  };
  const { lists } = numberedLists(lines, info, startOf);

  // Lists in scope: with `previous`, those in a list block touching the changed lines or the
  // lines either side of them
  let inScope: (list: NumberedList) => boolean = () => true;
  if (old) {
    const block = new Int32Array(lines.length).fill(-1);
    let current = -1;
    let count = 0;
    info.forEach((line, j) => {
      if (endsList(line, lines[j])) current = -1;
      else if (line.kind === "item" && current < 0) current = count++;
      block[j] = current;
    });
    const touched = new Set<number>();
    for (let j = Math.max(0, changedFrom - 1); j <= Math.min(lines.length - 1, changedTo); j++) {
      if (block[j] >= 0) touched.add(block[j]);
    }
    inScope = (list) => touched.has(block[list.items[0]]);
  }

  const starts = lineStarts(lines);
  const changes: TextChange[] = [];
  for (const list of lists) {
    if (!inScope(list)) continue;
    list.items.forEach((j, n) => {
      const k = oldIndex(j);
      if (old && k >= 0 && (old.info[k].kind === "code" || old.info[k].kind === "fence")) return;
      const item = info[j].item!;
      const number = list.start + n;
      if (number > MAX_LIST_NUMBER) return;
      const digits = lines[j].slice(item.numberFrom, item.numberTo);
      let wanted = String(number);
      if (digits.length > wanted.length && digits[0] === "0") wanted = wanted.padStart(digits.length, "0");
      if (wanted !== digits) {
        changes.push({ from: starts[j] + item.numberFrom, to: starts[j] + item.numberTo, insert: wanted });
      }
    });
  }
  if (!changes.length) return unchanged;
  changes.sort((a, b) => a.from - b.from);
  return applyChanges(text, changes, selection);
}

// The selection without its leading and trailing whitespace (line breaks included)
function trimRange(text: string, start: number, end: number): [number, number] {
  let from = start;
  let to = end;
  while (from < to && /\s/.test(text[from])) from++;
  while (to > from && /\s/.test(text[to - 1])) to--;
  return [from, to];
}

// "Convert to task" on a selection. Words selected from the middle of a line become a task where
// they are; otherwise each non-empty line the selection touches becomes its own task, keeping its
// indent and leaving lines that already are tasks alone. `count` is how many lines changed.
function tasksEdit(text: string, start: number, end: number): { next: string; count: number } {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const nextBreak = text.indexOf("\n", end);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  const block = text.slice(lineStart, lineEnd);
  const contentStart = lineStart + block.match(LINE_MARKER)![0].length;
  if (!block.includes("\n") && start < end && start > contentStart) {
    return { next: `${text.slice(0, start)}- [ ] ${text.slice(start)}`, count: 1 };
  }
  let count = 0;
  const lines = block.split("\n").map((line) => {
    if (!line.trim() || MD_TASK_PREFIX.test(line)) return line;
    const [, indent, marker = ""] = line.match(LINE_MARKER)!;
    count++;
    return `${indent}- [ ] ${line.slice(indent.length + marker.length)}`;
  });
  return { next: text.slice(0, lineStart) + lines.join("\n") + text.slice(lineEnd), count };
}

// Puts an AI result where `original` was selected, in a note that may have changed meanwhile: at the
// same range if it still holds that text, else at its only occurrence. null when it's gone or ambiguous.
function replaceSelection(
  text: string,
  start: number,
  end: number,
  original: string,
  replacement: string
): { next: string; start: number } | null {
  const at = text.slice(start, end) === original ? start : text.indexOf(original);
  if (at !== start && (at === -1 || text.indexOf(original, at + 1) !== -1)) return null;
  return { next: text.slice(0, at) + replacement + text.slice(at + original.length), start: at };
}

// Index of the task line with this label: lineIndex while it still holds it, else wherever the task
// moved to (the note may have been edited since), or -1 when it's gone
function findTaskLine(lines: string[], lineIndex: number, label: string): number {
  const labelAt = (idx: number) => {
    const task = lines[idx]?.match(MD_TASK_PREFIX);
    return task ? lines[idx].slice(task[0].length).trim() : null;
  };
  return labelAt(lineIndex) === label ? lineIndex : lines.findIndex((_, idx) => labelAt(idx) === label);
}

// Inline formats for the ribbon and the selection toolbar (shortcuts are handled in handleEditorKeyDown)
const FORMATS = {
  bold: { label: "Bold", shortcut: "Mod+B", icon: Bold, marker: "**" },
  italic: { label: "Italic", shortcut: "Mod+I", icon: Italic, marker: "*" },
  strike: { label: "Strikethrough", shortcut: "Mod+Shift+X", icon: Strikethrough, marker: "~~" },
  highlight: { label: "Highlight", shortcut: "Mod+Shift+H", icon: Highlighter, marker: "==" },
  code: { label: "Inline code", shortcut: "Mod+Shift+C", icon: Code, marker: "`" },
};
const RIBBON_FORMATS = [FORMATS.bold, FORMATS.italic, FORMATS.strike, FORMATS.highlight];
const BUBBLE_FORMATS = [FORMATS.bold, FORMATS.italic, FORMATS.code, FORMATS.highlight];

// Phone sizes follow the mobile size standard (globals.css): tap targets at least 44px square
const RIBBON_BUTTON =
  "shrink-0 inline-flex items-center justify-center gap-1 p-1.5 max-md:min-w-11 max-md:min-h-11 rounded max-md:rounded-lg text-gray-700 hover:bg-gray-200 active:bg-gray-200 transition cursor-pointer disabled:opacity-30 disabled:hover:bg-transparent";
const RIBBON_DIVIDER = "w-px h-4 max-md:h-6 bg-gray-300 mx-0.5 sm:mx-1 max-md:mx-0 shrink-0";
// Icon buttons in the phone note header: 44px
const PHONE_HEADER_BUTTON =
  "shrink-0 h-11 w-11 flex items-center justify-center rounded-full text-gray-700 hover:bg-gray-100 active:bg-gray-200 transition cursor-pointer";
const BUBBLE_BUTTON =
  "inline-flex items-center justify-center gap-1 p-1.5 max-md:min-w-11 max-md:min-h-11 rounded-md hover:bg-blue-50 hover:text-[#3B82F6] transition cursor-pointer disabled:opacity-50";

// Tailwind's md breakpoint: below it the slash palette is a bottom sheet
const WIDE_SCREEN = "(min-width: 48rem)";

// mousedown's default moves focus: skipping it keeps the editor (and a phone's keyboard) focused
// while a toolbar button or menu item is pressed
const keepEditorFocus = (e: React.MouseEvent) => e.preventDefault();

// Places a fixed element beside an anchor rect: on the preferred side, on the other side when
// that has no room, and clamped to the visible viewport (which leaves out a phone's on-screen
// keyboard). Written straight to the DOM before paint.
function placePopover(
  el: HTMLElement,
  anchor: AnchorRect,
  side: "above" | "below",
  align: "start" | "center" | "end",
  gap = 8
) {
  const margin = 8;
  const vv = window.visualViewport;
  const view = vv
    ? { left: vv.offsetLeft, top: vv.offsetTop, right: vv.offsetLeft + vv.width, bottom: vv.offsetTop + vv.height }
    : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  // Measure from the corner: left unset, a fixed box sits at its in-flow spot and stretches to the remaining width
  el.style.left = "0px";
  el.style.top = "0px";
  const { width, height } = el.getBoundingClientRect();
  const above = anchor.top - gap - height;
  const below = anchor.bottom + gap;
  const fitsAbove = above >= view.top + margin;
  const fitsBelow = below + height <= view.bottom - margin;
  const top = side === "above" ? (fitsAbove || !fitsBelow ? above : below) : fitsBelow || !fitsAbove ? below : above;
  const left =
    align === "start" ? anchor.left : align === "end" ? anchor.right - width : (anchor.left + anchor.right) / 2 - width / 2;
  el.style.top = `${clamp(top, view.top + margin, view.bottom - height - margin)}px`;
  el.style.left = `${clamp(left, view.left + margin, view.right - width - margin)}px`;
}

// Fixed layer below an anchor rect, portaled to <body> so no scrolling or clipped container cuts
// it off. Closes on a press outside it, Escape, or a scroll outside it. Presses on `ignore` (its
// trigger, as an element or a viewport rect) are left to the trigger, so the trigger can toggle it.
// Pressing inside keeps focus where it was, so a phone keyboard stays up; a resize (the keyboard
// opening or closing) re-places the layer instead of closing it.
function FloatingLayer({
  anchor,
  align = "start",
  gap = 6,
  ignore,
  onClose,
  children,
}: {
  anchor: AnchorRect;
  align?: "start" | "end";
  gap?: number;
  ignore?: Element | AnchorRect;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const onCloseRef = React.useRef(onClose);
  React.useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });

  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => placePopover(el, anchor, "below", align, gap);
    place();
    // Re-place when the content changes size (e.g. an AI submenu opening inline) or the viewport does
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [anchor, align, gap]);

  React.useEffect(() => {
    const close = () => onCloseRef.current();
    const onTrigger = (e: Event) => {
      if (!ignore) return false;
      if (ignore instanceof Element) return e.target instanceof Node && ignore.contains(e.target);
      return (
        e instanceof PointerEvent &&
        e.clientX >= ignore.left &&
        e.clientX <= ignore.right &&
        e.clientY >= ignore.top &&
        e.clientY <= ignore.bottom
      );
    };
    const closeIfOutside = (e: Event) => {
      if ((e.target instanceof Node && ref.current?.contains(e.target)) || onTrigger(e)) return;
      close();
    };
    const closeOnEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("pointerdown", closeIfOutside, true);
    window.addEventListener("scroll", closeIfOutside, true);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", closeIfOutside, true);
      window.removeEventListener("scroll", closeIfOutside, true);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [ignore]);

  return createPortal(
    // Capture phase: AiActionMenu stops mousedown from bubbling
    <div
      ref={ref}
      onMouseDownCapture={keepEditorFocus}
      className="fixed left-0 top-0 z-50 w-max max-w-[calc(100vw-16px)]"
    >
      {children}
    </div>,
    document.body
  );
}

interface PopupMenuItem {
  id: string;
  label: string;
  icon: LucideIcon;
  danger?: boolean;
}
type PopupMenuEntry = PopupMenuItem | "divider";
type RibbonMenuId = "heading" | "insert" | "more";

// Ribbon menus list editor commands, under the same names as the slash palette
const commandMenu = (commands: EditorCommand[]): PopupMenuEntry[] =>
  commands.map(({ id, title, icon }) => ({ id, label: title, icon }));
const HEADING_MENU = commandMenu(commandsById("h1", "h2", "h3"));
const INSERT_MENU = commandMenu(commandsById("quote", "callout", "code", "divider", "table"));
const MORE_MENU: PopupMenuEntry[] = [
  { id: "copy", label: "Copy as Markdown", icon: Copy },
  { id: "download", label: "Download .md", icon: Download },
  { id: "export", label: "Export & Print", icon: Printer },
  "divider",
  { id: "delete", label: "Delete note", icon: Trash2, danger: true },
];

// Dropdown for the ribbon and header menus, under its trigger. Arrow keys, Home and End move
// between items; Escape closes it and returns focus to the trigger.
function PopupMenu({
  trigger,
  entries,
  align = "start",
  autoFocus,
  onSelect,
  onClose,
}: {
  trigger: HTMLElement;
  entries: PopupMenuEntry[];
  align?: "start" | "end";
  // Opened from the keyboard: focus the first item
  autoFocus: boolean;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const menuRef = React.useRef<HTMLDivElement>(null);
  const [anchor] = React.useState(() => trigger.getBoundingClientRect());

  React.useEffect(() => {
    if (autoFocus) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [autoFocus]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const current = items.indexOf(document.activeElement as HTMLElement);
    const focusAt = (index: number) => {
      e.preventDefault();
      items[(index + items.length) % items.length]?.focus();
    };
    if (e.key === "ArrowDown") focusAt(current + 1);
    else if (e.key === "ArrowUp") focusAt(current < 0 ? -1 : current - 1);
    else if (e.key === "Home") focusAt(0);
    else if (e.key === "End") focusAt(-1);
    else if (e.key === "Escape") trigger.focus();
    else if (e.key === "Tab") onClose();
  };

  return (
    <FloatingLayer anchor={anchor} align={align} ignore={trigger} onClose={onClose}>
      <div
        ref={menuRef}
        role="menu"
        onKeyDown={handleKeyDown}
        className="min-w-44 bg-white rounded-xl border-2 border-gray-200 shadow-xl p-1 select-none"
      >
        {entries.map((entry, idx) =>
          entry === "divider" ? (
            <div key={`divider-${idx}`} className="my-1 h-px bg-gray-100" />
          ) : (
            <button
              key={entry.id}
              type="button"
              role="menuitem"
              onClick={() => {
                onClose();
                onSelect(entry.id);
              }}
              className={cn(
                "w-full flex items-center gap-2 px-2 py-1.5 max-md:min-h-11 max-md:px-3 max-md:text-sm rounded-md text-left text-xs font-semibold outline-none transition cursor-pointer",
                entry.danger
                  ? "text-red-600 hover:bg-red-50 focus-visible:bg-red-50"
                  : "text-gray-700 hover:bg-blue-50 hover:text-[#3B82F6] focus-visible:bg-blue-50 focus-visible:text-[#3B82F6]"
              )}
            >
              <entry.icon className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{entry.label}</span>
            </button>
          )
        )}
      </div>
    </FloatingLayer>
  );
}

interface NoteFields {
  title: string;
  content: string;
  description: string | null;
  tags: string | null;
  isPinned: boolean;
}

const noteFields = (n: { title: string; content: string; description?: string | null; tags?: string | null; isPinned: boolean }): NoteFields => ({
  title: n.title.trim() || "Untitled Note",
  content: n.content,
  description: n.description?.trim() || null,
  tags: n.tags?.trim() || null,
  isPinned: n.isPinned,
});

const sameNoteFields = (a: NoteFields, b: NoteFields) =>
  a.title === b.title && a.content === b.content && a.description === b.description && a.tags === b.tags && a.isPinned === b.isPinned;


export function NotepadModule({
  projectId,
  notes,
  tasks = [],
  onTasksChange,
  onNavigateToTab,
  controllerRef,
  onOpenNoteChange,
  onFullScreenChange,
  onOpenNotesSwitcher,
}: NotepadModuleProps) {
  // Reopen what the user last had open in this project: a note that still exists, or the
  // Daily Brief (also the default, since it's the first item in every project)
  const [isDailyBriefOpen, setIsDailyBriefOpen] = React.useState(() => {
    const lastNoteId = getLastNoteId(projectId);
    return !lastNoteId || lastNoteId === DAILY_BRIEF_ID || !notes.some((n) => n.id === lastNoteId);
  });
  const [activeNoteId, setActiveNoteId] = React.useState<string | null>(() => {
    const lastNoteId = getLastNoteId(projectId);
    if (lastNoteId && notes.some((n) => n.id === lastNoteId)) return lastNoteId;
    return notes.length > 0 ? notes[0].id : null;
  });
  const isDailyBriefOpenRef = React.useRef(isDailyBriefOpen);
  // Notes (or the Daily Brief) left by following a [[link]], for the "Back to ..." button
  const [linkBackStack, setLinkBackStack] = React.useState<string[]>([]);
  const [linkPicker, setLinkPicker] = React.useState<{
    anchor: PickerAnchor;
    target: LinkInsertTarget;
    initialQuery?: string;
  } | null>(null);
  React.useEffect(() => {
    isDailyBriefOpenRef.current = isDailyBriefOpen;
  }, [isDailyBriefOpen]);
  const [currentTitle, setCurrentTitle] = React.useState("");
  const [currentContent, setCurrentContent] = React.useState("");
  const [currentDescription, setCurrentDescription] = React.useState<string | null>(null);
  const [currentTags, setCurrentTags] = React.useState("");
  const [isPinned, setIsPinned] = React.useState(false);
  const [saveStatus, setSaveStatus] = React.useState<"saved" | "saving" | "unsaved">("saved");
  const [searchNotes, setSearchNotes] = React.useState("");
  const [mobileView, setMobileView] = React.useState<"list" | "editor">(
    isDailyBriefOpen || notes.length > 0 ? "editor" : "list"
  );

  // Phones get a full-screen editor: a one-row header, the formatting toolbar at the bottom (kept
  // above the on-screen keyboard), no footer, and the workspace header hidden while a note is open
  const isPhone = useIsPhone();
  const isPhoneNoteOpen = isPhone && mobileView === "editor" && !isDailyBriefOpen && activeNoteId !== null;
  const keyboardInset = useKeyboardInset(isPhoneNoteOpen);
  React.useEffect(() => {
    onFullScreenChange?.(isPhoneNoteOpen);
  }, [isPhoneNoteOpen, onFullScreenChange]);
  React.useEffect(() => () => onFullScreenChange?.(false), [onFullScreenChange]);

  // Notes and daily briefs are read from and written to the local database (synced in the background)
  const { store } = useLocalData();

  // Daily Brief: index of days with a brief (null while loading), shared by the list card and the panel
  const todayKey = useTodayKey();
  const briefIndex: DailyBriefSummary[] | null = useBriefIndex(projectId) ?? null;

  // Normalized titles that a [[link]] can resolve to
  const linkTitles = React.useMemo(
    () => new Set(notes.filter((n) => !isDefaultNoteTitle(n.title)).map((n) => normalizeNoteTitle(n.title))),
    [notes]
  );

  const handleOpenDailyBrief = () => {
    setIsDailyBriefOpen(true);
    setMobileView("editor");
  };

  // Multi-tier AI description generation tracking (15 words -> tier 1, 30 words -> tier 2, 50 words -> tier 3)
  const noteDescTiersRef = React.useRef<{ [noteId: string]: number }>({});
  const descAiTimeoutRef = React.useRef<NodeJS.Timeout | null>(null);
  const isGeneratingDescRef = React.useRef(false);
  const latestDescriptionRef = React.useRef<string | null>(null);
  // Titles the AI wrote this session, so later tiers may refine them without touching user-typed titles
  const aiTitlesRef = React.useRef<{ [noteId: string]: string }>({});
  const [isGeneratingTitle, setIsGeneratingTitle] = React.useState(false);

  // Latest props for async callbacks and the unmount flush, which would otherwise see stale closures
  const notesRef = React.useRef(notes);
  React.useEffect(() => {
    notesRef.current = notes;
  });

  // The open note as last loaded into or saved from this editor. A database copy that differs
  // from it came from elsewhere (another device, a link rewrite) and is shown if the editor has
  // no unsaved changes. Copies older than this editor's last write are stale reads and ignored.
  const persistedNoteRef = React.useRef<NoteFields | null>(null);
  const lastLocalWriteAtRef = React.useRef("");
  const markOpenNoteWritten = (fields: Partial<NoteFields>) => {
    if (persistedNoteRef.current) persistedNoteRef.current = { ...persistedNoteRef.current, ...fields };
    lastLocalWriteAtRef.current = new Date().toISOString();
  };

  // Undo / Redo history stack tracking
  const [history, setHistory] = React.useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = React.useState<number>(-1);
  const historyRef = React.useRef<string[]>([]);
  const historyIndexRef = React.useRef<number>(-1);
  const typingTimerRef = React.useRef<NodeJS.Timeout | null>(null);
  // The selection to restore once the editor shows an edit made by applyNoteEdit
  const pendingSelectionRef = React.useRef<{ content: string; selection: [number, number] } | null>(null);

  // Slash Command Menu State (Notion Style)
  const [slashMenu, setSlashMenu] = React.useState<SlashMenuState | null>(null);

  // Floating Selection Bubble Toolbar State
  const [bubbleToolbar, setBubbleToolbar] = React.useState<FloatingBubbleState | null>(null);

  // Context Menu State for Right-Click AI on selected text
  const [contextMenu, setContextMenu] = React.useState<ContextMenuState | null>(null);
  const [isAiProcessingSelection, setIsAiProcessingSelection] = React.useState(false);
  const [activeAiAction, setActiveAiAction] = React.useState<string | null>(null);

  // Text selected by touch. The OS shows its own handles and menu for it (no selection toolbar,
  // no AI context menu), and the toolbar's AI button acts on it (see selectionAiButtonProps).
  const [touchSelection, setTouchSelection] = React.useState<SelectionSnapshot | null>(null);
  // The kind of pointer that last went down in the editor: "touch", or "mouse" (a pen too)
  const editorPointerRef = React.useRef<"touch" | "mouse" | null>(null);

  // Task AI Deliverable Modal State
  const [taskDeliverableModal, setTaskDeliverableModal] = React.useState<{
    isOpen: boolean;
    taskTitle: string;
    lineIndex?: number;
    deliverable: string;
    isLoading: boolean;
  }>({
    isOpen: false,
    taskTitle: "",
    deliverable: "",
    isLoading: false,
  });
  const [isCreatingNote, setIsCreatingNote] = React.useState(false);
  // Menu of the task line whose ⋯ button was pressed, and the AI rewrite running on a task label
  const [taskMenu, setTaskMenu] = React.useState<{ lineIdx: number; taskText: string; anchor: AnchorRect } | null>(null);
  const [taskAi, setTaskAi] = React.useState<{ lineIdx: number; action: string } | null>(null);
  // Open ribbon / header dropdown
  const [openMenu, setOpenMenu] = React.useState<{ id: RibbonMenuId; trigger: HTMLElement; viaKeyboard: boolean } | null>(null);

  const markdownEditorRef = React.useRef<MarkdownEditorHandle>(null);
  const editorBoxRef = React.useRef<HTMLDivElement>(null);
  const autoSaveTimeoutRef = React.useRef<NodeJS.Timeout | null>(null);

  // Refs to track absolute latest state without stale closure or prop-overwrite issues
  const latestContentRef = React.useRef("");
  const latestTitleRef = React.useRef("");
  const latestTagsRef = React.useRef("");
  const latestPinnedRef = React.useRef(false);
  const latestActiveIdRef = React.useRef<string | null>(null);
  const lastLoadedNoteIdRef = React.useRef<string | null>(null);
  const voiceBaseContentRef = React.useRef<string | null>(null);

  // Push snapshot into history stack (max 50 snapshots)
  const pushHistorySnapshot = React.useCallback((newContent: string) => {
    const currentHist = historyRef.current;
    const currentIndex = historyIndexRef.current;

    // Avoid duplicate adjacent states
    if (currentIndex >= 0 && currentHist[currentIndex] === newContent) {
      return;
    }

    const nextHist = [...currentHist.slice(0, currentIndex + 1), newContent];
    if (nextHist.length > 50) {
      nextHist.shift();
    }

    const nextIdx = nextHist.length - 1;
    historyRef.current = nextHist;
    historyIndexRef.current = nextIdx;
    setHistory(nextHist);
    setHistoryIndex(nextIdx);
  }, []);

  // Word count & Tier calculation helper (15 words -> Tier 1, 30 words -> Tier 2, 50 words -> Tier 3)
  const countWords = (text: string): number => {
    return text.trim() ? text.trim().split(/\s+/).filter(Boolean).length : 0;
  };

  const getWordTier = (wordCount: number): 0 | 1 | 2 | 3 => {
    if (wordCount >= 50) return 3;
    if (wordCount >= 30) return 2;
    if (wordCount >= 15) return 1;
    return 0;
  };

  // Trigger AI to generate / refine the note description, and the title too while the note is
  // still unnamed (or still carries a title the AI wrote earlier). forceTitle renames regardless.
  const triggerAiNoteMetaGeneration = React.useCallback(
    async (
      noteId: string,
      title: string,
      content: string,
      targetTier: number,
      forceTitle = false
    ): Promise<string | null> => {
      if (!noteId || isGeneratingDescRef.current) return null;
      isGeneratingDescRef.current = true;
      const wantsTitle =
        forceTitle ||
        isDefaultNoteTitle(title) ||
        aiTitlesRef.current[noteId] === title;
      try {
        const res = await fetch("/api/ai", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: wantsTitle ? "generate_note_meta" : "generate_note_description",
            text: content.slice(0, 3000),
            context: title || "Untitled Note",
          }),
        });
        if (!res.ok) return null;

        const data = await res.json();
        // generate_note_meta falls back to a raw string when the model's JSON can't be parsed; ignore that
        const meta =
          data.result && typeof data.result === "object"
            ? data.result
            : wantsTitle
              ? {}
              : { description: data.result };
        const generatedDesc = typeof meta.description === "string" ? meta.description.trim() : "";

        // Skip the AI title if the user typed their own while the request was running
        const titleNow =
          latestActiveIdRef.current === noteId
            ? latestTitleRef.current
            : notesRef.current.find((n) => n.id === noteId)?.title ?? title;
        const generatedTitle =
          wantsTitle && titleNow === title && typeof meta.title === "string"
            ? meta.title.trim().replace(/^["']|["']$/g, "")
            : "";

        if (!generatedDesc && !generatedTitle) return null;

        const patch: Partial<NoteItem> = {};
        if (generatedDesc) {
          noteDescTiersRef.current[noteId] = targetTier;
          patch.description = generatedDesc;
        }
        if (generatedTitle) {
          aiTitlesRef.current[noteId] = generatedTitle;
          patch.title = generatedTitle;
        }
        if (latestActiveIdRef.current === noteId) {
          if (generatedDesc) {
            setCurrentDescription(generatedDesc);
            latestDescriptionRef.current = generatedDesc;
          }
          if (generatedTitle) {
            setCurrentTitle(generatedTitle);
            latestTitleRef.current = generatedTitle;
          }
        }
        const relinkedIds = await store.updateNote(noteId, patch);
        if (latestActiveIdRef.current === noteId) markOpenNoteWritten(patch);

        // The open note links to the renamed one: with unsaved edits, relink the editor text too
        // (otherwise the next save would undo it); without, the editor picks up the database copy
        const openId = latestActiveIdRef.current;
        const persisted = persistedNoteRef.current;
        const hasUnsavedEdits =
          persisted !== null &&
          !sameNoteFields(
            noteFields({
              title: latestTitleRef.current,
              content: latestContentRef.current,
              description: latestDescriptionRef.current,
              tags: latestTagsRef.current,
              isPinned: latestPinnedRef.current,
            }),
            persisted
          );
        if (generatedTitle && openId && relinkedIds.includes(openId) && hasUnsavedEdits) {
          const relinkedLive = relinkNoteTitle(latestContentRef.current, title, generatedTitle);
          setCurrentContent(relinkedLive);
          latestContentRef.current = relinkedLive;
        }
        return generatedTitle || null;
      } catch (err) {
        console.error("Auto note title/description generation failed:", err);
        return null;
      } finally {
        isGeneratingDescRef.current = false;
      }
    },
    [store]
  );

  // Check word count tier and handle reset on erase or trigger on word thresholds
  const checkAutoDescriptionTier = React.useCallback(
    (noteId: string, title: string, content: string) => {
      if (!noteId) return;
      const words = countWords(content);
      const tier = getWordTier(words);
      const lastTier = noteDescTiersRef.current[noteId] || 0;

      // If dropped below 15 words: clear old description & reset tier to 0
      if (words < 15) {
        if (lastTier > 0 || latestDescriptionRef.current !== null) {
          noteDescTiersRef.current[noteId] = 0;
          latestDescriptionRef.current = null;
          setCurrentDescription(null);
          store.updateNote(noteId, { description: null }).catch((err) => console.error(err));
          if (latestActiveIdRef.current === noteId) markOpenNoteWritten({ description: null });
        }
        if (descAiTimeoutRef.current) {
          clearTimeout(descAiTimeoutRef.current);
          descAiTimeoutRef.current = null;
        }
        return;
      }

      // If user erased words from a higher tier to a lower tier (e.g., from tier 3 to tier 1)
      if (tier < lastTier) {
        noteDescTiersRef.current[noteId] = tier;
      }

      // If user typed/re-typed and reached 15 words (tier 1), 30 words (tier 2), or 50 words (tier 3)
      if (tier > 0 && tier > (noteDescTiersRef.current[noteId] || 0)) {
        if (descAiTimeoutRef.current) {
          clearTimeout(descAiTimeoutRef.current);
        }
        descAiTimeoutRef.current = setTimeout(() => {
          triggerAiNoteMetaGeneration(noteId, title, content, tier);
        }, 1000);
      }
    },
    [store, triggerAiNoteMetaGeneration]
  );

  // Save to the local database (instant, works offline); the sync engine pushes it to the server
  const saveNoteToServer = React.useCallback(
    async (
      noteId: string,
      title: string,
      content: string,
      tags: string,
      pinned: boolean,
      description?: string | null
    ) => {
      if (!noteId) return;
      const fields = noteFields({
        title,
        content,
        description: description !== undefined ? description : latestDescriptionRef.current,
        tags,
        isPinned: pinned,
      });
      try {
        // Nothing actually changed (e.g. Ctrl+S, or older data stored in a slightly different shape):
        // writing would bump updatedAt and move the note to the top of the list
        if (noteId === latestActiveIdRef.current && persistedNoteRef.current && sameNoteFields(fields, persistedNoteRef.current)) {
          if (latestContentRef.current === content && latestTitleRef.current === title) setSaveStatus("saved");
          return;
        }
        await store.updateNote(noteId, fields);
        if (noteId !== latestActiveIdRef.current) return;
        persistedNoteRef.current = fields;
        lastLocalWriteAtRef.current = new Date().toISOString();
        // Typing during the write keeps the note "unsaved"; its own save is already queued
        if (latestContentRef.current === content && latestTitleRef.current === title) setSaveStatus("saved");
      } catch (err) {
        console.error("Failed to save note on this device:", err);
        setSaveStatus("unsaved");
      }
    },
    [store]
  );

  // Debounced auto-save handler
  const scheduleAutoSave = React.useCallback(() => {
    setSaveStatus("unsaved");
    if (autoSaveTimeoutRef.current) {
      clearTimeout(autoSaveTimeoutRef.current);
    }

    // Trigger word threshold check for AI description auto-generation
    if (latestActiveIdRef.current) {
      checkAutoDescriptionTier(
        latestActiveIdRef.current,
        latestTitleRef.current,
        latestContentRef.current
      );
    }

    autoSaveTimeoutRef.current = setTimeout(() => {
      if (latestActiveIdRef.current) {
        saveNoteToServer(
          latestActiveIdRef.current,
          latestTitleRef.current,
          latestContentRef.current,
          latestTagsRef.current,
          latestPinnedRef.current,
          latestDescriptionRef.current
        );
      }
    }, 1200);
  }, [saveNoteToServer, checkAutoDescriptionTier]);

  // Undo handler (Restores previous snapshot)
  const handleUndo = React.useCallback(() => {
    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }

    if (historyIndexRef.current > 0) {
      const newIndex = historyIndexRef.current - 1;
      const previousContent = historyRef.current[newIndex];
      historyIndexRef.current = newIndex;
      setHistoryIndex(newIndex);
      setCurrentContent(previousContent);
      latestContentRef.current = previousContent;
      scheduleAutoSave();
      toast.info("Undone (Ctrl+Z) - Restored previous version", { duration: 1500 });
      return true;
    }
    return false;
  }, [scheduleAutoSave]);

  // Redo handler (Restores next snapshot)
  const handleRedo = React.useCallback(() => {
    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }

    if (historyIndexRef.current < historyRef.current.length - 1) {
      const newIndex = historyIndexRef.current + 1;
      const nextContent = historyRef.current[newIndex];
      historyIndexRef.current = newIndex;
      setHistoryIndex(newIndex);
      setCurrentContent(nextContent);
      latestContentRef.current = nextContent;
      scheduleAutoSave();
      toast.info("Redone (Ctrl+Y)", { duration: 1500 });
      return true;
    }
    return false;
  }, [scheduleAutoSave]);

  // Remember the open note (or the Daily Brief) so reopening the app lands back on it, and tell
  // the workspace, which marks it in the mobile sidebar
  React.useEffect(() => {
    const openId = isDailyBriefOpen ? DAILY_BRIEF_ID : activeNoteId;
    if (openId) setLastNoteId(projectId, openId);
    onOpenNoteChange?.(openId);
  }, [projectId, activeNoteId, isDailyBriefOpen, onOpenNoteChange]);

  // Sync state ONLY when switching to a DIFFERENT active note
  React.useEffect(() => {
    if (!activeNoteId) {
      if (notes.length > 0) {
        setActiveNoteId(notes[0].id);
      }
      return;
    }

    const openNote = notes.find((n) => n.id === activeNoteId);

    // The open note was deleted on another device
    if (!openNote && activeNoteId === lastLoadedNoteIdRef.current) {
      lastLoadedNoteIdRef.current = null;
      setActiveNoteId(notes[0]?.id ?? null);
      toast.info("That note was deleted on another device");
      return;
    }

    // Same note, newer copy in the database (synced from another device, or links rewritten)
    if (openNote && activeNoteId === lastLoadedNoteIdRef.current) {
      const persisted = persistedNoteRef.current;
      const incoming = noteFields(openNote);
      const editor = noteFields({
        title: latestTitleRef.current,
        content: latestContentRef.current,
        description: latestDescriptionRef.current,
        tags: latestTagsRef.current,
        isPinned: latestPinnedRef.current,
      });
      if (
        persisted &&
        !sameNoteFields(incoming, persisted) &&
        sameNoteFields(editor, persisted) &&
        openNote.updatedAt > lastLocalWriteAtRef.current
      ) {
        setCurrentTitle(openNote.title);
        setCurrentContent(openNote.content);
        setCurrentDescription(openNote.description || null);
        setCurrentTags(openNote.tags || "");
        setIsPinned(openNote.isPinned);
        latestTitleRef.current = openNote.title;
        latestContentRef.current = openNote.content;
        latestDescriptionRef.current = openNote.description || null;
        latestTagsRef.current = openNote.tags || "";
        latestPinnedRef.current = openNote.isPinned;
        persistedNoteRef.current = incoming;
        lastLocalWriteAtRef.current = openNote.updatedAt;
        pushHistorySnapshot(openNote.content);
      }
      return;
    }

    if (activeNoteId !== lastLoadedNoteIdRef.current) {
      const targetNote = openNote;
      if (targetNote) {
        setCurrentTitle(targetNote.title);
        setCurrentContent(targetNote.content);
        setCurrentDescription(targetNote.description || null);
        setCurrentTags(targetNote.tags || "");
        setIsPinned(targetNote.isPinned);
        setSaveStatus("saved");

        latestTitleRef.current = targetNote.title;
        latestContentRef.current = targetNote.content;
        latestDescriptionRef.current = targetNote.description || null;
        latestTagsRef.current = targetNote.tags || "";
        latestPinnedRef.current = targetNote.isPinned;
        latestActiveIdRef.current = targetNote.id;
        lastLoadedNoteIdRef.current = targetNote.id;
        persistedNoteRef.current = noteFields(targetNote);
        lastLocalWriteAtRef.current = targetNote.updatedAt;

        // Initialize tier tracking for note
        if (noteDescTiersRef.current[targetNote.id] === undefined) {
          const words = countWords(targetNote.content);
          if (targetNote.description) {
            if (words >= 50) noteDescTiersRef.current[targetNote.id] = 3;
            else if (words >= 30) noteDescTiersRef.current[targetNote.id] = 2;
            else if (words >= 15) noteDescTiersRef.current[targetNote.id] = 1;
            else noteDescTiersRef.current[targetNote.id] = 0;
          } else {
            noteDescTiersRef.current[targetNote.id] = 0;
          }
        }

        // Reset history stack for the loaded note
        const initialContent = targetNote.content;
        historyRef.current = [initialContent];
        historyIndexRef.current = 0;
        setHistory([initialContent]);
        setHistoryIndex(0);

        setSlashMenu(null);
        setBubbleToolbar(null);
      }
    }
  }, [activeNoteId, notes, pushHistorySnapshot]);

  // Clean up on unmount. Switching project or tab unmounts the editor, so an edit still waiting
  // for auto-save is written right away instead of being dropped with the timer.
  React.useEffect(() => {
    return () => {
      if (autoSaveTimeoutRef.current) clearTimeout(autoSaveTimeoutRef.current);
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      if (descAiTimeoutRef.current) clearTimeout(descAiTimeoutRef.current);

      const noteId = latestActiveIdRef.current;
      if (!noteId) return;
      const fields = noteFields({
        title: latestTitleRef.current,
        content: latestContentRef.current,
        description: latestDescriptionRef.current,
        tags: latestTagsRef.current,
        isPinned: latestPinnedRef.current,
      });
      // Only real edits are written; just viewing a note must not move it to the top
      if (persistedNoteRef.current && sameNoteFields(fields, persistedNoteRef.current)) return;
      store.updateNote(noteId, fields).catch((err) => console.error("Failed to save note on unmount:", err));
    };
  }, [store]);

  // Ctrl+S and the save button: write the open note now instead of waiting for auto-save
  const saveNow = React.useCallback(() => {
    const noteId = latestActiveIdRef.current;
    if (!noteId) return;
    if (autoSaveTimeoutRef.current) clearTimeout(autoSaveTimeoutRef.current);
    saveNoteToServer(
      noteId,
      latestTitleRef.current,
      latestContentRef.current,
      latestTagsRef.current,
      latestPinnedRef.current,
      latestDescriptionRef.current
    );
    toast.success("Note saved");
  }, [saveNoteToServer]);

  // Global Keyboard Shortcuts (Ctrl+S, Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z, Escape)
  React.useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSlashMenu(null);
        setBubbleToolbar(null);
      }

      // The Daily Brief has its own undo history and save; note shortcuts would edit the hidden note
      if (isDailyBriefOpenRef.current) return;

      // Save Shortcut
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveNow();
      }
      // Undo Shortcut
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        if (markdownEditorRef.current?.hasFocus || document.activeElement?.tagName !== "INPUT") {
          e.preventDefault();
          handleUndo();
        }
      }
      // Redo Shortcut
      if (
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") ||
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && e.shiftKey)
      ) {
        if (markdownEditorRef.current?.hasFocus || document.activeElement?.tagName !== "INPUT") {
          e.preventDefault();
          handleRedo();
        }
      }
    };

    // A click anywhere else closes the slash palette (its own clicks stop before the window)
    const handleClickOutside = () => setSlashMenu(null);

    window.addEventListener("keydown", handleGlobalKeyDown);
    window.addEventListener("click", handleClickOutside);
    return () => {
      window.removeEventListener("keydown", handleGlobalKeyDown);
      window.removeEventListener("click", handleClickOutside);
    };
  }, [saveNow, handleUndo, handleRedo]);

  const filteredSlashCommands = React.useMemo(() => {
    if (!slashMenu) return [];
    const query = slashMenu.filterText.toLowerCase().trim();
    if (!query) return EDITOR_COMMANDS;
    return EDITOR_COMMANDS.filter(
      (c) =>
        c.title.toLowerCase().includes(query) ||
        c.description.toLowerCase().includes(query) ||
        c.id.toLowerCase().includes(query)
    );
  }, [slashMenu]);

  // Applies an edit made by the app (ribbon, slash palette, list keys) to the note as one undo
  // step: renumbers the lists it touched, records history, saves, and selects edit.selection once
  // the editor shows the new text (the layout effect below), so the next keystroke lands there
  const applyNoteEdit = (original: string, edit: TextEdit) => {
    const editor = markdownEditorRef.current;
    const { next, selection } = renumberLists(edit.next, edit.selection, original);
    if (next === latestContentRef.current) {
      editor?.focus();
      editor?.setSelectionRange(selection[0], selection[1]);
      return;
    }
    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }
    pushHistorySnapshot(original);
    pushHistorySnapshot(next);
    latestContentRef.current = next;
    pendingSelectionRef.current = { content: next, selection };
    setCurrentContent(next);
    scheduleAutoSave();
  };

  React.useLayoutEffect(() => {
    const pending = pendingSelectionRef.current;
    if (!pending || pending.content !== currentContent) return;
    pendingSelectionRef.current = null;
    const editor = markdownEditorRef.current;
    editor?.focus();
    editor?.setSelectionRange(pending.selection[0], pending.selection[1]);
  }, [currentContent]);

  // Smart format: suggests checkboxes for pasted / typed tasks, headings for title lines, ...
  const smartFormat = useSmartFormat({
    noteKey: activeNoteId,
    content: currentContent,
    enabled: !isDailyBriefOpen && activeNoteId !== null,
    getContent: () => latestContentRef.current,
    getCaret: () => (markdownEditorRef.current ? markdownEditorRef.current.selectionStart : null),
    applyEdit: applyNoteEdit,
  });

  // Runs an editor command from the ribbon or the slash palette. `typed` is the "/filter" text to
  // remove first.
  const runEditorCommand = (cmd: EditorCommand, typed?: { from: number; to: number }) => {
    const editor = markdownEditorRef.current;
    if (!editor) return;

    const original = latestContentRef.current;
    applyNoteEdit(original, commandEdit(original, editor.selectionStart, editor.selectionEnd, cmd.action, typed));
    setSlashMenu(null);
    setBubbleToolbar(null);
  };

  // Slash palette pick: replaces the typed "/filter" with the command. The caret must still sit
  // right after that text (the palette closes when it leaves it); otherwise nothing is changed.
  const applySlashCommand = (cmd: EditorCommand) => {
    const editor = markdownEditorRef.current;
    if (!slashMenu || !editor) return;
    if (!caretInSlashCommand(editor.value, slashMenu.slashStartPos, editor.selectionStart, editor.selectionEnd)) {
      setSlashMenu(null);
      return;
    }
    runEditorCommand(cmd, { from: slashMenu.slashStartPos, to: editor.selectionStart });
  };

  // Wraps the selection in an inline marker (bold, italic, ...) or unwraps it when it's already
  // wrapped; with nothing selected, inserts a placeholder to type over
  const applyFormatting = (prefix: string, suffix: string = "") => {
    const editor = markdownEditorRef.current;
    if (!editor) return;

    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    const selected = currentContent.substring(start, end);

    let newContent = "";
    let newStart = start;
    let newEnd = end;

    if (selected.length > 0) {
      if (
        prefix &&
        suffix &&
        selected.startsWith(prefix) &&
        selected.endsWith(suffix) &&
        selected.length >= prefix.length + suffix.length
      ) {
        // Toggle OFF
        const unformatted = selected.substring(prefix.length, selected.length - suffix.length);
        newContent = currentContent.substring(0, start) + unformatted + currentContent.substring(end);
        newEnd = start + unformatted.length;
      } else {
        // Wrap
        const replacement = `${prefix}${selected}${suffix}`;
        newContent = currentContent.substring(0, start) + replacement + currentContent.substring(end);
        newEnd = start + replacement.length;
      }
    } else {
      // No selection: insert a placeholder between the markers
      const placeholder = "text";
      const replacement = `${prefix}${placeholder}${suffix}`;
      newContent = currentContent.substring(0, start) + replacement + currentContent.substring(end);
      newStart = start + prefix.length;
      newEnd = start + prefix.length + placeholder.length;
    }

    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }
    pushHistorySnapshot(currentContent);
    pushHistorySnapshot(newContent);

    setCurrentContent(newContent);
    latestContentRef.current = newContent;
    scheduleAutoSave();
    setBubbleToolbar(null);

    setTimeout(() => {
      editor.focus();
      editor.setSelectionRange(newStart, newEnd);
    }, 10);
  };

  // Live Auto-Formatting & Smart Keys on Textarea
  const handleEditorKeyDown = (e: KeyboardEvent) => {
    const editor = markdownEditorRef.current;
    if (!editor) return;

    const { selectionStart, selectionEnd, value } = editor;

    // 1. If Slash Menu is open, handle arrow navigation and selection
    if (slashMenu && filteredSlashCommands.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashMenu((prev) =>
          prev
            ? {
              ...prev,
              selectedIndex: (prev.selectedIndex + 1) % filteredSlashCommands.length,
            }
            : null
        );
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashMenu((prev) =>
          prev
            ? {
              ...prev,
              selectedIndex:
                (prev.selectedIndex - 1 + filteredSlashCommands.length) %
                filteredSlashCommands.length,
            }
            : null
        );
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const selectedCmd = filteredSlashCommands[slashMenu.selectedIndex] || filteredSlashCommands[0];
        if (selectedCmd) {
          applySlashCommand(selectedCmd);
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSlashMenu(null);
        return;
      }
    }

    // 2. Keyboard shortcuts for formatting
    if (e.ctrlKey || e.metaKey) {
      const key = e.key.toLowerCase();
      if (key === "b") {
        e.preventDefault();
        applyFormatting("**", "**");
        return;
      }
      if (key === "i") {
        e.preventDefault();
        applyFormatting("*", "*");
        return;
      }
      if (key === "u") {
        e.preventDefault();
        applyFormatting("<u>", "</u>");
        return;
      }
      if (e.shiftKey && key === "x") {
        e.preventDefault();
        applyFormatting("~~", "~~");
        return;
      }
      if (e.shiftKey && key === "c") {
        e.preventDefault();
        applyFormatting("`", "`");
        return;
      }
      if (e.shiftKey && key === "h") {
        e.preventDefault();
        applyFormatting("==", "==");
        return;
      }
    }

    // Keys an input method is composing with belong to it
    if (e.isComposing) return;

    // 3. Tab & Shift+Tab: a list item moves a level deeper / up with everything under it; any
    // other line is indented / outdented by two spaces
    if (e.key === "Tab") {
      e.preventDefault();
      const listEdit = listIndentEdit(value, selectionStart, selectionEnd, e.shiftKey);
      if (listEdit) {
        applyNoteEdit(value, listEdit);
        return;
      }
      const lineStart = value.lastIndexOf("\n", selectionStart - 1) + 1;
      if (e.shiftKey) {
        if (value.substring(lineStart, selectionStart).startsWith("  ")) {
          applyNoteEdit(value, {
            next: value.substring(0, lineStart) + value.substring(lineStart + 2),
            selection: [Math.max(lineStart, selectionStart - 2), Math.max(lineStart, selectionEnd - 2)],
          });
        }
      } else {
        applyNoteEdit(value, {
          next: value.substring(0, lineStart) + "  " + value.substring(lineStart),
          selection: [selectionStart + 2, selectionEnd + 2],
        });
      }
      return;
    }

    // 4. Smart Enter: lists (- bullet, 1. / 1) numbered, - [ ] task), /task shortcut, > quote
    if (e.key === "Enter" && !e.shiftKey) {
      const listEdit = listEnterEdit(value, selectionStart, selectionEnd);
      if (listEdit) {
        e.preventDefault();
        applyNoteEdit(value, listEdit);
        return;
      }

      const lineStart = value.lastIndexOf("\n", selectionStart - 1) + 1;
      const currentLine = value.substring(lineStart, selectionStart);

      // Custom task shortcut on Enter: /--checkbox <task> --/ or /--checkbox <task>
      const customTaskMatch = currentLine.match(/^(\s*)(?:\/--checkbox|\/checkbox|\/task)\s+(.*?)(?:\s*--\/)?$/i);
      if (customTaskMatch) {
        e.preventDefault();
        const indent = customTaskMatch[1] || "";
        const replacementLine = `${indent}- [ ] ${customTaskMatch[2].trim()}\n${indent}- [ ] `;
        const caret = lineStart + replacementLine.length;
        applyNoteEdit(value, {
          next: value.substring(0, lineStart) + replacementLine + value.substring(selectionEnd),
          selection: [caret, caret],
        });
        return;
      }

      // Blockquote: Enter continues the quote; on an empty quote line it ends it
      const quoteMatch = currentLine.match(/^(\s*)>\s*(.*)$/);
      if (quoteMatch) {
        e.preventDefault();
        if (!quoteMatch[2].trim()) {
          applyNoteEdit(value, {
            next: value.substring(0, lineStart) + value.substring(selectionStart),
            selection: [lineStart, lineStart],
          });
          return;
        }
        const continuation = `\n${quoteMatch[1]}> `;
        const caret = selectionStart + continuation.length;
        applyNoteEdit(value, {
          next: value.substring(0, selectionStart) + continuation + value.substring(selectionEnd),
          selection: [caret, caret],
        });
        return;
      }
    }

    // 5. Backspace at the start of a list item's text moves it up a level, or at the top level
    // removes its marker (it is never joined to the line above on that press)
    if (e.key === "Backspace" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const listEdit = listBackspaceEdit(value, selectionStart, selectionEnd);
      if (listEdit) {
        e.preventDefault();
        applyNoteEdit(value, listEdit);
      }
      return;
    }

    // Space shortcuts ("- ", "* ", "1. ", "[] ", "/task "...) run on the typed text in
    // handleContentChange: phone keyboards don't send a key event for the space bar
  };

  // Markdown Editor Change Handler (debounced history snapshot & slash command detection & /--checkbox auto-transform)
  const handleContentChange = (val: string, typedCaret: number, isPaste = false) => {
    // The editor reports "\n" breaks; a note saved with "\r\n" is compared line for line too
    const previous = latestContentRef.current.includes("\r")
      ? latestContentRef.current.replace(/\r\n?/g, "\n")
      : latestContentRef.current;

    // A space typed after a shortcut at the start of a line turns it into that block, as one undo step
    const shortcut = spaceShortcutEdit(previous, val, typedCaret);
    if (shortcut) {
      applyNoteEdit(previous, shortcut);
      return;
    }
    // Auto-detect and transform inline /--checkbox ... --/ syntax
    let nextVal = val;
    if (nextVal.includes("/--checkbox") && nextVal.includes("--/")) {
      nextVal = nextVal.replace(/\/--checkbox\s*(.*?)\s*--\//gi, "- [ ] $1");
    }

    // Numbered lists count on after edits typed into the editor (Enter mid-list, deleting, pasting
    // or moving items); the editor maps the caret through the new numbers. Undo / redo restore
    // their text without coming through here, so they're never renumbered.
    const renumbered = renumberLists(nextVal, [typedCaret, typedCaret], previous);
    nextVal = renumbered.next;
    const cursorPos = renumbered.selection[0];

    // Typed "[[": offer the note link picker at the caret (layout is read after CodeMirror's update)
    if (nextVal.length > previous.length && nextVal.slice(cursorPos - 2, cursorPos) === "[[" && !nextVal.slice(cursorPos).startsWith("]]")) {
      requestAnimationFrame(() => {
        const coords = markdownEditorRef.current?.getSelectionCoords();
        if (!coords) return;
        setLinkPicker({
          anchor: { left: coords.left, top: coords.top, bottom: coords.bottom },
          target: { from: cursorPos - 2, to: cursorPos },
        });
      });
    }

    smartFormat.trackChange(previous, nextVal, isPaste);
    setCurrentContent(nextVal);
    latestContentRef.current = nextVal;
    scheduleAutoSave();

    // Debounce history snapshot for typing
    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current);
    }
    typingTimerRef.current = setTimeout(() => {
      pushHistorySnapshot(nextVal);
    }, 600);

    // Detect Slash Command trigger (/)
    const lineStart = nextVal.lastIndexOf("\n", cursorPos - 1) + 1;
    const currentLine = nextVal.substring(lineStart, cursorPos);

    const slashMatch = currentLine.match(/(?:^|\s)\/([a-zA-Z0-9_-]*)$/);
    if (slashMatch) {
      const filter = slashMatch[1];
      const slashIndexInLine = currentLine.lastIndexOf("/");
      const slashStartPos = lineStart + slashIndexInLine;

      setSlashMenu({ filterText: filter, selectedIndex: 0, slashStartPos });
    } else {
      if (slashMenu) setSlashMenu(null);
    }
  };

  // Whether the editor is being used by touch: always on a phone layout (a pen or a stylus there
  // still gets the OS's own selection menu); elsewhere the pointer that last went down in it
  // decides (a keyboard selection follows it); before any, a coarse primary pointer (tablet)
  const isTouchInput = () =>
    isPhone ||
    (editorPointerRef.current ? editorPointerRef.current === "touch" : window.matchMedia("(pointer: coarse)").matches);

  // A pointer going down in the editor. Moving between mouse and touch drops the menus opened
  // for the other (the selection toolbar, the AI menu, a touch selection's AI target).
  const noteEditorPointer = (pointerType: string) => {
    const kind = pointerType === "touch" ? "touch" : "mouse";
    const wasTouch = isTouchInput();
    editorPointerRef.current = kind;
    if (wasTouch === (kind === "touch")) return;
    setBubbleToolbar(null);
    setContextMenu(null);
    setTouchSelection(null);
  };

  // Selection changes: the floating toolbar follows a mouse selection, and the slash palette closes
  // once the caret leaves the typed "/filter"
  const handleSelectText = () => {
    const editor = markdownEditorRef.current;
    if (!editor) return;

    const { value, selectionStart, selectionEnd } = editor;
    // Functional update: typing queues the palette's new state in this same editor update
    setSlashMenu((menu) =>
      menu && caretInSlashCommand(value, menu.slashStartPos, selectionStart, selectionEnd) ? menu : null
    );

    // The toolbar acts on the selection without surrounding whitespace (a triple-click includes the line break)
    const [start, end] = trimRange(value, selectionStart, selectionEnd);
    const selected = value.slice(start, end);

    // A touch selection keeps only the OS's own selection UI
    const touch = selected.length > 0 && isTouchInput();
    setTouchSelection((prev) =>
      !touch ? null : prev?.start === start && prev.end === end && prev.selectedText === selected ? prev : { selectedText: selected, start, end }
    );

    const coords = selected.length > 1 && !touch ? editor.getSelectionCoords() : null;
    if (coords) {
      setBubbleToolbar({ anchor: coords, selectedText: selected, start, end });
    } else {
      setBubbleToolbar(null);
    }
  };

  // Selection toolbar: centered above the selection (mouse and pen only; see handleSelectText)
  const bubbleToolbarRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const el = bubbleToolbarRef.current;
    if (!bubbleToolbar || !el) return;
    placePopover(el, bubbleToolbar.anchor, "above", "center", 8);
  }, [bubbleToolbar]);

  // Slash palette: just below the caret where "/" was typed (above it when there's no room). On
  // phones it's a bottom sheet instead, kept above the on-screen keyboard.
  const slashMenuRef = React.useRef<HTMLDivElement>(null);
  const slashAnchorRef = React.useRef<{ pos: number; rect: AnchorRect } | null>(null);
  const placeSlashMenu = React.useCallback(() => {
    const el = slashMenuRef.current;
    if (!el) return;
    if (window.matchMedia(WIDE_SCREEN).matches) {
      el.style.width = "";
      el.style.maxHeight = "";
      if (slashAnchorRef.current) placePopover(el, slashAnchorRef.current.rect, "below", "start", 4);
      return;
    }
    const vv = window.visualViewport;
    const viewTop = vv?.offsetTop ?? 0;
    const viewHeight = vv?.height ?? window.innerHeight;
    el.style.left = `${vv?.offsetLeft ?? 0}px`;
    el.style.width = `${vv?.width ?? window.innerWidth}px`;
    el.style.maxHeight = `${Math.round(viewHeight * 0.4)}px`;
    el.style.top = `${viewTop + viewHeight - el.getBoundingClientRect().height}px`;
  }, []);

  React.useLayoutEffect(() => {
    if (!slashMenu) {
      slashAnchorRef.current = null;
      return;
    }
    // Anchor once per "/", so the palette doesn't follow the caret while the filter is typed
    if (slashAnchorRef.current?.pos !== slashMenu.slashStartPos) {
      const caret = markdownEditorRef.current?.getSelectionCoords();
      const box = editorBoxRef.current?.getBoundingClientRect();
      const rect = caret ?? { left: box?.left ?? 0, right: box?.left ?? 0, top: box?.top ?? 0, bottom: box?.top ?? 0 };
      slashAnchorRef.current = { pos: slashMenu.slashStartPos, rect };
    }
    placeSlashMenu();
    slashMenuRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [slashMenu, placeSlashMenu]);

  // The phone keyboard opening or closing moves the visible viewport the bottom sheet sits in
  const isSlashMenuOpen = slashMenu !== null;
  React.useEffect(() => {
    const vv = window.visualViewport;
    if (!isSlashMenuOpen || !vv) return;
    vv.addEventListener("resize", placeSlashMenu);
    vv.addEventListener("scroll", placeSlashMenu);
    return () => {
      vv.removeEventListener("resize", placeSlashMenu);
      vv.removeEventListener("scroll", placeSlashMenu);
    };
  }, [isSlashMenuOpen, placeSlashMenu]);

  // Right-click on selected text in the editor: AI actions for the selection
  const handleContextMenu = (e: MouseEvent) => {
    const editor = markdownEditorRef.current;
    if (!editor) return;

    // A long-press (or the menu key after touch) is the OS's: blocking it would cancel the native
    // text selection on Android. Phones always keep the OS menu. Older browsers send it without a
    // pointer type.
    const pointerType = "pointerType" in e ? (e as PointerEvent).pointerType : "";
    if (isPhone || (pointerType ? pointerType === "touch" : isTouchInput())) {
      setContextMenu(null);
      return;
    }

    let selectedText = "";
    let start = 0;
    let end = 0;
    const selStart = editor.selectionStart ?? 0;
    const selEnd = editor.selectionEnd ?? 0;
    if (selEnd > selStart) {
      // Without surrounding whitespace, so actions don't swallow a selected line break
      [start, end] = trimRange(currentContent, selStart, selEnd);
      selectedText = currentContent.slice(start, end);
    } else {
      const winSel = window.getSelection()?.toString()?.trim();
      if (winSel && winSel.length > 0) {
        selectedText = winSel;
        start = selStart;
        end = selEnd;
      }
    }

    if (selectedText.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setContextMenu({
        anchor: { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY },
        selectedText,
        selectionStart: start,
        selectionEnd: end,
      });
    } else {
      setContextMenu(null);
    }
  };

  // The toolbar's AI button (header, or the phone toolbar) acts on the whole note, except while
  // text is selected by touch: then it opens the selection's AI menu (the one right-click and the
  // selection toolbar open), as touch gets neither. Spread on a wrapper around the AI button. The
  // selection is read when the press starts, before anything the tap does to it.
  const selectionAiPressRef = React.useRef<{ selection: SelectionSnapshot | null } | null>(null);
  const selectionAiButtonProps = {
    onPointerDownCapture: () => {
      selectionAiPressRef.current = { selection: touchSelection };
    },
    onClickCapture: (e: React.MouseEvent<HTMLElement>) => {
      const press = selectionAiPressRef.current;
      selectionAiPressRef.current = null;
      const selection = press ? press.selection : touchSelection;
      // Only presses on the AI button itself (not on its own open menu)
      const button = e.currentTarget.querySelector("button");
      if (!selection || !button || !(e.target instanceof Node) || !button.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      const trigger = e.currentTarget;
      setContextMenu((menu) =>
        menu?.trigger === trigger
          ? null
          : {
              anchor: trigger.getBoundingClientRect(),
              trigger,
              selectedText: selection.selectedText,
              selectionStart: selection.start,
              selectionEnd: selection.end,
            }
      );
    },
  };

  // Selection toolbar's AI button: toggles the same menu as right-click, under the button
  const openSelectionAiMenu = (e: React.MouseEvent<HTMLElement>) => {
    if (!bubbleToolbar) return;
    const trigger = e.currentTarget;
    const { selectedText, start, end } = bubbleToolbar;
    setContextMenu((menu) =>
      menu?.trigger === trigger
        ? null
        : { anchor: trigger.getBoundingClientRect(), trigger, selectedText, selectionStart: start, selectionEnd: end }
    );
  };

  // Execute an AI action on the selected text (right-click menu or the selection toolbar's AI menu)
  const handleAiActionOnSelection = async (action: string) => {
    const targetSelected = contextMenu?.selectedText || bubbleToolbar?.selectedText;
    const start = contextMenu?.selectionStart ?? bubbleToolbar?.start;
    const end = contextMenu?.selectionEnd ?? bubbleToolbar?.end;

    if (!targetSelected) return;

    if (action === "convert_to_checkbox") {
      const before = latestContentRef.current;
      const { next: newFull, count } = tasksEdit(before, start ?? 0, end ?? 0);
      setContextMenu(null);
      setBubbleToolbar(null);
      if (count === 0) {
        toast.info("Those lines are already tasks");
        return;
      }

      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      pushHistorySnapshot(before);
      pushHistorySnapshot(newFull);

      setCurrentContent(newFull);
      latestContentRef.current = newFull;
      scheduleAutoSave();
      toast.success(count === 1 ? "Converted selection to Task Checkbox!" : `Converted ${count} lines to tasks`);
      return;
    }

    // Special quick action: Generate AI Task Deliverable
    if (action === "execute_task") {
      setContextMenu(null);
      setBubbleToolbar(null);
      handleExecuteTaskWithAi(targetSelected);
      return;
    }

    setIsAiProcessingSelection(true);
    setActiveAiAction(action);

    try {
      const res = await fetch("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          text: targetSelected,
          context: `Selection in Note: "${currentTitle}"`,
        }),
      });

      const data = await res.json();
      if (res.ok && data.result) {
        const replacementText = data.result;
        // The note may have been edited during the request: write into the latest text, and only
        // where the selected text still is
        const latest = latestContentRef.current;
        const replaced = replaceSelection(latest, start ?? 0, end ?? 0, targetSelected, replacementText);
        if (!replaced) {
          toast.error("The selected text changed while AI was working, so nothing was replaced");
          setContextMenu(null);
          setBubbleToolbar(null);
          return;
        }
        const newFullContent = replaced.next;

        if (typingTimerRef.current) {
          clearTimeout(typingTimerRef.current);
          typingTimerRef.current = null;
        }
        pushHistorySnapshot(latest);
        pushHistorySnapshot(newFullContent);

        setCurrentContent(newFullContent);
        latestContentRef.current = newFullContent;
        scheduleAutoSave();

        setTimeout(() => {
          if (markdownEditorRef.current) {
            markdownEditorRef.current.focus();
            markdownEditorRef.current.setSelectionRange(replaced.start, replaced.start + replacementText.length);
          }
        }, 50);

        toast.success(`Selected text updated with AI!`, {
          action: {
            label: "Undo (Ctrl+Z)",
            onClick: () => handleUndo(),
          },
          duration: 5000,
        });

        setContextMenu(null);
        setBubbleToolbar(null);
      } else {
        toast.error(data.error || "Gemini AI processing failed");
      }
    } catch {
      toast.error("Failed to process selection with AI");
    } finally {
      setIsAiProcessingSelection(false);
      setActiveAiAction(null);
    }
  };

  // Clicking a drawn checkbox toggles the task on the line starting at lineStart
  const toggleMarkdownTaskAt = (lineStart: number) => {
    const lineEndIdx = currentContent.indexOf("\n", lineStart);
    const lineEnd = lineEndIdx === -1 ? currentContent.length : lineEndIdx;
    const line = currentContent.substring(lineStart, lineEnd);
    const task = line.match(MD_TASK_PREFIX);
    if (!task) return;

    const isChecked = task[3] === "x" || task[3] === "X";
    const newPrefix = isChecked ? "- [ ] " : "- [x] ";
    const newLine = task[1] + newPrefix + line.substring(task[0].length);
    const newFull = currentContent.substring(0, lineStart) + newLine + currentContent.substring(lineEnd);

    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    pushHistorySnapshot(currentContent);
    pushHistorySnapshot(newFull);
    setCurrentContent(newFull);
    latestContentRef.current = newFull;
    scheduleAutoSave();
  };

  // ⋯ button on a task line in the editor (lineStart is the line's offset in the note). The task
  // actions address the line by index: the number of line breaks before it.
  const openTaskMenu = (lineStart: number, anchor: AnchorRect) => {
    const content = latestContentRef.current;
    const lineBreak = content.indexOf("\n", lineStart);
    const line = content.slice(lineStart, lineBreak === -1 ? content.length : lineBreak);
    const task = line.match(MD_TASK_PREFIX);
    if (!task) return;
    const lineIdx = content.slice(0, lineStart).split("\n").length - 1;
    setBubbleToolbar(null);
    setContextMenu(null);
    // Pressing the same ⋯ again closes the menu (FloatingLayer leaves presses on its anchor to us)
    setTaskMenu((menu) =>
      menu?.lineIdx === lineIdx ? null : { lineIdx, taskText: line.slice(task[0].length).trim(), anchor }
    );
  };

  const handleTaskMenuAction = (actionId: string) => {
    if (!taskMenu) return;
    const { lineIdx, taskText } = taskMenu;
    if (actionId === "execute_task") {
      setTaskMenu(null);
      handleExecuteTaskWithAi(taskText, lineIdx);
    } else if (actionId === SEND_TO_TASKS_ACTION.id) {
      setTaskMenu(null);
      handleSyncTaskToWorkspace(taskText);
    } else {
      handleApplyAiToTaskLabel(actionId, taskText, lineIdx);
    }
  };

  // Apply AI Text Transformation directly to Checkbox Task Label (Grammar, Hinglish -> English, Professional, etc.)
  const handleApplyAiToTaskLabel = async (action: string, taskText: string, lineIndex: number) => {
    if (!taskText || !taskText.trim()) {
      toast.error("Task description is empty!");
      return;
    }

    setTaskAi({ lineIdx: lineIndex, action });

    try {
      const res = await fetch("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          text: taskText.trim(),
          context: `Note Title: "${currentTitle}"\nContext: Checkbox task label in project note`,
        }),
      });

      const data = await res.json();
      if (res.ok && data.result) {
        const cleanedResult = data.result
          .replace(/^[-*•\s]+/, "")
          .replace(/^\[[ xX]?\]\s*/, "")
          .trim();

        // Only the label changes: the line keeps its indent and its "- [ ]" / "- [x]". The note may
        // have been edited while the AI worked, so a task that moved is found again by its label.
        const before = latestContentRef.current;
        const lines = before.split("\n");
        const idx = findTaskLine(lines, lineIndex, taskText.trim());
        if (idx === -1) {
          toast.error("That task changed while AI was working");
          return;
        }
        const prefix = lines[idx].match(MD_TASK_PREFIX)![0];
        lines[idx] = (prefix.endsWith(" ") ? prefix : `${prefix} `) + cleanedResult;
        const next = lines.join("\n");

        if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
        pushHistorySnapshot(before);
        pushHistorySnapshot(next);
        setCurrentContent(next);
        latestContentRef.current = next;
        scheduleAutoSave();

        toast.success(`AI updated task label!`, {
          action: {
            label: "Undo (Ctrl+Z)",
            onClick: () => handleUndo(),
          },
          duration: 4000,
        });
      } else {
        toast.error(data.error || "AI processing failed");
      }
    } catch {
      toast.error("Failed to connect to AI assistant");
    } finally {
      setTaskAi(null);
      setTaskMenu((menu) => (menu?.lineIdx === lineIndex ? null : menu));
    }
  };

  // Execute Task with Gemini AI (e.g. create email template, documentation, steps)
  const handleExecuteTaskWithAi = async (taskTitle: string, lineIndex?: number) => {
    if (!taskTitle || !taskTitle.trim()) {
      toast.error("Task title is empty!");
      return;
    }

    setTaskDeliverableModal({
      isOpen: true,
      taskTitle: taskTitle.trim(),
      lineIndex,
      deliverable: "",
      isLoading: true,
    });

    try {
      const res = await fetch("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "execute_task",
          text: taskTitle.trim(),
          context: `Note Title: "${currentTitle}"\nFull Note Content:\n${currentContent}`,
        }),
      });

      const data = await res.json();
      if (res.ok && data.result) {
        setTaskDeliverableModal((prev) => ({
          ...prev,
          deliverable: data.result,
          isLoading: false,
        }));
        toast.success(`AI deliverable generated for "${taskTitle}"!`);
      } else {
        toast.error(data.error || "Failed to execute task with AI");
        setTaskDeliverableModal((prev) => ({ ...prev, isLoading: false }));
      }
    } catch (err) {
      toast.error("Failed to connect to AI assistant");
      setTaskDeliverableModal((prev) => ({ ...prev, isLoading: false }));
    }
  };

  // Insert AI Task Deliverable directly below task line in the note. The note may have been edited
  // since the task was picked, so the task line is found again by its label; a task that's gone, or
  // a deliverable made from selected text, goes at the end of the note.
  const handleInsertDeliverableBelowTask = () => {
    const { deliverable, lineIndex, taskTitle } = taskDeliverableModal;
    if (!deliverable) return;

    const before = latestContentRef.current;
    const lines = before.split("\n");
    const taskLine = lineIndex !== undefined && lineIndex >= 0 ? findTaskLine(lines, lineIndex, taskTitle) : -1;
    let newFullContent = "";
    if (taskLine !== -1) {
      const beforeLines = lines.slice(0, taskLine + 1);
      const afterLines = lines.slice(taskLine + 1);

      const deliverableFormatted = `\n> 🤖 **AI Deliverable (${taskTitle}):**\n${deliverable
        .split("\n")
        .map((l) => `> ${l}`)
        .join("\n")}\n`;

      newFullContent = [...beforeLines, deliverableFormatted, ...afterLines].join("\n");
    } else {
      newFullContent = `${before}\n\n### 🤖 AI Deliverable: ${taskTitle}\n\n${deliverable}\n`;
    }

    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    pushHistorySnapshot(before);
    pushHistorySnapshot(newFullContent);

    setCurrentContent(newFullContent);
    latestContentRef.current = newFullContent;
    scheduleAutoSave();
    setTaskDeliverableModal((prev) => ({ ...prev, isOpen: false }));
    if (taskLine !== -1) toast.success("Deliverable inserted below task into note!");
    else if (lineIndex !== undefined) toast.success("That task is no longer in the note, so the deliverable went at the end");
    else toast.success("Deliverable added at the end of the note");
  };

  // Sync single task to project workspace tasks
  const handleSyncTaskToWorkspace = async (taskTitle: string) => {
    if (!taskTitle || !taskTitle.trim()) return;
    try {
      const res = await fetch(`/api/projects/${projectId}/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: taskTitle.trim(),
          description: `From Note: "${currentTitle}"`,
          priority: "HIGH",
          status: "PENDING",
        }),
      });

      if (res.ok) {
        const data = await res.json();
        if (onTasksChange && tasks && data.task) {
          onTasksChange([data.task, ...tasks]);
        }
        toast.success(`Task "${taskTitle}" synced to Project Tasks board!`, {
          action: onNavigateToTab
            ? {
              label: "View Tasks",
              onClick: () => onNavigateToTab("tasks"),
            }
            : undefined,
        });
      } else {
        toast.error("Failed to sync task to workspace");
      }
    } catch (err) {
      toast.error("Error syncing task");
    }
  };

  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setCurrentTitle(val);
    latestTitleRef.current = val;
    scheduleAutoSave();
  };

  const handleGenerateTitle = async () => {
    if (!activeNoteId || isGeneratingTitle) return;
    if (countWords(latestContentRef.current.replace(/^#\s*New Note\s*$/m, "")) < 3) {
      toast.error("Write a few words in the note first");
      return;
    }
    setIsGeneratingTitle(true);
    try {
      const words = countWords(latestContentRef.current);
      const title = await triggerAiNoteMetaGeneration(
        activeNoteId,
        latestTitleRef.current,
        latestContentRef.current,
        Math.max(getWordTier(words), noteDescTiersRef.current[activeNoteId] || 0),
        true
      );
      if (title) toast.success("AI named this note");
      else toast.error("AI couldn't generate a title right now");
    } finally {
      setIsGeneratingTitle(false);
    }
  };

  const handleTagsChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setCurrentTags(val);
    latestTagsRef.current = val;
    scheduleAutoSave();
  };

  const handleTogglePin = async () => {
    if (!activeNoteId) return;
    const newPinned = !isPinned;
    setIsPinned(newPinned);
    latestPinnedRef.current = newPinned;
    if (autoSaveTimeoutRef.current) clearTimeout(autoSaveTimeoutRef.current);
    await saveNoteToServer(
      activeNoteId,
      latestTitleRef.current,
      latestContentRef.current,
      latestTagsRef.current,
      newPinned,
      latestDescriptionRef.current
    );
    toast.success(newPinned ? "Note pinned to top" : "Note unpinned");
  };

  const handleSelectNote = (noteId: string) => {
    setIsDailyBriefOpen(false);
    if (noteId === activeNoteId) {
      setMobileView("editor");
      return;
    }
    if (activeNoteId && saveStatus === "unsaved") {
      saveNoteToServer(
        activeNoteId,
        latestTitleRef.current,
        latestContentRef.current,
        latestTagsRef.current,
        latestPinnedRef.current,
        latestDescriptionRef.current
      );
    }
    setActiveNoteId(noteId);
    setMobileView("editor");
  };

  const handleCreateNote = async () => {
    if (isCreatingNote) return;
    setIsCreatingNote(true);
    try {
      const note = await store.createNote(projectId, { title: "New Note", content: "# New Note", tags: "General" });
      lastLoadedNoteIdRef.current = null;
      setActiveNoteId(note.id);
      setIsDailyBriefOpen(false);
      setMobileView("editor");
      toast.success("New note created!");
    } catch (err) {
      toast.error("Failed to create note");
    } finally {
      setIsCreatingNote(false);
    }
  };

  // Opening from the mobile sidebar acts like picking from the list. No deps: the handlers read
  // this render's state, so the controller is refreshed on every render.
  React.useImperativeHandle(controllerRef, () => ({
    openNote: (noteId: string) => {
      setLinkBackStack([]);
      if (noteId === DAILY_BRIEF_ID) handleOpenDailyBrief();
      else if (notesRef.current.some((n) => n.id === noteId)) handleSelectNote(noteId);
    },
    createNote: () => {
      setLinkBackStack([]);
      handleCreateNote();
    },
  }));

  // Follow a [[link]]: open the note with that title, or create it first if none exists yet
  const openNoteLink = async (title: string) => {
    const fromId = isDailyBriefOpen ? DAILY_BRIEF_ID : activeNoteId;
    const existing = notes.find((n) => normalizeNoteTitle(n.title) === normalizeNoteTitle(title));
    if (existing && !isDailyBriefOpen && existing.id === activeNoteId) return;

    if (existing) {
      if (fromId) setLinkBackStack((prev) => [...prev, fromId].slice(-20));
      handleSelectNote(existing.id);
      return;
    }

    try {
      if (activeNoteId && saveStatus === "unsaved") {
        if (autoSaveTimeoutRef.current) clearTimeout(autoSaveTimeoutRef.current);
        await saveNoteToServer(
          activeNoteId,
          latestTitleRef.current,
          latestContentRef.current,
          latestTagsRef.current,
          latestPinnedRef.current,
          latestDescriptionRef.current
        );
      }
      const created = await store.createNote(projectId, {
        title: title.trim(),
        content: `# ${title.trim()}\n`,
        tags: "General",
      });
      if (fromId) setLinkBackStack((prev) => [...prev, fromId].slice(-20));
      lastLoadedNoteIdRef.current = null;
      setActiveNoteId(created.id);
      setIsDailyBriefOpen(false);
      setMobileView("editor");
      toast.success(`Created note "${created.title}"`);
    } catch (err) {
      console.error("Failed to create linked note:", err);
      toast.error("Couldn't create that note");
    }
  };

  // Most recent place left via a link that still exists
  const backTargetId =
    [...linkBackStack].reverse().find((id) => id === DAILY_BRIEF_ID || notes.some((n) => n.id === id)) ?? null;
  const backTargetLabel =
    backTargetId === DAILY_BRIEF_ID ? "Daily Brief" : notes.find((n) => n.id === backTargetId)?.title || "Untitled Note";

  const goBackFromLink = () => {
    if (!backTargetId) return;
    setLinkBackStack(linkBackStack.slice(0, linkBackStack.lastIndexOf(backTargetId)));
    if (backTargetId === DAILY_BRIEF_ID) handleOpenDailyBrief();
    else handleSelectNote(backTargetId);
  };

  const openLinkPickerAtCursor = (e: React.MouseEvent<HTMLElement>) => {
    const editor = markdownEditorRef.current;
    if (!editor) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const from = editor.selectionStart;
    const to = editor.selectionEnd;
    setLinkPicker({
      anchor: { left: rect.left, top: rect.top, bottom: rect.bottom },
      target: { from, to },
      initialQuery: editor.value.slice(from, to).trim(),
    });
  };

  const insertNoteLink = (title: string) => {
    if (!linkPicker) return;
    const { target } = linkPicker;
    const link = `[[${title.trim()}]]`;
    setLinkPicker(null);

    const before = latestContentRef.current;
    const next = before.slice(0, target.from) + link + before.slice(target.to);

    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    pushHistorySnapshot(before);
    pushHistorySnapshot(next);
    setCurrentContent(next);
    latestContentRef.current = next;
    scheduleAutoSave();

    const caret = target.from + link.length;
    setTimeout(() => {
      markdownEditorRef.current?.focus();
      markdownEditorRef.current?.setSelectionRange(caret, caret);
    }, 10);
  };

  const closeLinkPicker = (reason: "escape" | "outside") => {
    const target = linkPicker?.target;
    setLinkPicker(null);
    if (reason !== "escape" || !target) return;
    setTimeout(() => {
      markdownEditorRef.current?.focus();
      markdownEditorRef.current?.setSelectionRange(target.to, target.to);
    }, 10);
  };

  // Asks first. Deleting the open note opens another one, and goes back to the list on phones.
  const handleDeleteNote = async (id: string) => {
    if (!confirm("Are you sure you want to delete this note?")) return;

    try {
      const updated = notes.filter((n) => n.id !== id);
      if (activeNoteId === id) {
        lastLoadedNoteIdRef.current = null;
        setActiveNoteId(updated.length > 0 ? updated[0].id : null);
        setMobileView("list");
      }
      await store.deleteNote(id);
      toast.success("Note deleted");
    } catch {
      toast.error("Failed to delete note");
    }
  };

  const handleCopyNote = () => {
    navigator.clipboard.writeText(`${currentTitle}\n\n${currentContent}`);
    toast.success("Note copied to clipboard!");
  };

  const handleDownloadNote = () => {
    const blob = new Blob([`${currentTitle}\n\n${currentContent}`], {
      type: "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${currentTitle.toLowerCase().replace(/\s+/g, "-") || "note"}.md`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Note downloaded");
  };

  const filteredNotes = React.useMemo(() => {
    return [...notes]
      .filter(
        (n) =>
          n.title.toLowerCase().includes(searchNotes.toLowerCase()) ||
          n.content.toLowerCase().includes(searchNotes.toLowerCase()) ||
          (n.tags && n.tags.toLowerCase().includes(searchNotes.toLowerCase()))
      )
      .sort((a, b) => {
        // Pinned notes always come first
        if (a.isPinned && !b.isPinned) return -1;
        if (!a.isPinned && b.isPinned) return 1;

        // Within same pin status, most recently edited first
        const timeA = new Date(a.updatedAt || a.createdAt || 0).getTime();
        const timeB = new Date(b.updatedAt || b.createdAt || 0).getTime();
        return timeB - timeA || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);
      });
  }, [notes, searchNotes]);

  // Cards only re-measure when the order changes. Without this, the extra re-renders a save causes
  // (save status, toast, project counts) re-measure mid-move and cut the glide short.
  const notesOrderKey = filteredNotes.map((n) => n.id).join(",");

  const wordCount = currentContent.trim() ? currentContent.trim().split(/\s+/).length : 0;
  const charCount = currentContent.length;
  const readTimeMin = Math.max(1, Math.ceil(wordCount / 200));

  // Ribbon and header dropdowns. A keyboard-opened menu (click with detail 0) focuses its first item.
  const toggleMenu = (id: RibbonMenuId, e: React.MouseEvent<HTMLElement>) => {
    const trigger = e.currentTarget;
    const viaKeyboard = e.detail === 0;
    setOpenMenu((open) => (open?.id === id ? null : { id, trigger, viaKeyboard }));
  };

  const handleMenuSelect = (id: string) => {
    const cmd = EDITOR_COMMANDS.find((c) => c.id === id);
    if (cmd) runEditorCommand(cmd);
    else if (id === "copy") handleCopyNote();
    else if (id === "download") handleDownloadNote();
    else if (id === "export") onNavigateToTab?.("export");
    else if (id === "delete" && activeNoteId) handleDeleteNote(activeNoteId);
    else if (id === "pin") handleTogglePin();
    else if (id === "ai-title") handleGenerateTitle();
  };

  // Voice dictation types into the note live; the final transcript replaces the live text
  const handleVoiceInterim = (interimText: string) => {
    if (voiceBaseContentRef.current === null) {
      voiceBaseContentRef.current = currentContent;
    }
    const base = voiceBaseContentRef.current;
    const separator = base && !base.endsWith("\n") && !base.endsWith(" ") ? " " : "";
    const liveContent = base + separator + interimText;
    setCurrentContent(liveContent);
    latestContentRef.current = liveContent;
  };

  const handleVoiceTranscript = (finalTranscript: string) => {
    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }

    const base = voiceBaseContentRef.current !== null ? voiceBaseContentRef.current : currentContent;
    voiceBaseContentRef.current = null;

    const separator = base && !base.endsWith("\n") && !base.endsWith(" ") ? " " : "";
    const newContent = base + separator + finalTranscript;

    pushHistorySnapshot(base);
    pushHistorySnapshot(newContent);
    setCurrentContent(newContent);
    latestContentRef.current = newContent;
    scheduleAutoSave();

    toast.success("Voice transcribed directly into note!", {
      action: {
        label: "Undo (Ctrl+Z)",
        onClick: () => handleUndo(),
      },
      duration: 4000,
    });
  };

  // Gemini AI Assistant: its result replaces the note's content (undoable)
  const handleAiResult = (aiText: string) => {
    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }
    pushHistorySnapshot(currentContent);
    pushHistorySnapshot(aiText);
    setCurrentContent(aiText);
    latestContentRef.current = aiText;
    scheduleAutoSave();
    toast.success("AI response applied!", {
      action: {
        label: "Undo (Ctrl+Z)",
        onClick: () => handleUndo(),
      },
      duration: 5000,
    });
  };

  // On phones the header has no room for Pin and the AI title button, so the ⋯ menu carries them
  const moreMenuEntries: PopupMenuEntry[] = [
    ...(isPhone
      ? ([
          { id: "pin", label: isPinned ? "Unpin note" : "Pin to top", icon: Pin },
          { id: "ai-title", label: "Generate title with AI", icon: Sparkles },
          "divider",
        ] satisfies PopupMenuEntry[])
      : []),
    ...MORE_MENU.filter((entry) => onNavigateToTab || entry === "divider" || entry.id !== "export"),
  ];

  return (
    <div className="flex flex-col lg:flex-row h-full min-h-0 bg-white relative overflow-hidden">
      {/* Left Sidebar: Notes Navigator */}
      <div
        className={cn(
          "w-full lg:w-72 border-r-2 border-gray-200 bg-[#F3F4F6] flex-col shrink-0 h-full overflow-hidden",
          mobileView === "editor" ? "hidden lg:flex" : "flex"
        )}
      >
        <div className="p-3 border-b-2 border-gray-200 bg-white shrink-0">
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-1.5">
              <FileText className="w-4 h-4 text-[#3B82F6]" strokeWidth={2.5} />
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-gray-900">
                Notes ({notes.length})
              </h3>
            </div>
            <Tooltip label="New note">
              <Button
                variant="primary"
                size="sm"
                onClick={handleCreateNote}
                disabled={isCreatingNote}
                className="gap-1 text-xs h-7 px-2.5 active:scale-95 transition-all shadow-sm cursor-pointer"
              >
                {isCreatingNote ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Creating...</span>
                  </>
                ) : (
                  <>
                    <Plus className="w-3.5 h-3.5" strokeWidth={3} />
                    <span>New Note</span>
                  </>
                )}
              </Button>
            </Tooltip>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              placeholder="Filter notes by title or tags..."
              value={searchNotes}
              onChange={(e) => setSearchNotes(e.target.value)}
              className="w-full h-8 max-md:h-11 pl-8 pr-2.5 rounded-md max-md:rounded-lg bg-[#F3F4F6] text-sm font-medium text-gray-900 placeholder:text-gray-400 border-2 border-transparent outline-none focus:bg-white focus:border-[#3B82F6] transition-all"
            />
          </div>
        </div>

        {/* Notes Items List. Cards glide to their new place when the order changes (an edited note
            moves to the top); reduced-motion users get instant moves. */}
        <MotionConfig reducedMotion="user">
        {/* relative: popLayout positions a leaving card against its nearest positioned ancestor */}
        <motion.div layoutScroll className="relative flex-1 overflow-y-auto p-2.5 space-y-1.5">
          {/* Daily Brief: always the first item, a fresh page each day */}
          {!searchNotes && (() => {
            const todayBrief = briefIndex?.find((b) => b.date === todayKey);
            const pastCount = briefIndex ? briefIndex.filter((b) => b.date < todayKey).length : null;
            return (
              <div
                role="button"
                tabIndex={0}
                onClick={() => {
                  setLinkBackStack([]);
                  handleOpenDailyBrief();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setLinkBackStack([]);
                    handleOpenDailyBrief();
                  }
                }}
                className={cn(
                  "group p-3.5 rounded-lg cursor-pointer transition-all duration-150 select-none relative active:scale-[0.98] border-2 outline-none focus-visible:ring-2 focus-visible:ring-blue-400",
                  isDailyBriefOpen
                    ? "bg-white border-blue-200 border-l-4 border-l-[#3B82F6] shadow-sm"
                    : "bg-blue-50/70 border-blue-100 hover:bg-white hover:scale-[1.01]"
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <CalendarDays className="w-4 h-4 text-[#3B82F6] shrink-0" strokeWidth={2.4} />
                    <h4 className="text-sm font-bold text-gray-900 truncate leading-tight">Daily Brief</h4>
                  </div>
                  <span className="text-[10px] max-md:text-[11px] font-extrabold uppercase tracking-wider text-[#3B82F6] shrink-0">
                    {formatBriefDate(todayKey, "short")}
                  </span>
                </div>
                <p className="text-xs text-gray-500 line-clamp-2 mt-1.5 leading-relaxed break-words">
                  {todayBrief?.preview || "Nothing yet today. Tap to plan your day."}
                </p>
                <div className="flex items-center justify-between gap-2 mt-2 pt-2 border-t border-blue-100 text-[11px] font-semibold text-gray-500">
                  <span>
                    {todayBrief && todayBrief.tasksTotal > 0
                      ? `${todayBrief.tasksDone}/${todayBrief.tasksTotal} tasks done`
                      : "Today"}
                  </span>
                  {pastCount !== null && pastCount > 0 && (
                    <span className="flex items-center gap-1 text-gray-400">
                      <History className="w-3 h-3" />
                      {pastCount} past {pastCount === 1 ? "brief" : "briefs"}
                    </span>
                  )}
                </div>
              </div>
            );
          })()}

          {filteredNotes.length === 0 ? (
            <div className="p-6 text-center bg-white rounded-lg border-2 border-dashed border-gray-300">
              <FileText className="w-6 h-6 text-gray-400 mx-auto mb-1.5" />
              <p className="text-xs font-bold text-gray-600">No notes found</p>
              <Button
                variant="primary"
                size="sm"
                onClick={handleCreateNote}
                disabled={isCreatingNote}
                className="mt-3 text-xs w-full active:scale-95 transition-all gap-1.5 cursor-pointer"
              >
                {isCreatingNote ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Creating Note...</span>
                  </>
                ) : (
                  <>
                    <Plus className="w-3.5 h-3.5" />
                    <span>Create Note</span>
                  </>
                )}
              </Button>
            </div>
          ) : (
            <AnimatePresence initial={false} mode="popLayout">
            {filteredNotes.map((note) => {
              const isSelected = !isDailyBriefOpen && note.id === activeNoteId;
              const words = countWords(note.content);
              const hasAiDescription = words >= 15 && Boolean(note.description);
              const fullNoteSnippet = hasAiDescription
                ? note.description!
                : (note.content.replace(/[#*`_>\[\]]/g, "").trim() || "Empty note...");

              return (
                <motion.div
                  key={note.id}
                  layout="position"
                  layoutDependency={notesOrderKey}
                  initial={{ opacity: 0, y: -8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.15 } }}
                  transition={{ type: "spring", stiffness: 500, damping: 40, mass: 0.8 }}
                  whileHover={isSelected ? undefined : { scale: 1.01 }}
                  whileTap={{ scale: 0.98 }}
                  onClick={() => {
                    setLinkBackStack([]);
                    handleSelectNote(note.id);
                  }}
                  className={cn(
                    // Colors only: a CSS transition on scale/transform fights framer-motion while a card
                    // moves, so the hover/press scale comes from whileHover/whileTap instead
                    "group p-3.5 rounded-lg cursor-pointer transition-colors duration-150 select-none relative",
                    isSelected
                      ? "bg-white border-l-4 border-l-[#3B82F6] text-gray-900 shadow-sm"
                      : "bg-white/70 hover:bg-white text-gray-700"
                  )}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {note.isPinned && (
                        <Pin className="w-3.5 h-3.5 text-[#F59E0B] fill-[#F59E0B] shrink-0" />
                      )}
                      <h4 className="text-sm font-bold truncate leading-tight">
                        {note.title || "Untitled Note"}
                      </h4>
                    </div>

                    <Tooltip label="Delete note">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteNote(note.id);
                        }}
                        aria-label="Delete note"
                        // Phones: a 44px target that overhangs the card's padding, so the card doesn't grow
                        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100 p-1 max-md:p-0 max-md:w-11 max-md:h-11 max-md:-my-3 max-md:-mr-3 max-md:flex max-md:items-center max-md:justify-center max-md:shrink-0 text-gray-400 hover:text-red-600 rounded max-md:rounded-lg transition-opacity"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </Tooltip>
                  </div>

                  <p
                    title={fullNoteSnippet}
                    className="text-xs text-gray-500 line-clamp-3 mt-1.5 font-normal leading-relaxed break-words"
                  >
                    {fullNoteSnippet}
                  </p>

                  <div className="flex items-center justify-between gap-2 mt-2 pt-2 border-t border-gray-100 text-[11px] text-gray-400 font-medium">
                    <span className="font-semibold text-gray-500" title="Last edited">
                      {formatDate(note.updatedAt || note.createdAt)}
                    </span>
                    <div className="flex items-center gap-1">
                      {hasAiDescription && (
                        <span
                          title="AI generated note summary"
                          className="inline-flex items-center gap-0.5 text-[9px] max-md:text-[11px] font-bold text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200/60"
                        >
                          <Sparkles className="w-2.5 h-2.5" />
                          <span>AI</span>
                        </span>
                      )}
                      {note.tags && (
                        <span className="truncate max-w-[100px] bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded font-semibold text-[10px] max-md:text-[11px]">
                          {note.tags}
                        </span>
                      )}
                    </div>
                  </div>
                </motion.div>
              );
            })}
            </AnimatePresence>
          )}
        </motion.div>
        </MotionConfig>
      </div>

      {/* Main Advance Editor Area */}
      {isDailyBriefOpen ? (
        <DailyBriefPanel
          projectId={projectId}
          todayKey={todayKey}
          briefs={briefIndex}
          linkTitles={linkTitles}
          linkNotes={notes}
          onOpenLink={openNoteLink}
          onBack={() => setMobileView("list")}
          className={mobileView === "list" ? "hidden lg:flex" : "flex"}
        />
      ) : activeNoteId ? (
        <div
          className={cn(
            "flex-1 min-h-0 min-w-0 flex-col bg-white overflow-hidden relative",
            mobileView === "list" ? "hidden lg:flex" : "flex"
          )}
          // iOS draws the keyboard over the page: lift the bottom toolbar above it
          style={keyboardInset ? { paddingBottom: keyboardInset } : undefined}
        >
          {isPhone ? (
            /* Phone header: back, title, note switcher and actions in one row; tags, word count
               and save state under it */
            <div className="shrink-0 bg-white border-b border-gray-200">
              <div className="flex items-center gap-0.5 h-12 px-1">
                <button
                  type="button"
                  onClick={() => setMobileView("list")}
                  aria-label="Back to notes"
                  className={PHONE_HEADER_BUTTON}
                >
                  <ChevronLeft className="w-6 h-6" />
                </button>
                <input
                  type="text"
                  value={currentTitle}
                  onChange={handleTitleChange}
                  placeholder="Untitled note"
                  aria-label="Note title"
                  className="keep-font-size flex-1 min-w-0 px-1 text-lg font-bold text-gray-900 bg-transparent border-none outline-none placeholder:text-gray-300 truncate"
                />
                {isGeneratingTitle && <Loader2 className="w-4 h-4 mx-1 animate-spin text-[#3B82F6] shrink-0" />}
                {onOpenNotesSwitcher && (
                  <button
                    type="button"
                    onClick={onOpenNotesSwitcher}
                    aria-label="Switch note"
                    className={PHONE_HEADER_BUTTON}
                  >
                    <PanelLeftOpen className="w-5 h-5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => toggleMenu("more", e)}
                  aria-label="Note actions"
                  aria-haspopup="menu"
                  aria-expanded={openMenu?.id === "more"}
                  className={cn(PHONE_HEADER_BUTTON, openMenu?.id === "more" && "bg-gray-100")}
                >
                  <EllipsisVertical className="w-5 h-5" />
                </button>
              </div>

              <div className="flex items-center gap-2 pl-4 pr-3">
                {isPinned && <Pin className="w-3.5 h-3.5 text-[#F59E0B] fill-[#F59E0B] shrink-0" aria-label="Pinned" />}
                <Tag className="w-3.5 h-3.5 text-gray-400 shrink-0" />
                <input
                  type="text"
                  value={currentTags}
                  onChange={handleTagsChange}
                  placeholder="Add tags"
                  aria-label="Tags"
                  className="flex-1 min-w-0 h-11 text-gray-600 font-medium placeholder:text-gray-400 bg-transparent border-none outline-none truncate"
                />
                <span className="shrink-0 text-xs font-semibold text-gray-400">
                  {wordCount} {wordCount === 1 ? "word" : "words"}
                </span>
                <button
                  type="button"
                  onClick={saveNow}
                  aria-label="Save now"
                  className={cn(
                    "shrink-0 h-9 px-3 -mr-1 flex items-center gap-1 rounded-full text-xs font-bold transition cursor-pointer",
                    saveStatus === "saved" && "text-emerald-700",
                    saveStatus === "saving" && "text-blue-700",
                    saveStatus === "unsaved" && "bg-amber-50 text-amber-800 active:bg-amber-100"
                  )}
                >
                  {saveStatus === "saved" && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
                  {saveStatus === "saving" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {saveStatus === "unsaved" && <Save className="w-3.5 h-3.5" />}
                  <span>{saveStatus === "saved" ? "Saved" : saveStatus === "saving" ? "Saving" : "Save"}</span>
                </button>
              </div>
            </div>
          ) : (
          /* Note header: title, tags and note actions */
          <div className="shrink-0 p-2.5 sm:p-4 border-b-2 border-gray-200 bg-white">
            <div className="flex items-center justify-between gap-2">
              {/* Left: Back Button (below lg) + Title & Tags */}
              <div className="flex items-center gap-2 flex-1 min-w-0">
                <Tooltip label="Back to notes">
                  <button
                    type="button"
                    onClick={() => setMobileView("list")}
                    className="lg:hidden flex items-center gap-1 text-xs font-bold text-gray-700 bg-gray-100 hover:bg-gray-200 p-1.5 sm:px-2.5 sm:py-1.5 rounded-md transition cursor-pointer shrink-0"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span className="hidden sm:inline text-xs">Notes</span>
                  </button>
                </Tooltip>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={currentTitle}
                      onChange={handleTitleChange}
                      placeholder="Note Title..."
                      className="keep-font-size flex-1 min-w-0 text-lg sm:text-2xl font-extrabold text-gray-900 border-none outline-none placeholder:text-gray-300 bg-transparent truncate"
                    />
                    <Tooltip label="Generate title with AI">
                      <button
                        type="button"
                        onClick={handleGenerateTitle}
                        disabled={isGeneratingTitle}
                        className="p-1 rounded-md text-blue-600 hover:bg-blue-50 disabled:opacity-60 transition cursor-pointer shrink-0"
                      >
                        {isGeneratingTitle ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Sparkles className="w-4 h-4" />
                        )}
                      </button>
                    </Tooltip>
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <Tag className="w-3 h-3 text-gray-400 shrink-0" />
                    <input
                      type="text"
                      value={currentTags}
                      onChange={handleTagsChange}
                      placeholder="Add tags (e.g., Requirements)..."
                      className="text-xs text-gray-600 font-medium placeholder:text-gray-400 border-none outline-none w-full bg-transparent truncate"
                    />
                  </div>
                </div>
              </div>

              {/* Right: Save, Voice, AI, Pin, More */}
              <div className="flex items-center gap-1 sm:gap-2 shrink-0">
                <Tooltip label="Save now" shortcut="Mod+S">
                  <button
                    type="button"
                    onClick={saveNow}
                    className={cn(
                      "h-8 text-[11px] sm:text-xs font-bold flex items-center gap-1 px-2 rounded-md select-none cursor-pointer transition shrink-0",
                      saveStatus === "saved" && "bg-emerald-50 text-emerald-800 hover:bg-emerald-100",
                      saveStatus === "saving" && "bg-blue-50 text-blue-800",
                      saveStatus === "unsaved" && "bg-amber-50 text-amber-900 hover:bg-amber-100"
                    )}
                  >
                    {saveStatus === "saved" && (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#10B981]" strokeWidth={3} />
                        <span className="hidden sm:inline">Saved</span>
                      </>
                    )}
                    {saveStatus === "saving" && (
                      <>
                        <Clock className="w-3.5 h-3.5 text-[#3B82F6] animate-spin" />
                        <span className="hidden sm:inline">Saving...</span>
                      </>
                    )}
                    {saveStatus === "unsaved" && (
                      <>
                        <Save className="w-3.5 h-3.5 text-[#F59E0B]" />
                        <span className="hidden sm:inline">Save</span>
                      </>
                    )}
                  </button>
                </Tooltip>

                {/* Live Voice STT Dictation directly into Notepad */}
                <VoiceMicButton
                  onInterimTranscript={handleVoiceInterim}
                  onTranscript={handleVoiceTranscript}
                  variant="rose"
                  size="sm"
                  label="Voice (Live)"
                />

                {/* Gemini AI Assistant (for a touch selection: the selection's AI menu) */}
                <div {...selectionAiButtonProps} className={cn("flex rounded-lg", touchSelection && "ring-2 ring-[#3B82F6]")}>
                  <AIMagicButton
                    getText={() => currentContent}
                    onResult={handleAiResult}
                    context={`Project Note: ${currentTitle}`}
                    variant="secondary"
                    size="sm"
                  />
                </div>

                <Tooltip label={isPinned ? "Unpin note" : "Pin note"}>
                  <Button
                    variant={isPinned ? "amber" : "secondary"}
                    size="sm"
                    onClick={handleTogglePin}
                    className="h-8 px-2 text-xs"
                  >
                    <Pin className={cn("w-3.5 h-3.5", isPinned && "fill-current")} />
                    <span className="hidden md:inline">{isPinned ? "Pinned" : "Pin"}</span>
                  </Button>
                </Tooltip>

                {/* Copy, download, export and delete */}
                <Tooltip label="More actions" disabled={openMenu?.id === "more"}>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={(e) => toggleMenu("more", e)}
                    aria-haspopup="menu"
                    aria-expanded={openMenu?.id === "more"}
                    className="h-8 px-2 text-xs"
                  >
                    <Ellipsis className="w-4 h-4" />
                  </Button>
                </Tooltip>
              </div>
            </div>
          </div>
          )}

          {/* Back to where a [[link]] was followed from */}
          {backTargetId && (
            <button
              type="button"
              onClick={goBackFromLink}
              className="flex items-center gap-1.5 px-3 sm:px-4 py-1.5 bg-blue-50 border-b border-blue-100 text-xs font-bold text-[#2563EB] hover:bg-blue-100 transition cursor-pointer text-left shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Back to {backTargetLabel}</span>
            </button>
          )}

          {/* Formatting ribbon: one row that scrolls sideways on narrow screens. Its menus are
              fixed-position layers, so the scrolling row can't clip them. On phones it sits at the
              bottom, under the thumb and just above the keyboard, with Voice and AI beside it.
              Installed to the home screen, it reaches the screen's rounded corners and gesture
              bar, so it keeps clear of them with extra bottom and side padding. */}
          <div
            onMouseDown={keepEditorFocus}
            className={cn(
              "shrink-0 flex items-center select-none",
              isPhone
                ? "order-last bg-white border-t border-gray-200 pl-1 pr-1.5 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] standalone:px-3 standalone:pb-[max(1rem,env(safe-area-inset-bottom))]"
                : "px-2 sm:px-4 py-1 bg-[#F3F4F6] border-b-2 border-gray-200"
            )}
          >
          <div
            className={cn(
              "flex-1 min-w-0 flex items-center gap-0.5 sm:gap-1 max-md:gap-2 overflow-x-auto no-scrollbar",
              // Phones: the row's end fades out to show it scrolls; the padding lets the last button clear the fade
              isPhone && "pr-6 [mask-image:linear-gradient(to_right,#000_calc(100%-2rem),transparent)]"
            )}
          >
            <Tooltip label="Undo" shortcut="Mod+Z">
              <button type="button" onClick={handleUndo} disabled={historyIndex <= 0} className={RIBBON_BUTTON}>
                <Undo2 className="w-4 h-4" />
              </button>
            </Tooltip>
            <Tooltip label="Redo" shortcut="Mod+Y">
              <button
                type="button"
                onClick={handleRedo}
                disabled={historyIndex >= history.length - 1}
                className={RIBBON_BUTTON}
              >
                <Redo2 className="w-4 h-4" />
              </button>
            </Tooltip>

            <div className={RIBBON_DIVIDER} />

            {/* Bold, italic... are for mouse and keyboard: phones keep to the OS's own text menu
                (a hardware keyboard's shortcuts still work there) */}
            {!isPhone && (
              <>
                {RIBBON_FORMATS.map((format) => (
                  <Tooltip key={format.label} label={format.label} shortcut={format.shortcut}>
                    <button
                      type="button"
                      onClick={() => applyFormatting(format.marker, format.marker)}
                      className={cn(RIBBON_BUTTON, format === FORMATS.highlight && "text-amber-600")}
                    >
                      <format.icon className="w-4 h-4" />
                    </button>
                  </Tooltip>
                ))}

                <div className={RIBBON_DIVIDER} />
              </>
            )}

            <Tooltip label="Heading" disabled={openMenu?.id === "heading"}>
              <button
                type="button"
                onClick={(e) => toggleMenu("heading", e)}
                aria-haspopup="menu"
                aria-expanded={openMenu?.id === "heading"}
                className={RIBBON_BUTTON}
              >
                <Heading className="w-4 h-4" />
                <ChevronDown className="w-3 h-3 opacity-60" />
              </button>
            </Tooltip>

            <div className={RIBBON_DIVIDER} />

            <Tooltip label="Bullet list">
              <button type="button" onClick={() => runEditorCommand(BULLET_COMMAND)} className={RIBBON_BUTTON}>
                <List className="w-4 h-4" />
              </button>
            </Tooltip>
            <Tooltip label="Numbered list">
              <button type="button" onClick={() => runEditorCommand(NUMBERED_COMMAND)} className={RIBBON_BUTTON}>
                <ListOrdered className="w-4 h-4" />
              </button>
            </Tooltip>
            <Tooltip label="Checkbox">
              <button
                type="button"
                onClick={() => runEditorCommand(CHECKBOX_COMMAND)}
                className={cn(RIBBON_BUTTON, "text-[#3B82F6] font-bold bg-blue-50 hover:bg-blue-100")}
              >
                <CheckSquare className="w-4 h-4" />
                <span className="text-[11px] whitespace-nowrap max-md:hidden">Checkbox</span>
              </button>
            </Tooltip>
            <Tooltip label="Smart format: checkboxes, headings and lists for this note">
              <button
                type="button"
                onClick={smartFormat.scanNote}
                onMouseDown={keepEditorFocus}
                className={cn(RIBBON_BUTTON, "text-violet-700 hover:bg-violet-50")}
              >
                <Wand className="w-4 h-4" />
                <span className="text-[11px] whitespace-nowrap max-md:hidden">Format</span>
              </button>
            </Tooltip>

            <div className={RIBBON_DIVIDER} />

            <Tooltip label="Link to note (or type [[)">
              <button type="button" onClick={openLinkPickerAtCursor} className={RIBBON_BUTTON}>
                <Link2 className="w-4 h-4" />
                <span className="text-[11px] whitespace-nowrap max-md:hidden">Link</span>
              </button>
            </Tooltip>
            <Tooltip label="Insert" disabled={openMenu?.id === "insert"}>
              <button
                type="button"
                onClick={(e) => toggleMenu("insert", e)}
                aria-haspopup="menu"
                aria-expanded={openMenu?.id === "insert"}
                className={RIBBON_BUTTON}
              >
                <Plus className="w-4 h-4" />
                <span className="text-[11px] whitespace-nowrap max-md:hidden">Insert</span>
                <ChevronDown className="w-3 h-3 opacity-60" />
              </button>
            </Tooltip>
          </div>

          {/* Phones: Voice and AI stay in view at the toolbar's end (outside the scrolling row,
              which would clip their menus); the menus open upward. Both menus are 18rem wide and
              hang left from their button's right edge; in this order both fit a 360px screen. */}
          {isPhone && (
            <div className="shrink-0 flex items-center gap-1 pl-1.5 ml-1 border-l border-gray-200">
              {/* For text selected by touch it opens the selection's AI menu instead */}
              <div {...selectionAiButtonProps} className={cn("flex rounded-lg", touchSelection && "ring-2 ring-[#3B82F6]")}>
                <AIMagicButton
                  getText={() => currentContent}
                  onResult={handleAiResult}
                  context={`Project Note: ${currentTitle}`}
                  variant="secondary"
                  size="sm"
                  menuSide="top"
                />
              </div>
              <VoiceMicButton
                onInterimTranscript={handleVoiceInterim}
                onTranscript={handleVoiceTranscript}
                variant="rose"
                size="sm"
                label=""
                menuSide="top"
              />
            </div>
          )}
          </div>

          {/* Editor: the only part that scrolls. Full-bleed on phones. */}
          <div className={cn("relative flex-1 min-h-0 flex flex-col bg-white", !isPhone && "p-2 sm:p-6")}>
            <div
              ref={editorBoxRef}
              onPointerDownCapture={(e) => noteEditorPointer(e.pointerType)}
              onTouchStartCapture={() => noteEditorPointer("touch")}
              className={cn(
                "flex-1 min-h-0 overflow-hidden",
                !isPhone &&
                  "rounded-xl bg-[#F8FAFC] border-2 border-transparent focus-within:bg-white focus-within:border-[#3B82F6] transition-colors"
              )}
            >
              <MarkdownLiveEditor
                handleRef={markdownEditorRef}
                value={currentContent}
                onChange={handleContentChange}
                onKeyDown={handleEditorKeyDown}
                onSelectionChange={handleSelectText}
                onContextMenu={handleContextMenu}
                onToggleTask={toggleMarkdownTaskAt}
                onTaskMenu={openTaskMenu}
                linkTitles={linkTitles}
                onOpenLink={openNoteLink}
                onScroll={() => setBubbleToolbar(null)}
                placeholder="Start writing. Type / for headings, lists and checkboxes, or [[ to link a note."
                highlight={smartFormat.highlight}
                className="md-live-editor h-full font-sans text-sm"
              />
            </div>
            {smartFormat.card && <SmartFormatCard {...smartFormat.card} />}
          </div>

          {/* Bottom Notepad Info Bar (phones show the word count in the header instead) */}
          {!isPhone && (
            <div className="shrink-0 px-4 md:px-6 py-2 bg-[#F3F4F6] border-t-2 border-gray-200 flex items-center justify-between gap-3 text-xs font-bold text-gray-500">
              <div className="flex items-center gap-4">
                <span>{wordCount} words</span>
                <span>{charCount} characters</span>
                <span className="hidden sm:inline text-gray-400">• {readTimeMin} min read</span>
              </div>
              <span className="hidden md:inline text-gray-400 truncate">
                Type <kbd className="px-1.5 py-0.5 rounded bg-gray-200 text-gray-800 text-[10px]">/</kbd> for commands,{" "}
                <kbd className="px-1.5 py-0.5 rounded bg-gray-200 text-gray-800 text-[10px]">[[</kbd> to link a note
              </span>
            </div>
          )}

          {/* Slash command palette (the same commands as the ribbon) */}
          {slashMenu && (
            <div
              ref={slashMenuRef}
              role="listbox"
              aria-label="Commands"
              onClick={(e) => e.stopPropagation()}
              onMouseDown={keepEditorFocus}
              className="fixed left-0 top-0 z-50 flex flex-col bg-white border-gray-300 shadow-xl overflow-hidden select-none md:w-72 md:max-h-80 md:rounded-xl md:border-2 max-md:rounded-t-xl max-md:border-t-2"
            >
              <div className="p-2 border-b border-gray-100 bg-gray-50 flex items-center justify-between shrink-0">
                <span className="text-[10px] max-md:text-xs font-extrabold uppercase tracking-wider text-gray-500">Commands</span>
                <span className="text-[10px] text-gray-400 max-md:hidden">↑↓ to move, Enter to insert</span>
              </div>

              <div className="min-h-0 overflow-y-auto p-1.5 space-y-1">
                {filteredSlashCommands.length === 0 ? (
                  <div className="p-4 text-center text-xs text-gray-400">No matching commands found</div>
                ) : (
                  filteredSlashCommands.map((cmd, idx) => {
                    const Icon = cmd.icon;
                    const isSelected = idx === slashMenu.selectedIndex;
                    return (
                      <button
                        key={cmd.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => applySlashCommand(cmd)}
                        className={cn(
                          "w-full text-left p-2 rounded-lg transition flex items-center gap-2.5 group cursor-pointer",
                          isSelected ? "bg-blue-50 text-[#3B82F6]" : "hover:bg-gray-100 text-gray-800"
                        )}
                      >
                        <div className={cn("p-1.5 rounded-md shrink-0", cmd.color)}>
                          <Icon className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs max-md:text-sm font-bold leading-tight">{cmd.title}</div>
                          <div className="text-[10px] max-md:text-xs text-gray-400 truncate">{cmd.description}</div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* Floating Bubble Toolbar on Selection */}
          {bubbleToolbar && (
            <div
              ref={bubbleToolbarRef}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={keepEditorFocus}
              className="fixed z-50 w-max max-w-[calc(100vw-16px)] bg-white text-gray-700 p-1 rounded-xl border-2 border-gray-200 shadow-xl flex flex-wrap items-center gap-0.5 select-none"
            >
              {BUBBLE_FORMATS.map((format) => (
                <Tooltip key={format.label} label={format.label} shortcut={format.shortcut} side="top">
                  <button
                    type="button"
                    onClick={() => applyFormatting(format.marker, format.marker)}
                    className={BUBBLE_BUTTON}
                  >
                    <format.icon className="w-3.5 h-3.5" />
                  </button>
                </Tooltip>
              ))}
              <Tooltip label="Convert to task" side="top">
                <button
                  type="button"
                  onClick={() => handleAiActionOnSelection("convert_to_checkbox")}
                  className={cn(BUBBLE_BUTTON, "px-1.5 text-xs font-semibold")}
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  <span>Task</span>
                </button>
              </Tooltip>

              <div className="w-px h-4 bg-gray-200 mx-1" />

              <Tooltip label="AI actions" side="top" disabled={contextMenu !== null}>
                <button
                  type="button"
                  onClick={openSelectionAiMenu}
                  disabled={isAiProcessingSelection}
                  aria-haspopup="menu"
                  aria-expanded={contextMenu !== null}
                  className={cn(BUBBLE_BUTTON, "px-2 text-xs font-semibold")}
                >
                  {isAiProcessingSelection ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#3B82F6]" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5 text-[#3B82F6]" />
                  )}
                  <span>AI</span>
                </button>
              </Tooltip>
            </div>
          )}
        </div>
      ) : (
        <div
          className={cn(
            "flex-1 flex-col items-center justify-center p-8 text-center bg-gray-50",
            mobileView === "list" ? "hidden lg:flex" : "flex"
          )}
        >
          <div>
            <div className="w-16 h-16 rounded-full bg-blue-50 text-[#3B82F6] flex items-center justify-center mx-auto mb-4">
              <FileText className="w-8 h-8" strokeWidth={2.5} />
            </div>
            <h3 className="text-lg font-bold text-gray-900">No Note Selected</h3>
            <p className="text-sm text-gray-500 mt-1 max-w-md mx-auto">
              Select an existing note from the sidebar or click Create New Note to start typing.
            </p>
            <Button
              variant="primary"
              size="md"
              onClick={handleCreateNote}
              disabled={isCreatingNote}
              className="mt-5 active:scale-95 transition-all gap-2 cursor-pointer shadow-md"
            >
              {isCreatingNote ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Creating Note...</span>
                </>
              ) : (
                <>
                  <Plus className="w-4 h-4" strokeWidth={2.5} />
                  <span>Create New Note</span>
                </>
              )}
            </Button>
          </div>
        </div>
      )}

      {linkPicker && (
        <NoteLinkPicker
          notes={notes}
          anchor={linkPicker.anchor}
          initialQuery={linkPicker.initialQuery}
          excludeNoteId={activeNoteId}
          onSelect={insertNoteLink}
          onClose={closeLinkPicker}
        />
      )}

      {/* AI menu for selected text: right-click, or the selection toolbar's AI button */}
      {contextMenu && (
        <FloatingLayer
          anchor={contextMenu.anchor}
          gap={2}
          ignore={contextMenu.trigger}
          onClose={() => setContextMenu(null)}
        >
          <AiActionMenu
            title="AI & Task Actions"
            subtitle={contextMenu.selectedText}
            entries={SELECTION_MENU}
            onSelect={handleAiActionOnSelection}
            onClose={() => setContextMenu(null)}
            loadingActionId={isAiProcessingSelection ? activeAiAction : null}
            disabled={isAiProcessingSelection}
            footer="Replaces the selected text · Esc to close"
          />
        </FloatingLayer>
      )}

      {/* Menu of a task line, from its ⋯ button in the editor */}
      {taskMenu && (
        <FloatingLayer
          anchor={taskMenu.anchor}
          align="end"
          ignore={taskMenu.anchor}
          onClose={() => setTaskMenu(null)}
        >
          <AiActionMenu
            title="Task actions"
            subtitle={taskMenu.taskText}
            entries={[...taskMenuEntries(looksLikeEmailTask(taskMenu.taskText)), "divider", SEND_TO_TASKS_ACTION]}
            onSelect={handleTaskMenuAction}
            onClose={() => setTaskMenu(null)}
            loadingActionId={taskAi?.lineIdx === taskMenu.lineIdx ? taskAi.action : null}
            disabled={taskAi !== null}
            submenuSide="left"
          />
        </FloatingLayer>
      )}

      {openMenu && (
        <PopupMenu
          trigger={openMenu.trigger}
          autoFocus={openMenu.viaKeyboard}
          align={openMenu.id === "more" ? "end" : "start"}
          entries={
            openMenu.id === "heading"
              ? HEADING_MENU
              : openMenu.id === "insert"
                ? INSERT_MENU
                : moreMenuEntries
          }
          onSelect={handleMenuSelect}
          onClose={() => setOpenMenu(null)}
        />
      )}

      {/* 🤖 AI Task Deliverable Modal */}
      <Modal
        isOpen={taskDeliverableModal.isOpen}
        onClose={() => setTaskDeliverableModal((prev) => ({ ...prev, isOpen: false }))}
        title={`AI Task Deliverable: "${taskDeliverableModal.taskTitle}"`}
        description="Gemini AI has generated the complete deliverable for this note task."
        maxWidth="2xl"
      >
        <div className="space-y-4">
          {taskDeliverableModal.isLoading ? (
            <div className="p-12 flex flex-col items-center justify-center gap-3 text-center">
              <Loader2 className="w-8 h-8 text-amber-500 animate-spin" />
              <p className="text-sm font-bold text-gray-700">Generating deliverable for "{taskDeliverableModal.taskTitle}"...</p>
              <p className="text-xs text-gray-400">Drafting professional email template / execution content with Gemini AI</p>
            </div>
          ) : (
            <>
              <div className="p-4 bg-gray-50 border-2 border-gray-200 rounded-xl max-h-96 overflow-y-auto font-sans text-sm text-gray-900 leading-relaxed whitespace-pre-wrap">
                {taskDeliverableModal.deliverable}
              </div>

              <div className="flex flex-col sm:flex-row items-center justify-between gap-2 pt-2 border-t border-gray-100">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    navigator.clipboard.writeText(taskDeliverableModal.deliverable);
                    toast.success("Deliverable copied to clipboard!");
                  }}
                  className="gap-1.5 w-full sm:w-auto text-xs"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy to Clipboard</span>
                </Button>

                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setTaskDeliverableModal((prev) => ({ ...prev, isOpen: false }))}
                    className="w-full sm:w-auto text-xs"
                  >
                    Close
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={handleInsertDeliverableBelowTask}
                    className="gap-1.5 w-full sm:w-auto text-xs bg-[#3B82F6]"
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>Insert Below Task in Note</span>
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}
