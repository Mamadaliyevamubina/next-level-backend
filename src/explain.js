import crypto from 'node:crypto';
import { query } from './db.js';
import { ready } from './aiKeys.js';
import { askFree, freeReady } from './freeAi.js';

// Why each option of a multiple-choice question is right or wrong. A free AI writes this once for a question, and the
// answer is kept for everybody, because free plans allow few requests a day. Only the question is sent: nothing about
// the student. The mark never comes from here: it comes from the official key.
const FREE = ['groq', 'openrouter'];
const LETTERS = ['A', 'B', 'C', 'D'];
export const explainEnabled = () => FREE.some(ready);

const SYSTEM = `You explain Cambridge multiple-choice questions to school students aged 14 to 18. You get one question and the correct letter from the official mark scheme.

For each option write one or two short sentences in simple English:
- For the correct option: why it is right.
- For each wrong option: the mistake or misunderstanding behind it. Never say or hint which option is correct there.

If the question needs a picture that is not described in the text, or you cannot see why the official letter is right, do not guess: set "ok" to false.

Reply with only one JSON object: {"ok": true, "A": "...", "B": "...", "C": "...", "D": "..."}`;

async function ask(name, question, key) {
  const reply = await askFree(name, { system: SYSTEM, user: `${question}\n\nCorrect letter: ${key}`, maxTokens: 4000 });
  if (reply.ok === false) return null;
  const why = Object.fromEntries(LETTERS.map((l) => [l, typeof reply[l] === 'string' ? reply[l].trim().slice(0, 500) : '']));
  if (LETTERS.some((l) => !why[l])) throw new Error('an option has no explanation');
  // A note on a wrong option must not give the answer away.
  const tells = new RegExp(`\\b(correct|right)\\b[^.]*\\b${key}\\b|\\b(option|answer)\\s+(is\\s+)?${key}\\b`);
  if (LETTERS.some((l) => l !== key && tells.test(why[l]))) throw new Error('a wrong option names the answer');
  return why;
}

const working = new Map(); // question id → the request that is running, so a class does not ask twice
async function make(q, hash) {
  const text = [q.context_note, q.prompt].filter(Boolean).join('\n\n').slice(0, 8000);
  for (const name of FREE) {
    if (!freeReady(name)) continue;
    try {
      const why = await ask(name, text, q.final_answer.trim());
      await query(
        `INSERT INTO choice_explanations (question_id, hash, why) VALUES ($1, $2, $3)
         ON CONFLICT (question_id) DO UPDATE SET hash = EXCLUDED.hash, why = EXCLUDED.why, created_at = now()`, [q.id, hash, why && JSON.stringify(why)]);
      return why;
    } catch (e) {
      console.error(`Explanation from ${name}: ${e.message}`);
    }
  }
  return null;
}

// The explanation of one option, or null when there is none (yet). q: id, prompt, context_note, final_answer.
export async function explain(q, letter) {
  const hash = crypto.createHash('sha1').update(`${q.context_note}\n${q.prompt}\n${q.final_answer}`).digest('hex');
  const { rows: [kept] } = await query('SELECT why FROM choice_explanations WHERE question_id = $1 AND hash = $2', [q.id, hash]);
  if (kept) return kept.why?.[letter] || null;
  if (!working.has(q.id)) working.set(q.id, make(q, hash).finally(() => working.delete(q.id)));
  return (await working.get(q.id))?.[letter] || null;
}
