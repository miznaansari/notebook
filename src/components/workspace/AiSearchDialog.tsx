"use client";

import * as React from "react";
import { MotionConfig, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowUp,
  ArrowUpRight,
  CalendarDays,
  CheckSquare,
  ChevronDown,
  FileText,
  Plus,
  Sparkles,
  Square,
  WifiOff,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useLocalData } from "@/lib/local-db/context";
import {
  citedNumbers,
  retrieveSources,
  streamAiAnswer,
  stripCitations,
  taskToSource,
  type AiSource,
} from "@/lib/ai-search";
import { AI_SEARCH_LIMITS } from "@/lib/ai-search-protocol";
import { formatTimeAgo, useNow } from "@/lib/time-ago";
import type { ProjectSummary } from "@/components/layout/Sidebar";

type Phase = "searching" | "reading" | "answering" | "done" | "stopped" | "error";

interface Turn {
  id: number;
  question: string;
  phase: Phase;
  sources: AiSource[];
  answer: string;
  error: string | null;
  offline: boolean;
  scanned: { items: number; projects: number } | null;
  focusProjectIds: string[];
}

// Scrolls only the conversation (scrollIntoView could also move the page behind it on phones)
function scrollToTurn(container: HTMLElement | null, turn: HTMLElement | null, behavior: ScrollBehavior) {
  if (container && turn) container.scrollTo({ top: Math.max(0, turn.offsetTop - 4), behavior });
}

const isWorking = (phase: Phase) => phase === "searching" || phase === "reading" || phase === "answering";

export function aiShortcutLabel(): string {
  if (typeof navigator === "undefined") return "Ctrl K";
  return /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent) ? "⌘K" : "Ctrl K";
}

// The AI mark: a turning aurora sphere
export function AiOrb({ className, spark = true }: { className?: string; spark?: boolean }) {
  return (
    <span aria-hidden className={cn("ai-orb relative inline-flex items-center justify-center rounded-full shrink-0", className)}>
      {spark && <Sparkles className="w-[55%] h-[55%] text-white" strokeWidth={2.5} />}
    </span>
  );
}

interface AiSearchDialogProps {
  open: boolean;
  onClose: () => void;
  // A cited note, brief or task was picked
  onOpenSource: (source: AiSource) => void;
  openProjectId: string | null;
  projects: ProjectSummary[];
}

