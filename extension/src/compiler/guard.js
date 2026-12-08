/**
 * Information-preservation guard.
 *
 * The central risk in this product is not a bad rewrite, it is a rewrite that
 * silently drops a requirement or invents one. The reference projects in this
 * space avoid that risk by refusing to touch prompts at all. This module takes
 * the other approach: allow the rewrite, then verify it.
 *
 * Two checks, both mechanical:
 *
 *   1. **No dropped content.** Every content token in the pruned input must
 *      still appear in the output. A dropped token means a requirement was
 *      lost, so the rewrite is rejected.
 *   2. **No invented specifics.** The output may not introduce identifiers,
 *      numbers, versions, paths, or URLs that were absent from the input. New
 *      structural words (headings, "Constraints", "Acceptance") are fine;
 *      new *facts* are not.
 *
 * On failure the caller falls back to the deterministic prune result, which is
 * always safe. So the worst case is a less polished prompt, never a wrong one.
 */

import { contentTokens } from './prune.js';

/**
 * PromptForge's own section tags and headings.
 *
 * Without these the guard flagged `output_format`, `acceptance_criteria` and
 * `final_instruction` as invented identifiers, because the snake_case shape
 * matches a real identifier. They are this tool's scaffolding, not invented
 * facts, so they are allowlisted by name.
 */
const STRUCTURAL_TAGS = new Set([
  'role', 'context', 'objective', 'approach', 'constraints', 'parameters',
  'output_format', 'output', 'format', 'examples', 'example', 'input',
  'acceptance_criteria', 'acceptance', 'criteria', 'final_instruction',
  'instructions', 'task', 'step', 'steps', 'open_question',
  // Heading forms, in case a model emits them as words.
  'outputformat', 'acceptancecriteria', 'finalinstruction', 'openquestion',
]);

/** Structural vocabulary the compiler is allowed to add. */
const ALLOWED_ADDITIONS = new Set([
  ...STRUCTURAL_TAGS,
  'task', 'goal', 'objective', 'context', 'constraints', 'constraint', 'inputs',
  'outputs', 'output', 'input', 'acceptance', 'criteria', 'deliverable',
  'deliverables', 'requirements', 'requirement', 'steps', 'step', 'notes',
  'note', 'verify', 'verification', 'expected', 'result', 'results', 'summary',
  'scope', 'assumptions', 'edge', 'cases', 'case', 'do', 'not', 'must', 'should',
  'ensure', 'avoid', 'preserve', 'keep', 'use', 'using', 'format', 'response',
  'answer', 'code', 'file', 'files', 'function', 'class', 'module', 'test',
  'tests', 'error', 'errors', 'handle', 'return', 'returns', 'given', 'when',
  'then', 'only', 'also', 'any', 'all', 'each', 'per', 'via', 'with', 'without',
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'is', 'are',
  'be', 'as', 'by', 'from', 'that', 'this', 'it', 'its', 'user', 'model',
  'target', 'language', 'framework', 'library', 'version', 'api', 'data',
  'implement', 'implementation', 'create', 'build', 'write', 'add', 'update',
  'fix', 'refactor', 'debug', 'explain', 'describe', 'list', 'provide',
]);

/**
 * Patterns that look like a concrete fact. If the output contains one that the
 * input did not, the model invented a specific.
 */
