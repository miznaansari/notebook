import type { LocalProject, NotepadDB } from "@/lib/local-db/db";
import { DAILY_BRIEF_ID } from "@/lib/last-open";
import { formatBriefDate } from "@/lib/daily-brief";
import {
  AI_SEARCH_LIMITS,
  type AiSearchEvent,
  type AiSearchNoteSource,
  type AiSearchRequest,
  type AiTaskSource,
} from "@/lib/ai-search-protocol";

// AI search, client half: picks the notes and Daily Briefs a question is about from this
// device's copy (so unsynced edits count too), then streams Gemini's cited answer from
// /api/ai/search. Sources are numbered from 1; the answer cites them as [n].

export interface AiSource {
  n: number;
  kind: "note" | "brief" | "task";
  projectId: string;
  projectName: string;
  projectColor: string;
  isProjectArchived: boolean;
  // Notes: the note's id; briefs: DAILY_BRIEF_ID with briefDate set; tasks: null
  noteId: string | null;
  briefDate: string | null;
  taskId: string | null;
  title: string;
  updatedAt: string;
  preview: string;
  status?: string;
  priority?: string;
}

export interface Retrieval {
  sources: AiSource[];
  // What the server is sent for each source, in the same order
  payload: AiSearchNoteSource[];
  taskProjectIds: string[];
  // Projects the question named, carried to the next question so follow-ups stay on topic
  focusProjectIds: string[];
  scanned: { items: number; projects: number };
}

const MAX_SOURCES = 8;
const SOURCE_CHARS = 4000;
const TOTAL_CHARS = 30000;

// Words that carry no topic: English, plus Hinglish (Hindi in Roman script), plus the app's own
// generic nouns ("note", "project"). Recency and task words are read as intent instead.
const STOPWORDS = new Set(
  (
    "a an the is are was were be been being am do does did done of in on at to for from by with about and or but if so " +
    "any some there here what whats which who whom whose when where why how this that these those it its me my mine i " +
    "we us our you your he she they them their tell show give please pls plz can could would should will shall may might " +
    "must list all have has had get got find know let lets make want need also just only more most much many very into " +
    "than then out up down over under again no not yes ok okay hi hello hey regarding related update info information " +
    "detail anything something everything thing summary summarize summarise note project workspace " +
    "ka ki ke ko se me mein mei mai main mujhe mujhko mera meri mere hum hame hamein humne maine tum tumhe aap apna apni " +
    "apne hai hain hay h ho hoga hogi honge hota hoti hote tha thi koi kuch kuchh kya kyaa kaun koun kon kaunsa kaunsi " +
    "kaunse konsa konsi konse kab kaha kahan kahaan kaise kese kyu kyun kyon aur ya bhi toh na nahi nahin bata batao " +
    "bataiye batana batado bta btao dikhao dikha de dena dedo wala wali wale vala vali vale ab kar karo kiya kiye kari " +
    "raha rahi rahe rha rhi liye lie par pe per sab sabhi saare sare saari sari hua hui hue huwa gaya gayi gaye ek yeh ye " +
    "woh wo vo us uska uski uske iska iski iske unka unki inka jo jab tab agar lekin phir fir wahi yahi bas sirf chahiye " +
    "hona hone diya diye lo lena mil mila mili milega chal chalo bare baare barein baarein"
  ).split(" ")
);
const RECENCY_WORDS = new Set(
  "latest newest new recent recently last today todays current currently now lately abhi aaj aj naya nayi naye nya nyi nye kal yesterday tomorrow week hafta hafte month".split(
    " "
  )
);
const TASK_WORDS = new Set(
  "task todo pending kaam kam baki baaki remaining open assigned deadline due followup follow".split(" ")
);

const stem = (token: string) => (token.length > 3 && token.endsWith("s") && !token.endsWith("ss") ? token.slice(0, -1) : token);

function tokenize(text: string): string[] {
  return (
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  ).map(stem);
}

function counts(tokens: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const token of tokens) map.set(token, (map.get(token) ?? 0) + 1);
  return map;
}

function withinOneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

// Same word, one a prefix of the other ("salary" / "salaryslip"), or a one-letter typo ("salry")
function similar(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) return true;
  return a.length >= 5 && b.length >= 5 && withinOneEdit(a, b);
}

function countMatches(map: Map<string, number>, term: string): number {
  let total = 0;
  for (const [token, n] of map) if (similar(term, token)) total += n;
  return total;
}

