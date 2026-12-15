"use client";

import * as React from "react";
import { CalendarDays, FileText, History as HistoryIcon, Pin, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useRecentActivity, type ActivityEntry } from "@/lib/local-db/context";
import { addDays, formatBriefDate, toDateKey } from "@/lib/daily-brief";
import { formatClockTime, formatTimeAgo, useNow } from "@/lib/time-ago";

// Rows shown before "Show more"
const PAGE_SIZE = 50;

interface HistoryDialogProps {
  onClose: () => void;
  onOpenEntry: (entry: ActivityEntry) => void;
  // The note open in the workspace right now, marked in the list
  current: { projectId: string; noteId: string } | null;
}

// Every note and Daily Brief across all projects, most recently edited first and grouped by day.
// Picking a row opens it. A full-screen sheet on phones, a dialog on larger screens; mounted only
// while open.
export function HistoryDialog({ onClose, onOpenEntry, current }: HistoryDialogProps) {
  const entries = useRecentActivity();
  const now = useNow();
  const [query, setQuery] = React.useState("");
  const [limit, setLimit] = React.useState(PAGE_SIZE);
  const searchRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Ready to type on desktop; on phones that would cover half the list with the keyboard
    if (window.matchMedia("(min-width: 48rem)").matches) searchRef.current?.focus();
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!entries || !q) return entries;
    return entries.filter((e) => e.title.toLowerCase().includes(q) || e.projectName.toLowerCase().includes(q));
  }, [entries, query]);

  const groups = groupByDay(filtered?.slice(0, limit) ?? []);
  const todayKey = now ? toDateKey(new Date(now)) : "";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center md:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="history-title"
    >
      <div className="fixed inset-0 bg-[#111827]/60" onClick={onClose} />

      <div className="relative z-10 w-full flex flex-col bg-white max-md:h-full md:max-w-lg md:max-h-[min(85vh,720px)] md:rounded-lg overflow-hidden">
        {/* Header */}
        <div className="shrink-0 px-5 pt-5 pb-3 max-md:px-4 max-md:pt-[max(0.75rem,env(safe-area-inset-top))] border-b-2 border-gray-100">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 id="history-title" className="flex items-center gap-2 text-lg font-bold text-gray-900 tracking-tight">
                <HistoryIcon className="w-5 h-5 text-[#3B82F6] shrink-0" strokeWidth={2.5} />
                History
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">Notes you edited, newest first. Tap one to open it.</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 max-md:inline-flex max-md:items-center max-md:justify-center max-md:min-h-11 max-md:min-w-11 max-md:-mr-2 rounded-md text-gray-400 hover:text-gray-900 hover:bg-gray-100 transition cursor-pointer shrink-0"
              aria-label="Close history"
            >
              <X className="w-5 h-5" strokeWidth={2.5} />
            </button>
          </div>

          <div className="relative mt-3">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(PAGE_SIZE);
              }}
              placeholder="Search notes or projects"
              aria-label="Search history"
              className="w-full h-10 max-md:min-h-11 pl-9 pr-3 rounded-md bg-[#F3F4F6] text-sm font-medium text-gray-900 placeholder:text-gray-400 border-2 border-transparent outline-none focus:bg-white focus:border-[#3B82F6] transition-colors"
            />
          </div>
        </div>

        {/* List */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 pb-3 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {entries === undefined ? (
            <div className="py-3 space-y-2 animate-pulse" aria-busy="true" aria-label="Loading history">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="flex items-center gap-3 px-3 py-2.5">
                  <div className="w-9 h-9 rounded-md bg-gray-100 shrink-0" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3.5 w-2/3 rounded bg-gray-200" />
                    <div className="h-3 w-1/3 rounded bg-gray-100" />
                  </div>
                </div>
              ))}
            </div>
          ) : entries.length === 0 ? (
            <EmptyState title="No edits yet" detail="Notes you write or change in any project will show up here." />
          ) : groups.length === 0 ? (
            <EmptyState title="Nothing matches" detail={`No note or project called “${query.trim()}”.`} />
          ) : (
            <>
              {groups.map((group) => (
                <section key={group.day} aria-label={dayLabel(group.day, todayKey)}>
                  <h3 className="sticky top-0 z-10 bg-white/95 backdrop-blur-sm px-2 pt-3 pb-1.5 text-[11px] max-md:text-xs font-extrabold uppercase tracking-wider text-gray-500">
                    {dayLabel(group.day, todayKey)}
                  </h3>
                  <ul className="space-y-0.5">
                    {group.entries.map((entry) => (
                      <li key={entry.key}>
                        <HistoryRow
                          entry={entry}
                          now={now}
                          isCurrent={
                            !!current &&
                            entry.projectId === current.projectId &&
                            entry.noteId === current.noteId &&
                            (entry.briefDate === null || entry.briefDate === todayKey)
                          }
                          onOpen={() => onOpenEntry(entry)}
                        />
                      </li>
                    ))}
                  </ul>
                </section>
              ))}

              {filtered && filtered.length > limit && (
                <button
                  type="button"
                  onClick={() => setLimit((n) => n + PAGE_SIZE)}
                  className="mt-2 w-full px-3 py-2.5 max-md:min-h-11 rounded-md text-xs font-bold text-gray-600 bg-gray-50 hover:bg-gray-100 transition cursor-pointer"
                >
                  Show more ({filtered.length - limit} older)
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function HistoryRow({
  entry,
  now,
  isCurrent,
  onOpen,
}: {
  entry: ActivityEntry;
  now: number;
  isCurrent: boolean;
  onOpen: () => void;
}) {
  const isBrief = entry.briefDate !== null;
  // Within the hour: "5m ago"; older rows sit under a day heading, so the clock time is enough
  const editedAt = Date.parse(entry.updatedAt);
  const time =
    now && now - editedAt < 60 * 60 * 1000 ? formatTimeAgo(entry.updatedAt, now) : formatClockTime(entry.updatedAt);

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={isCurrent ? "page" : undefined}
      className={cn(
        "w-full flex items-center gap-3 px-3 py-2.5 max-md:min-h-14 rounded-lg text-left border-l-4 transition-colors cursor-pointer",
        isCurrent
          ? "bg-blue-50/70 border-l-[#3B82F6]"
          : "border-l-transparent hover:bg-gray-50 active:bg-gray-100"
      )}
    >
      <span
        className={cn(
          "w-9 h-9 rounded-md flex items-center justify-center shrink-0",
          isBrief ? "bg-blue-50" : entry.isPinned ? "bg-amber-50" : "bg-gray-100"
        )}
      >
        {isBrief ? (
          <CalendarDays className="w-4 h-4 text-[#3B82F6]" strokeWidth={2.4} />
        ) : entry.isPinned ? (
          <Pin className="w-4 h-4 text-[#F59E0B] fill-[#F59E0B]" />
        ) : (
          <FileText className="w-4 h-4 text-gray-500" />
        )}
      </span>

      <span className="min-w-0 flex-1">
        <span className={cn("block text-sm font-bold truncate leading-snug", isCurrent ? "text-[#2563EB]" : "text-gray-900")}>
          {entry.title}
          {isBrief && (
            <span className="font-semibold text-gray-500"> · {formatBriefDate(entry.briefDate!, "short")}</span>
          )}
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 min-w-0 text-xs font-semibold text-gray-500">
          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: entry.projectColor }} />
          <span className="truncate">{entry.projectName}</span>
          {entry.isProjectArchived && <span className="shrink-0 text-amber-600">· Archived</span>}
        </span>
      </span>

      <span className="shrink-0 flex flex-col items-end gap-1">
        <span className="text-xs font-semibold text-gray-400 whitespace-nowrap" title={new Date(entry.updatedAt).toLocaleString()}>
          {time}
        </span>
        {isCurrent && (
          <span className="px-1.5 py-0.5 rounded bg-[#3B82F6] text-white text-[11px] font-bold leading-none">Open</span>
        )}
      </span>
    </button>
  );
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 text-center py-14 px-6">
      <HistoryIcon className="w-9 h-9 text-gray-300" />
      <p className="text-sm font-bold text-gray-700">{title}</p>
      <p className="text-xs text-gray-500 max-w-xs">{detail}</p>
    </div>
  );
}

// Entries arrive newest first, so each day's rows are contiguous
function groupByDay(entries: ActivityEntry[]) {
  const groups: { day: string; entries: ActivityEntry[] }[] = [];
  for (const entry of entries) {
    const day = toDateKey(new Date(entry.updatedAt));
    const last = groups[groups.length - 1];
    if (last?.day === day) last.entries.push(entry);
    else groups.push({ day, entries: [entry] });
  }
  return groups;
}

function dayLabel(day: string, todayKey: string) {
  if (day === todayKey) return "Today";
  if (todayKey && day === addDays(todayKey, -1)) return "Yesterday";
  if (todayKey && day.slice(0, 4) !== todayKey.slice(0, 4)) return formatBriefDate(day, "long");
  return formatBriefDate(day, "short");
}
