"use client";

import * as React from "react";
import { MotionConfig, motion } from "framer-motion";
import {
  ArrowRight,
  Check,
  CheckSquare,
  Eraser,
  Heading2,
  List,
  Settings2,
  Square,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { AiOrb } from "@/components/workspace/AiSearchDialog";
import {
  analyzeFormatting,
  applyChanges,
  blockAround,
  changedRange,
  lineScope,
  mapScope,
  readSmartFormatSettings,
  SUGGESTION_KINDS,
  writeSmartFormatSettings,
  type FormatSuggestion,
  type SmartFormatSettings,
  type SuggestionKind,
  type SuggestionMode,
} from "@/lib/smart-format";

// Typing: suggestions come this long after the last keystroke, once a line has been finished
const TYPING_IDLE_MS = 1100;

interface TrackedScope {
  from: number;
  to: number;
  // The note's text the range is in; later edits are mapped through
  base: string;
  pasted: boolean;
  // Asked for from the toolbar: the whole note, every kind, shown even when there's nothing
  manual: boolean;
}

type Edit = { next: string; selection: [number, number] };

interface SmartFormatOptions {
  // Suggestions and dismissals belong to one note
  noteKey: string | null;
  content: string;
  enabled: boolean;
  getContent: () => string;
  getCaret: () => number | null;
  // Applies an edit as one undo step (the notepad's applyNoteEdit)
  applyEdit: (original: string, edit: Edit) => void;
}

// Formatting suggestions for the open note. Call trackChange from the editor's change handler;
// render <SmartFormatCard {...card} /> while card is set, and pass highlight to the editor.
export function useSmartFormat({ noteKey, content, enabled, getContent, getCaret, applyEdit }: SmartFormatOptions) {
  const [settings, setSettings] = React.useState<SmartFormatSettings>(readSmartFormatSettings);
  const [scope, setScope] = React.useState<TrackedScope | null>(null);
  const [dismissed, setDismissed] = React.useState<ReadonlySet<string>>(() => new Set());
  const [focusedId, setFocusedId] = React.useState<string | null>(null);
  const [scopeNote, setScopeNote] = React.useState(noteKey);
  const idleTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const finishedLineRef = React.useRef(false);
  const latest = React.useRef({ getContent, getCaret, applyEdit, settings, dismissed });
  React.useEffect(() => {
    latest.current = { getContent, getCaret, applyEdit, settings, dismissed };
  });

  // Another note: start over (adjusted during render, not in an effect)
  if (scopeNote !== noteKey) {
    setScopeNote(noteKey);
    setScope(null);
    setDismissed(new Set());
  }

  React.useEffect(
    () => () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    },
    []
  );

  const updateSettings = React.useCallback((kind: SuggestionKind, mode: SuggestionMode) => {
    setSettings((current) => {
      const next = { ...current, [kind]: mode };
      writeSmartFormatSettings(next);
      return next;
    });
  }, []);

  // The kinds that apply by themselves go in right after a paste, as one undo step
  const autoApply = React.useCallback((base: string, range: { from: number; to: number }) => {
    const { getContent: read, getCaret: caretOf, applyEdit: apply, settings: modes, dismissed: skip } = latest.current;
    if (read() !== base) return;
    const auto = new Set(SUGGESTION_KINDS.filter((kind) => modes[kind] === "auto"));
    if (auto.size === 0) return;
    const found = analyzeFormatting(base, range, { includeTidy: true, kinds: auto, dismissed: skip });
    const changes = found.flatMap((s) => s.changes);
    if (changes.length === 0) return;
    const caret = caretOf() ?? range.to;
    const { next, caret: nextCaret } = applyChanges(base, changes, caret);
    apply(base, { next, selection: [nextCaret, nextCaret] });
    toast.success(describeDone(found), {
      description: "Smart format did this automatically.",
      action: {
        label: "Undo",
        onClick: () => {
          if (latest.current.getContent() !== next) {
            toast.error("The note has changed since; use Undo in the toolbar instead.");
            return;
          }
          latest.current.applyEdit(next, { next: base, selection: [caret, caret] });
        },
      },
    });
  }, []);

  // From the editor's change handler, with the text before and after the change
  const trackChange = React.useCallback(
    (previous: string, next: string, isPaste: boolean) => {
      if (!enabled || previous === next) return;
      const { from, toNext } = changedRange(previous, next);
      const inserted = next.slice(from, toNext);
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);

      if (isPaste && (inserted.includes("\n") || inserted.trim().length >= 20)) {
        const range = lineScope(next, from, toNext);
        finishedLineRef.current = false;
        setScope({ ...range, base: next, pasted: true, manual: false });
        // After the editor has finished applying the paste
        setTimeout(() => autoApply(next, range), 0);
        return;
      }

      // Typing hides what's showing; a finished line brings a fresh look once the user pauses
      setScope((current) => (current && !current.manual ? null : current));
      if (inserted.includes("\n")) finishedLineRef.current = true;
      if (!finishedLineRef.current) return;
      idleTimerRef.current = setTimeout(() => {
        idleTimerRef.current = null;
        finishedLineRef.current = false;
        const text = latest.current.getContent();
        const caret = latest.current.getCaret();
        if (caret === null) return;
        const block = blockAround(text, caret);
        if (block) setScope({ ...block, base: text, pasted: false, manual: false });
      }, TYPING_IDLE_MS);
    },
    [enabled, autoApply]
  );

  // The toolbar's "Format": check the whole note
  const scanNote = React.useCallback(() => {
    const text = latest.current.getContent();
    setDismissed(new Set());
    setScope({ from: 0, to: text.length, base: text, pasted: false, manual: true });
  }, []);

  const range = React.useMemo(() => {
    if (!scope) return null;
    return scope.base === content ? scope : mapScope(scope, scope.base, content);
  }, [scope, content]);

  const suggestions = React.useMemo(() => {
    if (!enabled || !scope || !range) return [];
    // On paste, "auto" kinds are applied rather than offered; while typing they're offered too
    const kinds = new Set(
      SUGGESTION_KINDS.filter(
        (kind) => scope.manual || settings[kind] === "ask" || (settings[kind] === "auto" && !scope.pasted)
      )
    );
    return analyzeFormatting(content, range, { includeTidy: scope.pasted || scope.manual, kinds, dismissed });
  }, [enabled, scope, range, content, settings, dismissed]);

  const close = React.useCallback(() => setScope(null), []);

  const accept = (picked: FormatSuggestion[]) => {
    const text = latest.current.getContent();
    if (text !== content || picked.length === 0) return;
    const caret = latest.current.getCaret() ?? 0;
    const { next, caret: nextCaret } = applyChanges(text, picked.flatMap((s) => s.changes), caret);
    applyEdit(text, { next, selection: [nextCaret, nextCaret] });
    setFocusedId(null);
  };

  const dismiss = (picked: FormatSuggestion[]) => {
    setDismissed((current) => new Set([...current, ...picked.flatMap((s) => s.signatures)]));
    setFocusedId(null);
  };

  const visible = enabled && !!scope && (suggestions.length > 0 || scope.manual);
  const focused = suggestions.find((s) => s.id === focusedId) ?? suggestions[0];
  const highlight = React.useMemo(
    // A removal ends at the next line's start; that line isn't part of it
    () => (visible && focused ? focused.changes.map((c) => ({ from: c.from, to: Math.max(c.from, c.to - 1) })) : []),
    [visible, focused]
  );

  return {
    trackChange,
    scanNote,
    highlight,
    card: visible
      ? ({
          suggestions,
          manual: !!scope?.manual,
          settings,
          onAccept: (s: FormatSuggestion) => accept([s]),
          onAcceptAlways: (s: FormatSuggestion) => {
            updateSettings(s.kind, "auto");
            accept([s]);
            toast(`${KIND_INFO[s.kind].title} will now happen automatically when you paste.`, {
              action: { label: "Ask instead", onClick: () => updateSettings(s.kind, "ask") },
            });
          },
          onReject: (s: FormatSuggestion) => dismiss([s]),
          onAcceptAll: () => accept(suggestions),
          onRejectAll: () => {
            dismiss(suggestions);
            close();
          },
          onClose: close,
          onFocus: setFocusedId,
          onChangeMode: updateSettings,
        } satisfies SmartFormatCardProps)
      : null,
  };
}

