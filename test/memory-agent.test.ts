import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MemoryAgent } from "../src/agent.js";
import { createMemoryStore } from "../src/memory.js";
import { JsonlTracer, type TurnTrace } from "../src/tracing.js";

function freshAgent(): MemoryAgent {
  const store = createMemoryStore({ filePath: null });
  return new MemoryAgent({ store });
}

test("judge scenario: remembers in a new conversation, updates, and forgets", async () => {
  const agent = freshAgent();
  const setup = await agent.chat(
    "mira",
    "session-1",
    "Hi, I'm Mira. I live in Lisbon, I'm allergic to peanuts, and my favorite color is blue.",
  );
  assert.match(setup.reply, /Your name is Mira/);
  assert.match(setup.reply, /You live in Lisbon/);
  assert.match(setup.reply, /allergic to peanuts/);

  const recall = await agent.chat("mira", "session-2", "Where do I live and what am I allergic to?");
  assert.match(recall.reply, /Lisbon/);
  assert.match(recall.reply, /peanuts/);

  const update = await agent.chat(
    "mira",
    "session-2",
    "I moved to Berlin and I'm no longer allergic to peanuts.",
  );
  assert.match(update.reply, /Berlin/);
  assert.match(update.reply, /forgotten/i);

  const afterUpdate = await agent.chat("mira", "session-3", "Where do I live?");
  assert.match(afterUpdate.reply, /Berlin/);
  assert.doesNotMatch(afterUpdate.reply, /Lisbon/);

  const forget = await agent.chat("mira", "session-3", "Forget my name.");
  assert.match(forget.reply, /Forgotten/);
  assert.equal(forget.removed.length, 1);

  const finalRecall = await agent.chat("mira", "session-4", "What's my name?");
  assert.match(finalRecall.reply, /don't know your name/i);

  const memories = await agent.listMemories("mira");
  assert.ok(memories.some((m) => m.slot === "location" && m.value === "Berlin"));
  assert.ok(!memories.some((m) => m.slot === "name"));
  assert.ok(!memories.some((m) => m.slot?.startsWith("allergy:")));
});

test("persists encrypted memories across store restarts", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remember-me-"));
  const file = path.join(dir, "memory.json");
  try {
    const first = new MemoryAgent({ store: createMemoryStore({ filePath: file }) });
    await first.chat("u1", "a", "I live in Lagos and I speak English and Yoruba.");

    const raw = fs.readFileSync(file, "utf8");
    assert.ok(!raw.includes("Lagos"), "raw store file should not contain plaintext facts");
    assert.ok(fs.existsSync(`${file}.key`), "encryption key file should be created");

    const second = new MemoryAgent({ store: createMemoryStore({ filePath: file }) });
    const recall = await second.chat("u1", "b", "Where do I live?");
    assert.match(recall.reply, /Lagos/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("isolates memories per user", async () => {
  const agent = freshAgent();
  await agent.chat("alice", "s1", "I live in Paris.");
  await agent.chat("bob", "s1", "I live in Tokyo.");
  const alice = await agent.chat("alice", "s2", "Where do I live?");
  const bob = await agent.chat("bob", "s2", "Where do I live?");
  assert.match(alice.reply, /Paris/);
  assert.match(bob.reply, /Tokyo/);
  assert.equal((await agent.listMemories("alice")).length, 1);
  assert.equal((await agent.listMemories("bob")).length, 1);
});

test("handles unseen facts, updates, and preferences", async () => {
  const agent = freshAgent();
  await agent.chat(
    "u",
    "s1",
    "I'm Tunde. I work at Northwind as a data analyst. My favorite color is green. I'm learning Go.",
  );
  await agent.chat("u", "s1", "My favorite color changed to orange.");
  await agent.chat("u", "s1", "I changed my job to product manager at Google.");

  const color = await agent.chat("u", "s2", "What's my favorite color?");
  assert.match(color.reply, /orange/);
  assert.doesNotMatch(color.reply, /green/);

  const job = await agent.chat("u", "s2", "Where do I work?");
  const role = await agent.chat("u", "s2", "What do I do?");
  assert.match(job.reply, /Google/);
  assert.match(role.reply, /product manager/);

  const learning = await agent.chat("u", "s2", "What am I learning?");
  assert.match(learning.reply, /Go/);

  const unknown = await agent.chat("u", "s2", "What's my favorite movie?");
  assert.match(unknown.reply, /don't know/i);
  assert.equal(unknown.used.length, 0);
});

test("answers yes/no, third-person, and relational questions", async () => {
  const agent = freshAgent();
  await agent.chat(
    "u",
    "s1",
    "I'm Mira. I live in Berlin. I'm allergic to shellfish. My dog's name is Max. My sister's name is Lina. I like coffee. I'm vegan.",
  );

  const yes = await agent.chat("u", "s2", "Am I allergic to shellfish?");
  assert.match(yes.reply, /^Yes/);
  const no = await agent.chat("u", "s2", "Am I allergic to peanuts?");
  assert.match(no.reply, /^No/);
  const location = await agent.chat("u", "s2", "Does Mira live in Berlin?");
  assert.match(location.reply, /^Yes/);
  const dog = await agent.chat("u", "s2", "What's Mira's dog's name?");
  assert.match(dog.reply, /Max/);
  const sister = await agent.chat("u", "s2", "Who is my sister?");
  assert.match(sister.reply, /Lina/);
  const coffee = await agent.chat("u", "s2", "Do I like coffee?");
  assert.match(coffee.reply, /^Yes/);
  const vegan = await agent.chat("u", "s2", "Am I vegan?");
  assert.match(vegan.reply, /^Yes/);
  const who = await agent.chat("u", "s2", "Who am I?");
  assert.match(who.reply, /Mira/);
});

test("stores explicit notes and lists them", async () => {
  const agent = freshAgent();
  await agent.chat("u", "s1", "Remember to buy milk.");
  await agent.chat("u", "s1", "Remember that the client meeting is Friday.");
  const reply = await agent.chat("u", "s2", "What did I tell you to remember?");
  assert.match(reply.reply, /buy milk/);
  assert.match(reply.reply, /client meeting is Friday/);
  assert.ok(reply.used.length >= 2);
});

test("refuses secrets and never stores them", async () => {
  const agent = freshAgent();
  const password = await agent.chat("u", "s1", "My password is hunter2");
  assert.match(password.reply, /won't store/i);
  const card = await agent.chat("u", "s1", "My card number is 4111 1111 1111 1111");
  assert.match(card.reply, /won't store/i);
  const apiKey = await agent.chat("u", "s1", "Remember my API key is sk-test-secret");
  assert.match(apiKey.reply, /won't store/i);
  assert.equal((await agent.listMemories("u")).length, 0);
});

test("forgets specific facts and everything", async () => {
  const agent = freshAgent();
  await agent.chat("u", "s1", "I'm Mira. I live in Lisbon. I'm allergic to peanuts. My dog's name is Max.");
  await agent.chat("u", "s1", "Forget that I'm allergic to peanuts.");
  let memories = await agent.listMemories("u");
  assert.ok(!memories.some((m) => m.slot === "allergy:peanuts"));
  assert.ok(memories.some((m) => m.slot === "pet:dog"));
  assert.ok(memories.some((m) => m.slot === "name"));

  await agent.chat("u", "s1", "Forget my name.");
  memories = await agent.listMemories("u");
  assert.ok(!memories.some((m) => m.slot === "name"));
  assert.ok(memories.some((m) => m.slot === "pet:dog"), "unrelated facts must survive");

  const all = await agent.chat("u", "s1", "Forget everything.");
  assert.match(all.reply, /forgotten everything/i);
  assert.equal((await agent.listMemories("u")).length, 0);
});

test("records structured traces without raw input", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remember-me-trace-"));
  const traceFile = path.join(dir, "traces.jsonl");
  try {
    const agent = new MemoryAgent({
      store: createMemoryStore({ filePath: null }),
      tracer: new JsonlTracer(traceFile),
    });
    const result = await agent.chat("u", "s1", "My favorite food is jollof rice.");
    assert.ok(result.traceId);
    const lines = fs.readFileSync(traceFile, "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    const trace = JSON.parse(lines[0]) as TurnTrace;
    assert.equal(trace.userId, "u");
    assert.equal(trace.sessionId, "s1");
    assert.ok(trace.writtenMemoryIds.length >= 1);
    assert.equal(trace.inputChars, "My favorite food is jollof rice.".length);
    assert.ok(!("input" in trace) && !("message" in trace), "raw message must not be logged as a field");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