// Ask questions about the whole workspace. Each answer is written by Gemini from the notes,
// Daily Briefs and follow-up tasks that match, cites them as [n], and lists them as cards that
// open the source. Stays mounted while closed, so the conversation is still there when the user
// comes back from a source. A full-screen sheet on phones, a floating panel on larger screens.
export function AiSearchDialog({ open, onClose, onOpenSource, openProjectId, projects }: AiSearchDialogProps) {
  const { db } = useLocalData();
  const now = useNow();
  const [turns, setTurns] = React.useState<Turn[]>([]);
  const [input, setInput] = React.useState("");
  const [isInputFocused, setIsInputFocused] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const lastTurnRef = React.useRef<HTMLElement>(null);
  const abortRef = React.useRef<AbortController | null>(null);
  const nextIdRef = React.useRef(1);
  const onCloseRef = React.useRef(onClose);
  const hasTurnsRef = React.useRef(false);
  React.useEffect(() => {
    onCloseRef.current = onClose;
    hasTurnsRef.current = turns.length > 0;
  });

  const lastTurn = turns[turns.length - 1];
  const busy = !!lastTurn && isWorking(lastTurn.phase);
  const openProject = projects.find((p) => p.id === openProjectId) ?? null;

  React.useEffect(() => () => abortRef.current?.abort(), []);

  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Ready to type; on phones only before the first question, so the keyboard doesn't cover an answer
    if (!hasTurnsRef.current || window.matchMedia("(min-width: 48rem)").matches) inputRef.current?.focus();
    // Coming back: the latest question at the top, its answer and sources below
    scrollToTurn(scrollRef.current, lastTurnRef.current, "instant");
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  // A new question scrolls to the top of the view; its answer then fills in below it
  React.useEffect(() => {
    if (turns.length > 0) {
      requestAnimationFrame(() => scrollToTurn(scrollRef.current, lastTurnRef.current, "smooth"));
    }
  }, [turns.length]);

  const suggestions = React.useMemo(() => {
    const active = projects.filter((p) => !p.isArchived);
    const list: string[] = [];
    if (active[0]) list.push(`${active[0].name} ka latest task kya hai?`);
    if (active[1]) list.push(`${active[1].name} mein last update kya tha?`);
    list.push("Aaj kaunse tasks pending hain?");
    list.push("What did I work on this week?");
    return list.slice(0, 4);
  }, [projects]);

  const ask = async (raw: string, replaceTurnId?: number) => {
    const question = raw.trim().slice(0, AI_SEARCH_LIMITS.questionChars);
    if (!question || busy) return;
    setInput("");

    const earlier = turns.filter((t) => t.id !== replaceTurnId);
    const id = nextIdRef.current++;
    const focusProjectIds = earlier[earlier.length - 1]?.focusProjectIds ?? [];
    setTurns([
      ...earlier,
      {
        id,
        question,
        phase: "searching",
        sources: [],
        answer: "",
        error: null,
        offline: false,
        scanned: null,
        focusProjectIds,
      },
    ]);
    const update = (patch: Partial<Turn> | ((turn: Turn) => Partial<Turn>)) =>
      setTurns((list) =>
        list.map((t) => (t.id === id ? { ...t, ...(typeof patch === "function" ? patch(t) : patch) } : t))
      );

    let retrieval;
    try {
      retrieval = await retrieveSources(db, question, { openProjectId, focusProjectIds });
    } catch (err) {
      console.error("AI search: reading local notes failed:", err);
      update({ phase: "error", error: "Couldn't read your notes on this device. Reload the page and try again." });
      return;
    }
    update({
      phase: "reading",
      sources: retrieval.sources,
      scanned: retrieval.scanned,
      focusProjectIds: retrieval.focusProjectIds,
    });

    if (!navigator.onLine) {
      update({
        phase: "error",
        offline: true,
        error: "You're offline, so the AI can't answer right now. These notes on this device match your question.",
      });
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    const noteCount = retrieval.sources.length;
    try {
      await streamAiAnswer(
        {
          question,
          now: new Date().toISOString(),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          openProjectName: openProject?.name ?? null,
          history: earlier
            .filter((t) => t.phase === "done" && t.answer)
            .slice(-AI_SEARCH_LIMITS.historyTurns)
            .map((t) => ({
              question: t.question,
              answer: stripCitations(t.answer).slice(0, AI_SEARCH_LIMITS.historyChars),
            })),
          sources: retrieval.payload,
          taskProjectIds: retrieval.taskProjectIds,
        },
        controller.signal,
        (event) => {
          if (event.type === "tasks") {
            update((t) => ({
              sources: [...t.sources, ...event.tasks.map((task, i) => taskToSource(task, noteCount + i + 1))],
            }));
          } else if (event.type === "delta") {
            update((t) => ({ phase: "answering", answer: t.answer + event.text }));
          } else if (event.type === "done") {
            update({ phase: "done" });
          } else if (event.type === "error") {
            update({ phase: "error", error: event.message });
          }
        }
      );
    } catch (err) {
      if (controller.signal.aborted) update({ phase: "stopped" });
      else {
        const message = err instanceof Error && err.message ? err.message : "";
        // A dropped connection reads as "Failed to fetch"; say what happened instead
        update({
          phase: "error",
          error:
            !message || err instanceof TypeError
              ? "Couldn't reach the server. Check your connection and try again."
              : message,
        });
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const stop = () => abortRef.current?.abort();
  const newChat = () => {
    abortRef.current?.abort();
    setTurns([]);
    setInput("");
    inputRef.current?.focus();
  };

  if (!open) return null;

  const shortcut = aiShortcutLabel();

  return (
    <MotionConfig reducedMotion="user">
      <div
        className="fixed inset-0 z-50 flex justify-center md:items-start md:px-4 md:pt-[7vh]"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-search-title"
      >
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 bg-[#020617]/75 backdrop-blur-md"
          onClick={onClose}
        />

        <motion.div
          initial={{ opacity: 0, y: 18, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ type: "spring", stiffness: 420, damping: 34 }}
          className="relative w-full max-md:h-full md:max-w-[46rem] md:h-[min(82vh,780px)] flex flex-col"
        >
          {/* Ambient glow around the panel */}
          <div aria-hidden className="max-md:hidden pointer-events-none absolute -inset-8 -z-10">
            <div className="ai-drift absolute -left-6 -top-6 h-2/3 w-2/3 rounded-full bg-[#3b82f6]/30 blur-3xl" />
            <div className="ai-drift absolute -right-6 -bottom-6 h-2/3 w-2/3 rounded-full bg-[#a855f7]/25 blur-3xl [animation-delay:-7s]" />
          </div>

          <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden bg-[#060a14] text-slate-200 md:rounded-3xl md:border md:border-white/10">
            <div aria-hidden className="ai-grid pointer-events-none absolute inset-x-0 top-0 h-80" />
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-12 top-0 h-px bg-gradient-to-r from-transparent via-sky-300/60 to-transparent"
            />

            {/* Header */}
            <header className="relative shrink-0 flex items-center gap-3 px-5 pt-4 pb-3 max-md:px-3 max-md:pt-[max(0.5rem,env(safe-area-inset-top))]">
              <AiOrb className="w-8 h-8" />
              <div className="min-w-0 flex-1">
                <h2 id="ai-search-title" className="text-[15px] font-bold tracking-tight text-white leading-tight">
                  Ask AI
                </h2>
                <p className="text-xs text-slate-400 truncate">Answers from your notes, Daily Briefs &amp; tasks</p>
              </div>
              {turns.length > 0 && (
                <button
                  type="button"
                  onClick={newChat}
                  className="inline-flex items-center gap-1.5 h-8 max-md:min-h-11 px-3 rounded-full border border-white/10 bg-white/[0.04] text-xs font-semibold text-slate-200 hover:bg-white/10 hover:text-white transition cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" strokeWidth={2.5} />
                  New chat
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center justify-center h-8 w-8 max-md:min-h-11 max-md:min-w-11 rounded-full text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer shrink-0"
                aria-label="Close AI search"
              >
                <X className="w-5 h-5" />
              </button>
            </header>

            {/* Conversation */}
            <div
              ref={scrollRef}
              className="ai-scroll relative flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 max-md:px-4"
            >
              {turns.length === 0 ? (
                <Welcome suggestions={suggestions} onPick={(q) => ask(q)} />
              ) : (
                turns.map((turn, i) => {
                  const isLast = i === turns.length - 1;
                  return (
                    <TurnView
                      key={turn.id}
                      ref={isLast ? lastTurnRef : undefined}
                      turn={turn}
                      now={now}
                      isLast={isLast}
                      onOpenSource={onOpenSource}
                      onRetry={isLast ? () => ask(turn.question, turn.id) : undefined}
                    />
                  );
                })
              )}
            </div>

            {/* Composer */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                ask(input);
              }}
              className="relative shrink-0 px-5 pt-2 pb-4 max-md:px-3 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
            >
              <div
                className={cn(
                  "rounded-2xl p-[1.5px] transition-colors",
                  busy || isInputFocused ? "ai-aurora" : "bg-white/10"
                )}
              >
                <div className="flex items-center gap-2 rounded-[calc(1rem-1.5px)] bg-[#0b1120] pl-4 pr-1.5 py-1.5">
                  <input
                    ref={inputRef}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onFocus={() => setIsInputFocused(true)}
                    onBlur={() => setIsInputFocused(false)}
                    maxLength={AI_SEARCH_LIMITS.questionChars}
                    placeholder={turns.length > 0 ? "Ask a follow-up…" : "Ask anything about your notes…"}
                    aria-label="Ask AI about your notes"
                    enterKeyHint="send"
                    autoComplete="off"
                    className="flex-1 min-w-0 h-10 max-md:min-h-11 bg-transparent text-[15px] text-white placeholder:text-slate-400 outline-none"
                  />
                  {busy ? (
                    <button
                      type="button"
                      onClick={stop}
                      className="inline-flex items-center justify-center h-9 w-9 max-md:min-h-11 max-md:min-w-11 rounded-xl bg-white/10 text-white hover:bg-white/20 transition cursor-pointer shrink-0"
                      aria-label="Stop answering"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                    </button>
                  ) : (
                    <button
                      type="submit"
                      disabled={!input.trim()}
                      className="inline-flex items-center justify-center h-9 w-9 max-md:min-h-11 max-md:min-w-11 rounded-xl bg-gradient-to-br from-sky-400 via-blue-500 to-violet-500 text-white transition enabled:hover:brightness-110 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed shrink-0"
                      aria-label="Ask"
                    >
                      <ArrowUp className="w-4.5 h-4.5" strokeWidth={2.75} />
                    </button>
                  )}
                </div>
              </div>
              <p className="max-md:hidden mt-2 px-1 flex items-center justify-between gap-3 text-[11px] text-slate-400">
                <span>
                  <Kbd>Enter</Kbd> to ask · <Kbd>Esc</Kbd> to close · <Kbd>{shortcut}</Kbd> from anywhere
                </span>
                <span className="truncate">AI can be wrong: check the sources</span>
              </p>
            </form>
          </div>
        </motion.div>
      </div>
    </MotionConfig>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex items-center rounded border border-white/15 bg-white/[0.04] px-1 py-px font-sans text-[10px] font-semibold text-slate-300">
      {children}
    </kbd>
  );
}

function Welcome({ suggestions, onPick }: { suggestions: string[]; onPick: (question: string) => void }) {
  return (
    <div className="flex min-h-full flex-col items-center justify-center py-10 text-center">
      <div className="relative">
        <div aria-hidden className="ai-aurora absolute -inset-5 rounded-full opacity-40 blur-2xl" />
        <AiOrb className="relative w-16 h-16" />
      </div>
      <h3 className="ai-text mt-6 text-2xl max-md:text-xl font-bold tracking-tight">Ask anything about your work</h3>
      <p className="mt-2 max-w-md text-sm leading-relaxed text-slate-400">
        Searches every project&apos;s notes, Daily Briefs and follow-up tasks, answers in your language, and shows the
        exact notes it used. Tap one to open it.
      </p>
      <div className="mt-7 grid w-full max-w-lg gap-2 sm:grid-cols-2">
        {suggestions.map((suggestion, i) => (
          <motion.button
            key={suggestion}
            type="button"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.08 + i * 0.05 }}
            onClick={() => onPick(suggestion)}
            className="group flex items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-3 max-md:min-h-11 text-left text-[13px] max-md:text-sm font-medium text-slate-200 hover:border-sky-400/40 hover:bg-white/[0.06] hover:text-white transition-colors cursor-pointer"
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-300" />
            <span className="line-clamp-2">{suggestion}</span>
          </motion.button>
        ))}
      </div>
    </div>
  );
}

interface TurnViewProps {
  turn: Turn;
  now: number;
  isLast: boolean;
  onOpenSource: (source: AiSource) => void;
  onRetry?: () => void;
}

const TurnView = React.forwardRef<HTMLElement, TurnViewProps>(function TurnView(
  { turn, now, isLast, onOpenSource, onRetry },
  ref
) {
  const [activeN, setActiveN] = React.useState<number | null>(null);
  const byNumber = React.useMemo(() => new Map(turn.sources.map((s) => [s.n, s])), [turn.sources]);
  const cited = React.useMemo(
    () => citedNumbers(turn.answer).flatMap((n) => byNumber.get(n) ?? []),
    [turn.answer, byNumber]
  );
  const answering = turn.phase === "answering";

  return (
    // The last turn is at least a screen tall, so it can scroll to the top of the view
    <section ref={ref} className={cn("py-5", isLast && "min-h-full")} aria-label={turn.question}>
      <div className="flex items-start gap-3">
        <span aria-hidden className="mt-1 h-5 w-1 shrink-0 rounded-full bg-gradient-to-b from-sky-400 to-violet-500" />
        <p className="text-[17px] max-md:text-base font-semibold leading-snug text-white break-words min-w-0">
          {turn.question}
        </p>
      </div>

      {(turn.phase === "searching" || turn.phase === "reading") && <Thinking turn={turn} />}

      {turn.answer && (
        <div className="mt-4 pl-4 text-[15px] leading-7 text-slate-200" aria-live="polite" aria-busy={answering}>
          <AnswerText
            text={turn.answer}
            sources={byNumber}
            caret={answering}
            activeN={activeN}
            onHover={setActiveN}
            onOpen={onOpenSource}
          />
        </div>
      )}

      {turn.phase === "stopped" && (
        <p className="mt-3 pl-4 text-xs font-semibold text-slate-400">Stopped.</p>
      )}

      {turn.phase === "error" && turn.error && (
        <div
          role="alert"
          className="mt-4 ml-4 flex items-start gap-3 rounded-xl border border-amber-300/25 bg-amber-300/[0.07] p-3 text-sm text-amber-100"
        >
          {turn.offline ? (
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          )}
          <p className="flex-1 leading-relaxed">{turn.error}</p>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="shrink-0 rounded-lg px-2.5 py-1 max-md:min-h-11 text-xs font-bold text-amber-200 hover:bg-amber-300/15 transition cursor-pointer"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {!(turn.phase === "searching" || turn.phase === "reading") && (
        <Sources
          turn={turn}
          cited={cited}
          now={now}
          activeN={activeN}
          onHover={setActiveN}
          onOpen={onOpenSource}
        />
      )}
    </section>
  );
});

function Thinking({ turn }: { turn: Turn }) {
  const projectNames = uniqueProjects(turn.sources).map((p) => p.name);
  const label =
    turn.phase === "searching"
      ? "Searching your workspace…"
      : turn.sources.length === 0
        ? "Nothing matched in your notes. Asking anyway…"
        : `Reading ${turn.sources.length} ${turn.sources.length === 1 ? "note" : "notes"} from ${listText(projectNames)}…`;

  return (
    <div className="mt-4 pl-4" role="status">
      <div className="flex items-center gap-2 text-sm text-slate-300">
        <AiOrb className="h-4 w-4" spark={false} />
        <span>{label}</span>
      </div>
      <div className="mt-3 h-0.5 w-full max-w-sm overflow-hidden rounded-full bg-white/[0.06]">
        <div className="ai-scan h-full w-1/3 bg-gradient-to-r from-transparent via-sky-400 to-transparent" />
      </div>
      {turn.phase === "reading" && turn.sources.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {turn.sources.map((source, i) => (
            <motion.span
              key={source.n}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.04 }}
              className="inline-flex max-w-[15rem] items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs text-slate-300"
            >
              <ProjectDot color={source.projectColor} />
              <span className="truncate">{source.title}</span>
            </motion.span>
          ))}
        </div>
      )}
    </div>
  );
}

function Sources({
  turn,
  cited,
  now,
  activeN,
  onHover,
  onOpen,
}: {
  turn: Turn;
  cited: AiSource[];
  now: number;
  activeN: number | null;
  onHover: (n: number | null) => void;
  onOpen: (source: AiSource) => void;
}) {
  const [showOthers, setShowOthers] = React.useState(false);
  // While writing, only what's been cited so far; the full list waits for the end
  if (turn.phase === "answering" && cited.length === 0) return null;
  if (turn.sources.length === 0) return null;

  const others = turn.sources.filter((s) => !cited.includes(s));
  const shown = cited.length > 0 ? cited : turn.sources;
  const heading =
    cited.length > 0
      ? `Answer based on ${cited.length} ${cited.length === 1 ? "source" : "sources"}`
      : turn.offline
        ? "Matching notes on this device"
        : `Searched ${turn.sources.length} ${turn.sources.length === 1 ? "source" : "sources"}`;

  return (
    <div className="mt-5 pl-4">
      <div className="mb-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="text-[11px] max-md:text-xs font-bold uppercase tracking-[0.14em] text-slate-400">{heading}</span>
        {uniqueProjects(shown).map((project) => (
          <span
            key={project.id}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[11px] max-md:text-xs font-semibold text-slate-200"
          >
            <ProjectDot color={project.color} />
            {project.name}
          </span>
        ))}
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        {shown.map((source, i) => (
          <motion.div
            key={source.n}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: Math.min(i, 6) * 0.04 }}
            className="min-w-0"
          >
            <SourceCard source={source} now={now} active={activeN === source.n} onHover={onHover} onOpen={onOpen} />
          </motion.div>
        ))}
      </div>

      {cited.length > 0 && others.length > 0 && turn.phase !== "answering" && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowOthers((v) => !v)}
            aria-expanded={showOthers}
            className="inline-flex items-center gap-1 rounded-md px-1 py-1 max-md:min-h-11 text-xs font-semibold text-slate-400 hover:text-white transition cursor-pointer"
          >
            <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", showOthers && "rotate-180")} />
            {showOthers ? "Hide" : "Show"} {others.length} more searched
          </button>
          {showOthers && (
            <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
              {others.map((source) => (
                <SourceCard
                  key={source.n}
                  source={source}
                  now={now}
                  active={activeN === source.n}
                  onHover={onHover}
                  onOpen={onOpen}
                  compact
                />
              ))}
            </div>
          )}
        </div>
      )}

      {turn.scanned && turn.phase !== "answering" && (
        <p className="mt-3 text-[11px] max-md:text-xs text-slate-400">
          Searched {turn.scanned.items} notes &amp; briefs across {turn.scanned.projects}{" "}
          {turn.scanned.projects === 1 ? "project" : "projects"}
        </p>
      )}
    </div>
  );
}

