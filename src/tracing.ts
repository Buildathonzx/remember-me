import fs from "node:fs";
import path from "node:path";

export interface TurnTrace {
  traceId: string;
  timestamp: string;
  userId: string;
  sessionId: string;
  inputChars: number;
  reply: string;
  clauseKinds: string[];
  usedMemoryIds: string[];
  writtenMemoryIds: string[];
  removedMemoryIds: string[];
  latencyMs: number;
}

export interface Tracer {
  record(trace: TurnTrace): void;
}

export class NullTracer implements Tracer {
  record(): void {}
}

export class JsonlTracer implements Tracer {
  constructor(private readonly filePath: string) {
    fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  }

  record(trace: TurnTrace): void {
    try {
      fs.appendFileSync(this.filePath, `${JSON.stringify(trace)}\n`, "utf8");
    } catch {
      // Tracing must never break a conversation.
    }
  }
}

export function createTracer(filePath?: string | null): Tracer {
  if (!filePath) return new NullTracer();
  return new JsonlTracer(filePath);
}

export function defaultTracePath(): string {
  return process.env.REMEMBER_ME_TRACE ?? path.resolve(process.cwd(), ".data", "traces.jsonl");
}
