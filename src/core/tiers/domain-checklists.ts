/**
 * Built-in checklists: the rules careful engineers apply to common kinds of
 * work, chosen by what the request mentions. No model call.
 *
 * They seed the unstated-requirements step (implied-requirements.ts): the
 * planner is shown the ones whose kind of work the request mentions and keeps
 * those this request implies. When that step's call is skipped, under a tight
 * cost cap, the matched rules go to the workers as the planner's notes
 * instead, below the request and never above it. A request in no listed kind
 * of work gets none.
 */

const CHECKLISTS: ReadonlyArray<{ kind: string; words: RegExp; rules: readonly string[] }> = [
  {
    kind: 'money',
    words: /\b(money|payments?|pay(ing|outs?)?|invoices?|expenses?|prices?|pricing|amounts?|currenc(y|ies)|billing|bills?|refunds?|balances?|totals?|costs?|budgets?|salar(y|ies)|wallets?|transactions?|checkout|cart)\b/,
    rules: [
      'Money is stored and added exactly (integer cents or decimals), never as floating point, and totals add up to the cent',
      'An amount that is negative, zero where a charge is meant, not a number, or has more decimals than the currency allows is refused',
      'A money amount is shown with exactly two decimals, or the currency\'s own number of them',
    ],
  },
  {
    kind: 'approvals and permissions',
    words: /\b(approv\w*|managers?|roles?|permissions?|admins?|owners?|access|authori[sz]\w*|reviewers?|sign[ -]?off)\b/,
    rules: [
      'Nobody approves, rejects, signs off or pays out their own item, also when their name is written with other capitals or spaces',
      'Someone without the right role or relationship is refused, and nothing changes',
      'An item that is already decided cannot be decided again',
      'People browsing items see only their own and those of the people they manage; a report or view the request asks for keeps the scope the request gives it',
    ],
  },
  {
    kind: 'accounts and sign-in',
    words: /\b(log ?in|sign ?(in|up)|passwords?|accounts?|users?|sessions?|tokens?|auth\w*)\b/,
    rules: [
      'A request without a known, signed-in user is refused',
      'Passwords are never stored or shown in plain text',
      'One user cannot read or change another user\'s data',
    ],
  },
  {
    kind: 'input people type',
    words: /\b(forms?|inputs?|enter(s|ed)?|types?|submit\w*|fields?|uploads?|imports?|csv|careless|validat\w*)\b/,
    rules: [
      'Required fields that are missing or blank are refused with a clear message; what the request names as part of a record is required unless it says otherwise',
      'Malformed input (wrong type, unreadable dates or numbers, broken JSON) is refused as a client error, never a crash',
      'Text is trimmed, and over-long input is refused rather than stored',
    ],
  },
  {
    kind: 'dates and scheduling',
    words: /\b(dates?|days?|deadlines?|schedul\w*|bookings?|appointments?|calendars?|monthly|weekly|reservations?|due)\b/,
    rules: [
      'A date that is not a real calendar date is refused',
      'A date that cannot be right for what it records (an expense or a past event in the future, an end before its start) is refused',
      'Months and periods include their first and last days, and nothing outside them',
    ],
  },
  {
    kind: 'stored data',
    words: /\b(databases?|stor(e|ed|age)|sav(e|ed|es)|persist\w*|sqlite|records?|history|restarts?|lost)\b/,
    rules: [
      'Everything saved is still there after a restart',
      'A change that fails part-way leaves nothing half-written',
    ],
  },
  {
    kind: 'web APIs',
    words: /\b(apis?|endpoints?|rest|http|json|routes?|requests?|responses?|webhooks?)\b/,
    rules: [
      'Responses use the status codes their meaning calls for: 201 for a create, 400 for bad input, 401 or 403 for who is not allowed, 404 for what is not there, 409 for a conflict',
      'Errors come back in the same format as every other response, with a message',
      'An unknown route or method is refused, never a server error',
    ],
  },
];

/**
 * Notes on the craft of making some kinds of thing, for every worker on a request that
 * asks for one, whatever the tier: unlike the checklists above they are not requirements
 * for the planner to keep or drop. They come from deliverables that met the request and
 * were still poor: a picture book whose cover hid the hero's face under a star, every page
 * the same scene, stories that ended "He learned that…", and the same "Pip" and magic seed
 * in two separate requests.
 */