const KIND_LABEL = { note: "Note", brief: "Daily Brief", task: "Follow-up task" } as const;

function SourceCard({
  source,
  now,
  active,
  onHover,
  onOpen,
  compact = false,
}: {
  source: AiSource;
  now: number;
  active: boolean;
  onHover: (n: number | null) => void;
  onOpen: (source: AiSource) => void;
  compact?: boolean;
}) {
  const Icon = source.kind === "brief" ? CalendarDays : source.kind === "task" ? CheckSquare : FileText;
  const isDone = source.status === "COMPLETED";

  return (
    <button
      type="button"
      onClick={() => onOpen(source)}
      onMouseEnter={() => onHover(source.n)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(source.n)}
      onBlur={() => onHover(null)}
      aria-label={`Open ${KIND_LABEL[source.kind].toLowerCase()} “${source.title}” in ${source.projectName}`}
      className={cn(
        "group relative flex w-full min-w-0 items-start gap-2.5 overflow-hidden rounded-xl border p-3 pl-3.5 text-left transition-colors cursor-pointer max-md:min-h-14",
        active
          ? "border-sky-400/60 bg-sky-400/[0.09]"
          : "border-white/[0.08] bg-white/[0.03] hover:border-white/20 hover:bg-white/[0.06]"
      )}
    >
      <span aria-hidden className="absolute inset-y-0 left-0 w-[3px]" style={{ backgroundColor: source.projectColor }} />
      <span
        className={cn(
          "mt-px inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-md px-1 text-[11px] font-bold transition-colors",
          active ? "bg-sky-400 text-[#06101f]" : "bg-white/10 text-white"
        )}
      >
        {source.n}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <Icon className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="truncate text-[13px] max-md:text-sm font-semibold text-white">{source.title}</span>
        </span>
        {!compact && source.preview && (
          <span className="mt-1 block text-xs leading-relaxed text-slate-400 line-clamp-2">{source.preview}</span>
        )}
        <span className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[11px] max-md:text-xs text-slate-400">
          <ProjectDot color={source.projectColor} />
          <span className="truncate font-medium text-slate-300">{source.projectName}</span>
          <span aria-hidden>·</span>
          {source.kind === "task" ? (
            <span className={cn("shrink-0 font-semibold", isDone ? "text-emerald-300" : "text-amber-200")}>
              {titleCase(source.status ?? "")}
              {source.priority ? ` · ${titleCase(source.priority)}` : ""}
            </span>
          ) : (
            <span className="shrink-0" title={new Date(source.updatedAt).toLocaleString()}>
              {source.kind === "brief" ? "edited " : ""}
              {formatTimeAgo(source.updatedAt, now)}
            </span>
          )}
        </span>
      </span>
      <ArrowUpRight
        aria-hidden
        className="mt-0.5 h-4 w-4 shrink-0 text-slate-500 transition group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-white"
      />
    </button>
  );
}

