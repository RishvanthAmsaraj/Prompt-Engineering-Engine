/**
 * Deterministic disfluency removal. Runs locally, before any LLM call.
 *
 * Why this is separate from the LLM stage
 * ---------------------------------------
 * Two of the reference projects in this space (caveman, headroom) both refuse
 * to touch user prompts, because measured semantic compression made answers
 * worse. So the safe work is done here, deterministically, where the only
 * permitted operation is deleting tokens that carry no information:
 *
 *   - filler sounds ("um", "uh", "er", "ah")
 *   - filler phrases ("like", "you know", "I mean", "sort of")
 *   - immediate word repetition ("the the", "I I think")
 *   - false starts and stutters ("I was— I was going")
 *   - collapsed whitespace
 *
 * Everything else is left alone. Technical terms, numbers, identifiers, code
 * spans, quoted text, and negations are never touched, because a rule that
 * could delete "not" or a version number is a rule that can change meaning.
 *
 * This module is the reason the tool is not a paraphraser: the LLM downstream
 * is instructed to preserve the extracted content verbatim, and `guard.js`
 * verifies it did.
 */

/** Pure filler sounds. Matched as whole words only. */
const FILLER_SOUNDS = new Set([
  'um', 'umm', 'uh', 'uhh', 'er', 'err', 'ah', 'ahh', 'eh', 'hmm', 'mm', 'mhm', 'uhhuh',
]);

/**
 * Filler phrases, longest first so "I mean to say" is consumed before "I mean".
 * Each is matched as a whole phrase, case-insensitively.
 */
const FILLER_PHRASES = [
  'you know what I mean',
  'at the end of the day',
  'if that makes sense',
  'does that make sense',
  'you know what',
  'I mean to say',
  'to be honest',
  'if you will',
  'you know',
  'I mean',
  'sort of',
  'kind of',
  'kinda',
  'sorta',
  'basically',
  'literally',
  'actually',
  'obviously',
  'like',
];

/**
 * Words that must never be removed even when they look like filler.
 * "like" is a comparison operator in code and SQL; the rest change meaning.
 */
const PROTECTED = new Set([
  'not', 'no', 'never', 'none', 'without', 'except', 'unless', 'but', 'however',
  'and', 'or', 'if', 'then', 'else', 'only', 'must', 'should', 'cannot', "can't",
]);

/**
 * Wrap protected regions in placeholders so no rule can see inside them.
 * Protected: fenced code, inline code, double/single quoted strings, and
 * anything that looks like a path, URL, flag, or version number.
 */
function shield(text) {
  const vault = [];
  const stash = (match) => {
    vault.push(match);
    return `\u0000${vault.length - 1}\u0000`;
  };

  let out = text;
  // Fenced code blocks first: they contain everything else.
  out = out.replace(/```[\s\S]*?```/g, stash);
  // Inline code.
  out = out.replace(/`[^`\n]+`/g, stash);
  // Quoted strings (keep the quotes; they carry meaning about literalness).
  out = out.replace(/"[^"\n]*"|'[^'\n]*'/g, stash);
  // URLs.
  out = out.replace(/https?:\/\/\S+/g, stash);
  // File paths and flags: /usr/bin, ./src, --dry-run, -v.
  out = out.replace(/(?:\.{0,2}\/)?[\w.-]+\/[\w./-]+|--?[a-zA-Z][\w-]*/g, stash);
  // Version numbers and semver.
  out = out.replace(/\bv?\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?\b/g, stash);
  return { text: out, vault };
}

/** Restore shielded regions. */
function unshield(text, vault) {
  return text.replace(/\u0000(\d+)\u0000/g, (_m, i) => vault[Number(i)]);
}

/**
 * Remove filler sounds and phrases.
 * Operates on shielded text so code and identifiers are safe.
 */
function stripFillers(text) {
  let out = text;

  for (const phrase of FILLER_PHRASES) {
    // Whole-phrase match only, and never when it is a protected word.
    if (PROTECTED.has(phrase.toLowerCase())) continue;
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // "like" is filler only when it is not a comparison. "runs like Docker" and
    // "behave like a browser" are content, so the replacement is decided from
    // the text following the match, inside the regex, where the offset is
    // correct. An earlier version searched the mutated string with indexOf and
    // silently deleted real comparisons.
    const re = new RegExp(
      `(^|[\\s,;.!?])(${escaped})(?=[\\s,;.!?]|$)`,
      'gi'
    );
    out = out.replace(re, (m, lead, word, offset, whole) => {
      if (word.toLowerCase() === 'like') {
        const after = whole.slice(offset + m.length, offset + m.length + 60);
        // A noun phrase follows -> it is a comparison. Keep it.
        if (/^\s*(?:a|an|the|this|that|these|those|my|your|our|their|its|it)\b/i.test(after)) return m;
        // A capitalized noun or identifier follows -> also a comparison.
        // Subject pronouns are excluded: "like I want" is the discourse filler,
        // not a comparison with something named I.
        if (/^\s*(?:I|I'm|I'll|I've|I'd|we|they|he|she|you|there|it)\b/.test(after)) return lead;
        if (/^\s*(?:[A-Z][\w.-]*|[a-z]+[A-Z]\w*|`[^`]+`)/.test(after)) return m;
      }
      return lead;
    });
  }

  out = out.replace(/(^|[\s,;.!?])([A-Za-z]+)(?=[\s,;.!?]|$)/g, (m, lead, word) =>
    FILLER_SOUNDS.has(word.toLowerCase()) ? lead : m
  );

  return out;
}