const CRAFT_NOTES: ReadonlyArray<{ kind: string; words: RegExp; notes: readonly string[] }> = [
  {
    kind: 'stories',
    words: /(?<!\buser )\b(stor(y|ies)|tales?|fables?|fairy ?tales?|bedtime|picture ?books?|poems?|rhymes?|fiction|novels?)\b/,
    notes: [
      'Make the characters, names and premise fresh, not the first that come to mind (no stock names such as Pip, Luna or Milo, no magic seed that grows into a glowing flower), and different from one story to the next in a collection',
      'Let what happens show the lesson; do not end by stating the moral ("He learned that…")',
      'Write for the reader the request names; for young children, short sentences, concrete things, and sounds or repetition they can join in with',
    ],
  },
  {
    kind: 'visual documents',
    words: /\b(pdfs?|picture ?books?|illustrat\w*|posters?|flyers?|brochures?|leaflets?|booklets?|slides?|slide ?decks?|presentations?|infographics?|comics?)\b/,
    notes: [
      'Before you deliver, look at every page or picture you made (view_image, with page for a page of a PDF, or render the page to an image and look at that), and fix what is wrong: nothing covering a face or text, nothing cut off or overlapping, no page mostly empty, text large enough to read',
      'Each picture shows what its own page says happens; do not repeat one scene with small changes',
      'Where it needs pictures (a picture book, a story for children, a poster or flyer), make them with generate_image where you have it (one per page, medium quality is enough, the characters described the same way in every prompt), not with shapes drawn in code; a report or a form needs none',
      'Save the deliverable once, under one name: no copies under other names',
    ],
  },
];

/** The craft notes for the kinds of thing this request asks for (CRAFT_NOTES), as one list. */
export function craftNotes(request: string): string[] {
  const text = latestMessage(request).toLowerCase();
  return CRAFT_NOTES.filter((c) => c.words.test(text)).flatMap((c) => [...c.notes]);
}

/** The kinds of work this request mentions, each with its rules, in list order. */
export function checklistsFor(request: string): Array<{ kind: string; rules: readonly string[] }> {
  const text = request.toLowerCase();
  return CHECKLISTS.filter((c) => c.words.test(text)).map(({ kind, rules }) => ({ kind, rules }));
}

/** Every rule of the matched kinds, as one list. */
export function checklistRules(request: string): string[] {
  return checklistsFor(request).flatMap((c) => [...c.rules]);
}

/** A verb that asks for something to be made or changed. */
const BUILD_VERB = /\b(build|implement|create|develop|make|write|add|fix|set up|scaffold|code|program|generate|refactor|migrate)\b/i;
/** An opening that asks to understand rather than to make: a question or an explanation. */
const READ_ONLY_LEAD = /^\s*(?:please\s+)?(?:explain|describe|summari[sz]e|review|analy[sz]e|compare|tell me|walk me through|show me|list|what|why|who|when|where|which|how (?:does|do|is|are|can|to|would|should|did|much|many))\b/i;

/**
 * Whether the request asks for something to be built or changed, rather than
 * explained or researched: a build verb, and no opening that asks a question.
 * The checklists stand in for the unstated-requirements step only for such a
 * request. A question about a payments API has no requirements to meet.
 */
export function looksLikeBuildRequest(request: string): boolean {
  const latest = latestMessage(request);
  return BUILD_VERB.test(latest) && !READ_ONLY_LEAD.test(latest);
}

/**
 * The latest message of a request that carries earlier conversation before it
 * (cascade.ts buildContextualPrompt), else the whole request. What the run is
 * doing now: checklist topics and the build check both read only this, so an
 * earlier turn about payments puts no payment rules on a later, unrelated build.
 * A plain search, not a regex: \s* around newlines backtracks without bound on
 * a run of them (CodeQL).
 */
export function latestMessage(request: string): string {
  const marker = 'Latest user message:';
  const at = request.lastIndexOf(marker);
  return at >= 0 ? request.slice(at + marker.length) : request;
}

