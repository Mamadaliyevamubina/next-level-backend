import { PROVIDERS, countUse, keyOf, ready, reportProblem } from './aiKeys.js';

// One question to a free AI service (Groq or OpenRouter) → the JSON object it replies with. Used for the explanations
// of multiple choice (src/explain.js) and for marking short answers (src/ai.js).
// Free plans allow few requests (Groq: 10 a minute and 100 a day for the whole school), so a service that says "too
// many" rests for as long as it asks, and the caller goes on to the next service.
const resting = new Map(); // service → when it may be tried again
export const freeReady = (name) => ready(name) && (resting.get(name) || 0) <= Date.now();

// schema makes Groq keep to that exact shape; without it any JSON object may come back.
export async function askFree(name, { system, user, maxTokens, schema, timeout = 30_000 }) {
  const p = PROVIDERS[name];
  const res = await fetch(`${p.base()}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${keyOf(name)}` },
    body: JSON.stringify({
      model: p.model(), max_tokens: maxTokens,
      response_format: schema ? { type: 'json_schema', json_schema: { name: 'reply', strict: true, schema } } : { type: 'json_object' },
      // Free models on OpenRouter come and go: these are tried when the first one is gone or busy.
      ...(name === 'groq' ? { reasoning_effort: 'medium' } : { models: [p.model(), 'nvidia/nemotron-3.5-super-vl:free', '~z-ai/glm-latest:free'] }),
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }),
    signal: AbortSignal.timeout(timeout),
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
  return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
}
