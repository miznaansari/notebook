import { NextRequest, NextResponse } from "next/server";
import { getAuthUserFromRequest } from "@/lib/auth";
import { db } from "@/lib/db";
import { streamWithGemini } from "@/lib/gemini";
import {
  AI_SEARCH_LIMITS as LIMITS,
  type AiSearchEvent,
  type AiSearchNoteSource,
  type AiTaskSource,
} from "@/lib/ai-search-protocol";

const SYSTEM_INSTRUCTION = `You are the AI search of Notepad Hub, a project notes workspace. You answer the user's questions about their own projects using ONLY the numbered SOURCES in the message: their notes, Daily Briefs (one per project per day) and follow-up tasks.

Rules:
- Cite every fact with the number of the source it came from, in square brackets right after the claim, like [2] or [1][3]. Only cite numbers that exist in SOURCES. Never cite the earlier conversation.
- If the sources don't answer the question, say plainly that you couldn't find it in their notes, and mention what the closest source does cover if that helps. Never invent tasks, dates, names, amounts or statuses.
- For "latest", "new", "recent", "aaj", "abhi" style questions, go by the dates given with each source and say when the item is from (today, yesterday, 3 days ago, or the date).
- In notes, "- [ ]" lines are open (pending) tasks and "- [x]" lines are done.
- Reply in the language named next to QUESTION, whatever language the notes are in. Hinglish means natural Hindi written in Roman script, the way Indian teams chat. Keep technical terms in English.
- Be brief and direct: first the answer in one or two sentences, then up to 6 short bullets if you are listing items. Use **bold** for task or feature names. No headings, no tables, no preamble such as "Based on the sources".`;

// AI search over the user's workspace. The client sends the question with the notes and briefs it
// picked from its local copy; this adds the follow-up tasks of the named projects and streams
// Gemini's cited answer back as NDJSON (see AiSearchEvent).
export async function POST(req: NextRequest) {
  const auth = await getAuthUserFromRequest(req);
  if (!auth) {
    return NextResponse.json({ error: "Your session has expired. Please log in again." }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const question = typeof body?.question === "string" ? body.question.trim().slice(0, LIMITS.questionChars) : "";
  if (!question) {
    return NextResponse.json({ error: "Ask a question first." }, { status: 400 });
  }
  if (!process.env.GEMINI_API_KEY?.trim()) {
    return NextResponse.json(
      { error: "AI search isn't set up: add GEMINI_API_KEY to the server's .env file." },
      { status: 503 }
    );
  }

  const dates = dateFormatter(body?.timeZone, body?.now);
  const sources = readSources(body?.sources);
  const history = readHistory(body?.history);
  const openProjectName = typeof body?.openProjectName === "string" ? body.openProjectName.slice(0, 200) : null;
  const taskProjectIds: string[] = Array.isArray(body?.taskProjectIds)
    ? body.taskProjectIds.filter((id: unknown) => typeof id === "string").slice(0, LIMITS.taskProjects)
    : [];

  // Only tasks of projects this user owns, newest first
  let tasks: AiTaskSource[] = [];
  if (taskProjectIds.length > 0) {
    try {
      const rows = await db.followUpTask.findMany({
        where: { projectId: { in: taskProjectIds }, project: { userId: auth.userId } },
        orderBy: { createdAt: "desc" },
        take: LIMITS.tasks,
        include: { project: { select: { name: true, color: true } } },
      });
      tasks = rows.map((t) => ({
        taskId: t.id,
        projectId: t.projectId,
        projectName: t.project.name,
        projectColor: t.project.color || "#3B82F6",
        title: t.title,
        description: t.description,
        status: t.status,
        priority: t.priority,
        dueDate: t.dueDate?.toISOString() ?? null,
        createdAt: t.createdAt.toISOString(),
        updatedAt: t.updatedAt.toISOString(),
      }));
    } catch (err) {
      // The answer can still come from the notes
      console.error("AI search: failed to load tasks:", err);
    }
  }

  const prompt = buildPrompt({ question, sources, tasks, history, openProjectName, dates });

  const encoder = new TextEncoder();
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: AiSearchEvent) => {
        if (!cancelled) controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };
      try {
        if (tasks.length > 0) send({ type: "tasks", tasks });
        const { modelUsed, chunks } = await streamWithGemini(prompt, SYSTEM_INSTRUCTION, req.signal);
        for await (const text of chunks) {
          if (cancelled) break;
          send({ type: "delta", text });
        }
        send({ type: "done", model: modelUsed });
      } catch (err) {
        if (!req.signal.aborted) {
          console.error("AI search error:", err);
          send({ type: "error", message: friendlyError(err instanceof Error ? err.message : String(err)) });
        }
      } finally {
        if (!cancelled) controller.close();
      }
    },
    cancel() {
      cancelled = true;
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}

function readSources(raw: unknown): AiSearchNoteSource[] {
  if (!Array.isArray(raw)) return [];
  let budget: number = LIMITS.totalSourceChars;
  const sources: AiSearchNoteSource[] = [];
  for (const item of raw.slice(0, LIMITS.sources)) {
    if (!item || typeof item.content !== "string" || typeof item.title !== "string") continue;
    const content = item.content.slice(0, Math.min(LIMITS.sourceChars, budget));
    budget -= content.length;
    sources.push({
      kind: item.kind === "brief" ? "brief" : "note",
      title: item.title.slice(0, 200),
      projectName: typeof item.projectName === "string" ? item.projectName.slice(0, 200) : "",
      updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : "",
      briefDate: typeof item.briefDate === "string" ? item.briefDate.slice(0, 10) : null,
      content,
    });
  }
  return sources;
}

function readHistory(raw: unknown): { question: string; answer: string }[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(-LIMITS.historyTurns)
    .filter((turn) => typeof turn?.question === "string" && typeof turn?.answer === "string")
    .map((turn) => ({
      question: turn.question.slice(0, LIMITS.historyChars),
      answer: turn.answer.slice(0, LIMITS.historyChars),
    }));
}

// Dates in the prompt are written in the user's time zone, with how long ago they were
function dateFormatter(timeZoneRaw: unknown, nowRaw: unknown) {
  let timeZone = "UTC";
  if (typeof timeZoneRaw === "string") {
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: timeZoneRaw });
      timeZone = timeZoneRaw;
    } catch {
      // unknown zone: UTC
    }
  }
  const parsedNow = typeof nowRaw === "string" ? new Date(nowRaw) : new Date();
  const now = Number.isNaN(parsedNow.getTime()) ? new Date() : parsedNow;

  const keyFormat = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const dayFormat = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const timeFormat = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false });
  const todayKey = keyFormat.format(now);

  const ago = (dayKey: string) => {
    const days = Math.round((Date.parse(todayKey) - Date.parse(dayKey)) / 86_400_000);
    if (Number.isNaN(days)) return "";
    if (days === 0) return "today";
    if (days === 1) return "yesterday";
    if (days === -1) return "tomorrow";
    return days > 0 ? `${days} days ago` : `in ${-days} days`;
  };

  return {
    today: `${dayFormat.format(now)} (${todayKey})`,
    // "Tue, 15 Dec 2026 14:30 (yesterday)"
    moment(iso: string | null | undefined) {
      const date = iso ? new Date(iso) : null;
      if (!date || Number.isNaN(date.getTime())) return "unknown date";
      return `${dayFormat.format(date)} ${timeFormat.format(date)} (${ago(keyFormat.format(date))})`;
    },
    // A YYYY-MM-DD day key, which is already the user's local day
    day(key: string) {
      const date = new Date(`${key}T12:00:00Z`);
      if (Number.isNaN(date.getTime())) return key;
      const label = new Intl.DateTimeFormat("en-GB", {
        timeZone: "UTC",
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
      }).format(date);
      return `${label} (${ago(key)})`;
    },
  };
}

