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
      'Nobody approves or signs off their own item',
      'Someone without the right role or relationship is refused, and nothing changes',
      'An item that is already decided cannot be decided again',
      'People see only what they are allowed to see: their own items, and those of the people they manage',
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
      'Required fields that are missing or blank are refused with a clear message',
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

/** The kinds of work this request mentions, each with its rules, in list order. */
export function checklistsFor(request: string): Array<{ kind: string; rules: readonly string[] }> {
  const text = request.toLowerCase();
  return CHECKLISTS.filter((c) => c.words.test(text)).map(({ kind, rules }) => ({ kind, rules }));
}

/** Every rule of the matched kinds, as one list. */
export function checklistRules(request: string): string[] {
  return checklistsFor(request).flatMap((c) => [...c.rules]);
}
