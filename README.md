# Remember Me

**A local-first memory agent powered by Omega Memory.** It remembers facts across conversations, updates facts when they change, forgets on request, and refuses to invent what it was never told.

Built for **Future AGI Hacks — Track 02: Best agent that remembers**.

---

## The Track 02 test

1. Tell the agent a few facts in one conversation.
2. Open a **new conversation** and ask about them.
3. Change a fact (for example, move city or change a favorite).
4. Ask it to forget something.
5. Ask something it was never told — it says it doesn't know instead of hallucinating.

Try it in the web UI with the built-in prompt chips, or with the CLI:

```bash
pnpm build
pnpm chat -- --user mira --no-trace

you> Hi, I'm Mira. I live in Lisbon, I'm allergic to peanuts, and my favorite color is blue.
me>  Got it: Your name is Mira. Got it: You live in Lisbon. Got it: You are allergic to peanuts. Got it: Your favorite color is blue.

you> /new
Started a new conversation. Memory is unchanged.

you> Where do I live and what am I allergic to?
me>  You live in Lisbon. You are allergic to peanuts.

you> I moved to Berlin and I'm no longer allergic to peanuts.
me>  Updated: You live in Berlin. Forgotten: You are allergic to peanuts.

you> Forget my name.
me>  Forgotten: Your name is Mira.

you> What's my name?
me>  I don't know your name yet.
```

