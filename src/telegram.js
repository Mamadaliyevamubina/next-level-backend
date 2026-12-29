import crypto from 'node:crypto';
import { query } from './db.js';

// The Telegram bot for website requests. Anyone can write to it; each message becomes a request that waits until the
// super admin approves it, in Telegram or on the Website requests page. Approving only puts it on the list of things
// to build: nothing people write here can change the website or run anything.
//
// The server asks Telegram for new messages (long polling), so there is no public address to protect.
const API = process.env.TELEGRAM_API || 'https://api.telegram.org';
const MAX_LENGTH = 1000;
const PER_DAY = 5; // requests per person
const MAX_WAITING = 100; // requests nobody has looked at yet
const LINK_MINUTES = 15;

// The token controls the bot, so the database only holds it encrypted, with a key made from JWT_SECRET.
const key = () => crypto.createHash('sha256').update(`telegram:${process.env.JWT_SECRET}`).digest();
function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
function decrypt(stored) {
  const b = Buffer.from(stored, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}
const hash = (code) => crypto.createHash('sha256').update(code).digest('hex');

// Errors never include the address, because the token is part of it.
async function call(token, method, body = {}, signal = AbortSignal.timeout(15000)) {
  let res;
  try {
    res = await fetch(`${API}/bot${token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  } catch {
    throw Object.assign(new Error('Telegram could not be reached.'), { code: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw Object.assign(new Error(data.description || `Telegram answered ${res.status}`), { code: res.status });
  return data.result;
}

const loadBot = async () => (await query('SELECT * FROM telegram_bot WHERE id = 1')).rows[0];
// A person who blocked the bot cannot be written to: that must not stop anything else.
async function say(token, chat, text, extra = {}) {
  await call(token, 'sendMessage', { chat_id: Number(chat), text, ...extra }).catch((e) => console.error(`Telegram message not sent: ${e.message}`));
}

/* ---------- What the bot answers ---------- */

const HELP = `Hello! Tell us what you would like changed or added on next-level.uz.

Write it in one message. The school looks at every request, and you get a message here with the answer.

The school sees your Telegram name and what you write. Please do not send passwords, PINs or DIS numbers.`;
const ANSWERS = {
  approved: 'was approved. It will be built, and you get a message when it is on the website.',
  rejected: 'was not accepted this time. Thank you for the idea.',
  done: 'is ready. You can see it on next-level.uz.',
};
const quote = (text) => `“${text.length > 80 ? `${text.slice(0, 80)}…` : text}”`;
const buttons = (id) => ({ inline_keyboard: [
  [{ text: 'Approve', callback_data: `approved:${id}` }, { text: 'Reject', callback_data: `rejected:${id}` }],
  [{ text: 'Reject and block this person', callback_data: `block:${id}` }],
] });

async function onMessage(bot, token, update) {
  const m = update.message;
  if (m?.chat?.type !== 'private') return;
  const chat = m.chat.id;
  const text = (m.text || '').replaceAll('\u0000', '').trim();

  const code = text.match(/^\/start ([\w-]{20,64})$/)?.[1];
  if (code) {
    const { rowCount } = await query(
      'UPDATE telegram_bot SET owner_chat = $1, link_hash = NULL, link_expires = NULL WHERE id = 1 AND link_hash = $2 AND link_expires > now()',
      [chat, hash(code)]);
    return say(token, chat, rowCount ? 'Connected. New website requests come to you here, with buttons to approve or reject them.' : 'This link is old or already used. Make a new one on the Website requests page.');
  }
  if ((await query('SELECT 1 FROM telegram_blocked WHERE chat_id = $1', [chat])).rowCount) return;
  if (text.startsWith('/')) return say(token, chat, HELP);
  if (!text) return say(token, chat, 'Please write your request in words. Pictures and voice messages cannot be read here.');
  if (text.length < 5) return say(token, chat, 'Please write a little more, so we understand what you would like.');
  if (text.length > MAX_LENGTH) return say(token, chat, `Please make it shorter: at most ${MAX_LENGTH} characters.`);

  const owner = String(bot.owner_chat) === String(chat);
  if (!owner) {
    const { rows: [n] } = await query(
      `SELECT count(*) FILTER (WHERE chat_id = $1 AND created_at > now() - interval '1 day')::int AS mine,
              count(*) FILTER (WHERE status = 'new')::int AS waiting FROM change_requests`, [chat]);
    if (n.mine >= PER_DAY) return say(token, chat, `You have sent ${PER_DAY} requests today. Please write again tomorrow.`);
    if (n.waiting >= MAX_WAITING) return say(token, chat, 'There are many requests waiting right now. Please try again in a few days.');
  }
  const name = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(' ').replaceAll('\u0000', '').slice(0, 80);
  const sender = m.from?.username ? `${name} (@${m.from.username})`.trim() : name;
  // The same message can arrive twice after a restart: it is saved once.
  const { rows: [saved] } = await query(
    `INSERT INTO change_requests (update_id, chat_id, sender, body, status, decided_at)
     VALUES ($1, $2, $3, $4, $5::text, CASE WHEN $5::text = 'approved' THEN now() END) ON CONFLICT DO NOTHING RETURNING id`,
    [update.update_id, chat, sender, text, owner ? 'approved' : 'new']);
  if (!saved) return;
  if (owner) return say(token, chat, `Added to the approved list as request ${saved.id}.`);
  await say(token, chat, 'Thank you! Your request was sent to the school. You get a message here when there is an answer.');
  if (bot.owner_chat) await say(token, bot.owner_chat, `Website request ${saved.id}\nFrom: ${sender || 'no name'}\n\n${text}`, { reply_markup: buttons(saved.id) });
}

async function onButton(bot, token, press) {
  const answer = (text) => call(token, 'answerCallbackQuery', { callback_query_id: press.id, text }).catch(() => {});
  if (!bot.owner_chat || String(press.from?.id) !== String(bot.owner_chat)) return answer('Only the school can do this.');
  const [, action, id] = (press.data || '').match(/^(approved|rejected|block):(\d{1,9})$/) || [];
  if (!action) return answer('');
  const result = await decide(Number(id), action === 'block' ? 'rejected' : action, { block: action === 'block' });
  const word = result.error ? 'Already answered' : action === 'block' ? 'Rejected and blocked' : action === 'approved' ? 'Approved' : 'Rejected';
  await answer(word);
  if (press.message?.text) {
    await call(token, 'editMessageText', { chat_id: press.message.chat.id, message_id: press.message.message_id, text: `${press.message.text}\n\n${word}.` }).catch(() => {});
  }
}

// Answers a request and tells the person who asked. From: new → approved or rejected, approved → done or rejected,
// rejected → approved.
const BEFORE = { approved: ['new', 'rejected'], rejected: ['new', 'approved'], done: ['approved'] };
export async function decide(id, status, { block = false } = {}) {
  const { rows: [r] } = await query(
    'UPDATE change_requests SET status = $2, decided_at = now() WHERE id = $1 AND status = ANY($3) RETURNING id, chat_id, body',
    [id, status, BEFORE[status]]);
  if (!r) return { error: 'This request was already answered, or it does not exist.' };
  if (block) {
    await query('INSERT INTO telegram_blocked (chat_id) VALUES ($1) ON CONFLICT DO NOTHING', [r.chat_id]);
    return {};
  }
  const bot = await loadBot();
  if (bot && String(bot.owner_chat) !== String(r.chat_id)) await say(decrypt(bot.token_enc), r.chat_id, `Your request ${quote(r.body)} ${ANSWERS[status]}`);
  return {};
}

/* ---------- Settings, for the Website requests page ---------- */

let problem = ''; // why the bot is not working right now
export async function botStatus() {
  const bot = await loadBot();
  return bot ? { username: bot.username, linked: Boolean(bot.owner_chat), problem } : null;
}

export async function connectBot(token) {
  if (!/^\d{5,15}:[\w-]{30,60}$/.test(token)) return { error: 'This does not look like a bot token. Copy the whole line that BotFather sent you.' };
  let me;
  try {
    me = await call(token, 'getMe');
    await call(token, 'deleteWebhook'); // a bot used elsewhere before may still send its messages there
  } catch (e) {
    return { error: e.code === 401 || e.code === 404 ? 'Telegram does not accept this token. Copy it again from BotFather.' : e.message };
  }
  // The same bot with a new token keeps its approver; another bot starts afresh.
  await query(
    `INSERT INTO telegram_bot (id, token_enc, username) VALUES (1, $1, $2)
     ON CONFLICT (id) DO UPDATE SET token_enc = EXCLUDED.token_enc, username = EXCLUDED.username, link_hash = NULL,
       owner_chat = CASE WHEN telegram_bot.username = EXCLUDED.username THEN telegram_bot.owner_chat END,
       next_update = CASE WHEN telegram_bot.username = EXCLUDED.username THEN telegram_bot.next_update ELSE 0 END`,
    [encrypt(token), me.username]);
  wake();
  return {};
}
export async function disconnectBot() {
  await query('DELETE FROM telegram_bot');
  wake();
}
// A link that connects the Telegram account of whoever opens it first, for 15 minutes.
export async function approverLink() {
  const code = crypto.randomBytes(24).toString('base64url');
  const { rows: [bot] } = await query(
    `UPDATE telegram_bot SET link_hash = $1, link_expires = now() + $2 * interval '1 minute' WHERE id = 1 RETURNING username`, [hash(code), LINK_MINUTES]);
  return bot ? { url: `https://t.me/${bot.username}?start=${code}`, minutes: LINK_MINUTES } : { error: 'Connect the bot first.' };
}

/* ---------- Asking Telegram for new messages ---------- */

let waiting = new AbortController();
function wake() { waiting.abort(); }
const pause = (ms, signal) => new Promise((done) => {
  const t = setTimeout(done, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); done(); }, { once: true });
});

async function round(signal) {
  const bot = await loadBot();
  if (!bot) { problem = ''; return pause(60000, signal); }
  let token;
  try { token = decrypt(bot.token_enc); } catch { throw new Error('The saved token cannot be read any more. Enter it again.'); }
  const updates = await call(token, 'getUpdates', { offset: Number(bot.next_update), timeout: 25, allowed_updates: ['message', 'callback_query'] }, AbortSignal.any([signal, AbortSignal.timeout(40000)]));
  problem = '';
  for (const u of updates) {
    try {
      const now = await loadBot(); // the approver may have just been connected
      if (!now || now.token_enc !== bot.token_enc) return undefined;
      if (u.callback_query) await onButton(now, token, u.callback_query);
      else if (u.message) await onMessage(now, token, u);
    } catch (e) {
      console.error('Telegram bot, one message skipped:', e.message);
    }
    await query('UPDATE telegram_bot SET next_update = $1 WHERE id = 1 AND token_enc = $2', [u.update_id + 1, bot.token_enc]);
  }
  return undefined;
}

export async function runBot() {
  for (;;) {
    waiting = new AbortController();
    const { signal } = waiting;
    try {
      await round(signal);
    } catch (e) {
      if (!signal.aborted) {
        // 409: the old copy of the server is still running for a moment during an update.
        problem = e.code === 409 ? 'Another program is using this bot.' : e.code === 401 ? 'Telegram does not accept the token any more. Enter a new one.' : e.message;
        console.error(`Telegram bot: ${problem}`);
        await pause(15000, signal);
      }
    }
  }
}
