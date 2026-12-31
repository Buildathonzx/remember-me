import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryAgent } from "./agent.js";
import { answererFromEnv } from "./llm.js";
import { createMemoryStore, defaultStorePath } from "./memory.js";
import { createTracer, defaultTracePath } from "./tracing.js";

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "0.0.0.0";
const MAX_BODY_BYTES = 64 * 1024;

const PUBLIC_DIR = process.env.REMEMBER_ME_PUBLIC
  ? path.resolve(process.env.REMEMBER_ME_PUBLIC)
  : fs.existsSync(path.resolve(process.cwd(), "public"))
    ? path.resolve(process.cwd(), "public")
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public");

const STATIC_FILES: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/styles.css": { file: "styles.css", type: "text/css; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/favicon.svg": { file: "favicon.svg", type: "image/svg+xml" },
};

const SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const store = createMemoryStore({ filePath: defaultStorePath() });
const agent = new MemoryAgent({
  store,
  llm: answererFromEnv(),
  tracer: createTracer(process.env.REMEMBER_ME_TRACE === "off" ? null : defaultTracePath()),
});

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(payload);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const lengthHeader = Number(req.headers["content-length"] ?? 0);
  if (lengthHeader > MAX_BODY_BYTES) throw new HttpError(413, "Request body too large.");
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_BODY_BYTES) throw new HttpError(413, "Request body too large.");
    chunks.push(buffer);
  }
  if (total === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new HttpError(400, "Request body must be a JSON object.");
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "Invalid JSON body.");
  }
}

function requireId(value: unknown, field: string, fallback?: string): string {
  if (value === undefined || value === null || value === "") {
    if (fallback) return fallback;
    throw new HttpError(400, `Missing ${field}.`);
  }
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(value)) {
    throw new HttpError(400, `Invalid ${field}. Use 1-80 letters, digits, dashes or underscores.`);
  }
  return value;
}

async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (req.method === "GET" && url.pathname === "/api/health") {
    sendJson(res, 200, { ok: true, service: "remember-me", memory: "omega-memory" });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/memories") {
    const userId = requireId(url.searchParams.get("userId") ?? undefined, "userId", "demo-user");
    const memories = await agent.listMemories(userId);
    sendJson(res, 200, { memories });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/chat") {
    const body = await readJson(req);
    const userId = requireId(body.userId, "userId", "demo-user");
    const sessionId = requireId(body.sessionId, "sessionId", "default-session");
    const message = body.message;
    if (typeof message !== "string" || message.trim().length === 0) {
      throw new HttpError(400, "Message is required.");
    }
    if (message.length > 4000) throw new HttpError(413, "Message is too long (max 4000 characters).");
    const result = await agent.chat(userId, sessionId, message);
    sendJson(res, 200, result);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/reset") {
    const body = await readJson(req);
    const userId = requireId(body.userId, "userId", "demo-user");
    const result = await agent.chat(userId, "reset", "Forget everything.");
    const memories = await agent.listMemories(userId);
    sendJson(res, 200, { ok: true, reply: result.reply, removed: result.removed, memories });
    return;
  }

  sendJson(res, 404, { error: "Not found." });
}

function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
  const entry = STATIC_FILES[pathname];
  if (!entry) return false;
  const filePath = path.join(PUBLIC_DIR, entry.file);
  try {
    const content = fs.readFileSync(filePath);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "content-type": entry.type,
      "content-length": content.length,
      "cache-control": "no-cache",
    });
    res.end(req.method === "HEAD" ? undefined : content);
    return true;
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  const startedAt = Date.now();
  let pathname = "/";
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    pathname = url.pathname;
    if (pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
    } else if (
      (req.method === "GET" || req.method === "HEAD") &&
      serveStatic(req, res, pathname)
    ) {
      // served
    } else {
      sendJson(res, 404, { error: "Not found." });
    }
  } catch (error) {
    if (error instanceof HttpError) {
      sendJson(res, error.status, { error: error.message });
    } else {
      console.error(`[error] ${req.method} ${pathname}: ${error instanceof Error ? error.message : "unknown"}`);
      if (!res.headersSent) sendJson(res, 500, { error: "Something went wrong." });
    }
  } finally {
    if (res.headersSent) {
      res.once("finish", () => {
        console.log(`${req.method} ${pathname} ${res.statusCode} ${Date.now() - startedAt}ms`);
      });
    }
  }
});

server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Remember Me: port ${PORT} is already in use. Set PORT to a free port.`);
  } else {
    console.error(`Remember Me server error: ${error.message}`);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`Remember Me listening on http://localhost:${PORT}`);
});

function shutdown(): void {
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