// "Made 3 checkboxes, 1 heading"
function describeDone(applied: FormatSuggestion[]): string {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const parts = applied.map((s) => {
    switch (s.kind) {
      case "checklist":
        return `made ${plural(s.count, "checkbox", "checkboxes")}`;
      case "heading":
        return `made ${plural(s.count, "heading", "headings")}`;
      case "list":
        return `formatted ${plural(s.count, "list item", "list items")}`;
      case "tidy":
        return `removed ${plural(s.count, "blank line", "blank lines")}`;
    }
  });
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const KIND_INFO: Record<SuggestionKind, { title: string; detail: string; icon: LucideIcon }> = {
  checklist: { title: "Tasks to checkboxes", detail: "Lines that read as to-dos", icon: CheckSquare },
  heading: { title: "Titles to headings", detail: "“Login module:”, ALL CAPS, **bold** lines", icon: Heading2 },
  list: { title: "Pasted bullets to lists", detail: "•, –, 1) from other apps", icon: List },
  tidy: { title: "Extra blank lines", detail: "In pasted text", icon: Eraser },
};

interface SmartFormatCardProps {
  suggestions: FormatSuggestion[];
  manual: boolean;
  settings: SmartFormatSettings;
  onAccept: (s: FormatSuggestion) => void;
  onAcceptAlways: (s: FormatSuggestion) => void;
  onReject: (s: FormatSuggestion) => void;
  onAcceptAll: () => void;
  onRejectAll: () => void;
  onClose: () => void;
  onFocus: (id: string | null) => void;
  onChangeMode: (kind: SuggestionKind, mode: SuggestionMode) => void;
}

// Floats at the bottom of the editor. Pressing its buttons doesn't take focus from the editor,
// so the caret (and a phone's keyboard) stay where they were.
export function SmartFormatCard({
  suggestions,
  manual,
  settings,
  onAccept,
  onAcceptAlways,
  onReject,
  onAcceptAll,
  onRejectAll,
  onClose,
  onFocus,
  onChangeMode,
}: SmartFormatCardProps) {
  const [showSettings, setShowSettings] = React.useState(false);
  const count = suggestions.length;

  return (
    <MotionConfig reducedMotion="user">
      <div className="pointer-events-none absolute inset-x-0 bottom-3 z-30 flex justify-center px-3 max-md:bottom-2 max-md:px-2">
        <motion.div
          initial={{ opacity: 0, y: 14, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ type: "spring", stiffness: 420, damping: 32 }}
          onMouseDown={(e) => e.preventDefault()}
          role="region"
          aria-label="Formatting suggestions"
          className="pointer-events-auto relative w-full max-w-[30rem]"
        >
          {/* Glow and gradient edge (box-shadow is off app-wide) */}
          <div aria-hidden className="ai-aurora absolute -inset-1 rounded-[22px] opacity-30 blur-lg [animation-play-state:paused]" />
          <div className="ai-aurora relative rounded-2xl p-px [animation-duration:9s]">
            <div className="rounded-[15px] bg-white/[0.97] backdrop-blur-xl">
              {/* Header */}
              <div className="flex items-center gap-2 pl-3 pr-1.5 pt-2 pb-1">
                <AiOrb className="h-5 w-5 [animation-play-state:paused]" />
                <p className="flex-1 min-w-0 text-[13px] max-md:text-sm font-bold text-gray-900 truncate" aria-live="polite">
                  {showSettings
                    ? "Smart format settings"
                    : count > 0
                      ? count === 1
                        ? suggestions[0].label
                        : `${count} formatting suggestions`
                      : "Smart format"}
                </p>
                <button
                  type="button"
                  onClick={() => setShowSettings((v) => !v)}
                  aria-pressed={showSettings}
                  aria-label="Smart format settings"
                  title="Settings"
                  className={cn(
                    "inline-flex h-8 w-8 max-md:h-11 max-md:w-11 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 hover:text-gray-900 transition cursor-pointer",
                    showSettings && "bg-violet-50 text-violet-700"
                  )}
                >
                  <Settings2 className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close suggestions"
                  title="Close"
                  className="inline-flex h-8 w-8 max-md:h-11 max-md:w-11 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 hover:text-gray-900 transition cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {showSettings ? (
                <SettingsPanel settings={settings} onChangeMode={onChangeMode} />
              ) : count === 0 ? (
                <div className="px-4 pb-4 pt-1 text-xs text-gray-600 leading-relaxed">
                  <p className="flex items-center gap-1.5 font-semibold text-emerald-700">
                    <Check className="h-4 w-4" strokeWidth={3} />
                    Nothing to tidy in this note.
                  </p>
                  <p className="mt-1">
                    Paste a list of tasks, or end a line with “:” to title what follows: suggestions show up here as you
                    write.
                  </p>
                </div>
              ) : (
                <>
                  <ul className="max-h-[min(45vh,19rem)] overflow-y-auto overscroll-contain px-1.5 pb-1.5">
                    {suggestions.map((s) => (
                      <SuggestionRow
                        key={s.id}
                        suggestion={s}
                        single={count === 1}
                        isAuto={settings[s.kind] === "auto"}
                        onAccept={() => onAccept(s)}
                        onAcceptAlways={() => onAcceptAlways(s)}
                        onReject={() => onReject(s)}
                        onFocus={onFocus}
                      />
                    ))}
                  </ul>
                  {count > 1 && (
                    <div className="flex items-center justify-end gap-1.5 border-t border-gray-100 px-3 py-2">
                      <button
                        type="button"
                        onClick={onRejectAll}
                        className="h-8 max-md:min-h-11 rounded-lg px-3 text-xs font-bold text-gray-600 hover:bg-gray-100 transition cursor-pointer"
                      >
                        Reject all
                      </button>
                      <button
                        type="button"
                        onClick={onAcceptAll}
                        className="inline-flex h-8 max-md:min-h-11 items-center gap-1.5 rounded-lg bg-gray-900 px-3 text-xs font-bold text-white hover:bg-gray-800 transition cursor-pointer"
                      >
                        <Check className="h-3.5 w-3.5" strokeWidth={3} />
                        Accept all
                      </button>
                    </div>
                  )}
                </>
              )}
              {manual && !showSettings && count > 0 && (
                <p className="px-4 pb-2.5 -mt-0.5 text-[11px] max-md:text-xs text-gray-500">Checked the whole note.</p>
              )}
            </div>
          </div>
        </motion.div>
      </div>
    </MotionConfig>
  );
}