function buildPrompt({
  question,
  sources,
  tasks,
  history,
  openProjectName,
  dates,
}: {
  question: string;
  sources: AiSearchNoteSource[];
  tasks: AiTaskSource[];
  history: { question: string; answer: string }[];
  openProjectName: string | null;
  dates: ReturnType<typeof dateFormatter>;
}) {
  const blocks: string[] = [];
  sources.forEach((source, i) => {
    const header =
      source.kind === "brief" && source.briefDate
        ? `[${i + 1}] Daily Brief for ${dates.day(source.briefDate)} · Project: ${source.projectName} · last edited ${dates.moment(source.updatedAt)}`
        : `[${i + 1}] Note "${source.title}" · Project: ${source.projectName} · last edited ${dates.moment(source.updatedAt)}`;
    blocks.push(`${header}\n${source.content.trim() || "(empty)"}`);
  });
  tasks.forEach((task, i) => {
    const lines = [
      `[${sources.length + i + 1}] Follow-up task "${task.title}" · Project: ${task.projectName}`,
      `Status: ${task.status} · Priority: ${task.priority}${task.dueDate ? ` · Due: ${dates.moment(task.dueDate)}` : ""}`,
      `Created: ${dates.moment(task.createdAt)} · Last updated: ${dates.moment(task.updatedAt)}`,
    ];
    if (task.description?.trim()) lines.push(task.description.trim().slice(0, 1500));
    blocks.push(lines.join("\n"));
  });

  const parts = [`Today is ${dates.today} for the user.`];
  if (openProjectName) parts.push(`The project open on their screen is "${openProjectName}".`);
  if (history.length > 0) {
    parts.push(
      "EARLIER IN THIS CONVERSATION (context only, do not cite)\n" +
        history.map((turn) => `Q: ${turn.question}\nA: ${turn.answer}`).join("\n\n")
    );
  }
  parts.push(
    blocks.length > 0
      ? `SOURCES\n\n${blocks.join("\n\n---\n\n")}`
      : "SOURCES\n\n(none: nothing in the user's workspace matched this question)"
  );
  parts.push(`QUESTION (reply in ${replyLanguage(question)})\n${question}`);
  return parts.join("\n\n");
}

// Words that only appear in Hindi written in Roman script, so one is enough to call it Hinglish
const HINGLISH_WORDS =
  /\b(kya|kyaa|hai|hain|ka|ki|ke|ko|koi|kuch|kuchh|mein|kaun|koun|kon|kaunsa|kaunse|konsa|konse|kab|kaha|kahan|kaise|kyu|kyun|aaj|batao|bataiye|btao|wala|wali|wale|naya|nayi|hua|hui|raha|rahi|tha|thi|aur|bhi|nahi|nahin|karna|karo|chahiye|uska|uski|iska|iski|sabhi|saare|baki|baaki|kaam)\b/i;

function replyLanguage(question: string): string {
  if (/[\u0900-\u097F]/.test(question)) return "Hindi, in Devanagari script";
  return HINGLISH_WORDS.test(question) ? "Hinglish" : "English";
}

function friendlyError(message: string | undefined): string {
  const text = message || "";
  if (/API_KEY_INVALID|API key not valid/i.test(text)) {
    return "Gemini rejected the API key. Check GEMINI_API_KEY in the server's .env file.";
  }
  if (/\(429\)|RESOURCE_EXHAUSTED|quota/i.test(text)) {
    return "Gemini's rate limit was reached. Try again in a minute.";
  }
  if (/not configured/i.test(text)) return text;
  return "The AI couldn't answer right now. Please try again.";
}
