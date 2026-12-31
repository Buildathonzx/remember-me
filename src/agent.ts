import { randomUUID } from "node:crypto";
import {
  MemoryWriteBlockedError,
  createMemoryRecord,
  type MemoryRecord,
  type MemoryStore,
} from "@future-agi/omega-memory";
import {
  parseClause,
  significantTokens,
  slotForNoun,
  splitClauses,
  tokenize,
  type FactDraft,
  type ForgetRequest,
} from "./extract.js";
import type { GroundedAnswerer } from "./llm.js";
import { NullTracer, type Tracer } from "./tracing.js";

const FAMILY_BASES = new Set([
  "allergy",
  "preference",
  "language",
  "diet",
  "pet",
  "relation",
  "has",
]);

const SECRET_REPLY =
  "I won't store passwords, API keys, card numbers, or other secrets. Keep those in a password manager or secret vault.";

const SLOT_LABELS: Record<string, string> = {
  name: "your name",
  first_name: "your first name",
  location: "where you live",
  origin: "where you're from",
  birthplace: "where you were born",
  job: "your job",
  company: "where you work",
  email: "your email",
  phone: "your phone number",
  birthday: "your birthday",
  timezone: "your time zone",
  age: "your age",
  school: "your school",
  major: "your major",
  hobby: "your hobby",
  goal: "your goal",
  project: "what you're working on",
  learning: "what you're learning",
  native_language: "your native language",
  diet: "your diet",
  allergy: "your allergies",
  language: "the languages you speak",
  pet: "your pets",
  relation: "your family",
  preference: "your preferences",
  has: "what you have",
  note: "that",
};

export interface MemorySnapshot {
  id: string;
  content: string;
  slot: string | null;
  baseSlot: string | null;
  value: string;
  tags: string[];
  importance: number;
  kind: string;
  polarity?: "like" | "dislike";
  createdAt: string;
  updatedAt: string;
  metadata: Record<string, unknown>;
}

export interface ChatResult {
  reply: string;
  memories: MemorySnapshot[];
  used: MemorySnapshot[];
  written: MemorySnapshot[];
  removed: MemorySnapshot[];
  traceId: string;
}

export interface MemoryAgentOptions {
  store: MemoryStore;
  llm?: GroundedAnswerer | null;
  tracer?: Tracer;
}

interface FactOutcome {
  written: MemorySnapshot[];
  removed: MemorySnapshot[];
  updated: boolean;
  unchanged: boolean;
  blocked: boolean;
}

interface AnswerResult {
  reply: string;
  used: MemorySnapshot[];
  grounded: boolean;
}

export class MemoryAgent {
  private readonly store: MemoryStore;
  private readonly llm: GroundedAnswerer | null;
  private readonly tracer: Tracer;

  constructor(options: MemoryAgentOptions) {
    this.store = options.store;
    this.llm = options.llm ?? null;
    this.tracer = options.tracer ?? new NullTracer();
  }