function SuggestionRow({
  suggestion,
  single,
  isAuto,
  onAccept,
  onAcceptAlways,
  onReject,
  onFocus,
}: {
  suggestion: FormatSuggestion;
  single: boolean;
  isAuto: boolean;
  onAccept: () => void;
  onAcceptAlways: () => void;
  onReject: () => void;
  onFocus: (id: string | null) => void;
}) {
  const Icon = KIND_INFO[suggestion.kind].icon;
  const hidden = suggestion.count - suggestion.preview.length;

  return (
    <li
      onMouseEnter={() => onFocus(suggestion.id)}
      onMouseLeave={() => onFocus(null)}
      className="rounded-xl px-2 py-2 hover:bg-violet-50/50 transition-colors"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-violet-100 to-sky-100 text-violet-700">
          <Icon className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          {!single && <p className="text-[13px] max-md:text-sm font-semibold text-gray-900">{suggestion.label}</p>}
          {suggestion.preview.length > 0 ? (
            <div className={cn("space-y-1", !single && "mt-1")}>
              {suggestion.preview.map((line, i) => (
                <PreviewLine key={i} kind={suggestion.kind} before={line.before} after={line.after} />
              ))}
              {hidden > 0 && <p className="text-[11px] max-md:text-xs text-gray-500">+{hidden} more</p>}
            </div>
          ) : (
            single && <p className="text-xs text-gray-600">Keeps one blank line between paragraphs.</p>
          )}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-[2.375rem]">
        <button
          type="button"
          onClick={onAccept}
          className="inline-flex h-7 max-md:min-h-11 items-center gap-1 rounded-lg bg-gray-900 px-2.5 max-md:px-3.5 text-xs font-bold text-white hover:bg-gray-800 transition cursor-pointer"
        >
          <Check className="h-3.5 w-3.5" strokeWidth={3} />
          Accept
        </button>
        <button
          type="button"
          onClick={onReject}
          className="h-7 max-md:min-h-11 rounded-lg px-2.5 max-md:px-3.5 text-xs font-bold text-gray-600 hover:bg-gray-100 transition cursor-pointer"
        >
          Reject
        </button>
        {!isAuto && (
          <button
            type="button"
            onClick={onAcceptAlways}
            title="Accept, and from now on do this automatically when you paste"
            className="inline-flex h-7 max-md:min-h-11 items-center gap-1 rounded-lg px-2.5 max-md:px-3.5 text-xs font-bold text-violet-700 hover:bg-violet-50 transition cursor-pointer"
          >
            <Zap className="h-3.5 w-3.5" />
            Always
          </button>
        )}
      </div>
    </li>
  );
}

