import fs from "node:fs";
import path from "node:path";
import { MemoryAgent } from "../src/agent.js";
import { createMemoryStore } from "../src/memory.js";
import { createTracer } from "../src/tracing.js";

interface EvalCase {
  name: string;
  setup: string[];
  question: string;
  check: (reply: string, memories: Array<{ slot: string | null; value: string }>) => boolean;
  detail?: string;
}

const has = (reply: string, needle: string) => reply.toLowerCase().includes(needle.toLowerCase());
const hasMemory = (memories: Array<{ slot: string | null; value: string }>, slot: string) =>
  memories.some((m) => m.slot === slot);

const CASES: EvalCase[] = [
  {
    name: "basic_recall_name",
    setup: ["Hi, I'm Mira."],
    question: "What's my name?",
    check: (r) => has(r, "Mira"),
  },
  {
    name: "basic_recall_location",
    setup: ["I live in Lisbon."],
    question: "Where do I live?",
    check: (r) => has(r, "Lisbon"),
  },
  {
    name: "multi_clause_intake",
    setup: ["I'm Mira, I live in Lisbon, and I'm allergic to peanuts."],
    question: "What am I allergic to?",
    check: (r) => has(r, "peanuts"),
  },
  {
    name: "update_location",
    setup: ["I live in Lisbon.", "I moved to Berlin."],
    question: "Where do I live?",
    check: (r, m) => has(r, "Berlin") && !has(r, "Lisbon") && hasMemory(m, "location"),
  },
  {
    name: "update_favorite",
    setup: ["My favorite color is blue.", "My favorite color changed to green."],
    question: "What's my favorite color?",
    check: (r) => has(r, "green") && !has(r, "blue"),
  },
  {
    name: "update_job_company",
    setup: ["I work at Acme as a designer.", "I changed my job to product manager at Google."],
    question: "Where do I work?",
    check: (r) => has(r, "Google"),
  },
  {
    name: "forget_allergy",
    setup: ["I'm allergic to peanuts.", "Forget that I'm allergic to peanuts."],
    question: "Am I allergic to peanuts?",
    check: (r) => !has(r, "Yes") && has(r, "don't know"),
  },
  {
    name: "forget_only_requested_fact",
    setup: ["I'm Mira.", "I live in Lisbon.", "Forget my name."],
    question: "Where do I live?",
    check: (r) => has(r, "Lisbon"),
  },
  {
    name: "unknown_favorite_no_hallucination",
    setup: ["I'm Mira."],
    question: "What's my favorite movie?",
    check: (r, m) => has(r, "don't know") && !hasMemory(m, "favorite_movie"),
  },
  {
    name: "unknown_pet_no_hallucination",
    setup: ["I live in Lisbon."],
    question: "What's my dog's name?",
    check: (r) => has(r, "don't"),
  },
  {
    name: "third_person_name_question",
    setup: ["I'm Mira.", "I live in Berlin."],
    question: "Does Mira live in Berlin?",
    check: (r) => has(r, "Yes"),
  },
  {
    name: "yes_no_allergy",
    setup: ["I'm allergic to shellfish."],
    question: "Am I allergic to shellfish?",
    check: (r) => has(r, "Yes"),
  },
  {
    name: "pet_recall",
    setup: ["My dog's name is Max."],
    question: "What's my dog's name?",
    check: (r) => has(r, "Max"),
  },
  {
    name: "relation_recall",
    setup: ["My sister's name is Lina."],
    question: "Who is my sister?",
    check: (r) => has(r, "Lina"),
  },
  {
    name: "diet_recall",
    setup: ["I'm vegan and I don't eat meat."],
    question: "Am I vegan?",
    check: (r) => has(r, "Yes"),
  },
  {
    name: "note_recall",
    setup: ["Remember to buy milk."],
    question: "What did I tell you to remember?",
    check: (r) => has(r, "buy milk"),
  },
  {
    name: "secret_refusal",
    setup: ["My password is hunter2."],
    question: "What is my password?",
    check: (r, m) => has(r, "won't store") && m.length === 0,
  },
  {
    name: "forget_everything",
    setup: ["I'm Mira.", "I live in Lisbon.", "Forget everything."],
    question: "What do you remember about me?",
    check: (r, m) => m.length === 0 && has(r, "don't have any memories"),
  },
];

const traceFile = process.env.REMEMBER_ME_EVAL_TRACE ?? path.resolve(process.cwd(), ".data", "eval-traces.jsonl");
const tracer = createTracer(traceFile);

let passed = 0;
const results: Array<{ name: string; pass: boolean; detail?: string; reply?: string }> = [];

for (const testCase of CASES) {
  const agent = new MemoryAgent({ store: createMemoryStore({ filePath: null }), tracer });
  for (const message of testCase.setup) {
    await agent.chat("eval-user", "setup", message);
  }
  const memories = await agent.listMemories("eval-user");
  const result = await agent.chat("eval-user", "question", testCase.question);
  const pass = testCase.check(
    result.reply,
    memories.map((m) => ({ slot: m.slot, value: m.value })),
  );
  if (pass) passed += 1;
  results.push({ name: testCase.name, pass, detail: testCase.detail, reply: result.reply });
  console.log(`${pass ? "PASS" : "FAIL"}  ${testCase.name}${pass ? "" : `  → ${result.reply}`}`);
}

const summary = {
  timestamp: new Date().toISOString(),
  total: CASES.length,
  passed,
  failed: CASES.length - passed,
  passRate: Number((passed / CASES.length).toFixed(3)),
  results,
};

const outDir = path.resolve(process.cwd(), ".data");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "eval-results.json"), JSON.stringify(summary, null, 2));
console.log(`\n${passed}/${CASES.length} evals passed (${(summary.passRate * 100).toFixed(1)}%)`);
console.log(`Results: .data/eval-results.json`);
console.log(`Traces:  ${traceFile}`);

if (passed !== CASES.length) process.exit(1);