interface Doc {
  kind: "note" | "brief";
  project: LocalProject;
  noteId: string;
  briefDate: string | null;
  title: string;
  description: string;
  content: string;
  updatedAt: string;
  titleCounts: Map<string, number>;
  descCounts: Map<string, number>;
  bodyCounts: Map<string, number>;
  hasOpenTask: boolean;
}

// 2 when the question names the project ("quick salary" for "Quick Salary"), 1 for part of it
function projectStrength(project: LocalProject, queryTokens: string[], queryCompact: string): { strength: number; words: string[] } {
  let best = { strength: 0, words: [] as string[] };
  for (const [name, cap] of [
    [project.name, 2],
    [project.clientName ?? "", 1],
  ] as const) {
    const all = tokenize(name);
    const tokens = all.filter((t) => !STOPWORDS.has(t));
    const nameTokens = tokens.length > 0 ? tokens : all;
    if (nameTokens.length === 0) continue;

    const words: string[] = [];
    for (const nameToken of nameTokens) {
      const hit = queryTokens.find((q) => similar(q, nameToken));
      if (hit) words.push(hit);
    }
    const compact = nameTokens.join("");
    let strength = 0;
    if (words.length === nameTokens.length || (compact.length >= 5 && queryCompact.includes(compact))) strength = 2;
    else if (words.length / nameTokens.length >= 0.5 && words.some((w) => w.length >= 4)) strength = 1;
    strength = Math.min(strength, cap);
    if (strength > best.strength) best = { strength, words };
  }
  return best;
}

const hasText = (text: string) => /\S/.test(text);
const timeOf = (iso: string) => Date.parse(iso) || 0;