  async listMemories(userId: string): Promise<MemorySnapshot[]> {
    const records = await this.store.list("user", { identity: { ownerId: userId } });
    return [...records].map(snapshot).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async chat(userId: string, sessionId: string, message: string): Promise<ChatResult> {
    const startedAt = Date.now();
    const traceId = randomUUID();
    const trimmed = message.trim();
    if (!trimmed) {
      const memories = await this.listMemories(userId);
      return {
        reply: "Tell me something about yourself, or ask what I remember.",
        memories,
        used: [],
        written: [],
        removed: [],
        traceId,
      };
    }

    const clauses = splitClauses(trimmed);
    const replies: string[] = [];
    const used: MemorySnapshot[] = [];
    const written: MemorySnapshot[] = [];
    const removed: MemorySnapshot[] = [];
    const clauseKinds: string[] = [];
    let sawSubstantive = false;

    for (const clause of clauses) {
      const parsed = parseClause(clause);
      clauseKinds.push(parsed.kind);
      if (parsed.kind === "ack") continue;
      sawSubstantive = true;

      if (parsed.kind === "secret") {
        replies.push(SECRET_REPLY);
        continue;
      }

      if (parsed.kind === "question") {
        const answer = await this.answerQuestion(userId, parsed.question);
        replies.push(answer.reply);
        used.push(...answer.used);
        continue;
      }

      if (parsed.kind === "forget") {
        const result = await this.forgetRequests(userId, parsed.requests);
        replies.push(...result.replies);
        removed.push(...result.removed);
        continue;
      }

      if (parsed.kind === "facts") {
        const result = await this.applyFacts(userId, sessionId, parsed.facts);
        replies.push(...result.replies);
        written.push(...result.written);
        removed.push(...result.removed);
      }
    }

    if (!sawSubstantive) {
      replies.push(this.ackReply(trimmed));
    }

    const memories = await this.listMemories(userId);
    const reply = replies.filter(Boolean).join(" ");
    const elapsed = Date.now() - startedAt;
    this.tracer.record({
      traceId,
      timestamp: new Date().toISOString(),
      userId,
      sessionId,
      inputChars: trimmed.length,
      reply,
      clauseKinds,
      usedMemoryIds: used.map((m) => m.id),
      writtenMemoryIds: written.map((m) => m.id),
      removedMemoryIds: removed.map((m) => m.id),
      latencyMs: elapsed,
    });

    return {
      reply,
      memories,
      used: dedupeSnapshots(used),
      written: dedupeSnapshots(written),
      removed: dedupeSnapshots(removed),
      traceId,
    };
  }

  private ackReply(message: string): string {
    const lower = message.toLowerCase();
    if (/^(?:hi|hello|hey|yo|hiya|howdy|sup|good (?:morning|afternoon|evening))\b/.test(lower)) {
      return "Hi! Tell me something about yourself, and I'll remember it across conversations.";
    }
    if (/^(?:thanks|thank you|thankyou|thx|ty)\b/.test(lower)) {
      return "You're welcome.";
    }
    if (/^(?:bye|goodbye|good night|goodnight|see you|see ya|later)\b/.test(lower)) {
      return "Goodbye! I'll remember what you've told me.";
    }
    return "Got it. If there's a fact about you I should remember, just tell me.";
  }

  private async applyFacts(
    userId: string,
    sessionId: string,
    facts: FactDraft[],
  ): Promise<{ replies: string[]; written: MemorySnapshot[]; removed: MemorySnapshot[] }> {
    const replies: string[] = [];
    const written: MemorySnapshot[] = [];
    const removed: MemorySnapshot[] = [];
    const updatedDisplays: string[] = [];
    const newDisplays: string[] = [];
    const unchangedDisplays: string[] = [];
    const removedDisplays: string[] = [];
    let blocked = false;
    let missingRemoval = false;

    for (const fact of facts) {
      if (fact.action === "remove") {
        const gone = await this.applyRemoveFact(userId, fact);
        removed.push(...gone);
        if (gone.length > 0) removedDisplays.push(...gone.map((m) => m.content));
        else missingRemoval = true;
        continue;
      }

      const outcome = await this.applyRememberFact(userId, sessionId, fact);
      if (outcome.blocked) {
        blocked = true;
        continue;
      }
      written.push(...outcome.written);
      removed.push(...outcome.removed);
      if (outcome.unchanged && outcome.written.length > 0) {
        unchangedDisplays.push(outcome.written[0].content);
      } else if (outcome.updated && outcome.written.length > 0) {
        updatedDisplays.push(outcome.written[0].content);
      } else if (outcome.written.length > 0) {
        newDisplays.push(outcome.written[0].content);
      }
    }

    if (blocked) replies.push(SECRET_REPLY);
    if (updatedDisplays.length > 0) replies.push(`Updated: ${updatedDisplays.join(" ")}`);
    if (newDisplays.length > 0) replies.push(`Got it: ${newDisplays.join(" ")}`);
    if (unchangedDisplays.length > 0) replies.push(`I already remember that: ${unchangedDisplays.join(" ")}`);
    if (removedDisplays.length > 0) replies.push(`Forgotten: ${removedDisplays.join(" ")}`);
    if (missingRemoval && updatedDisplays.length === 0 && newDisplays.length === 0 && removedDisplays.length === 0 && !blocked) {
      replies.push("I didn't have that saved.");
    }
    return { replies, written, removed };
  }

  private async applyRememberFact(
    userId: string,
    sessionId: string,
    fact: FactDraft,
  ): Promise<FactOutcome> {
    const records = await this.store.list("user", { identity: { ownerId: userId } });
    const current = records.map(snapshot);
    const toReplace = this.recordsReplacedBy(current, fact);

    if (toReplace.length === 1 && fact.slot !== "note") {
      const existing = toReplace[0];
      const sameValue = normalizeValue(existing.value) === normalizeValue(fact.value);
      const samePolarity = (existing.polarity ?? undefined) === (fact.polarity ?? undefined);
      if (sameValue && samePolarity && existing.content === fact.display) {
        return { written: [existing], removed: [], updated: false, unchanged: true, blocked: false };
      }
    }

    const metadata: Record<string, string | number | boolean | null> = {
      schema: 1,
      slot: fact.slot,
      baseSlot: fact.baseSlot,
      value: fact.value,
      display: fact.display,
      source: "chat",
      sessionId,
    };
    if (fact.polarity) metadata.polarity = fact.polarity;

    let created: MemoryRecord;
    try {
      created = await this.store.put(
        createMemoryRecord({
          scope: "user",
          ownerId: userId,
          content: fact.display,
          tags: fact.tags,
          importance: fact.importance,
          kind: fact.kind,
          metadata,
        }),
      );
    } catch (error) {
      if (isWriteBlocked(error)) {
        return { written: [], removed: [], updated: false, unchanged: false, blocked: true };
      }
      throw error;
    }

    const removed: MemorySnapshot[] = [];
    for (const old of toReplace) {
      if (old.id === created.id) continue;
      const deleted = await this.store.delete(old.id);
      if (deleted) removed.push(old);
    }

    return {
      written: [snapshot(created)],
      removed,
      updated: toReplace.length > 0,
      unchanged: false,
      blocked: false,
    };
  }

  private recordsReplacedBy(current: MemorySnapshot[], fact: FactDraft): MemorySnapshot[] {
    if (!fact.slot || fact.slot === "note") return [];
    return current.filter((entry) => {
      if (entry.slot === fact.slot) return true;
      if (
        fact.replaceFamily &&
        fact.baseSlot &&
        FAMILY_BASES.has(fact.baseSlot) &&
        (entry.baseSlot === fact.baseSlot || (entry.slot?.startsWith(`${fact.baseSlot}:`) ?? false))
      ) {
        return true;
      }
      return false;
    });
  }

  private async applyRemoveFact(userId: string, fact: FactDraft): Promise<MemorySnapshot[]> {
    const records = await this.store.list("user", { identity: { ownerId: userId } });
    const snaps = records.map(snapshot);
    const familyWithoutSlot = fact.slot === null && fact.baseSlot !== null && FAMILY_BASES.has(fact.baseSlot);
    const matches = snaps.filter((entry) => {
      if (!matchesSlot(entry, fact.slot, fact.baseSlot)) return false;
      if (familyWithoutSlot) return true;
      if (fact.value && fact.slot !== null) return matchesValue(entry, fact.value);
      return true;
    });
    const removed: MemorySnapshot[] = [];
    for (const match of matches) {
      const ok = await this.store.delete(match.id);
      if (ok) removed.push(match);
    }
    return removed;
  }

  private async forgetRequests(
    userId: string,
    requests: ForgetRequest[],
  ): Promise<{ replies: string[]; removed: MemorySnapshot[] }> {
    const replies: string[] = [];
    const removed: MemorySnapshot[] = [];
    let remaining = (await this.store.list("user", { identity: { ownerId: userId } })).map(snapshot);

    for (const request of requests) {
      if (request.all) {
        if (remaining.length === 0) {
          replies.push("I didn't have any memories about you to forget.");
          continue;
        }
        const all = remaining;
        for (const entry of all) {
          const ok = await this.store.delete(entry.id);
          if (ok) removed.push(entry);
        }
        remaining = [];
        replies.push("I've forgotten everything you told me.");
        continue;
      }

      if (!request.raw && request.keywords.length === 0) {
        replies.push("Tell me what you'd like me to forget.");
        continue;
      }

      const matches = findForgetMatches(remaining, request);
      if (matches.length === 0) {
        replies.push("I didn't have that saved, so there's nothing to forget.");
        continue;
      }
      const gone: MemorySnapshot[] = [];
      for (const match of matches) {
        const ok = await this.store.delete(match.id);
        if (ok) {
          gone.push(match);
          removed.push(match);
        }
      }
      const goneIds = new Set(gone.map((g) => g.id));
      remaining = remaining.filter((entry) => !goneIds.has(entry.id));
      if (gone.length > 0) {
        replies.push(`Forgotten: ${gone.map((g) => g.content).join(" ")}`);
      } else {
        replies.push("I didn't have that saved, so there's nothing to forget.");
      }
    }

    return { replies, removed };
  }

  private async answerQuestion(userId: string, question: string): Promise<AnswerResult> {
    const snaps = await this.listMemories(userId);
    const parts = splitQuestionParts(question);
    if (parts.length > 1) {
      const answers: AnswerResult[] = [];
      for (const part of parts) {
        answers.push(await this.deterministicAnswer(userId, part, snaps));
      }
      const combined: AnswerResult = {
        reply: answers.map((a) => a.reply).filter(Boolean).join(" "),
        used: dedupeSnapshots(answers.flatMap((a) => a.used)),
        grounded: answers.some((a) => a.grounded),
      };
      return combined;
    }
    const answer = await this.deterministicAnswer(userId, question, snaps);
    return this.maybeUseLlm(question, answer);
  }

  private async deterministicAnswer(
    userId: string,
    rawQuestion: string,
    snaps: MemorySnapshot[],
  ): Promise<AnswerResult> {
    const normalizedRaw = rawQuestion.replace(/\u2019/g, "'").replace(/\s+/g, " ").trim();
    const rawLower = normalizedRaw.toLowerCase();
    const names = userNames(snaps);

    // If the user refers to themselves by name, map it onto first-person questions.
    for (const name of names) {
      const esc = escapeRegExp(name);
      const aboutName = new RegExp(
        `^(?:tell me about|what do you know about|what (?:else )?do you know about|what can you tell (?:me )?about)\\s+${esc}\\s*\\??$`,
        "i",
      );
      if (aboutName.test(normalizedRaw)) {
        return listAllAnswer(snaps);
      }
      const whoIs = new RegExp(`^who is\\s+${esc}\\s*\\??$`, "i");
      if (whoIs.test(normalizedRaw)) {
        return this.slotAnswer(snaps, "name", { whoAmI: true });
      }
    }

    const ql = normalizeNameReferences(rawLower, names);
    const qlCore = ql
      .replace(
        /^(?:hey[,\s]+|hi[,\s]+)?(?:do you (?:remember|know|recall)|can you (?:tell me|remember|recall)|could you (?:tell me|remember|recall)|would you (?:remember|know)|tell me|remind me)\s+/i,
        "",
      )
      .trim();

    const allListing =
      /^what do you (?:remember|know)(?: about me)?\??$/.test(qlCore) ||
      /^what have i told you(?: about me)?\??$/.test(qlCore) ||
      /^(?:list|show|summarize)(?: all)? (?:my )?memories\??$/.test(qlCore) ||
      /^(?:tell me )?(?:everything|what) you (?:remember|know)(?: about me)?\??$/.test(qlCore) ||
      /^what else (?:do you know|have you got|you got)(?: about me)?\??$/.test(qlCore);
    if (allListing) return listAllAnswer(snaps);

    if (/\bwhat (?:did|have) i (?:tell|ask) you to remember\b/.test(qlCore)) {
      const notes = snaps.filter((entry) => entry.slot === "note");
      if (notes.length === 0) return unknownAnswer("I don't have any notes for you yet.");
      return groundedAnswer(notes.map((n) => n.content).join(" "), notes);
    }

    if (
      (/^(?:who am i|what(?:'s| is) my name)\??$/.test(qlCore) || /\bmy name\b/.test(qlCore)) &&
      !/\b(?:is|was) my name\s+/.test(qlCore)
    ) {
      const isQuestionAboutName =
        /^(?:who am i|what(?:'s| is) my name)\??$/.test(qlCore) ||
        /\b(?:what(?:'s| is)|tell me|do you (?:remember|know))\b.*\bmy name\b/.test(qlCore) ||
        /^my name\??$/.test(qlCore);
      if (isQuestionAboutName) return this.slotAnswer(snaps, "name", { whoAmI: true });
    }

    // Yes/no comparisons first.
    let m = qlCore.match(/\b(?:is|was) my name\s+(.+?)\s*\??$/);
    if (m) return this.yesNoCompare(snaps, "name", m[1], "Your name is");

    m = qlCore.match(/\bam i allergic to\s+(.+?)\s*\??$/);
    if (m) return this.allergyYesNo(snaps, m[1]);

    m = qlCore.match(/\bdo i (?:live|reside|stay) in\s+(.+?)\s*\??$/);
    if (m) return this.yesNoCompare(snaps, "location", m[1], "You live in");

    m = qlCore.match(/\bam i (?:from|originally from)\s+(.+?)\s*\??$/);
    if (m) return this.yesNoCompare(snaps, "origin", m[1], "You are from");

    m = qlCore.match(/\bdo i work (?:at|for)\s+(.+?)\s*\??$/);
    if (m) return this.yesNoCompare(snaps, "company", m[1], "You work at");

    m = qlCore.match(/\bdo i work as\s+(?:an?\s+)?(.+?)\s*\??$/);
    if (m) return this.yesNoCompare(snaps, "job", m[1], "You work as");

    m = qlCore.match(/\bdo i (?:like|love|enjoy|prefer)\s+(.+?)\s*\??$/);
    if (m) return this.preferenceYesNo(snaps, m[1]);

    m = qlCore.match(/\bdo i (?:hate|dislike)\s+(.+?)\s*\??$/);
    if (m) return this.dislikeYesNo(snaps, m[1]);

    m = qlCore.match(/\bdo i (?:eat|avoid)\s+(.+?)\s*\??$/);
    if (m) return this.dietYesNo(snaps, m[1], false);

    m = qlCore.match(/\bam i (vegetarian|vegan|pescatarian|flexitarian|keto|gluten[- ]free|lactose intolerant)\??$/);
    if (m) return this.dietYesNo(snaps, m[1], true);

    m = qlCore.match(/\bdo i speak\s+(.+?)\s*\??$/);
    if (m) {
      const lang = cleanPhrase(m[1]);
      const records = snaps.filter((s) => s.slot === `language:${keyOf(lang)}` || s.slot === "native_language" && normalizeValue(s.value) === keyOf(lang));
      if (records.length === 0) return unknownAnswer(unknownForSlot(`language:${keyOf(lang)}`));
      return groundedAnswer(`Yes — ${records[0].content}`, records);
    }

    m = qlCore.match(/\bdo i have\s+(?:a\s+|an\s+|any\s+)?(dog|cat|bird|fish|rabbit|hamster|horse|turtle|parrot|puppy|kitten)(?:'s)?\s+name\s*\??$|\bdo i have\s+(?:a\s+|an\s+|any\s+)?(dog|cat|bird|fish|rabbit|hamster|horse|turtle|parrot|puppy|kitten)\??$/);
    if (m) {
      const speciesRaw = (m[1] ?? m[2] ?? "").toLowerCase();
      const species = speciesRaw === "puppy" ? "dog" : speciesRaw === "kitten" ? "cat" : speciesRaw;
      return this.petYesNo(snaps, species, /name\s*\??$/.test(qlCore));
    }

    if (/\bdo i have (?:any )?(?:allergies|allergy)\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "allergy");
    }
    if (/\bdo i have (?:any )?pets?\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "pet");
    }

    m = qlCore.match(/\bdo i have\s+(?:a\s+|an\s+|any\s+)?(wife|husband|partner|boyfriend|girlfriend|son|daughter|sister|brother|mother|mom|father|dad|child|kid|sibling)\??$/);
    if (m) {
      const rel = m[1].toLowerCase();
      const records = snaps.filter((s) => s.slot === `relation:${rel}`);
      if (records.length === 0) return unknownAnswer(unknownForSlot(`relation:${rel}`));
      return groundedAnswer(`Yes — ${records[0].content}`, records);
    }

    m = qlCore.match(/\bdo i have\s+(?:a\s+|an\s+|any\s+)?(.+?)\s*\??$/);
    if (m && !/^(?:allerg|pets?\b)/i.test(cleanPhrase(m[1]))) {
      const thing = cleanPhrase(m[1]);
      const records = snaps.filter((s) => {
        if (s.baseSlot !== "has") return false;
        const haystack = `${s.content} ${s.value} ${s.tags.join(" ")}`.toLowerCase();
        return haystack.includes(thing.toLowerCase());
      });
      if (records.length === 0) return unknownAnswer("I don't know that about you yet.");
      return groundedAnswer(`Yes — ${records[0].content}`, records);
    }

    m = qlCore.match(/\bwhat(?:'s| is| are) my fav(?:ou?rite)?\s+(.+?)\s*\??$/);
    if (m) {
      const thing = cleanQuestionNoun(m[1]).replace(/\s+(?:now|right now)$/i, "");
      if (!thing) {
        const favorites = snaps.filter((s) => s.slot?.startsWith("favorite_"));
        if (favorites.length === 0) return unknownAnswer("I don't know your favorites yet.");
        return groundedAnswer(favorites.map((s) => s.content).join(" "), favorites);
      }
      const slot = slotForNoun(`favorite ${thing}`);
      return this.slotAnswer(snaps, slot);
    }
    if (/\b(?:what(?:'s| is| are) my fav(?:ou?rite)?|what are my fav(?:ou?rite)?s)\s*\??$/.test(qlCore)) {
      const favorites = snaps.filter((s) => s.slot?.startsWith("favorite_"));
      if (favorites.length === 0) return unknownAnswer("I don't know your favorites yet.");
      return groundedAnswer(favorites.map((s) => s.content).join(" "), favorites);
    }

    m = qlCore.match(/\bwhat(?:'s| is| are) my fav(?:ou?rite)?\s+(.+?)\s*\??$/);
    if (m) {
      const slot = slotForNoun(`favorite ${cleanQuestionNoun(m[1])}`);
      return this.slotAnswer(snaps, slot);
    }

    // Pet and relation slots by name.
    m = qlCore.match(/\bmy\s+(dog|cat|pet|bird|fish|rabbit|hamster|horse|turtle|parrot|puppy|kitten)(?:'s)?\s+name\??$/);
    if (m) {
      const speciesRaw = m[1].toLowerCase();
      const species = speciesRaw === "puppy" ? "dog" : speciesRaw === "kitten" ? "cat" : speciesRaw;
      return this.slotAnswer(snaps, `pet:${species}`);
    }
    m = qlCore.match(/\bmy\s+(wife|husband|partner|boyfriend|girlfriend|son|daughter|sister|brother|mother|mom|father|dad|child|kid)(?:'s)?\s+name\??$/);
    if (m) return this.slotAnswer(snaps, `relation:${m[1].toLowerCase()}`);
    m = qlCore.match(/\bwho(?:'s| is) my\s+(wife|husband|partner|boyfriend|girlfriend|son|daughter|sister|brother|mother|mom|father|dad|child|kid)\??$/);
    if (m) return this.slotAnswer(snaps, `relation:${m[1].toLowerCase()}`);
    if (/\b(?:do you know|what(?:'s| is) my)\s+(wife|husband|partner|boyfriend|girlfriend|son|daughter|sister|brother|mother|mom|father|dad|child|kid)\??$/.test(qlCore)) {
      const relMatch = qlCore.match(/\b(wife|husband|partner|boyfriend|girlfriend|son|daughter|sister|brother|mother|mom|father|dad|child|kid)\??$/);
      if (relMatch) return this.slotAnswer(snaps, `relation:${relMatch[1].toLowerCase()}`);
    }

    // Core single slots.
    if (/\b(?:where|what city|what town|which city|which town)\b.*\b(?:do i|am i|i)\b.*\b(?:live|living|reside|residing|stay|staying|based|located)\b|\bwhere (?:do )?i (?:live|reside|stay|am based|am located)\b|\bmy (?:location|city|current city|town)\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "location");
    }
    if (/\b(?:where|what)\b.*\b(?:am i|i am|i'm)\b.*\bfrom\b|\bwhere (?:do )?i come from\b|\bmy (?:hometown|origin)\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "origin");
    }
    if (/\bwhere (?:was|am) i born\b|\bmy birthplace\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "birthplace");
    }
    if (/\bwhere (?:do|does) i work\b|\bwhere i work\b|\bmy (?:company|employer|workplace|organization|organisation)\b|\bwhat company do i work\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "company");
    }
    if (/\bwhat (?:do|does) i do(?: for work| for a living)?\??$|\bmy (?:job|occupation|profession|role|title)\b|\bwhat(?:'s| is) my work\b/.test(qlCore) || /^what do i do\??$/.test(qlCore)) {
      return this.slotAnswer(snaps, "job");
    }
    if (/\bmy (?:email|email address)\b|\bwhat(?:'s| is) my email\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "email");
    }
    if (/\bmy (?:phone|phone number|mobile|number)\b|\bwhat(?:'s| is) my phone\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "phone");
    }
    if (/\bmy birthday\b|\bmy date of birth\b|\bwhen (?:is|was) my birthday\b|\bwhen was i born\b|\bwhat(?:'s| is) my dob\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "birthday");
    }
    if (/\bhow old am i\b|\bmy age\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "age");
    }
    if (/\bmy time ?zone\b|\bwhat time ?zone am i in\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "timezone");
    }
    if (/\bmy allergies?\b|\bwhat am i allergic to\b|\bwhat are my allergies\b|\bdo i have (?:any )?allergies\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "allergy");
    }
    if (/\bmy diet\b|\bwhat do i eat\b|\bwhat(?:'s| is) my diet\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "diet");
    }
    if (/\bmy (?:native )?language\b/.test(qlCore) && /\bnative\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "native_language");
    }
    if (/\bwhat languages? do i speak\b|\bwhich languages? do i speak\b|\bdo i speak\b|\blanguages? i speak\b|\bmy languages?\b/.test(qlCore)) {
      const family = snaps.filter((s) => s.baseSlot === "language" || s.slot === "native_language");
      if (family.length === 0) return unknownAnswer("I don't know what languages you speak yet.");
      return groundedAnswer(family.map((s) => s.content).join(" "), family);
    }
    if (/\bmy (?:school|university|college)\b|\bwhere do i (?:study|go to school)\b|\bwhat school do i (?:go to|attend)\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "school");
    }
    if (/\bmy major\b|\bwhat do i study\b|\bwhat am i studying\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "major");
    }
    if (/\bwhat am i learning\b|\bmy learning\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "learning");
    }
    if (/\bmy (?:hobby|hobbies)\b|\bwhat (?:is|are) my hobbies\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "hobby");
    }
    if (/\bmy (?:goal|goals)\b|\bwhat(?:'s| is| are) my goals?\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "goal");
    }
    if (/\bwhat am i working on\b|\bmy project\b|\bwhat(?:'s| is) my project\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "project");
    }
    if (/\bwhat do i (?:like|love)\b|\bwhat are my (?:preferences|likes)\b|\bmy preferences\b/.test(qlCore)) {
      const liked = snaps.filter((s) => s.baseSlot === "preference" && s.polarity !== "dislike");
      if (liked.length === 0) return unknownAnswer("I don't know what you like yet.");
      return groundedAnswer(liked.map((s) => s.content).join(" "), liked);
    }
    if (/\bwhat do i (?:hate|dislike)\b|\bwhat are my dislikes\b/.test(qlCore)) {
      const disliked = snaps.filter((s) => s.baseSlot === "preference" && s.polarity === "dislike");
      if (disliked.length === 0) return unknownAnswer("I don't know what you dislike yet.");
      return groundedAnswer(disliked.map((s) => s.content).join(" "), disliked);
    }
    if (/\bwhat do i have\b|\bwhat(?:'s| is) mine\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "has");
    }
    if (/\bwhat (?:pets|animals) do i have\b|\bwhat(?:'s| is) my pet\b|\bmy pets?\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "pet");
    }
    if (/\bmy family\b|\bwho(?:'s| is) in my family\b/.test(qlCore)) {
      return this.slotAnswer(snaps, "relation");
    }

    // Generic "my X" question.
    const myMatch = qlCore.match(/\bmy\s+([a-z][a-z0-9' -]*?)(?:\s+(?:is|are|was|were|like|now|right now))?\s*\??$/);
    if (myMatch) {
      const phrase = cleanQuestionNoun(myMatch[1]);
      if (phrase) {
        const slot = slotForNoun(phrase);
        const direct = snaps.filter((s) => matchesSlot(s, slot, queryBase(slot)));
        if (direct.length > 0) {
          return groundedAnswer(direct.map((s) => s.content).join(" "), direct);
        }
        if (/\b(?:remember|know|told|said|about)\b/.test(qlCore) || phrase.length > 1) {
          const searched = await this.searchRelevant(userId, rawQuestion, snaps);
          if (searched.length > 0) {
            return groundedAnswer(searched.map((s) => s.content).join(" "), searched);
          }
        }
        if (!/\b(?:trip|story|thing|stuff)\b/.test(phrase)) {
          return unknownAnswer(unknownForSlot(slot));
        }
      }
    }

    const recallish = /\b(?:remember|know|told|said|about|my)\b/.test(qlCore);
    if (recallish) {
      const searched = await this.searchRelevant(userId, rawQuestion, snaps);
      if (searched.length > 0) {
        return groundedAnswer(searched.map((s) => s.content).join(" "), searched);
      }
    }

    return unknownAnswer("I don't know that about you yet. I only remember what you've told me.");
  }

  private async searchRelevant(
    userId: string,
    question: string,
    snaps: MemorySnapshot[],
  ): Promise<MemorySnapshot[]> {
    const results = await this.store.search({
      text: question,
      scopes: ["user"],
      ownerId: userId,
      limit: 8,
    });
    const qTokens = new Set(significantTokens(question));
    if (qTokens.size === 0) return [];
    const byId = new Map(snaps.map((s) => [s.id, s]));
    const ranked = results
      .map((result) => {
        const snap = byId.get(result.record.id) ?? snapshot(result.record);
        const tokens = new Set(tokenize(`${snap.content} ${snap.value} ${snap.tags.join(" ")}`));
        let overlap = 0;
        for (const token of qTokens) {
          if (tokens.has(token)) {
            overlap += 1;
            continue;
          }
          for (const candidate of tokens) {
            if (candidate.length >= 5 && token.length >= 5 && (candidate.includes(token) || token.includes(candidate))) {
              overlap += 1;
              break;
            }
          }
        }
        return { snap, overlap, score: result.score };
      })
      .filter((entry) => entry.overlap > 0)
      .sort((a, b) => b.overlap - a.overlap || b.score - a.score);
    if (ranked.length === 0) return [];
    const topOverlap = ranked[0].overlap;
    return dedupeSnapshots(
      ranked
        .filter((entry) => entry.overlap >= Math.max(1, topOverlap - 1))
        .slice(0, 3)
        .map((entry) => entry.snap),
    );
  }

  private slotAnswer(
    snaps: MemorySnapshot[],
    slot: string,
    opts: { whoAmI?: boolean } = {},
  ): AnswerResult {
    const records = dedupeSnapshots(
      snaps.filter((entry) => matchesSlot(entry, slot, queryBase(slot))),
    );
    if (records.length === 0) return unknownAnswer(unknownForSlot(slot));
    if (opts.whoAmI && slot === "name") {
      return groundedAnswer(`You're ${records[0].value}.`, records);
    }
    return groundedAnswer(records.map((r) => r.content).join(" "), records);
  }

  private yesNoCompare(
    snaps: MemorySnapshot[],
    slot: string,
    requested: string,
    prefix: string,
  ): AnswerResult {
    const records = snaps.filter((entry) => matchesSlot(entry, slot, queryBase(slot)));
    if (records.length === 0) return unknownAnswer(unknownForSlot(slot));
    const wanted = cleanPhrase(requested);
    const matched = records.filter((entry) => matchesValue(entry, wanted));
    if (matched.length > 0) {
      return groundedAnswer(`Yes — ${prefix} ${matched[0].value}.`, matched);
    }
    return groundedAnswer(
      `No — ${prefix} ${records.map((r) => r.value).join(", ")}.`,
      records,
    );
  }

  private allergyYesNo(snaps: MemorySnapshot[], requested: string): AnswerResult {
    const wanted = cleanPhrase(requested);
    const slot = `allergy:${keyOf(wanted)}`;
    const exact = snaps.filter((entry) => entry.slot === slot && matchesValue(entry, wanted));
    if (exact.length > 0) return groundedAnswer(`Yes — ${exact[0].content}`, exact);
    const allergies = snaps.filter((entry) => entry.baseSlot === "allergy");
    if (allergies.length > 0) {
      return groundedAnswer(
        `No — you're allergic to ${allergies.map((a) => a.value).join(", ")}.`,
        allergies,
      );
    }
    return unknownAnswer(unknownForSlot("allergy"));
  }

  private preferenceYesNo(snaps: MemorySnapshot[], requested: string): AnswerResult {
    const wanted = cleanPhrase(requested);
    const slot = `preference:${keyOf(wanted)}`;
    const records = snaps.filter(
      (entry) => entry.slot === slot || (entry.baseSlot === "preference" && matchesValue(entry, wanted)),
    );
    if (records.length === 0) return unknownAnswer(unknownForSlot(slot));
    const liked = records.find((entry) => entry.polarity !== "dislike");
    if (liked) return groundedAnswer(`Yes — ${liked.content}`, [liked]);
    const disliked = records.find((entry) => entry.polarity === "dislike");
    return groundedAnswer(`No — ${disliked ? disliked.content : `you don't like ${wanted}.`}`, records);
  }

  private dislikeYesNo(snaps: MemorySnapshot[], requested: string): AnswerResult {
    const wanted = cleanPhrase(requested);
    const slot = `preference:${keyOf(wanted)}`;
    const records = snaps.filter(
      (entry) => entry.slot === slot || (entry.baseSlot === "preference" && matchesValue(entry, wanted)),
    );
    if (records.length === 0) return unknownAnswer(unknownForSlot(slot));
    const disliked = records.find((entry) => entry.polarity === "dislike");
    if (disliked) return groundedAnswer(`Yes — ${disliked.content}`, [disliked]);
    const liked = records.find((entry) => entry.polarity !== "dislike");
    return groundedAnswer(`No — ${liked ? liked.content : `you don't dislike ${wanted}.`}`, records);
  }

  private dietYesNo(snaps: MemorySnapshot[], requested: string, isTrait: boolean): AnswerResult {
    const wanted = cleanPhrase(requested);
    const dietSnaps = snaps.filter((entry) => entry.baseSlot === "diet");
    if (dietSnaps.length === 0) return unknownAnswer(unknownForSlot("diet"));
    if (isTrait) {
      const trait = dietSnaps.find(
        (entry) => entry.slot === "diet" && normalizeValue(entry.value) === normalizeValue(wanted),
      );
      if (trait) return groundedAnswer(`Yes — ${trait.content}`, [trait]);
      const current = dietSnaps.find((entry) => entry.slot === "diet");
      if (current) return groundedAnswer(`No — ${current.content}`, [current]);
      return groundedAnswer(`No — I have your diet saved as: ${dietSnaps.map((d) => d.content).join(" ")}`, dietSnaps);
    }
    const avoid = dietSnaps.find(
      (entry) =>
        entry.slot?.startsWith("diet:avoid ") &&
        (normalizeValue(entry.value) === normalizeValue(wanted) || matchesValue(entry, wanted)),
    );
    if (avoid) return groundedAnswer(`No — ${avoid.content}`, [avoid]);
    const trait = dietSnaps.find((entry) => entry.slot === "diet");
    if (trait && /\b(?:vegetarian|vegan)\b/i.test(trait.value)) {
      return groundedAnswer(`No — ${trait.content}`, [trait]);
    }
    return unknownAnswer(`I don't know whether you eat ${wanted}.`);
  }

  private petYesNo(snaps: MemorySnapshot[], species: string, askName: boolean): AnswerResult {
    const records = snaps.filter((entry) => entry.slot === `pet:${species}`);
    if (records.length === 0) {
      return unknownAnswer(`I don't have a ${species} saved for you.`);
    }
    const named = records.find((entry) => normalizeValue(entry.value) !== species);
    if (askName && named) return groundedAnswer(named.content, [named]);
    return groundedAnswer(`Yes — ${records[0].content}`, records);
  }

  private async maybeUseLlm(question: string, answer: AnswerResult): Promise<AnswerResult> {
    if (!this.llm || !answer.grounded || answer.used.length === 0) return answer;
    try {
      const reply = await this.llm.answer(question, answer.used.map((u) => u.content));
      if (reply) return { ...answer, reply };
    } catch {
      // Fall back to the deterministic grounded answer.
    }
    return answer;
  }
}

function snapshot(record: MemoryRecord): MemorySnapshot {
  const metadata = (record.metadata ?? {}) as Record<string, unknown>;
  const slot = typeof metadata.slot === "string" ? metadata.slot : null;
  const baseSlot = typeof metadata.baseSlot === "string" ? metadata.baseSlot : null;
  const value = typeof metadata.value === "string" ? metadata.value : record.content;
  const polarity =
    metadata.polarity === "like" || metadata.polarity === "dislike" ? metadata.polarity : undefined;
  return {
    id: record.id,
    content: record.content,
    slot,
    baseSlot,
    value,
    tags: Array.isArray(record.tags) ? [...record.tags] : [],
    importance: record.importance,
    kind: String(record.kind ?? "semantic"),
    ...(polarity ? { polarity } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    metadata,
  };
}

function dedupeSnapshots(items: MemorySnapshot[]): MemorySnapshot[] {
  const seen = new Set<string>();
  const out: MemorySnapshot[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function normalizeValue(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u2019]/g, "'")
    .replace(/[^a-z0-9+@._'\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function keyOf(value: string): string {
  return normalizeValue(value);
}

function matchesSlot(
  snap: MemorySnapshot,
  slot?: string | null,
  baseSlot?: string | null,
): boolean {
  if (slot) {
    if (snap.slot === slot) return true;
    if (FAMILY_BASES.has(slot)) {
      return snap.baseSlot === slot || (snap.slot?.startsWith(`${slot}:`) ?? false);
    }
    return false;
  }
  if (baseSlot) {
    if (FAMILY_BASES.has(baseSlot)) {
      return snap.baseSlot === baseSlot || (snap.slot?.startsWith(`${baseSlot}:`) ?? false);
    }
    return snap.slot === baseSlot;
  }
  return false;
}

function queryBase(slot: string): string {
  if (FAMILY_BASES.has(slot)) return slot;
  const idx = slot.indexOf(":");
  if (idx > 0) {
    const prefix = slot.slice(0, idx);
    if (FAMILY_BASES.has(prefix)) return prefix;
  }
  return slot;
}

function matchesValue(snap: MemorySnapshot, value: string): boolean {
  const wanted = normalizeValue(value);
  if (!wanted) return true;
  const stored = normalizeValue(snap.value);
  if (!stored) return false;
  if (stored === wanted) return true;
  if (wanted.length >= 3 && stored.includes(wanted)) return true;
  if (stored.length >= 3 && wanted.includes(stored)) return true;
  return false;
}

function findForgetMatches(remaining: MemorySnapshot[], request: ForgetRequest): MemorySnapshot[] {
  if (request.all) return remaining;
  let matched: MemorySnapshot[] = [];
  if (request.slot || request.baseSlot) {
    matched = remaining.filter((entry) =>
      matchesSlot(entry, request.slot ?? null, request.slot ? null : request.baseSlot ?? null),
    );
    if (matched.length > 0 && request.value) {
      matched = matched.filter((entry) => matchesValue(entry, request.value as string));
    }
    if (matched.length > 0) return matched;
  }

  const keywords = request.keywords.length > 0 ? request.keywords : significantTokens(request.raw);
  if (keywords.length === 0) return [];
  const required = Math.min(2, keywords.length);
  const scored = remaining
    .map((entry) => {
      const tokens = new Set(tokenize(`${entry.content} ${entry.value} ${entry.tags.join(" ")}`));
      let overlap = 0;
      for (const keyword of keywords) {
        if (tokens.has(keyword)) {
          overlap += 1;
          continue;
        }
        for (const token of tokens) {
          if (token.length >= 5 && keyword.length >= 5 && (token.includes(keyword) || keyword.includes(token))) {
            overlap += 1;
            break;
          }
        }
      }
      return { entry, overlap };
    })
    .filter((x) => x.overlap >= required)
    .sort((a, b) => b.overlap - a.overlap);
  return scored.map((x) => x.entry);
}

function isWriteBlocked(error: unknown): boolean {
  if (error instanceof MemoryWriteBlockedError) return true;
  return error instanceof Error && /blocked|secret|sensitive/i.test(error.message);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function userNames(snaps: MemorySnapshot[]): string[] {
  const names = new Set<string>();
  const commonWords = new Set([
    "will", "can", "may", "hope", "grace", "mark", "bill", "art", "pat", "rob", "sue",
    "bob", "dan", "sam", "max", "jack", "rose", "jean", "dean", "ray", "jay", "kay",
    "don", "ron", "tom", "tim", "ben", "ken", "lee", "ann", "amy", "eva", "ada", "ali",
    "ana", "mia", "leo", "kai", "ian", "eli", "noa", "lou", "joy", "sky", "sun", "rain",
  ]);
  for (const entry of snaps) {
    if (entry.slot !== "name" && entry.slot !== "first_name") continue;
    const value = entry.value.trim();
    if (!value || value.length < 2) continue;
    if (!commonWords.has(value.toLowerCase())) names.add(value);
    const first = value.split(/\s+/)[0];
    if (first && first.length >= 2 && !commonWords.has(first.toLowerCase())) names.add(first);
  }
  return [...names].sort((a, b) => b.length - a.length);
}

function normalizeNameReferences(lowerQuestion: string, names: string[]): string {
  let q = lowerQuestion;
  for (const name of names) {
    const lowerName = name.toLowerCase();
    const esc = escapeRegExp(lowerName);
    q = q.replace(new RegExp(`\\b${esc}'s\\b`, "g"), "my");
    q = q.replace(new RegExp(`\\bdoes\\s+${esc}\\b`, "g"), "do i");
    q = q.replace(new RegExp(`\\bis\\s+${esc}\\b`, "g"), "am i");
    q = q.replace(new RegExp(`\\b${esc}\\b`, "g"), "i");
  }
  return q.replace(/\bi'm\b/g, "i am");
}

function splitQuestionParts(question: string): string[] {
  const normalized = question.replace(/\u2019/g, "'").replace(/\s+/g, " ").trim();
  const questionWord = "(?:what|where|who|when|which|do|does|did|am|are|is|have|has|can|could)";
  const primary = normalized.split(
    new RegExp(`\\s+(?:and|&)\\s+(?=${questionWord}\\b)`, "i"),
  );
  const parts = primary.flatMap((chunk) =>
    chunk.split(new RegExp(`,\\s*(?:and\\s+)?(?=${questionWord}\\b)`, "i")),
  );
  const cleaned = parts.map((p) => p.replace(/[,\\s]+$/g, "").trim()).filter(Boolean);
  return cleaned.length > 1 ? cleaned : [normalized];
}

function cleanPhrase(value: string): string {
  return value
    .replace(/[?!.,;]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanQuestionNoun(value: string): string {
  return cleanPhrase(value)
    .replace(/^(?:the|a|an)\s+/i, "")
    .replace(/\s+(?:now|right now|again)$/i, "")
    .trim();
}

function unknownForSlot(slot?: string | null): string {
  if (!slot) return "I don't know that about you yet.";
  if (slot.startsWith("favorite_")) {
    const thing = slot.slice("favorite_".length).replace(/_/g, " ");
    return `I don't know your favorite ${thing} yet.`;
  }
  if (slot.startsWith("attr:")) {
    return `I don't know your ${slot.slice("attr:".length)} yet.`;
  }
  if (slot.startsWith("preference:")) {
    const thing = slot.slice("preference:".length);
    return `I don't know whether you like ${thing} yet.`;
  }
  if (slot.startsWith("pet:")) {
    return `I don't have a ${slot.slice("pet:".length)} saved for you.`;
  }
  if (slot.startsWith("relation:")) {
    return `I don't know your ${slot.slice("relation:".length)} yet.`;
  }
  if (slot.startsWith("language:")) {
    return `I don't know whether you speak ${slot.slice("language:".length)} yet.`;
  }
  if (slot.startsWith("allergy:")) {
    return `I don't have that allergy saved for you.`;
  }
  const label = SLOT_LABELS[slot] ?? SLOT_LABELS[queryBase(slot)] ?? "that";
  return `I don't know ${label} yet.`;
}

function unknownAnswer(reply: string): AnswerResult {
  return { reply, used: [], grounded: false };
}

function groundedAnswer(reply: string, used: MemorySnapshot[]): AnswerResult {
  return { reply, used: dedupeSnapshots(used), grounded: used.length > 0 };
}

function listAllAnswer(snaps: MemorySnapshot[]): AnswerResult {
  if (snaps.length === 0) {
    return { reply: "I don't have any memories about you yet.", used: [], grounded: false };
  }
  return {
    reply: `Here's what I remember: ${snaps.map((s) => s.content).join(" ")}`,
    used: snaps,
    grounded: true,
  };
}
