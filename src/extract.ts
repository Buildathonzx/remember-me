export type MemoryKind = "semantic" | "preference";

export interface FactDraft {
  action: "remember" | "remove";
  slot: string | null;
  baseSlot: string | null;
  value: string;
  display: string;
  tags: string[];
  importance: number;
  kind: MemoryKind;
  replaceFamily: boolean;
  polarity?: "like" | "dislike";
}

export interface ForgetRequest {
  raw: string;
  all: boolean;
  slot?: string;
  baseSlot?: string;
  value?: string;
  keywords: string[];
  specificSlots?: string[];
}

export type ParsedClause =
  | { kind: "ack" }
  | { kind: "question"; question: string }
  | { kind: "forget"; requests: ForgetRequest[] }
  | { kind: "facts"; facts: FactDraft[] }
  | { kind: "secret" };

const SECRET_PATTERN =
  /\b(?:password|passwd|passcode|pin\b|api[\s_-]?key|secret[\s_-]?key|access[\s_-]?token|auth[\s_-]?token|refresh[\s_-]?token|bearer\s+token|private[\s_-]?key|seed[\s_-]?phrase|mnemonic|recovery[\s_-]?code|credit[\s_-]?card|card[\s_-]?number|cvv|cvc|ssn\b|social[\s_-]?security|one[\s-]time[\s-]?(?:code|password)|otp\b)/i;

const FAMILY_SLOTS = new Set([
  "allergy",
  "preference",
  "language",
  "diet",
  "pet",
  "relation",
  "has",
]);

const STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "but", "if", "then", "so", "to", "of", "in",
  "on", "at", "for", "from", "with", "by", "about", "as", "into", "is", "are",
  "was", "were", "be", "been", "being", "am", "do", "does", "did", "have",
  "has", "had", "i", "me", "my", "mine", "you", "your", "yours", "we", "our",
  "it", "its", "this", "that", "these", "those", "there", "here", "what",
  "where", "when", "who", "which", "why", "how", "please", "can", "could",
  "would", "should", "will", "just", "really", "very", "now", "still", "too",
  "also", "not", "no", "yes", "okay", "ok", "so", "actually", "remember",
  "forget", "delete", "remove", "erase", "wipe", "clear", "about", "anything",
  "something", "everything", "all", "know", "tell", "told", "said", "said",
  "fact", "thing", "things", "information", "data", "memories", "memory",
  "stored", "saved", "keep", "storing", "remembering", "don't", "dont",
  "anymore", "please", "check", "look",
]);

const NON_NAME_WORDS = new Set([
  "tired", "hungry", "thirsty", "happy", "sad", "angry", "excited", "bored",
  "sick", "unwell", "well", "good", "fine", "okay", "ok", "great", "better",
  "worse", "busy", "free", "here", "there", "back", "ready", "sorry", "sure",
  "not", "afraid", "scared", "nervous", "worried", "confused", "lost", "late",
  "early", "new", "old", "young", "hot", "cold", "warm", "sleepy", "awake",
  "alone", "lonely", "broke", "bored", "done", "finished", "working", "busy",
  "a", "an", "the", "from", "in", "on", "at", "with", "allergic", "based",
  "living", "located", "learning", "studying", "working", "looking", "going",
  "trying", "planning", "hoping", "thinking", "feeling", "being", "doing",
  "just", "currently", "now", "still", "also", "really", "very", "so",
  "vegetarian", "vegan", "student", "engineer", "developer", "designer",
  "teacher", "doctor", "nurse", "founder", "manager", "writer", "artist",
  "researcher", "scientist", "analyst", "consultant", "lawyer", "accountant",
  "freelancer", "entrepreneur", "marketer", "photographer", "musician",
  "driver", "chef", "farmer", "intern", "professor", "architect", "pharmacist",
]);

const ACK_PATTERNS = [
  /^(?:hi|hello|hey|yo|hiya|howdy|sup)\b[!. ]*$/i,
  /^good (?:morning|afternoon|evening)\b[!. ]*$/i,
  /^(?:thanks|thank you|thankyou|thx|ty)\b[!. ]*$/i,
  /^(?:ok|okay|k|cool|nice|great|awesome|alright|sure|got it|i see|i understand|makes sense|sounds good|fine|good|yes|yeah|yep|no|nope|nah)\b[!. ]*$/i,
  /^(?:bye|goodbye|good night|goodnight|see you|see ya|later)\b[!. ]*$/i,
];