export async function retrieveSources(
  db: NotepadDB,
  question: string,
  options: { openProjectId: string | null; focusProjectIds: string[] }
): Promise<Retrieval> {
  const [projects, notes, briefs] = await Promise.all([db.projects.toArray(), db.notes.toArray(), db.briefs.toArray()]);
  const projectById = new Map(projects.map((p) => [p.id, p]));

  const docs: Doc[] = [];
  for (const note of notes) {
    const project = projectById.get(note.projectId);
    if (note.deleted || !project) continue;
    const title = note.title.trim() || "Untitled Note";
    docs.push({
      kind: "note",
      project,
      noteId: note.id,
      briefDate: null,
      title,
      description: note.description ?? "",
      content: note.content,
      updatedAt: note.updatedAt,
      titleCounts: counts(tokenize(title)),
      descCounts: counts(tokenize(note.description ?? "")),
      bodyCounts: counts(tokenize(note.content)),
      hasOpenTask: /^\s*-\s*\[ ?\]\s*\S/m.test(note.content),
    });
  }
  for (const brief of briefs) {
    const project = projectById.get(brief.projectId);
    if (!project || !hasText(brief.content)) continue;
    const title = `Daily Brief · ${formatBriefDate(brief.date, "short")}`;
    docs.push({
      kind: "brief",
      project,
      noteId: DAILY_BRIEF_ID,
      briefDate: brief.date,
      title,
      description: "",
      content: brief.content,
      updatedAt: brief.updatedAt,
      titleCounts: counts(tokenize("daily brief")),
      descCounts: new Map(),
      bodyCounts: counts(tokenize(brief.content)),
      hasOpenTask: /^\s*-\s*\[ ?\]\s*\S/m.test(brief.content),
    });
  }

  const queryTokens = tokenize(question);
  const queryCompact = queryTokens.join("");
  const recencyIntent = queryTokens.some((t) => RECENCY_WORDS.has(t));
  const taskIntent = queryTokens.some((t) => TASK_WORDS.has(t));

  // Projects the question names
  const strong = new Set<string>();
  const partial = new Set<string>();
  const projectWords = new Set<string>();
  for (const project of projects) {
    const { strength, words } = projectStrength(project, queryTokens, queryCompact);
    if (strength === 2) strong.add(project.id);
    else if (strength === 1) partial.add(project.id);
    if (strength > 0) words.forEach((w) => projectWords.add(w));
  }

  // Topic words, weighted by how rare they are across the workspace
  const termList = [
    ...new Set(
      queryTokens.filter(
        (t) => t.length >= 2 && !STOPWORDS.has(t) && !RECENCY_WORDS.has(t) && !TASK_WORDS.has(t) && !projectWords.has(t)
      )
    ),
  ];
  const terms = termList.map((term) => {
    let df = 0;
    for (const doc of docs) {
      if (countMatches(doc.titleCounts, term) || countMatches(doc.descCounts, term) || countMatches(doc.bodyCounts, term)) df++;
    }
    return { term, idf: Math.log(1 + docs.length / (1 + df)) };
  });

  // A follow-up that names nothing new ("aur uski deadline?") stays with the previous projects
  const isFollowUp =
    strong.size === 0 && partial.size === 0 && terms.length === 0 && options.focusProjectIds.some((id) => projectById.has(id));
  const namedProjects: Set<string> = isFollowUp
    ? new Set(options.focusProjectIds.filter((id) => projectById.has(id)))
    : strong.size > 0
      ? strong
      : partial;

  const now = Date.now();
  const ranked = docs
    .map((doc) => {
      let score = 0;
      let matchedTerms = 0;
      for (const { term, idf } of terms) {
        const inTitle = countMatches(doc.titleCounts, term);
        const inDesc = countMatches(doc.descCounts, term);
        const inBody = countMatches(doc.bodyCounts, term);
        if (inTitle + inDesc + inBody === 0) continue;
        matchedTerms++;
        score +=
          idf * (3 * Math.min(inTitle, 2) + 1.5 * Math.min(inDesc, 2) + (inBody ? 1 + Math.log2(1 + Math.min(inBody, 16)) : 0));
      }
      if (terms.length > 0 && matchedTerms > 0) score += (2 * matchedTerms) / terms.length;

      const id = doc.project.id;
      const inNamedProject = namedProjects.has(id) || partial.has(id);
      if (strong.has(id)) score += 10;
      else if (partial.has(id)) score += 4;
      else if (isFollowUp && namedProjects.has(id)) score += 8;
      else if (strong.size > 0 || isFollowUp) score *= 0.35;
      else if (namedProjects.size === 0) {
        // No project named: stay with the previous question's project, then the open one
        if (options.focusProjectIds.includes(id)) score += 4;
        else if (id === options.openProjectId) score += 1;
      }

      if (taskIntent && doc.hasOpenTask) score += 2.5;
      if (taskIntent && doc.kind === "brief") score += 1;

      const ageDays = Math.max(0, (now - timeOf(doc.updatedAt)) / 86_400_000);
      score += recencyIntent ? 6 * Math.exp(-ageDays / 7) : 1.5 * Math.exp(-ageDays / 30);
      if (doc.project.isArchived && !inNamedProject) score *= 0.8;

      return { doc, score, relevant: matchedTerms > 0 || inNamedProject };
    })
    .sort((a, b) => b.score - a.score || timeOf(b.doc.updatedAt) - timeOf(a.doc.updatedAt));

  let picked: typeof ranked;
  if (terms.length === 0 && namedProjects.size === 0) {
    // "Aaj kya kya hua?": nothing to match on, so the most relevant recent work
    picked = ranked.slice(0, MAX_SOURCES);
  } else {
    picked = ranked.filter((r) => r.relevant).slice(0, MAX_SOURCES);
    // A named project's newest notes always come along, for "latest" questions about it
    const newestInNamed = ranked
      .filter((r) => namedProjects.has(r.doc.project.id))
      .sort((a, b) => timeOf(b.doc.updatedAt) - timeOf(a.doc.updatedAt))
      .slice(0, 3);
    for (const r of newestInNamed) {
      if (picked.includes(r)) continue;
      if (picked.length >= MAX_SOURCES) picked.pop();
      picked.push(r);
    }
    // Nothing matched: a few recent notes, so the answer can say what the workspace does cover
    if (picked.length === 0) picked = ranked.slice(0, 4);
    picked.sort((a, b) => b.score - a.score);
  }

  const excerptTerms = [...termList, ...projectWords].filter((t) => t.length >= 3);
  let budget = TOTAL_CHARS;
  const sources: AiSource[] = [];
  const payload: AiSearchNoteSource[] = [];
  picked.forEach(({ doc }, i) => {
    const body = doc.description.trim() ? `Summary: ${doc.description.trim()}\n\n${doc.content}` : doc.content;
    const content = excerpt(body, excerptTerms, Math.min(SOURCE_CHARS, budget));
    budget -= content.length;
    sources.push({
      n: i + 1,
      kind: doc.kind,
      projectId: doc.project.id,
      projectName: doc.project.name,
      projectColor: doc.project.color || "#3B82F6",
      isProjectArchived: doc.project.isArchived,
      noteId: doc.noteId,
      briefDate: doc.briefDate,
      taskId: null,
      title: doc.title,
      updatedAt: doc.updatedAt,
      preview: previewOf(doc.description || doc.content, excerptTerms),
    });
    payload.push({
      kind: doc.kind,
      title: doc.title,
      projectName: doc.project.name,
      updatedAt: doc.updatedAt,
      briefDate: doc.briefDate,
      content,
    });
  });

  // Follow-up tasks live on the server: ask for them when the question is about tasks or a project
  const taskProjectIds =
    taskIntent || namedProjects.size > 0
      ? [...(namedProjects.size > 0 ? namedProjects : new Set(sources.map((s) => s.projectId)))].slice(
          0,
          AI_SEARCH_LIMITS.taskProjects
        )
      : [];

  return {
    sources,
    payload,
    taskProjectIds,
    focusProjectIds: namedProjects.size > 0 ? [...namedProjects] : options.focusProjectIds,
    scanned: { items: docs.length, projects: new Set(docs.map((d) => d.project.id)).size },
  };
}