function ProjectDot({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      className="h-2 w-2 shrink-0 rounded-full"
      // A ring keeps dark project colors visible on the dark panel
      style={{ backgroundColor: color, outline: "1px solid rgb(255 255 255 / 0.28)" }}
    />
  );
}

// Answer text: paragraphs, bullet and numbered lists, **bold**, *italic*, `code`, and [n]
// citations shown as chips that open their source
type Block = { type: "p"; lines: string[] } | { type: "ul" | "ol"; items: string[] } | { type: "h"; text: string };

function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  // Whether the last block continues on the next line (a blank line or heading ends it)
  let open = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) {
      open = false;
      continue;
    }
    const last: Block | undefined = open ? blocks[blocks.length - 1] : undefined;
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    const bullet = line.match(/^[-*•]\s+(.*)$/);
    const numbered = line.match(/^\d+[.)]\s+(.*)$/);
    open = true;
    if (heading) {
      blocks.push({ type: "h", text: heading[1] });
      open = false;
    } else if (bullet || numbered) {
      const type = bullet ? "ul" : "ol";
      const item = (bullet ?? numbered)![1];
      if (last && last.type === type && (last.type === "ul" || last.type === "ol")) last.items.push(item);
      else blocks.push({ type, items: [item] });
    } else if (last && (last.type === "ul" || last.type === "ol") && /^\s{2,}/.test(raw)) {
      last.items[last.items.length - 1] += ` ${line}`;
    } else if (last && last.type === "p") {
      last.lines.push(line);
    } else {
      blocks.push({ type: "p", lines: [line] });
    }
  }
  return blocks;
}