// "Fix login bug  →  ☐ Fix login bug": the line as it is, then as it will look
function PreviewLine({ kind, before, after }: { kind: SuggestionKind; before: string; after: string }) {
  const task = after.match(/^-\s\[([ x])\]\s(.*)$/);
  const heading = after.match(/^#{1,6}\s(.*)$/);
  const item = after.match(/^(-|\d+\.)\s(.*)$/);

  return (
    <div className="flex min-w-0 items-center gap-1.5 text-xs max-md:text-[13px]">
      <span className="min-w-0 max-w-[45%] truncate text-gray-500">{before}</span>
      <ArrowRight aria-hidden className="h-3 w-3 shrink-0 text-violet-400" />
      <span className="flex min-w-0 flex-1 items-center gap-1 text-gray-900">
        {kind === "checklist" && task ? (
          <>
            {task[1] === "x" ? (
              <CheckSquare className="h-3.5 w-3.5 shrink-0 text-[#3B82F6]" />
            ) : (
              <Square className="h-3.5 w-3.5 shrink-0 text-gray-500" />
            )}
            <span className={cn("truncate", task[1] === "x" && "text-gray-500 line-through")}>{task[2]}</span>
          </>
        ) : kind === "heading" && heading ? (
          <>
            <span className="shrink-0 rounded bg-violet-100 px-1 text-[10px] font-bold text-violet-700">H2</span>
            <span className="truncate font-bold">{heading[1]}</span>
          </>
        ) : item ? (
          <>
            <span className="shrink-0 font-bold text-[#3B82F6]">{item[1] === "-" ? "•" : item[1]}</span>
            <span className="truncate">{item[2]}</span>
          </>
        ) : (
          <span className="truncate">{after}</span>
        )}
      </span>
    </div>
  );
}

const MODES: { mode: SuggestionMode; label: string }[] = [
  { mode: "ask", label: "Ask" },
  { mode: "auto", label: "Auto" },
  { mode: "off", label: "Off" },
];

function SettingsPanel({
  settings,
  onChangeMode,
}: {
  settings: SmartFormatSettings;
  onChangeMode: (kind: SuggestionKind, mode: SuggestionMode) => void;
}) {
  return (
    <div className="px-3 pb-3">
      <p className="mb-2 text-[11px] max-md:text-xs leading-relaxed text-gray-500">
        <b className="text-gray-700">Auto</b> applies it as soon as you paste (with Undo). While you type it always asks.
      </p>
      <ul className="space-y-1.5">
        {SUGGESTION_KINDS.map((kind) => {
          const info = KIND_INFO[kind];
          const Icon = info.icon;
          return (
            <li key={kind} className="flex items-center gap-2.5">
              <Icon className="h-4 w-4 shrink-0 text-violet-600" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs max-md:text-[13px] font-semibold text-gray-900">{info.title}</span>
                <span className="block truncate text-[11px] max-md:text-xs text-gray-500">{info.detail}</span>
              </span>
              <span role="radiogroup" aria-label={info.title} className="flex shrink-0 rounded-lg bg-gray-100 p-0.5">
                {MODES.map(({ mode, label }) => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={settings[kind] === mode}
                    onClick={() => onChangeMode(kind, mode)}
                    className={cn(
                      "h-6 max-md:h-9 rounded-md px-2 max-md:px-2.5 text-[11px] max-md:text-xs font-bold transition cursor-pointer",
                      settings[kind] === mode
                        ? mode === "auto"
                          ? "bg-violet-600 text-white"
                          : mode === "off"
                            ? "bg-white text-gray-500"
                            : "bg-white text-gray-900"
                        : "text-gray-500 hover:text-gray-900"
                    )}
                  >
                    {label}
                  </button>
                ))}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