// The start of a long note, its end (newest lines are often appended there) and the passages
// around the question's words, within `max` characters
function excerpt(text: string, words: string[], max: number): string {
  const clean = text.replace(/\n{3,}/g, "\n\n").trim();
  if (max <= 0) return "";
  if (clean.length <= max) return clean;

  const lower = clean.toLowerCase();
  const windows: [number, number][] = [[0, Math.floor(max * 0.3)]];
  for (const word of words) {
    let from = 0;
    for (let hits = 0; hits < 3; hits++) {
      const at = lower.indexOf(word, from);
      if (at < 0) break;
      windows.push([Math.max(0, at - 300), Math.min(clean.length, at + 400)]);
      from = at + word.length;
    }
  }
  windows.push([Math.max(0, clean.length - Math.floor(max * 0.25)), clean.length]);
  windows.sort((a, b) => a[0] - b[0]);

  const merged: [number, number][] = [];
  for (const w of windows) {
    const last = merged[merged.length - 1];
    if (last && w[0] <= last[1]) last[1] = Math.max(last[1], w[1]);
    else merged.push([...w]);
  }

  let used = 0;
  const parts: string[] = [];
  for (const [start, end] of merged) {
    const room = max - used;
    if (room <= 40) break;
    const part = clean.slice(start, Math.min(end, start + room));
    parts.push(part);
    used += part.length + 3;
  }
  return parts.join("\n…\n");
}

// One or two plain lines for a source card, from around the first matching word when there is one
function previewOf(text: string, words: string[]): string {
  const plain = text
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*-\s*\[[ xX]?\]\s*/gm, "")
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "")
    .replace(/\[\[([^[\]\n]+?)\]\]/g, "$1")
    .replace(/(\*\*|__|~~|==|`)/g, "")
    .replace(/<\/?u>/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const lower = plain.toLowerCase();
  const hits = words.map((w) => lower.indexOf(w)).filter((i) => i >= 0);
  const first = hits.length > 0 ? Math.min(...hits) : 0;
  const start = first > 60 ? first - 40 : 0;
  const slice = plain.slice(start, start + 160);
  return (start > 0 ? "…" : "") + slice + (start + 160 < plain.length ? "…" : "");
}

export function taskToSource(task: AiTaskSource, n: number): AiSource {
  return {
    n,
    kind: "task",
    projectId: task.projectId,
    projectName: task.projectName,
    projectColor: task.projectColor,
    isProjectArchived: false,
    noteId: null,
    briefDate: null,
    taskId: task.taskId,
    title: task.title,
    updatedAt: task.updatedAt,
    preview: task.description?.replace(/\s+/g, " ").trim().slice(0, 160) || "",
    status: task.status,
    priority: task.priority,
  };
}

// Source numbers in the order the answer first cites them: "[2]", "[1][3]", "[1, 4]"
export function citedNumbers(answer: string): number[] {
  const seen: number[] = [];
  for (const match of answer.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)) {
    for (const n of match[1].split(",").map((s) => Number(s.trim()))) {
      if (!seen.includes(n)) seen.push(n);
    }
  }
  return seen;
}

export const stripCitations = (answer: string) => answer.replace(/\s?\[\d+(?:\s*,\s*\d+)*\]/g, "");

// Reads the NDJSON stream from /api/ai/search, calling onEvent for each event
export async function streamAiAnswer(
  request: AiSearchRequest,
  signal: AbortSignal,
  onEvent: (event: AiSearchEvent) => void
): Promise<void> {
  const res = await fetch("/api/ai/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal,
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error || `AI search failed (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  const handle = (line: string) => {
    if (!line.trim()) return;
    const event = JSON.parse(line) as AiSearchEvent;
    if (event.type === "done" || event.type === "error") finished = true;
    onEvent(event);
  };
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      handle(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
    }
  }
  handle(buffer + decoder.decode());
  if (!finished) throw new Error("The answer was cut off. Please try again.");
}