interface InlineProps {
  sources: Map<number, AiSource>;
  activeN: number | null;
  onHover: (n: number | null) => void;
  onOpen: (source: AiSource) => void;
}

function AnswerText({ text, caret, ...inline }: InlineProps & { text: string; caret: boolean }) {
  const blocks = parseBlocks(text);
  const caretEl = caret ? (
    <span
      aria-hidden
      className="ai-caret ml-0.5 inline-block h-[1.05em] w-[3px] translate-y-[0.18em] rounded-full bg-gradient-to-b from-sky-300 to-violet-400"
    />
  ) : null;

  return (
    <div className="space-y-3">
      {blocks.map((block, i) => {
        const tail = i === blocks.length - 1 ? caretEl : null;
        if (block.type === "h") {
          return (
            <p key={i} className="font-semibold text-white">
              <Inline text={block.text} {...inline} />
              {tail}
            </p>
          );
        }
        if (block.type === "p") {
          return (
            <p key={i}>
              {block.lines.map((line, j) => (
                <React.Fragment key={j}>
                  {j > 0 && <br />}
                  <Inline text={line} {...inline} />
                </React.Fragment>
              ))}
              {tail}
            </p>
          );
        }
        const List = block.type === "ul" ? "ul" : "ol";
        return (
          <List key={i} className={cn("space-y-1.5 pl-5", block.type === "ul" ? "list-disc marker:text-sky-400" : "list-decimal marker:text-slate-400")}>
            {block.items.map((item, j) => (
              <li key={j} className="pl-1">
                <Inline text={item} {...inline} />
                {j === block.items.length - 1 && tail}
              </li>
            ))}
          </List>
        );
      })}
      {blocks.length === 0 && caretEl}
    </div>
  );
}