const TRANSIENT_PATTERNS = [
  /^i(?:'m| am) (?:just )?(?:tired|hungry|thirsty|happy|sad|angry|excited|bored|sick|unwell|good|fine|okay|ok|great|better|worse|busy|free|here|there|back|ready|sorry|sure|not sure|afraid|scared|nervous|worried|confused|lost|late|early|sleepy|awake|alone|lonely|broke|done|finished|joking|kidding|testing|just testing|testing you)\b/i,
  /^i (?:think|guess|feel|hope|wish|wonder|see|know|mean|suppose|believe)\b/i,
  /^i(?:'m| am) (?:just )?(?:checking|looking around|browsing|asking)\b/i,
];

function normalizeSpace(s: string): string {
  return s.replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").trim();
}

export function splitClauses(input: string): string[] {
  const normalized = normalizeSpace(
    input.replace(/\r/g, "").replace(/\n+/g, ". "),
  );
  if (!normalized) return [];
  const rough = normalized
    .replace(/([.!?])\s+/g, "$1\n")
    .replace(/;\s*/g, "\n")
    .replace(
      /,\s+(?=(?:(?:and|but|also|plus|actually|so)\s+)?(?:i(?:'?m|'?ve|'?d|\b)|my\b))/gi,
      "\n",
    )
    .replace(/\s+(?:and|but)\s+(?=i(?:'?m|'?ve|'?d|\b)|my\b)/gi, "\n")
    .replace(/,\s+(?=my\b)/gi, "\n")
    .replace(
      /,\s+(?:and\s+)?(?=(?:work|live|love|like|prefer|hate|enjoy|study|speak)\b)/gi,
      "\n",
    );
  return rough
    .split("\n")
    .map((s) => normalizeSpace(s).replace(/^[,.;:!?&\-\s]+/, "").trim())
    .filter(Boolean);
}

function stripPrefixes(raw: string): string {
  let s = normalizeSpace(raw);
  s = s.replace(/^(?:hi|hello|hey|yo|hiya|good (?:morning|afternoon|evening))\b[\s,!.:-]*/i, "");
  s = s.replace(
    /^(?:actually|well|so|also|and|plus|btw|by the way|fyi|just so you know|okay|ok|alright|now)[\s,!.:-]+/i,
    "",
  );
  s = s.replace(/^please[\s,!.:-]+/i, "");
  s = s.replace(/^(?:and|but)\s+/i, "");
  return normalizeSpace(s);
}

function addImpliedSubject(raw: string): string {
  const lower = raw.toLowerCase();
  if (/^(?:i\b|i'|my\b)/.test(lower)) return raw;
  if (/^(?:work|live|love|like|prefer|hate|enjoy|study|speak|moved|am allergic|am based|am from|am a\b|am an\b)\b/.test(lower)) {
    return "I " + raw;
  }
  return raw;
}

function cleanValue(raw: string, opts: { stripArticle?: boolean } = {}): string {
  let s = normalizeSpace(raw);
  s = s.replace(/^["'\u201c\u201d]+|["'\u201c\u201d]+$/g, "");
  s = s.replace(/\s+instead\s+of\s+.+$/i, "");
  s = s.replace(/\s+(?:instead|though|too|as well|by the way|btw)\s*$/i, "");
  s = s.replace(/\s+(?:now|currently|anymore)\s*$/i, "");
  s = s.replace(/,\s*not\s+.+$/i, "");
  s = s.replace(/[.!?;]+$/g, "").trim();
  if (opts.stripArticle) {
    s = s.replace(/^(?:a|an|the)\s+/i, "");
  }
  return s;
}

function smartCase(value: string): string {
  if (!value || /[A-Z]/.test(value)) return value;
  const small = new Set(["of", "the", "and", "in", "on", "at", "de", "da", "del", "la", "le"]);
  return value
    .split(/\s+/)
    .map((w, i) => {
      if (i > 0 && small.has(w.toLowerCase())) return w.toLowerCase();
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(" ");
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['\u2019]s\b/g, "")
    .replace(/[^a-z0-9+@._' -]+/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^[-_.']+|[-_.']+$/g, ""))
    .filter(Boolean)
    .map((w) => (w.length > 4 && w.endsWith("ies") ? w.slice(0, -3) + "y" : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

export function significantTokens(text: string): string[] {
  return [...new Set(tokenize(text).filter((t) => t.length >= 2 && !STOPWORDS.has(t)))];
}

function tagsFor(slot: string | null, baseSlot: string | null, value: string, extra: string[] = []): string[] {
  const parts = [
    slot ?? "",
    baseSlot ?? "",
    slot ? slot.replace(/[:_]/g, " ") : "",
    value,
    ...extra,
  ];
  return [...new Set(tokenize(parts.join(" ")).filter((t) => t.length >= 2))];
}

function baseSlotOf(slot: string): string {
  const idx = slot.indexOf(":");
  if (idx === -1) return slot;
  const prefix = slot.slice(0, idx);
  return FAMILY_SLOTS.has(prefix) ? prefix : slot;
}

function articleFor(value: string): string {
  if (/^(?:a|an|the)\s+/i.test(value)) return value;
  const first = value.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  const vowels = /^[aeiou]/i.test(first);
  return `${vowels ? "an" : "a"} ${value}`;
}

function makeDisplay(slot: string, value: string, opts: { polarity?: "like" | "dislike" } = {}): string {
  if (slot === "name") return `Your name is ${value}.`;
  if (slot === "first_name") return `Your first name is ${value}.`;
  if (slot === "location") return `You live in ${value}.`;
  if (slot === "origin") return `You are from ${value}.`;
  if (slot === "birthplace") return `You were born in ${value}.`;
  if (slot === "job") {
    if (/^(?:student|graduate student|undergraduate|postdoc|intern|unemployed|retired|volunteer)$/i.test(value)) {
      return `You are ${articleFor(value)}.`;
    }
    return `You work as ${articleFor(value)}.`;
  }
  if (slot === "company") return `You work at ${value}.`;
  if (slot === "email") return `Your email is ${value}.`;
  if (slot === "phone") return `Your phone number is ${value}.`;
  if (slot === "birthday") return `Your birthday is ${value}.`;
  if (slot === "timezone") return `Your time zone is ${value}.`;
  if (slot === "school") return `You study at ${value}.`;
  if (slot === "major") return `Your major is ${value}.`;
  if (slot === "age") return `You are ${value} years old.`;
  if (slot === "hobby") return `Your hobby is ${value}.`;
  if (slot === "goal") return `Your goal is ${value}.`;
  if (slot === "project") return `You are working on ${value}.`;
  if (slot === "learning") return `You are learning ${value}.`;
  if (slot === "native_language") return `Your native language is ${value}.`;
  if (slot.startsWith("favorite_")) {
    const thing = slot.slice("favorite_".length).replace(/_/g, " ");
    return `Your favorite ${thing} is ${value}.`;
  }
  if (slot.startsWith("allergy:")) return `You are allergic to ${value}.`;
  if (slot.startsWith("preference:")) {
    return opts.polarity === "dislike" ? `You dislike ${value}.` : `You like ${value}.`;
  }
  if (slot === "diet") return `You are ${value}.`;
  if (slot.startsWith("diet:")) {
    if (slot.startsWith("diet:avoid ")) return `You don't eat ${value}.`;
    return `You are ${value}.`;
  }
  if (slot.startsWith("language:")) return `You speak ${value}.`;
  if (slot.startsWith("pet:")) {
    const species = slot.slice("pet:".length);
    if (value.toLowerCase() === species || value.toLowerCase() === `a ${species}`) {
      return `You have ${articleFor(species)}.`;
    }
    return `You have ${articleFor(species)} named ${value}.`;
  }
  if (slot.startsWith("relation:")) {
    const rel = slot.slice("relation:".length);
    return `Your ${rel} is ${value}.`;
  }
  if (slot.startsWith("has:")) {
    return `You have ${value}.`;
  }
  if (slot.startsWith("attr:")) {
    return `Your ${slot.slice("attr:".length)} is ${value}.`;
  }
  if (slot === "note") return value.endsWith(".") ? value : `${value}.`;
  return `You told me: ${value}.`;
}

function makeFact(
  slot: string | null,
  value: string,
  opts: {
    display?: string;
    baseSlot?: string | null;
    kind?: MemoryKind;
    importance?: number;
    polarity?: "like" | "dislike";
    replaceFamily?: boolean;
    extraTags?: string[];
  } = {},
): FactDraft {
  const normValue = normalizeSpace(value);
  const baseSlot = slot === null ? null : opts.baseSlot ?? baseSlotOf(slot);
  const display = opts.display ?? (slot ? makeDisplay(slot, normValue, { polarity: opts.polarity }) : normValue);
  return {
    action: "remember",
    slot,
    baseSlot,
    value: normValue,
    display,
    tags: tagsFor(slot, baseSlot, normValue, opts.extraTags),
    importance: opts.importance ?? 0.6,
    kind: opts.kind ?? "semantic",
    replaceFamily: opts.replaceFamily ?? false,
    ...(opts.polarity ? { polarity: opts.polarity } : {}),
  };
}

function makeRemove(
  slot: string | null,
  value: string,
  opts: { baseSlot?: string | null; display?: string; extraTags?: string[] } = {},
): FactDraft {
  const baseSlot = slot === null ? opts.baseSlot ?? null : opts.baseSlot ?? baseSlotOf(slot);
  return {
    action: "remove",
    slot,
    baseSlot,
    value: normalizeSpace(value),
    display: opts.display ?? (slot ? makeDisplay(slot, normalizeSpace(value)) : ""),
    tags: tagsFor(slot, baseSlot, value, opts.extraTags),
    importance: 0.5,
    kind: "semantic",
    replaceFamily: false,
  };
}

function smartSentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function secondPerson(text: string): string {
  let s = normalizeSpace(text);
  s = s.replace(/\bI'm\b/gi, "You're");
  s = s.replace(/\bI am\b/gi, "You are");
  s = s.replace(/\bI've\b/gi, "You've");
  s = s.replace(/\bI have\b/gi, "You have");
  s = s.replace(/\bI'll\b/gi, "You'll");
  s = s.replace(/\bI'd\b/gi, "You'd");
  s = s.replace(/\bI\b/g, "You");
  s = s.replace(/\bmy\b/gi, "your");
  s = s.replace(/\bme\b/gi, "you");
  s = s.replace(/\bmine\b/gi, "yours");
  s = s.replace(/\bam\b/gi, "are");
  return s;
}

function genericNoteDraft(clause: string): FactDraft {
  const value = secondPerson(clause).replace(/[.!?]+$/g, "").trim();
  return makeFact("note", value, {
    baseSlot: "note",
    display: value.endsWith(".") ? smartSentence(value) : `${smartSentence(value)}.`,
    importance: 0.5,
    extraTags: significantTokens(clause),
  });
}

const SLOT_ALIASES: Record<string, string> = {
  name: "name",
  "full name": "name",
  "first name": "first_name",
  nickname: "name",
  location: "location",
  city: "location",
  "current city": "location",
  town: "location",
  "home town": "origin",
  hometown: "origin",
  origin: "origin",
  job: "job",
  occupation: "job",
  profession: "job",
  role: "job",
  title: "job",
  company: "company",
  employer: "company",
  workplace: "company",
  organization: "company",
  organisation: "company",
  allergy: "allergy",
  allergies: "allergy",
  "food allergy": "allergy",
  "food allergies": "allergy",
  diet: "diet",
  "dietary restriction": "diet",
  "dietary restrictions": "diet",
  email: "email",
  "email address": "email",
  mail: "email",
  phone: "phone",
  "phone number": "phone",
  mobile: "phone",
  number: "phone",
  birthday: "birthday",
  "date of birth": "birthday",
  dob: "birthday",
  timezone: "timezone",
  "time zone": "timezone",
  language: "language",
  languages: "language",
  "native language": "native_language",
  hobby: "hobby",
  hobbies: "hobby",
  goal: "goal",
  goals: "goal",
  project: "project",
  projects: "project",
  school: "school",
  university: "school",
  college: "school",
  major: "major",
  age: "age",
  pet: "pet",
  pets: "pet",
  dog: "pet:dog",
  dogs: "pet:dog",
  cat: "pet:cat",
  cats: "pet:cat",
  preferences: "preference",
  preference: "preference",
  likes: "preference",
  dislikes: "preference",
  wife: "relation:wife",
  husband: "relation:husband",
  partner: "relation:partner",
  boyfriend: "relation:boyfriend",
  girlfriend: "relation:girlfriend",
  son: "relation:son",
  daughter: "relation:daughter",
  sister: "relation:sister",
  brother: "relation:brother",
  mother: "relation:mother",
  mom: "relation:mother",
  father: "relation:father",
  dad: "relation:father",
  child: "relation:child",
  children: "relation:child",
  kid: "relation:kid",
  kids: "relation:kid",
};

export function slotForNoun(nounRaw: string): string {
  let n = nounRaw.toLowerCase().trim().replace(/[?!.,;]+$/g, "").replace(/\s+/g, " ");
  n = n.replace(/^the\s+/, "").replace(/^my\s+/, "").replace(/\bcolour\b/g, "color");
  n = n.replace(/^fav(?:ou?rite)\s+/, "favorite ");
  if (n.startsWith("favorite ")) {
    let thing = n.slice("favorite ".length).trim().replace(/\s+/g, "_");
    if (thing.length > 3 && thing.endsWith("s") && !/(?:ss|series|news|physics|mathematics|business|tennis)$/.test(thing)) {
      thing = thing.slice(0, -1);
    }
    return `favorite_${thing || "thing"}`;
  }
  if (SLOT_ALIASES[n]) return SLOT_ALIASES[n];
  if (n.endsWith("s") && SLOT_ALIASES[n.slice(0, -1)]) return SLOT_ALIASES[n.slice(0, -1)];
  return `attr:${n}`;
}

function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9+@._' -]+/g, " ").replace(/\s+/g, " ").trim();
}

function splitList(value: string): string[] {
  return value
    .split(/\s*(?:,| and | & )\s*/i)
    .map((v) => cleanValue(v))
    .filter(Boolean);
}

function looksLikeDate(value: string): boolean {
  return /\b(?:\d{1,2}(?:st|nd|rd|th)?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i.test(
    value,
  );
}

function extractEmail(value: string): string | null {
  const m = value.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return m ? m[0] : null;
}

const JOB_WORDS =
  "software engineer|data engineer|devops engineer|machine learning engineer|frontend developer|backend developer|full[- ]stack developer|mobile developer|web developer|product manager|project manager|program manager|engineering manager|designer|developer|programmer|software developer|engineer|teacher|professor|lecturer|student|graduate student|undergraduate|postdoc|doctor|physician|nurse|lawyer|attorney|accountant|consultant|founder|co-?founder|manager|marketer|copywriter|writer|author|artist|musician|scientist|researcher|analyst|data scientist|data analyst|architect|chef|driver|farmer|trader|entrepreneur|freelancer|pharmacist|dentist|therapist|psychologist|photographer|journalist|editor|recruiter|salesperson|sales representative|designer|illustrator|animator|youtuber|influencer|intern|volunteer|barista|waiter|sales associate|mechanic|electrician|plumber|carpenter|tailor|hairdresser|tutor|translator|interpreter|librarian|officer|soldier|pilot|flight attendant|receptionist|secretary|administrator|assistant|virtual assistant|social media manager|content creator";

const JOB_REGEX = new RegExp(
  `^(?:senior |junior |lead |staff |principal |head |chief |associate |assistant |executive |experienced )?(?:${JOB_WORDS})$`,
  "i",
);

function isNameCandidate(raw: string): boolean {
  const value = cleanValue(raw);
  if (!value || value.length > 40) return false;
  if (/\d/.test(value)) return false;
  if (/[.!?,;:]/.test(value)) return false;
  const words = value.split(/\s+/);
  if (words.length > 3) return false;
  const lower = value.toLowerCase();
  if (NON_NAME_WORDS.has(lower)) return false;
  if (words.some((w) => NON_NAME_WORDS.has(w.toLowerCase()))) return false;
  if (/^(?:a|an|the|from|in|on|at|with|to|of)\b/i.test(value)) return false;
  if (/\b(?:allergic|based|located|living|working|learning|studying|trying|planning|going|looking|thinking|feeling)\b/i.test(lower)) {
    return false;
  }
  if (/^[a-z]+$/.test(value) && /(?:ing|ed)$/.test(value)) return false;
  if (value.includes(",")) return false;
  return true;
}

const REMEMBER_PREFIX =
  /^(?:please\s+)?(?:remember|note|keep in mind|store|save|don'?t forget|do not forget)\b/i;
const FORGET_PREFIX =
  /^(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+)?(?:please\s+)?(?:forget|delete|remove|erase|wipe|clear|unremember)\b/i;
const FORGET_WANT =
  /^(?:i(?:'d| would)? (?:want|like|need|prefer) (?:you )?to|i want you to|please)\s+(?:forget|delete|remove|erase|wipe|clear|unremember)\b/i;
const DONT_REMEMBER =
  /^(?:please\s+)?(?:don'?t|do not)\s+(?:remember|store|keep|save)\b/i;
const STOP_REMEMBER =
  /^(?:please\s+)?stop\s+(?:remembering|storing)\b/i;

function extractForgetTargetText(prefixMatch: RegExpMatchArray): string {
  const full = prefixMatch[0];
  const input = prefixMatch.input ?? "";
  const rest = input.slice(full.length);
  return normalizeSpace(rest).replace(/^[:,]\s*/, "").replace(/^about\s+/i, "").trim();
}

export function parseForgetRequests(targetRaw: string): ForgetRequest[] {
  const target = normalizeSpace(targetRaw).replace(/^[:,]\s*/, "");
  if (!target) return [{ raw: "", all: false, keywords: [] }];
  if (
    /^(?:everything|all|all my (?:data|memories|memory|information|info)|my (?:data|memories|memory|information|info)|what you know about me|everything you know about me|everything about me|your memory|all of it|it all)$/i.test(
      target.replace(/[.!?]+$/, ""),
    )
  ) {
    return [{ raw: target, all: true, keywords: [] }];
  }

  const parts = target
    .split(/\s+and\s+(?=(?:that\s+)?(?:i\b|i'?m\b|i'?ve\b|my\b|where\b|what\b|when\b|everything\b|all\b))/i)
    .map((p) => normalizeSpace(p))
    .filter(Boolean);

  return parts.flatMap((part) => parseForgetPart(part));
}

function parseForgetPart(partRaw: string): ForgetRequest[] {
  let part = normalizeSpace(partRaw).replace(/^(?:the fact that|that|about|what i said about|what i told you about|anything about|everything about)\s+/i, "").trim();
  if (!part) return [{ raw: partRaw, all: false, keywords: [] }];
  if (/^(?:everything|all|anything|it all|my data|my memories|my info|my information|what you know about me|everything you know about me)$/i.test(part.replace(/[.!?]+$/, ""))) {
    return [{ raw: partRaw, all: true, keywords: [] }];
  }
  if (/^(?:that you know|what you know)\b/i.test(part)) {
    part = part.replace(/^(?:that you know|what you know)\s+/i, "").trim();
  }

  const keywords = significantTokens(part);
  const request: ForgetRequest = { raw: partRaw, all: false, keywords };

  const whereLive = part.match(/^(?:where|that) i (?:live|am based|am located|stay)\b/i);
  if (whereLive || /^where i live\b/i.test(part)) {
    request.slot = "location";
    request.baseSlot = "location";
    return [request];
  }
  if (/^where i work\b/i.test(part)) {
    request.slot = "company";
    request.baseSlot = "company";
    return [request];
  }
  if (/^what i do(?: for work| for a living)?\b/i.test(part)) {
    request.slot = "job";
    request.baseSlot = "job";
    return [request];
  }

  const looksLikeStatement =
    /^(?:i\b|i'|i am\b|im\b)/i.test(part) ||
    /\b(?:is|are|was|were|am|'m|have|has)\b/i.test(part);
  const innerFacts = looksLikeStatement ? parseStatementFacts(part, { explicitRemember: false }) : [];
  if (innerFacts.length > 0) {
    return innerFacts.map((fact) => ({
      raw: partRaw,
      all: false,
      slot: fact.slot ?? undefined,
      baseSlot: fact.baseSlot ?? undefined,
      value: fact.action === "remember" || fact.action === "remove" ? fact.value : undefined,
      keywords: [...new Set([...significantTokens(fact.value), ...keywords])],
    }));
  }

  const myMatch = part.match(/^(?:my|the)\s+(.+)$/i);
  if (myMatch) {
    const noun = myMatch[1].trim();
    const petName = noun.match(/^(dog|cat|pet|bird|fish|rabbit|hamster|horse|turtle|parrot|puppy|kitten)(?:'s)?\s+name$/i);
    if (petName) {
      request.slot = `pet:${petName[1].toLowerCase()}`;
      request.baseSlot = "pet";
      return [request];
    }
    const relationName = noun.match(/^(wife|husband|partner|boyfriend|girlfriend|son|daughter|sister|brother|mother|mom|father|dad|child|kid)(?:'s)?\s+name$/i);
    if (relationName) {
      request.slot = `relation:${relationName[1].toLowerCase()}`;
      request.baseSlot = "relation";
      return [request];
    }
    const pet = noun.match(/^(dog|cat|pet|bird|fish|rabbit|hamster|horse|turtle|parrot|puppy|kitten)$/i);
    if (pet) {
      request.slot = `pet:${pet[1].toLowerCase()}`;
      request.baseSlot = "pet";
      return [request];
    }
    const relation = noun.match(/^(wife|husband|partner|boyfriend|girlfriend|son|daughter|sister|brother|mother|mom|father|dad|child|kid)$/i);
    if (relation) {
      request.slot = `relation:${relation[1].toLowerCase()}`;
      request.baseSlot = "relation";
      return [request];
    }
    const slot = slotForNoun(noun);
    request.slot = slot;
    request.baseSlot = baseSlotOf(slot);
    return [request];
  }

  // "forget that I'm allergic to peanuts" and similar are handled by parseStatementFacts above.
  return [request];
}

function parseStatementFacts(raw: string, opts: { explicitRemember: boolean }): FactDraft[] {
  let text = stripPrefixes(raw);
  const lower = text.toLowerCase();
  if (!text) return [];

  const facts: FactDraft[] = [];

  // Multi-fact compounds first.
  let m: RegExpMatchArray | null;

  m = text.match(/^i(?:'m| am)\s+(?:currently\s+)?studying\s+(.+?)\s+at\s+(.+)$/i);
  if (m) {
    const subject = cleanValue(m[1]);
    const school = cleanValue(m[2]);
    facts.push(makeFact("learning", subject, { importance: 0.6 }));
    if (school) facts.push(makeFact("school", smartCase(school), { importance: 0.6 }));
    return facts;
  }

  m = text.match(/^i(?:'m| am)\s+(?:an?\s+)?student\s+at\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("job", "student", { importance: 0.6 }));
    facts.push(makeFact("school", smartCase(cleanValue(m[1])), { importance: 0.6 }));
    return facts;
  }

  m = text.match(/^i\s+work\s+as\s+(?:an?\s+)?(.+?)\s+(?:at|for)\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("job", cleanValue(m[1], { stripArticle: true }), { importance: 0.7 }));
    facts.push(makeFact("company", smartCase(cleanValue(m[2], { stripArticle: true })), { importance: 0.65 }));
    return facts;
  }

  m = text.match(/^i(?:'m| am)\s+(?:an?\s+)?(.+?)\s+at\s+(.+)$/i);
  if (m && JOB_REGEX.test(cleanValue(m[1], { stripArticle: true }))) {
    facts.push(makeFact("job", cleanValue(m[1], { stripArticle: true }), { importance: 0.7 }));
    facts.push(makeFact("company", smartCase(cleanValue(m[2], { stripArticle: true })), { importance: 0.65 }));
    return facts;
  }

  // Explicit updates and corrections.
  m = text.match(/^i(?:'ve| have)?\s+(?:changed|updated|switched)\s+my\s+(.+?)(?:\s+from\s+.+?)?\s+to\s+(.+)$/i);
  if (!m) m = text.match(/^(?:please\s+)?(?:change|update|set|switch)\s+my\s+(.+?)(?:\s+from\s+.+?)?\s+to\s+(.+)$/i);
  if (!m) m = text.match(/^my\s+(.+?)\s+(?:has\s+)?changed(?:\s+from\s+.+?)?\s+to\s+(.+)$/i);
  if (m) {
    const slot = slotForNoun(m[1]);
    const value = cleanValue(m[2]);
    if (slot === "job" && /\s+(?:at|for)\s+/i.test(value)) {
      const atIndex = value.search(/\s+(?:at|for)\s+/i);
      const jobValue = cleanValue(value.slice(0, atIndex), { stripArticle: true });
      const companyValue = cleanValue(value.slice(atIndex).replace(/^\s+(?:at|for)\s+/i, ""), { stripArticle: true });
      if (jobValue) {
        facts.push(makeFact("job", jobValue, { replaceFamily: true, importance: importanceForSlot("job") }));
      }
      if (companyValue) {
        facts.push(makeFact("company", smartCase(companyValue), { importance: 0.65 }));
      }
      return facts;
    }
    if (value) {
      const display = makeDisplay(slot, cleanValue(value));
      facts.push(makeFact(slot, value, { display, replaceFamily: true, importance: importanceForSlot(slot) }));
    }
    return facts;
  }

  // Name.
  m = text.match(/^(?:my name is|my name's|call me|i go by|i(?:'m| am) called|you can call me)\s+(.+)$/i);
  if (m) {
    const value = smartCase(cleanValue(m[1]));
    if (value) facts.push(makeFact("name", value, { importance: 0.85 }));
    return facts;
  }

  // Origin and location updates.
  m = text.match(/^i\s+moved\s+from\s+(.+?)\s+to\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("origin", smartCase(cleanValue(m[1])), { importance: 0.65 }));
    facts.push(makeFact("location", smartCase(cleanValue(m[2])), { importance: 0.8 }));
    return facts;
  }

  m = text.match(/^i\s+don'?t\s+(?:live|reside)\s+in\s+(.+?)(?:\s+anymore)?$/i);
  if (!m) m = text.match(/^i\s+no longer\s+(?:live|reside)\s+in\s+(.+)$/i);
  if (m) {
    facts.push(makeRemove("location", smartCase(cleanValue(m[1]))));
    return facts;
  }

  m = text.match(/^i(?:'m| am)\s+no longer\s+allergic\s+to\s+(.+)$/i);
  if (!m) m = text.match(/^i(?:'m| am)\s+not\s+allergic\s+to\s+(.+?)(?:\s+anymore)?$/i);
  if (m) {
    const rest = cleanValue(m[1]);
    if (/^(?:anything|everything|anything at all)$/i.test(rest)) {
      facts.push(makeRemove(null, rest, { baseSlot: "allergy" }));
    } else {
      for (const item of splitList(rest)) {
        facts.push(makeRemove(`allergy:${normalizeKey(item)}`, item));
      }
    }
    return facts;
  }

  m = text.match(/^i\s+don'?t\s+have\s+(?:any\s+)?allerg(?:y|ies)(?:\s+to\s+(.+))?$/i);
  if (m) {
    facts.push(makeRemove(null, cleanValue(m[1] ?? ""), { baseSlot: "allergy" }));
    return facts;
  }

  m = text.match(/^i(?:'m| am)\s+from\s+(.+)$/i);
  if (!m) m = text.match(/^i\s+grew\s+up\s+in\s+(.+)$/i);
  if (!m) m = text.match(/^my\s+(?:hometown|birthplace)\s+is\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("origin", smartCase(cleanValue(m[1])), { importance: 0.65 }));
    return facts;
  }

  m = text.match(/^i\s+(?:currently\s+|now\s+)?(?:live|reside|stay)\s+(?:in|at)\s+(.+)$/i);
  if (!m) m = text.match(/^i(?:'m| am)\s+(?:currently\s+|now\s+)?(?:based|located|living|residing)\s+in\s+(.+)$/i);
  if (!m) m = text.match(/^i(?:'ve| have)?\s+(?:just\s+)?moved\s+to\s+(.+)$/i);
  if (!m) m = text.match(/^my\s+(?:location|city|current city|town)\s+is\s+(.+)$/i);
  if (!m) m = text.match(/^i\s+now\s+live\s+in\s+(.+)$/i);
  if (!m) m = text.match(/^i(?:'m| am)\s+(?:now\s+|currently\s+)?in\s+(.+?)(?:\s+(?:now|right now))?$/i);
  if (m) {
    const value = smartCase(cleanValue(m[1]));
    const nonPlace =
      /^(?:a|an|the|this|that|my|your|his|her|their|some|any|no|love|trouble|pain|school|work|class|church|hospital|bed|here|there|town)$/i;
    if (value && !nonPlace.test(value.split(/\s+/)[0] ?? "")) {
      facts.push(makeFact("location", value, { importance: 0.8 }));
    }
    return facts;
  }

  // Allergy additions.
  m = text.match(/^my\s+allerg(?:y|ies)\s+(?:is|are)\s+(.+)$/i);
  if (m) {
    for (const item of splitList(cleanValue(m[1]))) {
      if (!item) continue;
      facts.push(makeFact(`allergy:${normalizeKey(item)}`, item, { importance: 0.8 }));
    }
    return facts;
  }

  m = text.match(/^i(?:'m| am)\s+allergic\s+to\s+(.+)$/i);
  if (!m) m = text.match(/^i\s+have\s+(?:an?\s+)?allerg(?:y|ies)\s+to\s+(.+)$/i);
  if (m) {
    const items = splitList(cleanValue(m[1]));
    for (const item of items) {
      if (!item || /^anything$/i.test(item)) continue;
      facts.push(makeFact(`allergy:${normalizeKey(item)}`, item, { importance: 0.8 }));
    }
    return facts;
  }

  // Diet.
  m = text.match(/^i\s+don'?t\s+eat\s+(.+?)(?:\s+anymore)?$/i);
  if (m) {
    const value = cleanValue(m[1]);
    const slot = `diet:avoid ${normalizeKey(value)}`;
    if (/anymore$/i.test(text)) facts.push(makeRemove(slot, value, { baseSlot: "diet" }));
    else facts.push(makeFact(slot, value, { baseSlot: "diet", display: `You don't eat ${value}.`, importance: 0.65 }));
    return facts;
  }

  m = text.match(/^i(?:'m| am)\s+no longer\s+(?:a\s+|an\s+)?(vegetarian|vegan|pescatarian|flexitarian|lactose intolerant|gluten[- ]free)\b/i);
  if (!m) m = text.match(/^i(?:'m| am)\s+not\s+(?:a\s+|an\s+)?(vegetarian|vegan|pescatarian|flexitarian|lactose intolerant|gluten[- ]free)(?:\s+anymore)?$/i);
  if (m) {
    const value = cleanValue(m[1]);
    facts.push(makeRemove("diet", value, { baseSlot: "diet" }));
    return facts;
  }

  m = text.match(/^i(?:'m| am)\s+(?:a\s+|an\s+)?(vegetarian|vegan|pescatarian|flexitarian|lactose intolerant|gluten[- ]free|keto)\b/i);
  if (!m) m = text.match(/^i(?:'m| am)\s+on\s+(?:a\s+)?(.+?)\s+diet$/i);
  if (!m) m = text.match(/^i\s+follow\s+(?:a\s+)?(.+?)\s+diet$/i);
  if (m) {
    const value = cleanValue(m[1]);
    facts.push(makeFact("diet", value, { baseSlot: "diet", display: `You are ${value}.`, importance: 0.65 }));
    return facts;
  }

  // Job shorthands.
  m = text.match(/^i(?:'m| am)\s+(?:an?\s+)?(.+?)\s+(?:at|for)\s+(.+)$/i);
  if (m) {
    const candidate = cleanValue(m[1], { stripArticle: true });
    if (JOB_REGEX.test(candidate)) {
      facts.push(makeFact("job", candidate, { importance: 0.7 }));
      facts.push(makeFact("company", smartCase(cleanValue(m[2], { stripArticle: true })), { importance: 0.65 }));
      return facts;
    }
  }

  m = text.match(/^i\s+work\s+as\s+(?:an?\s+)?(.+)$/i);
  if (m) {
    facts.push(makeFact("job", cleanValue(m[1], { stripArticle: true }), { importance: 0.7 }));
    return facts;
  }

  m = text.match(/^i\s+work\s+(?:at|for)\s+(.+?)\s+as\s+(?:an?\s+)?(.+)$/i);
  if (m) {
    facts.push(makeFact("company", smartCase(cleanValue(m[1], { stripArticle: true })), { importance: 0.65 }));
    facts.push(makeFact("job", cleanValue(m[2], { stripArticle: true }), { importance: 0.7 }));
    return facts;
  }

  m = text.match(/^i\s+work\s+(?:at|for)\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("company", smartCase(cleanValue(m[1], { stripArticle: true })), { importance: 0.65 }));
    return facts;
  }

  m = text.match(/^i\s+(?:just\s+)?(?:joined|started (?:at|working at|working for))\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("company", smartCase(cleanValue(m[1], { stripArticle: true })), { importance: 0.65 }));
    return facts;
  }

  m = text.match(/^i\s+don'?t\s+work\s+(?:at|for)\s+(.+?)(?:\s+anymore)?$/i);
  if (!m) m = text.match(/^i\s+no longer\s+work\s+(?:at|for)\s+(.+)$/i);
  if (!m) m = text.match(/^i\s+left\s+(.+)$/i);
  if (m) {
    facts.push(makeRemove("company", smartCase(cleanValue(m[1], { stripArticle: true }))));
    return facts;
  }

  m = text.match(/^i\s+no longer\s+work\s+as\s+(?:an?\s+)?(.+)$/i);
  if (m) {
    facts.push(makeRemove("job", cleanValue(m[1], { stripArticle: true })));
    return facts;
  }

  m = text.match(/^i(?:'m| am)\s+(?:an?\s+)?([a-z][a-z' -]*)$/i);
  if (m) {
    const candidate = cleanValue(m[1], { stripArticle: true });
    if (JOB_REGEX.test(candidate)) {
      facts.push(makeFact("job", candidate, { importance: 0.7 }));
      return facts;
    }
  }

  m = text.match(/^i\s+(?:got|found)\s+(?:a\s+)?(?:new\s+)?job\s+(?:as|at|for)\s+(.+)$/i);
  if (m) {
    const rest = cleanValue(m[1], { stripArticle: true });
    if (/^i\s+(?:got|found)\s+(?:a\s+)?(?:new\s+)?job\s+at/i.test(text)) {
      facts.push(makeFact("company", smartCase(rest), { importance: 0.65 }));
    } else {
      facts.push(makeFact("job", rest, { importance: 0.7 }));
    }
    return facts;
  }

  m = text.match(/^i(?:'m| am)\s+(?:unemployed|between jobs|retired)$/i);
  if (m) {
    facts.push(makeFact("job", cleanValue(m[0].replace(/^i(?:'m| am)\s+/i, "")), { importance: 0.6 }));
    return facts;
  }

  m = text.match(/^i\s+was\s+promoted\s+to\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("job", cleanValue(m[1], { stripArticle: true }), { importance: 0.7 }));
    return facts;
  }

  m = text.match(/^my\s+(?:job|occupation|profession|role|title)\s+is\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("job", cleanValue(m[1], { stripArticle: true }), { importance: 0.7 }));
    return facts;
  }

  m = text.match(/^my\s+(?:company|employer|workplace|organization|organisation)\s+is\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("company", smartCase(cleanValue(m[1], { stripArticle: true })), { importance: 0.65 }));
    return facts;
  }

  // Education.
  m = text.match(/^i\s+study\s+at\s+(.+)$/i);
  if (!m) m = text.match(/^i\s+go\s+to\s+(.+?(?:university|college|school))\b/i);
  if (!m) m = text.match(/^my\s+(?:school|university|college)\s+is\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("school", smartCase(cleanValue(m[1])), { importance: 0.6 }));
    return facts;
  }

  m = text.match(/^my\s+major\s+is\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("major", smartCase(cleanValue(m[1])), { importance: 0.6 }));
    return facts;
  }

  m = text.match(/^i(?:'m| am)\s+(?:currently\s+)?(?:learning|studying|reading)\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("learning", cleanValue(m[1]), { importance: 0.55 }));
    return facts;
  }

  // Favorites are covered by generic possession rule below, but explicit updates are clearer here.
  m = text.match(/^(?:i\s+)?(?:changed|updated|switched|set)\s+my\s+fav(?:ou?rite)?\s+(.+?)\s+to\s+(.+)$/i);
  if (m) {
    const slot = slotForNoun(`favorite ${m[1]}`);
    const value = cleanValue(m[2]);
    facts.push(makeFact(slot, value, { replaceFamily: true, importance: 0.7 }));
    return facts;
  }

  m = text.match(/^my\s+fav(?:ou?rite)?\s+(.+?)\s+is\s+(?:now\s+)?(.+)$/i);
  if (m) {
    const slot = slotForNoun(`favorite ${m[1]}`);
    facts.push(makeFact(slot, cleanValue(m[2]), { importance: 0.7 }));
    return facts;
  }

  // Email, phone.
  m = text.match(/^(?:my\s+email(?:\s+address)?\s+is|email\s+me\s+at|mail\s+me\s+at)\s+(.+)$/i);
  if (m) {
    const email = extractEmail(m[1]) ?? cleanValue(m[1]);
    facts.push(makeFact("email", email, { importance: 0.8 }));
    return facts;
  }

  m = text.match(/^(?:my\s+(?:phone|phone\s+number|mobile|number)\s+is|call\s+me\s+at|text\s+me\s+at)\s+(.+)$/i);
  if (m) {
    const rawValue = cleanValue(m[1]);
    const digits = rawValue.replace(/[^\d+]/g, "");
    const value = digits.length >= 5 ? rawValue : rawValue;
    facts.push(makeFact("phone", value, { importance: 0.8 }));
    return facts;
  }

  // Birthday and age.
  m = text.match(/^(?:my\s+(?:birthday|date\s+of\s+birth|dob)\s+is|i\s+was\s+born\s+on)\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("birthday", cleanValue(m[1]), { importance: 0.75 }));
    return facts;
  }

  m = text.match(/^i(?:'m| am)\s+(\d{1,3})(?:\s+years?\s+old)?$/i);
  if (!m) m = text.match(/^my\s+age\s+is\s+(\d{1,3})$/i);
  if (m) {
    facts.push(makeFact("age", m[1], { importance: 0.6 }));
    return facts;
  }

  if (/^i\s+was\s+born\s+in\s+(.+)$/i.test(text)) {
    const bornIn = text.match(/^i\s+was\s+born\s+in\s+(.+)$/i)![1];
    if (looksLikeDate(bornIn)) {
      facts.push(makeFact("birthday", cleanValue(bornIn), { importance: 0.75 }));
    } else {
      facts.push(makeFact("birthplace", smartCase(cleanValue(bornIn)), { importance: 0.6 }));
    }
    return facts;
  }

  // Timezone.
  m = text.match(/^my\s+time\s?zone\s+is\s+(.+)$/i);
  if (!m) m = text.match(/^i(?:'m| am)\s+in\s+(?:the\s+)?(.+?)\s+time\s?zone$/i);
  if (m) {
    facts.push(makeFact("timezone", cleanValue(m[1]), { importance: 0.65 }));
    return facts;
  }

  // Languages.
  m = text.match(/^my\s+native\s+language\s+is\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("native_language", cleanValue(m[1]), { importance: 0.65 }));
    return facts;
  }
  m = text.match(/^i(?:'m| am)\s+(?:a\s+)?native\s+(.+?)\s+speaker$/i);
  if (m) {
    facts.push(makeFact("native_language", cleanValue(m[1]), { importance: 0.65 }));
    return facts;
  }
  m = text.match(/^i\s+speak\s+(.+)$/i);
  if (m) {
    const languages = splitList(cleanValue(m[1]));
    for (const lang of languages) {
      if (!lang) continue;
      facts.push(makeFact(`language:${normalizeKey(lang)}`, lang, { baseSlot: "language", importance: 0.55 }));
    }
    if (facts.length) return facts;
  }
  m = text.match(/^i\s+no longer\s+speak\s+(.+)$/i);
  if (m) {
    for (const lang of splitList(cleanValue(m[1]))) {
      facts.push(makeRemove(`language:${normalizeKey(lang)}`, lang, { baseSlot: "language" }));
    }
    return facts;
  }

  // Hobbies, goals, projects.
  m = text.match(/^my\s+hobby\s+is\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("hobby", cleanValue(m[1]), { importance: 0.55 }));
    return facts;
  }

  m = text.match(/^i(?:'m| am)\s+working\s+on\s+(.+)$/i);
  if (!m) m = text.match(/^i(?:'m| am)\s+building\s+(.+)$/i);
  if (!m) m = text.match(/^my\s+project\s+is\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("project", cleanValue(m[1]), { importance: 0.6 }));
    return facts;
  }

  m = text.match(/^my\s+goal\s+is\s+(.+)$/i);
  if (!m) m = text.match(/^i\s+(?:really\s+)?(?:want|plan|hope|intend)\s+to\s+(.+)$/i);
  if (!m) m = text.match(/^i(?:'m| am)\s+(?:trying|planning|hoping)\s+to\s+(.+)$/i);
  if (m) {
    facts.push(makeFact("goal", cleanValue(m[1]), { importance: 0.55 }));
    return facts;
  }

  // Pets.
  m = text.match(/^(?:my\s+)(dog|cat|pet|bird|fish|rabbit|hamster|horse|turtle|parrot|puppy|kitten)(?:'s)?\s+(?:name\s+is|is\s+named|is\s+called)\s+(.+)$/i);
  if (m) {
    const species = m[1].toLowerCase() === "puppy" ? "dog" : m[1].toLowerCase() === "kitten" ? "cat" : m[1].toLowerCase();
    const name = smartCase(cleanValue(m[2]));
    facts.push(makeFact(`pet:${species}`, name, { importance: 0.7 }));
    return facts;
  }

  m = text.match(/^i\s+have\s+(?:a\s+|an\s+|one\s+|two\s+|three\s+|\d+\s+)?(dog|cat|pet|bird|fish|rabbit|hamster|horse|turtle|parrot|puppy|kitten)(?:\s+(?:named|called)\s+(.+))?$/i);
  if (m) {
    const species = m[1].toLowerCase() === "puppy" ? "dog" : m[1].toLowerCase() === "kitten" ? "cat" : m[1].toLowerCase();
    const name = m[2] ? smartCase(cleanValue(m[2])) : species;
    facts.push(makeFact(`pet:${species}`, name, { importance: 0.7 }));
    return facts;
  }

  m = text.match(/^i\s+(?:don'?t|do not)\s+have\s+(?:a\s+|an\s+|any\s+)?(dog|cat|pet|bird|fish|rabbit|hamster|horse|turtle|parrot)(?:\s+anymore)?$/i);
  if (!m) m = text.match(/^i\s+no longer\s+have\s+(?:a\s+|an\s+)?(dog|cat|pet|bird|fish|rabbit|hamster|horse|turtle|parrot)$/i);
  if (m) {
    const species = m[1].toLowerCase();
    facts.push(makeRemove(`pet:${species}`, species, { baseSlot: "pet" }));
    return facts;
  }

  // Relationships.
  m = text.match(/^(?:my\s+)(wife|husband|partner|boyfriend|girlfriend|son|daughter|sister|brother|mother|mom|father|dad|child|kid)(?:'s)?\s+(?:name\s+is|is\s+named|is\s+called)\s+(.+)$/i);
  if (!m) m = text.match(/^my\s+(wife|husband|partner|boyfriend|girlfriend|son|daughter|sister|brother|mother|mom|father|dad)\s+is\s+(.+)$/i);
  if (m) {
    const rel = m[1].toLowerCase();
    const value = smartCase(cleanValue(m[2]));
    facts.push(makeFact(`relation:${rel}`, value, { baseSlot: "relation", importance: 0.65 }));
    return facts;
  }

  m = text.match(/^i\s+have\s+(?:a\s+|an\s+|one\s+|two\s+|three\s+|\d+\s+)?(wife|husband|partner|boyfriend|girlfriend|son|daughter|sister|brother|mother|mom|father|dad|child|kid|sibling)(?:\s+(?:named|called)\s+(.+))?$/i);
  if (m) {
    const rel = m[1].toLowerCase();
    const value = m[2] ? smartCase(cleanValue(m[2])) : cleanValue(m[0].replace(/^i\s+have\s+/i, ""));
    facts.push(makeFact(`relation:${rel}`, value, { baseSlot: "relation", importance: 0.65 }));
    return facts;
  }

  // Generic "my X is Y" and "my X are Y".
  m = text.match(/^my\s+(.+?)\s+(?:is|are|'s)\s+(?:now\s+)?(.+)$/i);
  if (m) {
    const noun = m[1].trim();
    const slot = slotForNoun(noun);
    let value = cleanValue(m[2]);
    if (slot === "name") value = smartCase(value);
    else if (["location", "origin", "school", "company", "major"].includes(slot)) value = smartCase(value);
    else if (slot === "email") value = extractEmail(value) ?? value;
    if (value) facts.push(makeFact(slot, value, { importance: importanceForSlot(slot) }));
    return facts;
  }

  m = text.match(/^my\s+(.+?)\s+(?:isn'?t|is not)\s+(.+?)(?:\s+anymore)?$/i);
  if (m) {
    const slot = slotForNoun(m[1]);
    const value = cleanValue(m[2]);
    facts.push(makeRemove(slot, value));
    return facts;
  }

  // Preferences.
  m = text.match(/^i\s+(?:used to|no longer)\s+(?:like|love|enjoy|prefer)\s+(.+)$/i);
  if (m) {
    const value = cleanValue(m[1]);
    facts.push(makeRemove(`preference:${normalizeKey(value)}`, value, { baseSlot: "preference" }));
    return facts;
  }

  m = text.match(/^i\s+(?:don'?t|do not|never)\s+(?:really\s+)?(?:like|love|enjoy|prefer)\s+(.+?)(?:\s+anymore)?$/i);
  if (m) {
    const value = cleanValue(m[1]);
    if (/anymore$/i.test(text)) {
      facts.push(makeRemove(`preference:${normalizeKey(value)}`, value, { baseSlot: "preference" }));
    } else {
      facts.push(makeFact(`preference:${normalizeKey(value)}`, value, { baseSlot: "preference", kind: "preference", polarity: "dislike", importance: 0.55 }));
    }
    return facts;
  }

  m = text.match(/^i\s+(?:really\s+|absolutely\s+|totally\s+|kinda\s+|kind of\s+|quite\s+)?(?:hate|dislike|can'?t stand|avoid)\s+(.+)$/i);
  if (!m) m = text.match(/^i(?:'m| am)\s+not\s+(?:a fan of|into|keen on)\s+(.+)$/i);
  if (m) {
    const value = cleanValue(m[1]);
    facts.push(makeFact(`preference:${normalizeKey(value)}`, value, { baseSlot: "preference", kind: "preference", polarity: "dislike", importance: 0.55 }));
    return facts;
  }

  m = text.match(/^i\s+(?:really\s+|absolutely\s+|totally\s+|kinda\s+|kind of\s+|quite\s+|usually\s+|always\s+)?(?:like|love|enjoy|adore|prefer)\s+(.+)$/i);
  if (!m) m = text.match(/^i(?:'m| am)\s+(?:really\s+)?(?:into|a fan of)\s+(.+)$/i);
  if (m) {
    let value = cleanValue(m[1]);
    value = value.replace(/\s+(?:more than|over|rather than)\s+.+$/i, "").trim();
    if (value) {
      facts.push(makeFact(`preference:${normalizeKey(value)}`, value, { baseSlot: "preference", kind: "preference", polarity: "like", importance: 0.55 }));
    }
    return facts;
  }

  // Name heuristic must come after the explicit patterns above.
  m = text.match(/^i(?:'m| am)\s+(.+)$/i);
  if (m) {
    const candidate = m[1].trim();
    if (isNameCandidate(candidate)) {
      facts.push(makeFact("name", smartCase(cleanValue(candidate)), { importance: 0.85 }));
      return facts;
    }
  }

  // "I have X" generic.
  m = text.match(/^i\s+have\s+(.+)$/i);
  if (m) {
    const value = cleanValue(m[1]);
    const obj = value.replace(/^(?:a|an|the|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+/i, "");
    const key = normalizeKey(obj.split(/\s+/).slice(0, 3).join(" "));
    if (value && key) {
      facts.push(makeFact(`has:${key}`, value, { baseSlot: "has", importance: 0.55 }));
      return facts;
    }
  }

  if (TRANSIENT_PATTERNS.some((p) => p.test(text))) return [];

  if (opts.explicitRemember || /^(?:i\b|i'|my\b)/i.test(text)) {
    if (text.length >= 3) {
      facts.push(genericNoteDraft(text));
      return facts;
    }
  }

  return [];
}

function importanceForSlot(slot: string): number {
  if (["name", "location", "email", "phone", "allergy"].includes(slot) || slot.startsWith("allergy:")) return 0.8;
  if (["job", "company", "birthday", "timezone", "favorite"].includes(slot) || slot.startsWith("favorite_")) return 0.7;
  return 0.6;
}

export function parseClause(rawClause: string): ParsedClause {
  let raw = normalizeSpace(rawClause);
  if (!raw) return { kind: "ack" };

  // Forget first, so "forget my name" is never treated as a fact.
  const forgetMatchers = [FORGET_PREFIX, FORGET_WANT, DONT_REMEMBER, STOP_REMEMBER];
  for (const matcher of forgetMatchers) {
    const match = raw.match(matcher);
    if (match) {
      const target = extractForgetTargetText(match);
      return { kind: "forget", requests: parseForgetRequests(target) };
    }
  }

  const rememberMatch = raw.match(REMEMBER_PREFIX);
  if (SECRET_PATTERN.test(raw)) {
    return { kind: "secret" };
  }
  if (rememberMatch) {
    let inner = normalizeSpace(raw.slice(rememberMatch[0].length));
    inner = inner.replace(/^[:,]\s*/, "").replace(/^(?:this|that)\b\s*/i, "").replace(/^about\s+/i, "");
    if (!inner) return { kind: "ack" };
    if (/^to\s+/i.test(inner)) {
      const noteValue = inner.replace(/^to\s+/i, "").trim();
      const display = `You asked me to remember: ${noteValue}`;
      const fact = makeFact("note", display, {
        baseSlot: "note",
        display: display.endsWith(".") ? display : `${display}.`,
        importance: 0.45,
        extraTags: significantTokens(noteValue),
      });
      return { kind: "facts", facts: [fact] };
    }
    const facts = parseStatementFacts(inner, { explicitRemember: true });
    if (facts.length > 0) return { kind: "facts", facts };
    const noteValue = inner.replace(/^to\s+/i, "").trim();
    if (noteValue) {
      const display = `You asked me to remember: ${noteValue}`;
      const fact = makeFact("note", display, {
        baseSlot: "note",
        display: display.endsWith(".") ? display : `${display}.`,
        importance: 0.45,
        extraTags: significantTokens(noteValue),
      });
      return { kind: "facts", facts: [fact] };
    }
    return { kind: "ack" };
  }

  raw = addImpliedSubject(raw);
  const cleaned = stripPrefixes(raw);
  const lower = cleaned.toLowerCase();

  if (!cleaned) return { kind: "ack" };

  const isQuestion =
    /\?\s*$/.test(cleaned) ||
    /^(?:what|where|who|when|which|why|how|do|does|did|am|are|is|can|could|would|should|have|has|will|tell me|show me|list|summarize|remind me)\b/i.test(
      lower,
    );

  if (isQuestion) {
    return { kind: "question", question: cleaned };
  }

  const facts = parseStatementFacts(cleaned, { explicitRemember: false });
  if (facts.length > 0) return { kind: "facts", facts };

  if (ACK_PATTERNS.some((p) => p.test(cleaned))) {
    return { kind: "ack" };
  }

  return { kind: "ack" };
}