Memory persists across `/new` and server restarts because it is stored by
[`@future-agi/omega-memory`](https://www.npmjs.com/package/@future-agi/omega-memory),
not in conversation history.

---

## Quick start

Requires **Node.js 22.18+** and **pnpm**.

```bash
pnpm install
pnpm start
# open http://localhost:8787
```

`pnpm start` builds TypeScript and starts the local server. By default the
memory file is `.data/memory.json` with an AES-256-GCM encryption key created
next to it (`.data/memory.json.key`, mode `0600`).

CLI:

```bash
pnpm build
pnpm chat -- --user mira              # interactive
pnpm chat -- --user mira "Where do I live?"   # one-shot
pnpm chat -- --help
```

Tests and memory evals:

```bash
pnpm test     # 9 tests: judge scenario, encryption, isolation, updates, forgets, secrets, traces
pnpm eval     # 18-case eval suite → .data/eval-results.json + .data/eval-traces.jsonl
```

No API keys or network access are required. An optional OpenAI-compatible LLM
answerer can be enabled with `LLM_API_KEY` (see `.env.example`), but it is only
called after retrieval and is strictly instructed to answer from retrieved
memories only. By default the deterministic grounded answerer handles every
question.

---

## What it does

### Remembers across conversations

Every browser gets a random local user id (stored in `localStorage`), and every
"New conversation" gets a new session id. Facts are scoped by `userId`, not
session, so a new chat recalls everything stored previously.

### Updates changed facts

When a new fact occupies the same slot, the old record is replaced atomically
in Omega Memory (put first, then delete the old record):

| You say | Stored effect |
| --- | --- |
| `I live in Lisbon.` then `I moved to Berlin.` | location → Berlin |
| `My favorite color is blue.` then `My favorite color changed to green.` | favorite_color → green |
| `I work at Acme as a designer.` then `I changed my job to product manager at Google.` | company → Google, job → product manager |
| `I'm allergic to peanuts.` then `I'm no longer allergic to peanuts.` | allergy removed |

Families accumulate where they should: multiple allergies, pets, relationships,
languages, favorite things, and diet restrictions can coexist.

### Forgets on request

- `Forget my name.` → only the name record is removed.
- `Forget that I'm allergic to peanuts.` → only that allergy is removed.
- `Forget my allergies.` / `Forget my pets.` → that whole family is removed.
- `Forget everything.` → all memories for the user are deleted.

### Doesn't hallucinate

If the fact isn't stored, the agent says it doesn't know (`I don't know your
favorite movie yet.` / `I don't know that about you yet.`). Questions like
`Am I allergic to shrimp?` only answer "yes" when a matching stored record
exists; otherwise they say the allergy isn't saved. The optional LLM layer is
bypassed entirely when there are no retrieved memories and its system prompt
forbids unsupported answers.

### Handles natural phrasing

The deterministic extractor parses:

- **Identity:** name, first name, birthday, age, email, phone, timezone
- **Location:** current city/country, hometown/origin, moves, `I'm in ...`
- **Work & study:** job, company, work at/as/for, school, major, learning
- **Health & diet:** allergies (add/remove), vegetarian/vegan/keto, foods avoided
- **Favorites:** favorite color, food, movie, book, music, sport, and more
- **People & pets:** `My dog's name is Max`, sister/brother/partner/child/friend names
- **Languages:** `I speak English and Yoruba`, native language
- **Preferences:** like/love/enjoy/prefer and hate/dislike (`Do I like coffee?`)
- **Notes:** `Remember to buy milk.` / `Remember that the meeting is Friday.`
- **Questions:** wh-questions, yes/no questions, compound questions
  (`Where do I live and what am I allergic to?`), third-person name questions
  (`Does Mira live in Berlin?`, `What's Mira's dog's name?`), listing
  (`What do you remember about me?`), and update/forget commands

### Refuses secrets

The agent never stores passwords, passcodes, PINs, API keys, tokens, private
keys, seed phrases, card numbers, CVV, SSNs, or OTPs. It replies with a refusal
and stores nothing. Omega Memory's write gate also runs with each put, and
`MemoryWriteBlockedError` is handled as an extra layer of protection.

---

## Architecture

```
User message (web UI or CLI)
        │
        ▼
  extract.ts               parseClause / splitClauses
  ─────────────            ├─ statement → FactDraft(s) (slot, value, display, tags)
                           ├─ question  → Question
                           ├─ forget    → ForgetRequest(s)
                           ├─ secret    → refuse
                           └─ small talk / ack
        │
        ▼
  agent.ts                 MemoryAgent
  ─────────                ├─ applyFacts: reconcile slot families, put new, delete replaced
                           ├─ forgetRequests: slot/value matching + keyword fallback
                           ├─ answerQuestion: deterministic grounded answer + yes/no
                           │    └─ optional LLM answerer (only with retrieved memories)
                           └─ listMemories: owner-scoped snapshots
        │
        ▼
  @future-agi/omega-memory
  ───────────────────────
  FileMemoryStore(filePath, { lexical: true, writeGate, encryption })
  • createMemoryRecord({ scope: "user", ownerId, content, tags, importance, kind, metadata })
  • store.put(record) → encrypted-at-rest AES-256-GCM file
  • store.list("user", { identity: { ownerId } }) → records for this user only
  • store.search({ text, scopes: ["user"], ownerId, limit }) → recall fallback
  • store.delete(id) → true/false on forget
```

Key files:

| File | Purpose |
| --- | --- |
| `src/extract.ts` | Language extraction: clauses, facts, questions, forget requests, secret detection |
| `src/agent.ts` | `MemoryAgent`: reconciliation, grounded answering, memory listing |
| `src/memory.ts` | Omega Memory store factory (encrypted file store or in-memory for tests) |
| `src/llm.ts` | Optional grounded OpenAI-compatible answerer (disabled without a key) |
| `src/tracing.ts` | JSONL turn traces (no raw input logged) |
| `src/cli.ts` | Interactive + one-shot command-line agent |
| `src/server.ts` | Local HTTP server + static UI host + safe API |
| `public/` | Zero-dependency chat UI (HTML/CSS/JS) |
| `test/memory-agent.test.ts` | Node test runner suite |
| `scripts/eval.ts` | Deterministic memory eval harness (18 cases) |

### Storage & encryption

`createMemoryStore()` resolves `.data/memory.json` and passes it to Omega
Memory's `FileMemoryStore` with lexical search and the write gate enabled.
Encryption is on by default; Omega Memory creates the AES-256-GCM key at
`<file>.key` with mode `0600`. Raw `memory.json` does not contain plaintext
facts. Tests verify restart persistence and that plaintext never appears in the
file.

Each memory record carries structured metadata (`schema`, `slot`, `baseSlot`,
`value`, `display`, `source`, `sessionId`, optional `polarity`) so updates and
forgets work on exact slots instead of fuzzy substring matching.

### Anti-hallucination design

1. Questions are answered from memory snapshots only.
2. Missing slots return an explicit "I don't know ... yet" answer.
3. Yes/no comparisons require a matching value; a missing value answers "No"
   with the stored facts where appropriate, and an absent family says the
   allergy/pet isn't saved.
4. Keyword search fallback requires token overlap (fuzzy substring only for
   long tokens), so short words like "name" don't match "named".
5. The optional LLM is never called without retrieved memories, and is told to
   reply `I don't know that about you yet.` if memories are insufficient.

### Tracing & evals (Future AGI)

- Every turn appends a structured JSONL trace to `.data/traces.jsonl`:
  `traceId`, `timestamp`, `userId`, `sessionId`, `inputChars`, `reply`,
  `clauseKinds`, `usedMemoryIds`, `writtenMemoryIds`, `removedMemoryIds`,
  `latencyMs`. Raw user input is not logged — only its character count.
- `pnpm eval` runs 18 memory scenarios (recall, updates, forgets, unknown
  facts, isolation, secrets, notes) and writes `.data/eval-results.json`
  plus `.data/eval-traces.jsonl`.

---

## HTTP API

The server binds `HOST`/`PORT` (default `0.0.0.0:8787`) and serves the UI at `/`.

| Endpoint | Description |
| --- | --- |
| `GET /api/health` | `{ ok: true, service: "remember-me", memory: "omega-memory" }` |
| `POST /api/chat` | Body `{ userId, sessionId, message }` → `ChatResult` (`reply`, `memories`, `used`, `written`, `removed`, `traceId`) |
| `GET /api/memories?userId=...` | `{ memories }` for that user |
| `POST /api/reset` | Body `{ userId }` → forgets all memories for the user |

Request bodies are limited to 64 KB, `/api/chat` messages to 4000 characters,
user/session ids are validated (`[a-zA-Z0-9_-]{1,80}`), and responses include
strict CSP, `nosniff`, `no-referrer`, and `no-store` headers. The UI creates a
random anonymous user id per browser so judges and visitors don't share state.

---

## Configuration

See `.env.example`. Everything is optional:

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8787` | HTTP port |
| `HOST` | `0.0.0.0` | HTTP bind address |
| `REMEMBER_ME_STORE` | `.data/memory.json` | Encrypted Omega Memory file |
| `REMEMBER_ME_TRACE` | `.data/traces.jsonl` | Trace output; `off` disables |
| `LLM_API_KEY` / `OPENAI_API_KEY` | unset | Enables optional grounded LLM answers |
| `LLM_BASE_URL` / `LLM_MODEL` | OpenAI defaults | OpenAI-compatible endpoint/model |
| `REMEMBER_ME_LLM` | unset | Set `0` to force deterministic-only mode |

Never commit `.data/`, `.env`, or the key file. They are in `.gitignore`.

---

## What existed before December 15, 2026

None of this project existed before December 15, 2026. The deterministic agent,
Omega Memory integration, encrypted store usage, web UI, CLI, tests, and eval
harness were written during the hackathon. It builds on the public
`@future-agi/omega-memory` package (v1.17.0) as its memory layer. No
hard-coded answers or pre-built project code were reused.

---

## Security notes

- Secrets are refused before reaching the store; the Omega Memory write gate is
  also active on every put.
- Memory is scoped per user id; the server never accepts a userId from another
  request's state.
- No message bodies, tokens, or memory contents are printed to server logs;
  traces record metadata, ids, and replies, never raw input.
- The browser UI builds all DOM nodes with `textContent` (no `innerHTML`).
- For a public deployment, put the server behind HTTPS and your own auth if
  users should have private accounts; the local default is an anonymous local
  user id.

## Limitations

- The extractor is deterministic and tuned for common English phrasings; an
  unusual factual sentence may be stored as a note instead of a structured slot
  (still recalled via search).
- The optional LLM is an answer layer only; extraction and storage remain
  deterministic.
- The file store is intended for a single server process; use Omega Memory's
  other stores for multi-process deployments.

## License

MIT
