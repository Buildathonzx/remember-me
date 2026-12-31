export interface GroundedAnswerer {
  answer(question: string, memories: string[]): Promise<string | null>;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string | null } }>;
}

export class OpenAICompatibleAnswerer implements GroundedAnswerer {
  constructor(
    private readonly config: {
      apiKey: string;
      baseUrl?: string;
      model?: string;
    },
  ) {}

  async answer(question: string, memories: string[]): Promise<string | null> {
    if (memories.length === 0) return null;
    const baseUrl = (this.config.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "");
    const model = this.config.model ?? "gpt-4o-mini";
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.config.apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 160,
        messages: [
          {
            role: "system",
            content:
              "You are a memory assistant. Answer the user's question using ONLY the provided memories. " +
              "Never guess or invent facts. If the memories do not contain the answer, reply exactly: " +
              "I don't know that about you yet. Keep the answer to one short sentence.",
          },
          {
            role: "user",
            content: `Memories:\n${memories.map((m) => `- ${m}`).join("\n")}\n\nQuestion: ${question}`,
          },
        ],
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as ChatCompletionResponse;
    const text = data.choices?.[0]?.message?.content?.trim();
    return text || null;
  }
}

export function answererFromEnv(): GroundedAnswerer | null {
  if (process.env.REMEMBER_ME_LLM === "0") return null;
  const apiKey = process.env.LLM_API_KEY ?? process.env.OPENAI_API_KEY;
  if (!apiKey) return null;
  return new OpenAICompatibleAnswerer({
    apiKey,
    baseUrl: process.env.LLM_BASE_URL ?? process.env.OPENAI_BASE_URL,
    model: process.env.LLM_MODEL ?? process.env.OPENAI_MODEL,
  });
}
