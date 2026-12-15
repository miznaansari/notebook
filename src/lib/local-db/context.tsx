"use client";

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { summarizeBrief, type DailyBriefSummary } from "@/lib/daily-brief";
import { DAILY_BRIEF_ID } from "@/lib/last-open";
import { type LocalBrief, type LocalNote, type LocalProject, NotepadDB } from "./db";
import { LocalStore } from "./store";
import { SyncEngine, type SyncState } from "./sync";

interface LocalData {
  db: NotepadDB;
  store: LocalStore;
  sync: SyncEngine;
}

const LocalDataContext = React.createContext<LocalData | null>(null);

// Opens the user's local database and keeps it syncing while mounted
export function LocalDataProvider({ userId, children }: { userId: string; children: React.ReactNode }) {
  const [value] = React.useState<LocalData>(() => {
    const db = new NotepadDB(userId);
    const sync = new SyncEngine(db);
    const store = new LocalStore(db, () => sync.schedule());
    return { db, store, sync };
  });

  React.useEffect(() => {
    value.sync.start();
    return () => {
      value.sync.stop();
      value.db.close();
    };
  }, [value]);

  return <LocalDataContext.Provider value={value}>{children}</LocalDataContext.Provider>;
}

export function useLocalData(): LocalData {
  const value = React.useContext(LocalDataContext);
  if (!value) throw new Error("useLocalData must be used inside LocalDataProvider");
  return value;
}

export function useSyncState(): SyncState {
  const { sync } = useLocalData();
  return React.useSyncExternalStore(
    React.useCallback((onChange) => sync.subscribe(onChange), [sync]),
    () => sync.getState(),
    () => sync.getState()
  );
}

const byPinnedThenRecent = (a: LocalNote, b: LocalNote) =>
  Number(b.isPinned) - Number(a.isPinned) || b.updatedAt.localeCompare(a.updatedAt);

// useLiveQuery keeps returning the previous result while a query with new inputs runs, so each
// result carries the key it was read for and a mismatch is reported as "still loading" (undefined)
function useKeyedLiveQuery<T>(key: string, query: () => Promise<T>, deps: unknown[]): T | undefined {
  const result = useLiveQuery(async () => ({ key, value: await query() }), deps);
  return result && result.key === key ? result.value : undefined;
}

// undefined while the first read is in flight
export function useLocalNotes(projectId: string | null): LocalNote[] | undefined {
  const { db } = useLocalData();
  return useKeyedLiveQuery(
    projectId ?? "",
    async () =>
      projectId
        ? (await db.notes.where("projectId").equals(projectId).toArray())
            .filter((n) => !n.deleted)
            .sort(byPinnedThenRecent)
        : [],
    [db, projectId]
  );
}

const hasText = (content: string) => /\S/.test(content);
const timeOf = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);

// Projects in sidebar order: the one worked on most recently first. A project's last activity is
// its newest note or Daily Brief edit, else when it was created (the project row's own updatedAt
// also moves on renames and reorders, so it isn't used). Live: editing a note re-sorts the list.
// Note counts are taken from this device (includes unsynced notes).
export function useLocalProjects(): LocalProject[] | undefined {
  const { db } = useLocalData();
  return useLiveQuery(async () => {
    const [projects, notes, briefs] = await Promise.all([
      db.projects.toArray(),
      db.notes.toArray(),
      db.briefs.toArray(),
    ]);
    const counts = new Map<string, number>();
    const lastEdit = new Map<string, string>();
    const touch = (projectId: string, at: string) => {
      if (timeOf(at) > timeOf(lastEdit.get(projectId))) lastEdit.set(projectId, at);
    };
    for (const note of notes) {
      if (note.deleted) continue;
      counts.set(note.projectId, (counts.get(note.projectId) ?? 0) + 1);
      touch(note.projectId, note.updatedAt);
    }
    for (const brief of briefs) {
      if (hasText(brief.content)) touch(brief.projectId, brief.updatedAt);
    }
    return projects
      .map((p) => {
        const edited = lastEdit.get(p.id);
        const lastActivityAt =
          edited && timeOf(edited) >= timeOf(p.createdAt) ? edited : (p.createdAt ?? edited ?? null);
        return { ...p, notesCount: counts.get(p.id) ?? 0, lastActivityAt };
      })
      .sort((a, b) => timeOf(b.lastActivityAt) - timeOf(a.lastActivityAt) || a.name.localeCompare(b.name));
  }, [db]);
}

// One row of the History list: a note, or one day's Daily Brief, with when it was last edited
export interface ActivityEntry {
  key: string;
  projectId: string;
  projectName: string;
  projectColor: string;
  isProjectArchived: boolean;
  // The note's id, or DAILY_BRIEF_ID with briefDate set
  noteId: string;
  briefDate: string | null;
  title: string;
  isPinned: boolean;
  updatedAt: string;
}

// Every note and Daily Brief across all projects, most recently edited first. Live, so an edit
// made while the list is open moves its row to the top.
export function useRecentActivity(): ActivityEntry[] | undefined {
  const { db } = useLocalData();
  return useLiveQuery(async () => {
    const [projects, notes, briefs] = await Promise.all([
      db.projects.toArray(),
      db.notes.toArray(),
      db.briefs.toArray(),
    ]);
    const projectById = new Map(projects.map((p) => [p.id, p]));
    const entries: ActivityEntry[] = [];
    const add = (projectId: string, entry: Omit<ActivityEntry, "projectId" | "projectName" | "projectColor" | "isProjectArchived">) => {
      const project = projectById.get(projectId);
      if (!project) return;
      entries.push({
        ...entry,
        projectId,
        projectName: project.name,
        projectColor: project.color || "#3B82F6",
        isProjectArchived: project.isArchived,
      });
    };
    for (const note of notes) {
      if (note.deleted) continue;
      add(note.projectId, {
        key: note.id,
        noteId: note.id,
        briefDate: null,
        title: note.title.trim() || "Untitled Note",
        isPinned: note.isPinned,
        updatedAt: note.updatedAt,
      });
    }
    for (const brief of briefs) {
      if (!hasText(brief.content)) continue;
      add(brief.projectId, {
        key: `brief:${brief.projectId}:${brief.date}`,
        noteId: DAILY_BRIEF_ID,
        briefDate: brief.date,
        title: "Daily Brief",
        isPinned: false,
        updatedAt: brief.updatedAt,
      });
    }
    return entries.sort((a, b) => timeOf(b.updatedAt) - timeOf(a.updatedAt));
  }, [db]);
}

// Days with a brief in a project, newest first
export function useBriefIndex(projectId: string): DailyBriefSummary[] | undefined {
  const { db } = useLocalData();
  return useKeyedLiveQuery(
    projectId,
    async () =>
      (await db.briefs.where("projectId").equals(projectId).toArray())
        .filter((b) => b.content.trim())
        .sort((a, b) => b.date.localeCompare(a.date))
        .map((b) => summarizeBrief(b.date, b.content)),
    [db, projectId]
  );
}

// undefined while loading, null when the day has no brief
export function useLocalBrief(projectId: string, date: string): LocalBrief | null | undefined {
  const { db } = useLocalData();
  return useKeyedLiveQuery(
    `${projectId}|${date}`,
    async () => (await db.briefs.get([projectId, date])) ?? null,
    [db, projectId, date]
  );
}
