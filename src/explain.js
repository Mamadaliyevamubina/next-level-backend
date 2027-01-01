import crypto from 'node:crypto';
import { query } from './db.js';
import { ready } from './aiKeys.js';
import { askAboutPictures } from './ai.js';
import { askFree, freeReady } from './freeAi.js';

// Why each option of a multiple-choice question is right or wrong, written once for a question and kept for everybody.
// Only the question is sent: nothing about the student. The mark never comes from here: it comes from the official key.
// A free AI writes it when the words of the question are enough. Free AIs cannot look at pictures, and the words of a
// table or diagram come out of the exam file mixed up, so those go to Claude with the picture. So does a question
// that the free AI cannot explain.
const FREE = ['groq', 'openrouter'];
const LETTERS = ['A', 'B', 'C', 'D'];
const CLAUDE_A_DAY = 300; // Claude is paid for: about a cent for each question, once
export const explainEnabled = () => ready('claude') || FREE.some(ready);
const needsPicture = (q) => q.figures?.length > 0 && /\||\b(diagram|graph|table|chart|map|picture|photo\w*|structures?|apparatus|circuit|curve|shown|shows|row)\b/i.test(`${q.context_note} ${q.prompt}`);

const SYSTEM = `You explain Cambridge multiple-choice questions to school students aged 14 to 18. You get one question and the correct letter from the official mark scheme.

For each option write one or two short sentences in simple English:
- For the correct option: why it is right.
- For each wrong option: the mistake or misunderstanding behind it. Never say or hint which option is correct there.

Work the question out yourself first. If the question needs a picture that you do not have, or you cannot see why the official letter is right, do not guess: set "ok" to false.

Reply with only one JSON object: {"ok": true, "A": "...", "B": "...", "C": "...", "D": "..."}`;

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['ok', ...LETTERS],
  properties: { ok: { type: 'boolean' }, ...Object.fromEntries(LETTERS.map((l) => [l, { type: 'string' }])) },
};

// The reply as { A, B, C, D }, or null when the AI says it cannot explain the official answer.
function read(reply, key) {
  if (reply.ok === false) return null;
  const why = Object.fromEntries(LETTERS.map((l) => [l, typeof reply[l] === 'string' ? reply[l].trim().slice(0, 500) : '']));
  if (LETTERS.some((l) => !why[l])) throw new Error('an option has no explanation');
  // A note on a wrong option must not give the answer away.
  const tells = new RegExp(`\\b(correct|right)\\b[^.]*\\b${key}\\b|\\b(option|answer)\\s+(is\\s+)?${key}\\b`);
  if (LETTERS.some((l) => l !== key && tells.test(why[l]))) throw new Error('a wrong option names the answer');
  return why;
}

const failed = new Map(); // question → when Claude's reply could not be used
let today = { day: '', n: 0 };
function claudeReady() {
  const day = new Date().toISOString().slice(0, 10);
  if (today.day !== day) today = { day, n: 0 };
  return ready('claude') && today.n < CLAUDE_A_DAY;
}

const working = new Map(); // question id → the request that is running, so a class does not ask twice
async function make(q, hash, free) {
  const key = q.final_answer.trim();
  const text = `${[q.context_note, q.prompt].filter(Boolean).join('\n\n').slice(0, 8000)}\n\nCorrect letter: ${key}`;
  const keep = async (why, by) => {
    await query(
      `INSERT INTO choice_explanations (question_id, hash, why) VALUES ($1, $2, $3)
       ON CONFLICT (question_id) DO UPDATE SET hash = EXCLUDED.hash, why = EXCLUDED.why, created_at = now()`, [q.id, hash[by], why && JSON.stringify(why)]);
    return why;
  };
  let unsure = false;
  for (const name of free ? FREE : []) {
    if (!freeReady(name)) continue;
    try {
      const why = read(await askFree(name, { system: SYSTEM, user: text, maxTokens: 4000 }), key);
      if (why) return await keep(why, 'free');
      unsure = true;
      break;
    } catch (e) {
      console.error(`Explanation from ${name}: ${e.message}`);
    }
  }
  if (claudeReady() && !resting(q)) {
    today.n += 1;
    try {
      return await keep(read(await askAboutPictures(SYSTEM, text, q.figures || [], SCHEMA), key), 'claude');
    } catch (e) {
      console.error(`Explanation from claude: ${e.message}`);
      failed.set(q.id, Date.now()); // not asked again for an hour, so a question that does not work cannot cost more and more
      return unsure ? keep(null, 'free') : null;
    }
  }
  return unsure ? keep(null, 'free') : null;
}

const resting = (q) => Date.now() - (failed.get(q.id) || 0) < 3_600_000;

// The explanation of one option, or null when there is none (yet). q: id, prompt, context_note, final_answer, figures, criteria.
export async function explain(q, letter) {
  const sha = (extra) => crypto.createHash('sha1').update(`${q.context_note}\n${q.prompt}\n${q.final_answer}${extra}`).digest('hex');
  const hash = { free: sha(''), claude: sha('\nwith pictures') };
  const picture = needsPicture(q);
  const { rows: [kept] } = await query('SELECT hash, why FROM choice_explanations WHERE question_id = $1 AND hash = ANY($2)', [q.id, Object.values(hash)]);
  let why = kept?.why;
  // A note by the free AI on a question with a picture was written without seeing it, so it is not used.
  if (picture && kept?.hash === hash.free) why = null;
  if (!why && kept?.hash !== hash.claude && ((claudeReady() && !resting(q)) || (!picture && !kept))) {
    if (!working.has(q.id)) working.set(q.id, make(q, hash, !picture && !kept).finally(() => working.delete(q.id)));
    why = await working.get(q.id);
  }
  if (why?.[letter]) return why[letter];
  // A teacher's own question comes with the reason for its answer (routes/uploads.js).
  const reason = letter === q.final_answer.trim() && /^[A-D][.):]?\s+(\S.{10,})$/s.exec(q.criteria?.[0]?.point || '')?.[1];
  return reason || null;
}
