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
async function say(token, chat, message) {
  return call(token, 'sendMessage', { chat_id: Number(chat), ...message }).catch((e) => { console.error(`Telegram message not sent: ${e.message}`); return null; });
}

/* ---------- What the bot writes ---------- */

const HELP = `Hello! Tell us what you would like changed or added on next-level.uz.

1. Write it here in one message, for example: “Add more Physics questions about waves”.
2. The school reads it and approves it or not. Sometimes you get a question first.
3. You get a message here with the answer, and another one when it is on the website.

The school sees your Telegram name and what you write. Please do not send passwords, PINs or DIS numbers.`;
const OWNER_HELP = `You approve the website requests.

• New requests come here with buttons.
• “Waiting” shows what still needs your answer.
• “To build” shows what you approved. Press “It is on the website” when it is finished, and the person gets a message.
• Anything else you write here goes straight onto the “To build” list.`;
const ANSWERS = {
  approved: 'was approved. It will be built, and you get a message when it is on the website.',
  rejected: 'was not accepted this time. Thank you for the idea.',
  done: 'is ready. You can see it on next-level.uz.',
};
const STATE = { new: 'waiting for an answer', approved: 'approved, being built', rejected: 'not accepted', done: 'on the website', cancelled: 'taken back' };
const CARD_STATE = { new: '', approved: 'Approved: to build', rejected: 'Rejected', done: 'Done: on the website', cancelled: 'Taken back by the person' };
const GREETING = /^(hi|hey|hello|hello there|salom|assalomu alaykum|privet|привет|салом|здравствуйте|thanks|thank you|rahmat|спасибо|ok|okay|test)[\s!.?]*$/i;
const ASK = 'Your question about request';

const shorten = (text, max = 80) => (text.length > max ? `${text.slice(0, max)}…` : text);
const quote = (text) => `“${shorten(text)}”`;
const isOwner = (bot, id) => Boolean(bot.owner_chat) && String(bot.owner_chat) === String(id);
const menu = (owner) => ({ reply_markup: { keyboard: [(owner ? ['Waiting', 'To build', 'Help'] : ['My requests', 'Help']).map((text) => ({ text }))], resize_keyboard: true, is_persistent: true } });

// The approver's message about one request. It always shows how the request stands now, with the buttons that fit.
function card(bot, r) {
  const b = (text, action) => ({ text, callback_data: `${action}:${r.id}` });
  const own = isOwner(bot, r.chat_id);
  const rows = {
    new: [[b('Approve', 'approved'), b('Reject', 'rejected')], [b('Ask a question', 'ask')], [b('Reject and block this person', 'block')]],
    approved: [[b('It is on the website', 'done')], [b(own ? 'Remove from the list' : 'Reject', 'rejected')]],
    rejected: [[b('Approve after all', 'approved')]],
  }[r.status] || [];
  const state = r.status === 'new' && r.question ? `You asked: ${r.question}` : CARD_STATE[r.status];
  return {
    text: `Website request ${r.id}\nFrom: ${own ? 'you' : r.sender || 'no name'}\n\n${shorten(r.body, 3000)}${state ? `\n\n${state}` : ''}`,
    reply_markup: { inline_keyboard: rows },
  };
}
async function sendCard(bot, token, r) {
  const sent = await say(token, bot.owner_chat, card(bot, r));
  if (sent?.message_id) await query('UPDATE change_requests SET card_id = $2 WHERE id = $1', [r.id, sent.message_id]);
}
async function refreshCard(bot, token, r, message = r.card_id) {
  if (bot.owner_chat && message) await call(token, 'editMessageText', { chat_id: Number(bot.owner_chat), message_id: Number(message), ...card(bot, r) }).catch(() => {}); // it may be unchanged or deleted
}
const find = async (id) => (await query('SELECT * FROM change_requests WHERE id = $1', [id])).rows[0];

/* ---------- What the bot reads ---------- */