function Inline({ text, sources, activeN, onHover, onOpen }: InlineProps & { text: string }) {
  const parts = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\[\d+(?:\s*,\s*\d+)*\]|\*[^*\n]+\*)/g);
  return (
    <>
      {parts.map((part, i) => {
        if (!part) return null;
        if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) {
          return (
            <strong key={i} className="font-semibold text-white">
              {part.slice(2, -2)}
            </strong>
          );
        }
        if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
          return (
            <code key={i} className="rounded bg-white/10 px-1 py-px font-mono text-[0.85em] text-sky-100">
              {part.slice(1, -1)}
            </code>
          );
        }
        const cite = part.match(/^\[(\d+(?:\s*,\s*\d+)*)\]$/);
        if (cite) {
          return (
            <span key={i} className="whitespace-nowrap">
              {cite[1].split(",").map((s) => {
                const n = Number(s.trim());
                return (
                  <CitationChip key={n} n={n} source={sources.get(n)} active={activeN === n} onHover={onHover} onOpen={onOpen} />
                );
              })}
            </span>
          );
        }
        if (part.length > 2 && part.startsWith("*") && part.endsWith("*")) {
          return <em key={i}>{part.slice(1, -1)}</em>;
        }
        return <React.Fragment key={i}>{part}</React.Fragment>;
      })}
    </>
  );
}

