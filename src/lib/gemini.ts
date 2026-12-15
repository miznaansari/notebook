const PRIMARY_MODEL = "gemini-3.5-flash-lite";
const FALLBACK_MODEL = "gemini-3.1-flash-lite";

export interface GeminiStream {
  modelUsed: string;
  chunks: AsyncGenerator<string>;
}

// Streams the answer as it's written. Opens the primary model and falls back to the second one
// if it refuses before any text arrives (an error mid-answer is thrown from `chunks`).
export async function streamWithGemini(
  prompt: string,
  systemInstruction: string,
  signal?: AbortSignal
): Promise<GeminiStream> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured in .env file. Please add your Gemini API key.");
  }

  const open = async (model: string) => {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
      {
        method: "POST",
        // The key goes in a header so it never appears in a URL (logs, proxies)
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          systemInstruction: { parts: [{ text: systemInstruction }] },
          generationConfig: { temperature: 0.2, topP: 0.95, maxOutputTokens: 2048 },
        }),
        signal,
      }
    );
    if (!res.ok || !res.body) {
      throw new Error(`Model ${model} error (${res.status}): ${(await res.text()).slice(0, 300)}`);
    }
    return res.body;
  };

  let modelUsed = PRIMARY_MODEL;
  let body: ReadableStream<Uint8Array>;
  try {
    body = await open(PRIMARY_MODEL);
  } catch (primaryError) {
    if (signal?.aborted) throw primaryError;
    console.warn(`Primary model ${PRIMARY_MODEL} failed (${messageOf(primaryError)}). Trying fallback ${FALLBACK_MODEL}...`);
    try {
      modelUsed = FALLBACK_MODEL;
      body = await open(FALLBACK_MODEL);
    } catch (fallbackError) {
      throw new Error(
        `Gemini AI processing failed. (Primary: ${messageOf(primaryError)}, Fallback: ${messageOf(fallbackError)})`
      );
    }
  }

  return { modelUsed, chunks: readSseText(body) };
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

// Server-sent events from streamGenerateContent: one JSON response per "data:" line
async function* readSseText(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  // One "data:" line: the answer text it adds (empty for reasoning, signatures and the last event)
  const textOf = (line: string): string => {
    if (!line.startsWith("data:")) return "";
    const payload = JSON.parse(line.slice(5));
    if (payload.promptFeedback?.blockReason) {
      throw new Error(`Gemini blocked the request (${payload.promptFeedback.blockReason})`);
    }
    const parts: { text?: unknown; thought?: boolean }[] = payload.candidates?.[0]?.content?.parts ?? [];
    // Thinking models can stream their reasoning as parts marked `thought`; only the answer is shown
    return parts
      .filter((part) => !part.thought && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("");
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const text = textOf(buffer.slice(0, newline).trim());
        buffer = buffer.slice(newline + 1);
        if (text) yield text;
      }
    }
    // A last event the stream ended without a newline after
    const text = textOf((buffer + decoder.decode()).trim());
    if (text) yield text;
  } finally {
    // Stops the upstream request when the caller quits early (no-op once it has finished)
    await reader.cancel().catch(() => {});
  }
}

export interface GeminiResponse {
  text: string;
  modelUsed: string;
}

export async function generateWithGemini(
  prompt: string,
  systemInstruction?: string
): Promise<GeminiResponse> {
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey || !apiKey.trim()) {
    throw new Error(
      "GEMINI_API_KEY is not configured in .env file. Please add your Gemini API key."
    );
  }

  // Helper to make Google Generative Language API call
  const callModel = async (model: string): Promise<string> => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey.trim()}`;

    const body: any = {
      contents: [
        {
          role: "user",
          parts: [{ text: prompt }],
        },
      ],
      generationConfig: {
        temperature: 0.3,
        topK: 40,
        topP: 0.95,
      },
    };

    if (systemInstruction) {
      body.systemInstruction = {
        parts: [{ text: systemInstruction }],
      };
    }

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Model ${model} error (${res.status}): ${errText}`);
    }

    const data = await res.json();
    const candidate = data.candidates?.[0];
    const text = candidate?.content?.parts?.[0]?.text;

    if (!text) {
      throw new Error(`Empty response from ${model}`);
    }

    return text;
  };

  // 1. Try Primary Model: gemini-3.5-flash-lite
  try {
    const text = await callModel(PRIMARY_MODEL);
    return { text, modelUsed: PRIMARY_MODEL };
  } catch (primaryError: any) {
    console.warn(
      `Primary model ${PRIMARY_MODEL} failed (${primaryError?.message}). Trying fallback ${FALLBACK_MODEL}...`
    );

    // 2. Try Fallback Model: gemini-3.1-flash-lite
    try {
      const text = await callModel(FALLBACK_MODEL);
      return { text, modelUsed: FALLBACK_MODEL };
    } catch (fallbackError: any) {
      console.error(`Fallback model ${FALLBACK_MODEL} also failed:`, fallbackError);
      throw new Error(
        `Gemini AI processing failed. (Primary: ${primaryError?.message}, Fallback: ${fallbackError?.message})`
      );
    }
  }
}
