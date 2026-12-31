import { randomUUID } from "node:crypto";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { MemoryAgent } from "./agent.js";
import { answererFromEnv } from "./llm.js";
import { createMemoryStore, defaultStorePath } from "./memory.js";
import { createTracer, defaultTracePath } from "./tracing.js";

interface CliOptions {
  user: string;
  session: string;
  storePath: string;
  tracePath: string | null;
  message: string;
}

function parseArgs(argv: string[]): CliOptions {
  let user = process.env.REMEMBER_ME_USER ?? "local-user";
  let session = process.env.REMEMBER_ME_SESSION ?? randomUUID();
  let storePath = defaultStorePath();
  let tracePath: string | null = process.env.REMEMBER_ME_TRACE ?? defaultTracePath();
  const words: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      continue;
    }
    if (arg === "--user" || arg === "-u") {
      user = argv[++i] ?? user;
    } else if (arg === "--session" || arg === "-s") {
      session = argv[++i] ?? session;
    } else if (arg === "--store") {
      storePath = argv[++i] ?? storePath;
    } else if (arg === "--no-trace") {
      tracePath = null;
    } else if (arg === "--help" || arg === "-h") {
      printHelp();
      process.exit(0);
    } else if (arg.startsWith("--")) {
      console.error(`Unknown option: ${arg}`);
      printHelp();
      process.exit(1);
    } else {
      words.push(arg);
    }
  }
  return { user, session, storePath, tracePath, message: words.join(" ") };
}

function printHelp(): void {
  console.log(`Remember Me — local-first memory agent powered by Omega Memory

Usage:
  remember-me [--user <id>] [--session <id>] [--store <path>] [--no-trace] [message]

One-shot:
  remember-me --user mira "I live in Lisbon and I'm allergic to peanuts."
  remember-me --user mira "Where do I live?"

Commands while chatting:
  /new           start a new conversation (memory persists)
  /memories      list everything remembered about this user
  /forget-all    forget everything about this user
  /user <id>     switch user
  /help          show this help
  /exit          quit`);
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const store = createMemoryStore({ filePath: options.storePath });
  const agent = new MemoryAgent({
    store,
    llm: answererFromEnv(),
    tracer: createTracer(options.tracePath),
  });

  let user = options.user;
  let session = options.session;

  const printMeta = (written: number, removed: number, used: number) => {
    const parts: string[] = [];
    if (written > 0) parts.push(`${written} remembered`);
    if (removed > 0) parts.push(`${removed} forgotten`);
    if (used > 0) parts.push(`${used} recalled`);
    if (parts.length > 0) console.log(`  [${parts.join(" · ")}]`);
  };

  if (options.message) {
    const result = await agent.chat(user, session, options.message);
    console.log(result.reply);
    printMeta(result.written.length, result.removed.length, result.used.length);
    return;
  }

  console.log("Remember Me — local-first memory agent powered by Omega Memory");
  console.log(`Store: ${options.storePath}`);
  console.log(`User: ${user}  Session: ${session.slice(0, 8)}`);
  console.log("Type /help for commands. Each new session still remembers what matters.");
  console.log("");

  const rl = readline.createInterface({ input, output });
  rl.setPrompt("you> ");
  if (input.isTTY) rl.prompt();
  try {
    for await (const raw of rl) {
      const line = raw.trim();
      if (!line) {
        if (input.isTTY) rl.prompt();
        continue;
      }
      if (line === "/exit" || line === "/quit") break;
      if (line === "/help") {
        printHelp();
        if (input.isTTY) rl.prompt();
        continue;
      }
      if (line === "/new") {
        session = randomUUID();
        console.log(`Started a new conversation (${session.slice(0, 8)}). Memory is unchanged.`);
        if (input.isTTY) rl.prompt();
        continue;
      }
      if (line === "/user") {
        console.log(`Current user: ${user}`);
        if (input.isTTY) rl.prompt();
        continue;
      }
      if (line.startsWith("/user ")) {
        const next = line.slice("/user ".length).trim();
        if (next) {
          user = next;
          console.log(`Switched to user: ${user}`);
        }
        if (input.isTTY) rl.prompt();
        continue;
      }
      if (line === "/memories") {
        const memories = await agent.listMemories(user);
        if (memories.length === 0) {
          console.log("(no memories yet)");
        } else {
          for (const memory of memories) {
            console.log(`- ${memory.content}`);
          }
        }
        if (input.isTTY) rl.prompt();
        continue;
      }
      if (line === "/forget-all") {
        const result = await agent.chat(user, session, "Forget everything.");
        console.log(result.reply);
        if (input.isTTY) rl.prompt();
        continue;
      }
      const result = await agent.chat(user, session, line);
      console.log(`me>  ${result.reply}`);
      printMeta(result.written.length, result.removed.length, result.used.length);
      if (input.isTTY) rl.prompt();
    }
  } finally {
    rl.close();
  }
}

main().catch((error) => {
  console.error("remember-me failed:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