function CitationChip({
  n,
  source,
  active,
  onHover,
  onOpen,
}: {
  n: number;
  source: AiSource | undefined;
  active: boolean;
  onHover: (n: number | null) => void;
  onOpen: (source: AiSource) => void;
}) {
  // A number the sources don't have (the model miscounted) stays plain text
  if (!source) return <span className="text-xs text-slate-500">[{n}]</span>;
  return (
    <button
      type="button"
      onClick={() => onOpen(source)}
      onMouseEnter={() => onHover(n)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(n)}
      onBlur={() => onHover(null)}
      title={`${source.title} · ${source.projectName}`}
      aria-label={`Source ${n}: ${source.title}, ${source.projectName}. Open it`}
      className={cn(
        "relative mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-md px-1 align-[0.1em] text-[11px] font-bold leading-none transition-colors cursor-pointer",
        // Phones: a 44px tap area around the small chip
        "max-md:after:absolute max-md:after:-inset-3 max-md:after:content-['']",
        active ? "bg-sky-400 text-[#06101f]" : "bg-sky-400/15 text-sky-200 hover:bg-sky-400/30"
      )}
    >
      {n}
    </button>
  );
}

function uniqueProjects(sources: AiSource[]) {
  const seen = new Map<string, { id: string; name: string; color: string }>();
  for (const s of sources) {
    if (!seen.has(s.projectId)) seen.set(s.projectId, { id: s.projectId, name: s.projectName, color: s.projectColor });
  }
  return [...seen.values()];
}