const SPECIFIC_PATTERNS = [
  /https?:\/\/\S+/g, // URLs
  /\bv?\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?\b/g, // versions
  /(?:^|[\s(])(?:\.{0,2}\/)?[\w.-]+\/[\w./-]+/g, // paths
  // CLI flags. The lookbehind is load-bearing: without it "rate-limiting"
  // matched as the flag "-limiting", and a correct rewrite was rejected for
  // inventing it. A flag must start a token, not continue one.
  /(?<![\w-])--?[a-zA-Z][\w-]*/g,
  /\b\d{2,}\b/g, // multi-digit numbers
];

/**
 * Check a rewrite for dropped or invented information.
 *
 * @param {string} pruned   the deterministic prune result (ground truth)
 * @param {string} output   the LLM's rewrite
 * @returns {{ok: boolean, dropped: string[], invented: string[], reason: string}}
 */
export function verifyRewrite(pruned, output) {
  const inText = String(pruned ?? '');
  const outText = String(output ?? '');

  if (!outText.trim()) {
    return { ok: false, dropped: [], invented: [], reason: 'empty output' };
  }

  // Ordered-list markers are formatting, not facts. A numbered Approach
  // section legitimately contains "10.", "11.", "12.", and neither the
  // number scan nor the token scan should treat those as invented values.
  // Stripped once here and used by every check below.
  const stripMarkers = (s) => s.replace(/^[ 	]*\d{1,3}[.)][ 	]/gm, '');
  const inScan = stripMarkers(inText);
  const outScan = stripMarkers(outText);

  // --- 1. Nothing dropped -------------------------------------------------
  const inTokens = contentTokens(inScan);
  const outTokens = contentTokens(outScan);
  const dropped = [];
  for (const t of inTokens) {
    if (!outTokens.has(t)) dropped.push(t);
  }

  // --- 2. Nothing invented ------------------------------------------------
  const invented = [];
  for (const pattern of SPECIFIC_PATTERNS) {
    const inMatches = new Set((inScan.match(pattern) || []).map((s) => s.trim()));
    const outMatches = outScan.match(pattern) || [];
    for (const m of outMatches) {
      const clean = m.trim();
      if (clean && !inMatches.has(clean) && !ALLOWED_ADDITIONS.has(clean.toLowerCase())) {
        invented.push(clean);
      }
    }
  }

  // Token-level invention: a token in the output that was not in the input.
  //
  // Only flag tokens that read as an identifier, not ordinary English. A
  // rewrite is allowed to add connective and structural words ("dependencies",
  // "renders", "acceptance"); flagging those rejected correct rewrites.
  // Identifier shapes are the dangerous ones:
  //   - mixedCase or internal capitals (fetchUser, useState)
  //   - contains a digit (auth0, s3, base64)
  //   - snake_case or dotted (user_id, os.path)
  //   - all-caps acronyms of 2+ chars (AWS, SQL) unless already present
  //   - known package-name shapes: lowercase with no vowels and length > 5
  //     (bcrypt, pytest) is NOT used, because it would flag real English.
  for (const t of outTokens) {
    if (inTokens.has(t) || ALLOWED_ADDITIONS.has(t)) continue;
    const isIdentifier =
      /[a-z][A-Z]/.test(t) || // camelCase / PascalCase
      /\d/.test(t) || // contains a digit
      /[_.]/.test(t) || // snake_case or dotted
      (/^[A-Z]{2,}$/.test(t) && !inText.toUpperCase().includes(t)); // new acronym
    if (isIdentifier) invented.push(t);
  }

  const unique = (arr) => [...new Set(arr)];
  const droppedU = unique(dropped);
  const inventedU = unique(invented);

  let reason = 'ok';
  if (droppedU.length && inventedU.length) reason = 'dropped and invented content';
  else if (droppedU.length) reason = `dropped ${droppedU.length} content token(s)`;
  else if (inventedU.length) reason = `invented ${inventedU.length} specific(s)`;

  return { ok: !droppedU.length && !inventedU.length, dropped: droppedU, invented: inventedU, reason };
}

/**
 * Decide what to actually ship to the user.
 *
 * Falls back to the deterministic prune when the LLM output fails verification.
 * The fallback is always safe: it only removed filler.
 *
 * @param {string} pruned
 * @param {string} output
 * @returns {{text: string, verified: boolean, detail: object}}
 */
export function selectResult(pruned, output) {
  const check = verifyRewrite(pruned, output);
  if (check.ok) return { text: output, verified: true, detail: check };
  return { text: pruned, verified: false, detail: check };
}
