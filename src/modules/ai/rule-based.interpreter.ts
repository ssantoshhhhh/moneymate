import { findAmounts } from '../../shared/utils/amounts.js';
import { emptyInterpretation, type AiInterpretation } from './ai.contract.js';
import type { InterpretInput } from './ai.provider.js';
import { INTENT_DETECTORS, type Message } from './rules/intent-detectors.js';
import { QUESTION_START } from './rules/text-features.js';
import { transactionsFrom } from './rules/transactions.js';

export { MAX_LIST_ITEMS } from './rules/transactions.js';

/**
 * Deterministic, rule-based interpreter with the same output contract as the
 * LLM: the production default (AI_PROVIDER=rules) and the degraded-mode
 * fallback when an LLM is configured but unavailable. It favours asking over
 * guessing: anything it is unsure about is flagged for confirmation.
 *
 * Intent detectors (rules/intent-detectors.ts) are tried in order; a message
 * none of them claims is read as one or more transactions (rules/transactions.ts).
 */
export function interpretRuleBased(input: InterpretInput): AiInterpretation {
  const m = prepare(input);
  for (const detect of INTENT_DETECTORS) {
    const found = detect(m);
    if (found) return found;
  }
  return transactionsFrom(input, m.text, m.r);
}

function prepare(input: InterpretInput): Message {
  // A pending clarification is answered by re-reading the original request
  // together with the answer ("spent on petrol" + "500").
  const draft = input.pending?.draft;
  const original =
    typeof draft === 'object' && draft !== null ? String((draft as { text?: unknown }).text ?? '') : '';
  const text = (original ? `${original} ${input.text}` : input.text).trim();
  const t = text.toLowerCase().replace(/\s+/g, ' ').trim();
  return {
    input,
    text,
    t,
    amounts: findAmounts(text),
    isQuestion: QUESTION_START.test(t) || t.endsWith('?'),
    r: emptyInterpretation(),
  };
}