function listText(names: string[]) {
  if (names.length <= 1) return names[0] ?? "your workspace";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

const titleCase = (value: string) =>
  value
    .toLowerCase()
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

// After a source is opened: a way back to the answer, for opening the next source. Hides itself
// after a while.
export function AiReturnPill({ onReturn, onDismiss }: { onReturn: () => void; onDismiss: () => void }) {
  const onDismissRef = React.useRef(onDismiss);
  React.useEffect(() => {
    onDismissRef.current = onDismiss;
  });
  React.useEffect(() => {
    const timer = setTimeout(() => onDismissRef.current(), 20_000);
    return () => clearTimeout(timer);
  }, []);

  return (
    <MotionConfig reducedMotion="user">
      <motion.div
        initial={{ opacity: 0, y: 12, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: "spring", stiffness: 420, damping: 30 }}
        // Bottom centre: toasts use the bottom-right corner; phones keep clear of the notepad toolbar
        className="ai-aurora fixed z-40 left-1/2 -translate-x-1/2 bottom-5 max-md:bottom-[calc(env(safe-area-inset-bottom)+4.25rem)] rounded-full p-px"
      >
        <div className="flex items-center rounded-full bg-[#060a14] p-0.5">
          <button
            type="button"
            onClick={onReturn}
            className="flex items-center gap-2 h-9 max-md:min-h-11 rounded-full pl-1 pr-3 text-[13px] font-semibold text-white hover:bg-white/[0.06] transition cursor-pointer"
          >
            <AiOrb className="h-7 w-7" />
            Back to AI answer
          </button>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss"
            className="inline-flex items-center justify-center h-9 w-9 max-md:min-h-11 max-md:min-w-11 rounded-full text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </motion.div>
    </MotionConfig>
  );
}
