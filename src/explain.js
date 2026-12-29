import crypto from 'node:crypto';
import { query } from './db.js';
import { PROVIDERS, countUse, keyOf, ready, reportProblem } from './aiKeys.js';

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

const resting = new Map(); // service → when it may be tried again
async function ask(name, question, key) {
  const p = PROVIDERS[name];
  const res = await fetch(`${p.base()}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${keyOf(name)}` },
    body: JSON.stringify({
      model: p.model(), max_tokens: 4000, response_format: { type: 'json_object' },
      // Free models on OpenRouter come and go: these are tried when the first one is gone or busy.
      ...(name === 'groq' ? { reasoning_effort: 'medium' } : { models: [p.model(), 'nvidia/nemotron-3.5-super-vl:free', '~z-ai/glm-latest:free'] }),
      messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: `${question}\n\nCorrect letter: ${key}` }],
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    const wait = Number(res.headers.get('retry-after'));
    if (res.status === 401 || res.status === 403) reportProblem(name, 'The service does not accept the key any more. Enter a new one.');
    else if (res.status === 429) resting.set(name, Date.now() + (wait > 0 ? wait * 1000 : 60_000));
    throw new Error(`HTTP ${res.status}`);
  }
  const data = await res.json();
  countUse(name, data.usage?.prompt_tokens, data.usage?.completion_tokens);
  const text = data.choices?.[0]?.message?.content || '';
  const reply = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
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
    if (!ready(name) || (resting.get(name) || 0) > Date.now()) continue;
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
