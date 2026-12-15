// What the AI search dialog and /api/ai/search send each other. The client picks the relevant
// notes and Daily Briefs from its local copy and sends their text; the server adds the follow-up
// tasks of the projects it names, asks Gemini, and streams the answer back as NDJSON events.

export interface AiSearchNoteSource {
  kind: "note" | "brief";
  title: string;
  projectName: string;
  updatedAt: string; // ISO time of the last edit
  briefDate?: string | null; // the brief's day, YYYY-MM-DD
  content: string;
}

export interface AiSearchRequest {
  question: string;
  now: string; // the user's clock, ISO
  timeZone: string; // IANA zone, so dates read as the user's local days
  openProjectName?: string | null;
  // The last turns, so follow-ups like "aur uski deadline?" make sense
  history?: { question: string; answer: string }[];
  sources: AiSearchNoteSource[];
  // Projects whose follow-up tasks the server should add as sources
  taskProjectIds: string[];
}

export interface AiTaskSource {
  taskId: string;
  projectId: string;
  projectName: string;
  projectColor: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  dueDate: string | null;
  createdAt: string;
  updatedAt: string;
}

// One JSON object per line. Task sources are numbered after the note sources, in order.
export type AiSearchEvent =
  | { type: "tasks"; tasks: AiTaskSource[] }
  | { type: "delta"; text: string }
  | { type: "done"; model: string }
  | { type: "error"; message: string };

export const AI_SEARCH_LIMITS = {
  questionChars: 1000,
  sources: 10,
  sourceChars: 6000,
  totalSourceChars: 48000,
  taskProjects: 6,
  tasks: 15,
  historyTurns: 2,
  historyChars: 800,
} as const;