async function onMessage(bot, token, update) {
  const m = update.message;
  if (m?.chat?.type !== 'private') return undefined;
  const chat = m.chat.id;
  const text = (m.text || '').replaceAll('\u0000', '').trim();
  const reply = (body, extra) => say(token, chat, { text: body, ...extra });

  const code = text.match(/^\/start ([\w-]{20,64})$/)?.[1];
  if (code) {
    const { rowCount } = await query(
      'UPDATE telegram_bot SET owner_chat = $1, link_hash = NULL, link_expires = NULL WHERE id = 1 AND link_hash = $2 AND link_expires > now()',
      [chat, hash(code)]);
    return rowCount ? reply(`Connected. ${OWNER_HELP}`, menu(true)) : reply('This link is old or already used. Make a new one on the Website requests page.');
  }
  if ((await query('SELECT 1 FROM telegram_blocked WHERE chat_id = $1', [chat])).rowCount) return undefined;

  const owner = isOwner(bot, chat);
  if (owner && /^(waiting|\/waiting)$/i.test(text)) return sendList(bot, token, 'new');
  if (owner && /^(to build|\/build)$/i.test(text)) return sendList(bot, token, 'approved');
  if (/^(my requests|\/my)$/i.test(text)) return myRequests(chat, reply);
  if (text.startsWith('/') || /^help$/i.test(text)) return reply(owner ? OWNER_HELP : HELP, menu(owner));
  if (!text) return reply('Please write it in words. Pictures and voice messages cannot be read here.');
  if (text.length > MAX_LENGTH) return reply(`Please make it shorter: at most ${MAX_LENGTH} characters.`);

  if (owner && m.reply_to_message?.text?.startsWith(ASK)) return askPerson(bot, token, Number(m.reply_to_message.text.slice(ASK.length).match(/^ (\d{1,9})/)?.[1]), text);
  if (!owner) {
    // Somebody who was asked a question answers it with their next message.
    const { rows: [r] } = await query(
      `UPDATE change_requests SET body = body || E'\n\nQuestion: ' || question || E'\nAnswer: ' || $2, question = NULL
        WHERE chat_id = $1 AND status = 'new' AND question IS NOT NULL RETURNING *`, [chat, text]);
    if (r) {
      await reply(`Thank you. Your answer was added to request ${r.id}.`);
      return bot.owner_chat ? sendCard(bot, token, r) : undefined;
    }
  }
  if (GREETING.test(text)) return reply(owner ? OWNER_HELP : HELP, menu(owner));
  if (text.length < 5) return reply('Please write a little more, so we understand what you would like.');

  if (!owner) {
    const { rows: [n] } = await query(
      `SELECT count(*) FILTER (WHERE chat_id = $1 AND created_at > now() - interval '1 day')::int AS mine,
              count(*) FILTER (WHERE status = 'new')::int AS waiting FROM change_requests`, [chat]);
    if (n.mine >= PER_DAY) return reply(`You have sent ${PER_DAY} requests today. Please write again tomorrow.`);
    if (n.waiting >= MAX_WAITING) return reply('There are many requests waiting right now. Please try again in a few days.');
  }
  const name = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(' ').replaceAll('\u0000', '').slice(0, 80);
  const sender = m.from?.username ? `${name} (@${m.from.username})`.trim() : name;
  // The same message can arrive twice after a restart: it is saved once.
  const { rows: [saved] } = await query(
    `INSERT INTO change_requests (update_id, chat_id, sender, body, status, decided_at)
     VALUES ($1, $2, $3, $4, $5::text, CASE WHEN $5::text = 'approved' THEN now() END) ON CONFLICT DO NOTHING RETURNING *`,
    [update.update_id, chat, sender, text, owner ? 'approved' : 'new']);
  if (!saved) return undefined;
  if (!owner) {
    await reply(`Thank you! This is request ${saved.id}. The school will look at it, and you get a message here when there is an answer.`,
      { reply_markup: { inline_keyboard: [[{ text: 'Take it back', callback_data: `cancel:${saved.id}` }]] } });
  }
  return bot.owner_chat ? sendCard(bot, token, saved) : undefined;
}

async function myRequests(chat, reply) {
  const { rows } = await query('SELECT id, body, status, question FROM change_requests WHERE chat_id = $1 ORDER BY id DESC LIMIT 10', [chat]);
  if (!rows.length) return reply('You have not sent a request yet. Write what you would like in one message.');
  return reply(`Your latest requests:\n\n${rows.map((r) => `${r.id}. ${quote(r.body)}\n${r.question ? 'the school asked you a question' : STATE[r.status]}`).join('\n\n')}`);
}

const LIST = 10; // at most this many cards at once
async function sendList(bot, token, status) {
  const { rows } = await query('SELECT *, count(*) OVER ()::int AS total FROM change_requests WHERE status = $1 ORDER BY id LIMIT $2', [status, LIST]);
  if (!rows.length) return say(token, bot.owner_chat, { text: status === 'new' ? 'Nothing is waiting for your answer.' : 'There is nothing to build right now.' });
  for (const r of rows) await sendCard(bot, token, r);
  const { total } = rows[0];
  return total > LIST ? say(token, bot.owner_chat, { text: `These are the oldest ${LIST} of ${total}. The rest are on the Website requests page.` }) : undefined;
}

