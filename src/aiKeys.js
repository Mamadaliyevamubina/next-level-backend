import { query } from './db.js';
import { decrypt, encrypt } from './secrets.js';

// The AI services and their keys. The super admin pastes a key on the "AI settings" page; it is saved encrypted and is
// never shown again. A key in the environment works too, and a saved key wins.
//
// claude      marks and analyses written answers (paid)
// groq        marks short, simple answers and explains multiple-choice questions (free plan)
// openrouter  explains multiple-choice questions when Groq has reached its free limit; it never gets student answers
//
// Google Gemini is left out on purpose: its terms do not allow apps that people under 18 are likely to use.
export const PROVIDERS = {
  claude: {
    env: 'ANTHROPIC_API_KEY', shape: /^sk-ant-(?!admin)[\w-]{20,}$/, model: () => process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-6',
    base: () => process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
  },
  groq: {
    env: 'GROQ_API_KEY', shape: /^gsk_\w{20,}$/, model: () => process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
    base: () => process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1', test: '/models',
  },
  openrouter: {
    env: 'OPENROUTER_API_KEY', shape: /^sk-or-[\w-]{20,}$/, model: () => process.env.OPENROUTER_MODEL || 'z-ai/glm-5.3:free',
    base: () => process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1', test: '/key',
  },
};
// Dollars for a million tokens in and out, for the estimate on the settings page.
const PRICE = { claude: [2, 10] };

const saved = new Map(); // provider → key
const problems = new Map(); // provider → { text, until }: the service refused the key, or there is no credit left

export const keyOf = (name) => saved.get(name) || (process.env[PROVIDERS[name].env] || '').trim();
const problemOf = (name) => {
  const p = problems.get(name);
  return p && p.until > Date.now() ? p.text : '';
};
export const ready = (name) => Boolean(keyOf(name)) && !problemOf(name);
// Stops using a service for half an hour; a new key starts it again at once.
export const reportProblem = (name, text) => problems.set(name, { text, until: Date.now() + 30 * 60_000 });

export async function loadKeys() {
  const { rows } = await query('SELECT provider, key_enc FROM ai_keys');
  saved.clear();
  for (const r of rows) {
    if (!PROVIDERS[r.provider]) continue;
    try { saved.set(r.provider, decrypt('ai', r.key_enc)); } catch { console.error(`The saved ${r.provider} key cannot be read any more. Enter it again.`); }
  }
}

// Asks the service whether it accepts the key. This is free and uses none of the daily limit.
async function refused(name, key) {
  const p = PROVIDERS[name];
  const [path, headers] = name === 'claude'
    ? [`/v1/models/${p.model()}`, { 'x-api-key': key, 'anthropic-version': '2023-06-01' }]
    : [p.test, { Authorization: `Bearer ${key}` }];
  try {
    const res = await fetch(p.base() + path, { headers, signal: AbortSignal.timeout(15000) });
    if (res.ok) return '';
    return res.status === 401 || res.status === 403 ? 'The service does not accept this key. Copy it again, or make a new one.' : `The service answered with error ${res.status}. Try again in a minute.`;
  } catch {
    return 'The service could not be reached. Try again in a minute.';
  }
}

export async function saveKey(name, key) {
  if (!PROVIDERS[name].shape.test(key)) return { error: 'This does not look like a key for this service. Copy the whole key.' };
  const error = await refused(name, key);
  if (error) return { error };
  await query('INSERT INTO ai_keys (provider, key_enc) VALUES ($1, $2) ON CONFLICT (provider) DO UPDATE SET key_enc = EXCLUDED.key_enc, saved_at = now()', [name, encrypt('ai', key)]);
  saved.set(name, key);
  problems.delete(name);
  return {};
}
export async function removeKey(name) {
  await query('DELETE FROM ai_keys WHERE provider = $1', [name]);
  saved.delete(name);
  problems.delete(name);
}

export function countUse(name, tokensIn = 0, tokensOut = 0) {
  query(
    `INSERT INTO ai_usage (month, provider, calls, tokens_in, tokens_out) VALUES (date_trunc('month', now()), $1, 1, $2, $3)
     ON CONFLICT (month, provider) DO UPDATE SET calls = ai_usage.calls + 1, tokens_in = ai_usage.tokens_in + EXCLUDED.tokens_in, tokens_out = ai_usage.tokens_out + EXCLUDED.tokens_out`,
    [name, tokensIn, tokensOut]).catch((e) => console.error('AI use not counted:', e.message));
}

export async function settings() {
  const { rows } = await query("SELECT * FROM ai_usage WHERE month = date_trunc('month', now())");
  return Object.keys(PROVIDERS).map((name) => {
    const use = rows.find((r) => r.provider === name);
    const price = PRICE[name];
    return {
      name, model: PROVIDERS[name].model(), connected: Boolean(keyOf(name)), problem: problemOf(name),
      from_host: !saved.has(name) && Boolean(keyOf(name)), calls: use?.calls || 0,
      cost: price && use ? Math.round((Number(use.tokens_in) * price[0] + Number(use.tokens_out) * price[1]) / 10_000) / 100 : null,
    };
  });
}
