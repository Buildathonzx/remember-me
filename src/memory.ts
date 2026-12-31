import fs from "node:fs";
import path from "node:path";
import {
  FileMemoryStore,
  InMemoryMemoryStore,
  type MemoryStore,
} from "@future-agi/omega-memory";

export interface CreateMemoryStoreOptions {
  filePath?: string | null;
  encryption?: boolean;
}

export function createMemoryStore(opts: CreateMemoryStoreOptions = {}): MemoryStore {
  const writeGate = { redactPii: false } as const;
  if (!opts.filePath) {
    return new InMemoryMemoryStore({ lexical: true, writeGate });
  }
  const absolute = path.resolve(opts.filePath);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  return new FileMemoryStore(absolute, {
    lexical: true,
    writeGate,
    ...(opts.encryption === false ? { encryption: false } : {}),
  });
}

export function defaultStorePath(): string {
  return process.env.REMEMBER_ME_STORE ?? path.resolve(process.cwd(), ".data", "memory.json");
}