async function askPerson(bot, token, id, question) {
  const tell = (text) => say(token, bot.owner_chat, { text });
  if (question.length > 500) return tell('Please make the question shorter: at most 500 characters.');
  // One open question for each person, so it is clear what their next message answers.
  const { rows: [r] } = await query(
    `UPDATE change_requests c SET question = $2 WHERE id = $1 AND status = 'new'
        AND NOT EXISTS (SELECT 1 FROM change_requests o WHERE o.chat_id = c.chat_id AND o.id <> c.id AND o.status = 'new' AND o.question IS NOT NULL) RETURNING *`,
    [id || 0, question]);
  if (!r) return tell('Not sent. Either this request is already answered, or this person still has to answer another question from you.');
  const sent = await say(token, r.chat_id, { text: `The school has a question about your request ${quote(r.body)}\n\n${question}\n\nYour next message here is the answer.` });
  if (!sent) {
    await query('UPDATE change_requests SET question = NULL WHERE id = $1', [id]);
    return tell('The question could not be sent. The person may have blocked the bot.');
  }
  await refreshCard(bot, token, r);
  return tell('Your question was sent. The answer comes here.');
}

async function onButton(bot, token, press) {
  const answer = (text) => call(token, 'answerCallbackQuery', { callback_query_id: press.id, text }).catch(() => {});
  const [, action, digits] = (press.data || '').match(/^(approved|rejected|done|block|ask|cancel):(\d{1,9})$/) || [];
  if (!action) return answer('');
  const id = Number(digits);

  if (action === 'cancel') {
    const { rows: [r] } = await query(
      "UPDATE change_requests SET status = 'cancelled', question = NULL, decided_at = now() WHERE id = $1 AND chat_id = $2 AND status = 'new' RETURNING *", [id, press.from?.id]);
    await answer(r ? 'Taken back' : 'This request was already answered.');
    if (!r) return undefined;
    if (press.message) await call(token, 'editMessageText', { chat_id: press.message.chat.id, message_id: press.message.message_id, text: `You took back request ${id}.` }).catch(() => {});
    return refreshCard(bot, token, r);
  }
  if (!isOwner(bot, press.from?.id)) return answer('Only the school can do this.');
  if (action === 'ask') {
    if ((await find(id))?.status !== 'new') return answer('Already answered');
    await answer('');
    return say(token, bot.owner_chat, { text: `${ASK} ${id}: write it as a reply to this message.`, reply_markup: { force_reply: true, input_field_placeholder: 'Your question' } });
  }
  const result = await decide(id, action === 'block' ? 'rejected' : action, { block: action === 'block' });
  await answer(result.error ? 'Already answered' : { approved: 'Approved', rejected: 'Rejected', done: 'Marked as finished', block: 'Rejected and blocked' }[action]);
  const r = await find(id);
  // The pressed message can be an older copy of the card.
  if (r && press.message && String(press.message.message_id) !== String(r.card_id)) await refreshCard(bot, token, r, press.message.message_id);
  return undefined;
}

// Answers a request and tells the person who asked. From: new → approved or rejected, approved → done or rejected,
// rejected → approved.
const BEFORE = { approved: ['new', 'rejected'], rejected: ['new', 'approved'], done: ['approved'] };
export async function decide(id, status, { block = false } = {}) {
  const { rows: [r] } = await query(
    'UPDATE change_requests SET status = $2, question = NULL, decided_at = now() WHERE id = $1 AND status = ANY($3) RETURNING *',
    [id, status, BEFORE[status]]);
  if (!r) return { error: 'This request was already answered, or it does not exist.' };
  if (block) await query('INSERT INTO telegram_blocked (chat_id) VALUES ($1) ON CONFLICT DO NOTHING', [r.chat_id]);
  const bot = await loadBot();
  if (!bot) return {};
  const token = decrypt(bot.token_enc);
  await refreshCard(bot, token, r);
  if (!block && !isOwner(bot, r.chat_id)) await say(token, r.chat_id, { text: `Your request ${quote(r.body)} ${ANSWERS[status]}` });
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
  await introduce(token);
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

// The bot's name, its description and the commands behind the menu button in Telegram.
let introduced = '';
async function introduce(token) {
  if (introduced === token) return;
  introduced = token;
  const about = 'Ask for a change or something new on next-level.uz. The school reads every request and answers here.';
  try {
    if ((await call(token, 'getMyName')).name !== 'Next Level Bot') await call(token, 'setMyName', { name: 'Next Level Bot' });
    await call(token, 'setMyShortDescription', { short_description: about });
    await call(token, 'setMyDescription', { description: `${about}\n\nPress Start, then write what you would like in one message.` });
    await call(token, 'setMyCommands', { commands: [{ command: 'my', description: 'My requests' }, { command: 'help', description: 'How it works' }] });
  } catch (e) {
    if (!e.code) introduced = ''; // no connection: try again next time
    console.error('Telegram bot, name or menu not set:', e.message); // the bot works without them
  }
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