/**
 * Collapse immediate word repetition: "the the" -> "the", "I I" -> "I".
 * Only adjacent duplicates, so intentional repetition across a sentence
 * ("very very") survives as-is only if separated; this targets stutter.
 */
function collapseRepeats(text) {
  // Same word twice in a row, case-insensitive, preserving the first casing.
  return text.replace(/\b(\w+)(\s+)\1\b/gi, (m, word, gap) => {
    // Numbers repeated deliberately ("5 5") are rare but could be data.
    if (/^\d+$/.test(word)) return m;
    return word;
  });
}

/**
 * Remove false starts: a short abandoned fragment followed by a dash or
 * ellipsis and then a restart. Conservative: only when the fragment is short,
 * because a long clause before a dash is often deliberate asides.
 */
function stripFalseStarts(text) {
  return text.replace(
    /\b([A-Za-z][\w']{0,20}(?:\s+[A-Za-z][\w']{0,20}){0,3})\s*(?:--|—|\.{2,})\s*/g,
    (m, fragment) => {
      // Keep it if it reads like a deliberate aside rather than a false start.
      const words = fragment.trim().split(/\s+/).length;
      if (words > 4) return m;
      // Keep if the fragment ends in a connector that implies continuation.
      if (/\b(?:and|or|but|because|so|that|which)$/i.test(fragment.trim())) return m;
      return '';
    }
  );
}

/** Normalize whitespace without touching line structure entirely. */
function tidy(text) {
  return text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,;.!?])/g, '$1')
    .replace(/([,;.!?]){2,}/g, '$1')
    .replace(/^\s+|\s+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Strip disfluencies from raw dictated or stream-of-consciousness text.
 *
 * @param {string} raw
 * @returns {{ text: string, removed: number, ratio: number }}
 *   `removed` is the character count removed; `ratio` is the fraction kept.
 */
export function prune(raw) {
  const input = String(raw ?? '');
  // Nothing to compile. Returning '' (not the original) keeps the caller's
  // "is there anything to do" check simple and avoids writing whitespace back.
  if (!input.trim()) return { text: '', removed: 0, ratio: 1 };

  const { text: shielded, vault } = shield(input);
  let out = shielded;
  out = stripFalseStarts(out);
  out = stripFillers(out);
  out = collapseRepeats(out);
  out = tidy(out);
  out = unshield(out, vault);

  const removed = Math.max(0, input.length - out.length);
  return {
    text: out,
    removed,
    ratio: input.length ? out.length / input.length : 1,
  };
}

/**
 * Extract the content tokens that must survive any rewrite.
 * Used by guard.js to verify the LLM did not drop or invent information.
 *
 * @param {string} text
 * @returns {Set<string>} lowercase content tokens
 */
export function contentTokens(text) {
  const { text: shielded, vault } = shield(String(text ?? ''));
  const stop = new Set([
    'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
    'do', 'does', 'did', 'have', 'has', 'had', 'to', 'of', 'in', 'on', 'at',
    'for', 'with', 'by', 'from', 'as', 'it', 'its', 'this', 'that', 'these',
    'those', 'i', 'you', 'we', 'they', 'he', 'she', 'my', 'your', 'our',
    'me', 'us', 'them', 'him', 'her', 'and', 'or', 'but', 'so', 'if', 'then',
    'can', 'could', 'would', 'should', 'will', 'just', 'want', 'need', 'please',
    'make', 'let', 'get', 'got', 'going', 'gonna', 'wanna',
    // Filler is not content: requiring it to survive would reject every
    // correct rewrite that removed it.
    ...FILLER_SOUNDS,
    ...FILLER_PHRASES.flatMap((p) => p.toLowerCase().split(/\s+/)),
    // Words that carry no requirement on their own. Found by running the live
    // model path: a correct compression of "it needs rate limiting too" dropped
    // "needs" and "too", and the guard rejected the whole rewrite for it.
    // Inflections matter: "need" was already listed, "needs" was not.
    ...[
      // Generic action verbs. "build a login page" and "create a login page"
      // state the same requirement; the requirement is the login page. Without
      // these the guard measured wording rather than requirements and rejected
      // correct rewrites.
      'build', 'builds', 'building', 'built', 'create', 'creates', 'creating',
      'created', 'make', 'makes', 'making', 'made', 'add', 'adds', 'adding',
      'added', 'write', 'writes', 'writing', 'wrote', 'implement', 'implements',
      'implementing', 'implemented', 'develop', 'develops', 'developing',
      'produce', 'produces', 'producing', 'generate', 'generates', 'generating',
      'needs', 'needed', 'needing', 'wants', 'wanted', 'wanting',
      'too', 'also', 'very', 'really', 'quite', 'pretty', 'fairly',
      'extremely', 'definitely', 'certainly', 'probably', 'maybe', 'perhaps',
      'seems', 'seem', 'looks', 'look', 'works', 'work', 'working',
      'doing', 'making', 'getting', 'putting', 'taking', 'having',
      'thing', 'things', 'way', 'ways', 'stuff', 'something', 'anything',
      'everything', 'someone', 'anyone', 'there', 'here', 'now', 'then',
      'still', 'already', 'always', 'often', 'sometimes',
    ],
  ]);

  const tokens = new Set();
  const add = (t) => {
    const clean = t.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, '');
    if (clean.length > 1 && !stop.has(clean)) tokens.add(clean);
  };

  for (const m of shielded.matchAll(/[A-Za-z0-9][\w.'-]*/g)) add(m[0]);
  // Shielded regions are opaque to the rules but must still be tracked.
  for (const v of vault) {
    for (const m of String(v).matchAll(/[A-Za-z0-9][\w.'-]*/g)) add(m[0]);
  }
  return tokens;
}
