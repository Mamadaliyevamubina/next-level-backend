import crypto from 'node:crypto';
import { query } from './db.js';
import { decrypt as open, encrypt as seal } from './secrets.js';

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
const PICTURES = 5; // for one request
const PICTURES_A_DAY = 20; // from one person
const PICTURE_SIZE = 3_000_000; // bytes
const VIDEO_SIZE = 20_000_000; // bytes: a bot cannot fetch more from Telegram
const MOST_PICTURES = 300; // kept at the same time, from everybody

// The token controls the bot, so the database only holds it encrypted.
const encrypt = (text) => seal('telegram', text);
const decrypt = (stored) => open('telegram', stored);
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

1. Write it here in one message, for example: “Add more Physics questions about waves”. You can add pictures and videos, such as a screenshot, a screen recording or a photo of a page.
2. The school reads it and approves it or not. Sometimes you get a question first.
3. You get a message here with the answer, and another one when it is on the website.

The school sees your Telegram name and what you send. Please do not send passwords, PINs, DIS numbers or photos of other people.`;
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

const isClip = (p) => p.kind.startsWith('video') || p.kind === 'animation' || Boolean(p.media?.startsWith('video/'));
// "picture", "2 videos", "3 pictures and videos"
function things(list) {
  const clips = list.filter(isClip).length;
  const word = !clips ? 'picture' : clips === list.length ? 'video' : '';
  return list.length === 1 ? word : `${list.length} ${word ? `${word}s` : 'pictures and videos'}`;
}

// The approver's message about one request. It always shows how the request stands now, with the buttons that fit.
function card(bot, r, pictures = []) {
  const b = (text, action) => ({ text, callback_data: `${action}:${r.id}` });
  const own = isOwner(bot, r.chat_id);
  const rows = {
    new: [[b('Approve', 'approved'), b('Reject', 'rejected')], [b('Ask a question', 'ask')], [b('Reject and block this person', 'block')]],
    approved: [[b('It is on the website', 'done')], [b(own ? 'Remove from the list' : 'Reject', 'rejected')]],
    rejected: [[b('Approve after all', 'approved')]],
  }[r.status] || [];
  if (pictures.length) rows.push([b(`Show the ${things(pictures)}`, 'pics')]);
  const state = r.status === 'new' && r.question ? `You asked: ${r.question}` : CARD_STATE[r.status];
  return {
    text: `Website request ${r.id}\nFrom: ${own ? 'you' : r.sender || 'no name'}\n\n${shorten(r.body, 3000)}${state ? `\n\n${state}` : ''}`,
    reply_markup: { inline_keyboard: rows },
  };
}
async function sendCard(bot, token, r) {
  const sent = await say(token, bot.owner_chat, card(bot, r, await picturesOf(r.id)));
  if (sent?.message_id) await query('UPDATE change_requests SET card_id = $2 WHERE id = $1', [r.id, sent.message_id]);
}
async function refreshCard(bot, token, r, message = r.card_id) {
  if (bot.owner_chat && message) await call(token, 'editMessageText', { chat_id: Number(bot.owner_chat), message_id: Number(message), ...card(bot, r, await picturesOf(r.id)) }).catch(() => {}); // it may be unchanged or deleted
}
const picturesOf = async (id) => (await query('SELECT id, file_id, kind, media FROM change_request_pictures WHERE request_id = $1 ORDER BY id', [id])).rows;
const SEND = { photo: 'sendPhoto', document: 'sendDocument', video: 'sendVideo', animation: 'sendAnimation', video_note: 'sendVideoNote' };
async function showPictures(chat, token, id, list) {
  for (const p of list) {
    await call(token, SEND[p.kind], { chat_id: Number(chat), [p.kind]: p.file_id, caption: `${isClip(p) ? 'Video' : 'Picture'} for request ${id}` })
      .catch((e) => console.error(`Telegram picture not sent: ${e.message}`));
  }
}
// Everybody who should see what came in: the approver, and the developers. Not the person who sent it. With "words" the
// developers get the request too; the approver gets theirs as a card with buttons.
async function spread(bot, token, r, list, words = true) {
  if (bot.owner_chat && !isOwner(bot, r.chat_id)) await showPictures(bot.owner_chat, token, r.id, list);
  const { rows } = await query('SELECT chat_id FROM telegram_developers WHERE chat_id IS NOT NULL AND chat_id <> $1 AND chat_id IS DISTINCT FROM $2', [r.chat_id, bot.owner_chat]);
  for (const d of rows) {
    if (words) await say(token, d.chat_id, { text: `Website request ${r.id}${r.status === 'approved' ? ', to build' : ''}\nFrom: ${r.sender || 'no name'}\n\n${shorten(r.body, 3000)}` });
    await showPictures(d.chat_id, token, r.id, list);
  }
}
const find = async (id) => (await query('SELECT * FROM change_requests WHERE id = $1', [id])).rows[0];

/* ---------- Pictures and videos ---------- */

// What a message brings: { file_id, kind, group } or null. A photo comes in several sizes: the biggest up to 1600 pixels is
// enough to read a screenshot. A picture or a video can also be sent as a file. A video has "clip", its type.
function pictureIn(m) {
  const group = m.media_group_id ? String(m.media_group_id).slice(0, 60) : null;
  if (Array.isArray(m.photo) && m.photo.length) {
    const fits = m.photo.filter((p) => Math.max(p.width || 0, p.height || 0) <= 1600);
    return { file_id: (fits.at(-1) || m.photo[0]).file_id, kind: 'photo', group };
  }
  const clip = m.animation ? 'animation' : m.video ? 'video' : m.video_note ? 'video_note' : /^video\//.test(m.document?.mime_type || '') ? 'document' : ''; // an animation is also sent as a document
  if (clip) return { file_id: m[clip].file_id, kind: clip, group, clip: /^video\/(mp4|webm|quicktime)$/.test(m[clip].mime_type || '') ? m[clip].mime_type : 'video/mp4' };
  if (/^image\/(jpeg|png|webp)$/.test(m.document?.mime_type || '')) return { file_id: m.document.file_id, kind: 'document', group, size: m.document.file_size };
  return null;
}
const mediaOf = (image) => {
  const start = image.subarray(0, 12).toString('latin1');
  return start.startsWith('\xff\xd8\xff') ? 'image/jpeg' : start.startsWith('\x89PNG\r\n') ? 'image/png' : start.startsWith('RIFF') && start.endsWith('WEBP') ? 'image/webp' : null;
};
const clipType = (b) => (b.subarray(4, 8).toString('latin1') === 'ftyp' ? (b.subarray(8, 10).toString('latin1') === 'qt' ? 'video/quicktime' : 'video/mp4') : b.subarray(0, 4).toString('hex') === '1a45dfa3' ? 'video/webm' : null);
async function download(token, file, most = PICTURE_SIZE, typeOf = mediaOf) {
  const big = Object.assign(new Error('too big'), { big: true });
  if (file.size > most) throw big;
  const { file_path: path, file_size: size } = await call(token, 'getFile', { file_id: file.file_id }).catch((e) => { throw /too big/i.test(e.message) ? big : e; });
  if (size > most) throw big;
  if (!/^[\w-]+(\/[\w.-]+)+$/.test(path || '') || path.includes('..')) throw new Error('no usable path');
  const res = await fetch(`${API}/file/bot${token}/${path}`, { signal: AbortSignal.timeout(60000), redirect: 'error' }).catch(() => null); // never the address in an error
  if (!res?.ok || Number(res.headers.get('content-length')) > most) throw new Error('not downloaded');
  const image = Buffer.from(await res.arrayBuffer().catch(() => []));
  const media = typeOf(image);
  if (!media || image.length > most) throw new Error('not a picture');
  return { image, media };
}
// A video for the Website requests page, straight from Telegram. Answers { error } or { image, media }.
export async function watchVideo(fileId) {
  const bot = await loadBot();
  if (!bot) return { error: 'The bot is not connected, so its videos cannot be shown.' };
  try { return await download(decrypt(bot.token_enc), { file_id: fileId }, VIDEO_SIZE, clipType); } catch (e) {
    if (!e.big) console.error(`Telegram video not fetched: ${e.message}`);
    return { error: e.big ? 'This video is too big for this page. Watch it in Telegram: press “Show the video” under the request.' : 'Telegram did not give the video. Try again in a minute.' };
  }
}
// Saves the picture of a message, not yet with a request. Answers { error } in words for the person, or {}.
async function keepPicture(token, chat, updateId, file) {
  const { rows: [n] } = await query("SELECT count(*)::int AS kept, count(*) FILTER (WHERE chat_id = $1 AND created_at > now() - interval '1 day')::int AS today FROM change_request_pictures", [chat]);
  if (n.today >= PICTURES_A_DAY) return { error: 'You have sent many pictures today. Please send more tomorrow.' };
  if (n.kept >= MOST_PICTURES) return { error: 'No more pictures can be saved right now. Please describe it in words.' };
  try {
    const { image, media } = file.clip ? { image: null, media: file.clip } : await download(token, file);
    await query(
      `INSERT INTO change_request_pictures (chat_id, update_id, media_group, file_id, kind, media, image) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
      [chat, updateId, file.group, file.file_id, file.kind, media, image]);
    return {};
  } catch (e) {
    if (!e.big) console.error(`Telegram picture not saved: ${e.message}`);
    return { error: e.big ? 'This picture is too big. Send it as a photo, not as a file.' : 'The picture did not arrive. Please send it again.' };
  }
}
// Gives a request the pictures that wait for one, up to the limit. Older ones belong to something else.
async function attach(chat, id) {
  const { rows } = await query(
    `UPDATE change_request_pictures SET request_id = $2 WHERE id IN (
       SELECT id FROM change_request_pictures WHERE chat_id = $1 AND request_id IS NULL AND created_at > now() - interval '1 hour'
        ORDER BY id LIMIT greatest(0, $3 - (SELECT count(*)::int FROM change_request_pictures WHERE request_id = $2)))
     RETURNING id, file_id, kind, media`, [chat, id, PICTURES]);
  return rows.sort((a, b) => a.id - b.id);
}
// A picture without words: one of several sent together, one more for the request just written, or the start of a new one.
async function pictureOnly(bot, token, chat, updateId, file, reply) {
  const owner = isOwner(bot, chat);
  const { rows: [before] } = file.group
    ? await query('SELECT max(request_id) AS request, count(*)::int AS n FROM change_request_pictures WHERE chat_id = $1 AND media_group = $2', [chat, file.group]) : { rows: [{ n: 0 }] };
  const { rows: [r] } = await query(
    `SELECT * FROM change_requests WHERE chat_id = $1 AND status = $2 AND (id = $3 OR ($3::int IS NULL AND created_at > now() - interval '10 minutes')) ORDER BY id DESC LIMIT 1`,
    [chat, owner ? 'approved' : 'new', before.request ?? null]);
  const have = r ? (await picturesOf(r.id)).length : 0;
  if (have >= PICTURES) {
    const which = `${chat} ${file.group || updateId}`;
    if (lastFull === which) return undefined;
    lastFull = which;
    return reply(`A request can have at most ${PICTURES} pictures and videos. The first ${PICTURES} were saved.`);
  }
  const { error } = await keepPicture(token, chat, updateId, file);
  if (error) return reply(error);
  if (!r) return before.n ? undefined : reply(`The ${things([file])} is here. Now write in one message what you would like changed or added.`);
  const added = await attach(chat, r.id);
  if (!added.length) return undefined;
  if (!before.request) await reply(`Added to your request ${quote(r.body)}`);
  await spread(bot, token, r, added, false);
  return refreshCard(bot, token, r);
}
let lastFull = ''; // said once for pictures sent together

/* ---------- What the bot reads ---------- */

async function onMessage(bot, token, update) {
  const m = update.message;
  if (m?.chat?.type !== 'private') return undefined;
  const chat = m.chat.id;
  const file = pictureIn(m);
  const text = (m.text || m.caption || '').replaceAll('\u0000', '').trim();
  const reply = (body, extra) => say(token, chat, { text: body, ...extra });

  const code = !file && text.match(/^\/start (?!dev-)([\w-]{20,64})$/)?.[1];
  if (code) {
    const { rowCount } = await query(
      'UPDATE telegram_bot SET owner_chat = $1, link_hash = NULL, link_expires = NULL WHERE id = 1 AND link_hash = $2 AND link_expires > now()',
      [chat, hash(code)]);
    return rowCount ? reply(`Connected. ${OWNER_HELP}`, menu(true)) : reply('This link is old or already used. Make a new one on the Website requests page.');
  }
  const invited = !file && text.match(/^\/start dev-([\w-]{20,60})$/)?.[1];
  if (invited) {
    await query('DELETE FROM telegram_developers WHERE chat_id = $1 AND EXISTS (SELECT 1 FROM telegram_developers WHERE link_hash = $2 AND link_expires > now())', [chat, hash(invited)]); // once each
    const { rowCount } = await query('UPDATE telegram_developers SET chat_id = $1, link_hash = NULL, link_expires = NULL WHERE link_hash = $2 AND link_expires > now()', [chat, hash(invited)]);
    return reply(rowCount ? 'Connected. New website requests come here, with their pictures and videos. The school approves them. You can also write your own.' : 'This link is old or already used. Ask the school for a new one.', menu(false));
  }
  if ((await query('SELECT 1 FROM telegram_blocked WHERE chat_id = $1', [chat])).rowCount) return undefined;

  const owner = isOwner(bot, chat);
  if (file) { /* its words are never a command */ } else if (owner && /^(waiting|\/waiting)$/i.test(text)) return sendList(bot, token, 'new');
  else if (owner && /^(to build|\/build)$/i.test(text)) return sendList(bot, token, 'approved');
  else if (/^(my requests|\/my)$/i.test(text)) return myRequests(chat, reply);
  else if (text.startsWith('/') || /^help$/i.test(text)) return reply(owner ? OWNER_HELP : HELP, menu(owner));
  if (!text && !file) return reply('Please write it in words, with a picture or a video if it helps. Voice messages and other files cannot be read here.');
  if (text.length > MAX_LENGTH) return reply(`Please make it shorter: at most ${MAX_LENGTH} characters.`);

  if (owner && m.reply_to_message?.text?.startsWith(ASK)) return askPerson(bot, token, Number(m.reply_to_message.text.slice(ASK.length).match(/^ (\d{1,9})/)?.[1]), text);
  const asked = !owner && (await query("SELECT 1 FROM change_requests WHERE chat_id = $1 AND status = 'new' AND question IS NOT NULL", [chat])).rowCount;
  if (!text && !asked) return pictureOnly(bot, token, chat, update.update_id, file, reply);
  let here = false; // the picture was saved
  if (file) {
    const { error } = await keepPicture(token, chat, update.update_id, file);
    if (error) await reply(error);
    if (error && !text) return undefined;
    here = !error;
  }
  if (!file && (m.document || m.audio || m.voice)) await reply('Your words arrived, but this kind of file cannot be kept. Send a picture or a video instead.');
  if (!owner) {
    // Somebody who was asked a question answers it with their next message.
    const { rows: [r] } = await query(
      `UPDATE change_requests SET body = body || E'\n\nQuestion: ' || question || E'\nAnswer: ' || $2, question = NULL
        WHERE chat_id = $1 AND status = 'new' AND question IS NOT NULL RETURNING *`, [chat, text || `(a ${things([file])})`]);
    if (r) {
      const added = await attach(chat, r.id);
      await reply(`Thank you. Your answer was added to request ${r.id}.`);
      await spread(bot, token, r, added);
      return bot.owner_chat ? sendCard(bot, token, r) : undefined;
    }
  }
  if (here && (GREETING.test(text) || text.length < 5)) return reply(`The ${things([file])} is here. Now write in one message what you would like changed or added.`);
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
  const pictures = await attach(chat, saved.id);
  if (!owner) {
    await reply(`Thank you! This is request ${saved.id}${pictures.length ? `, with your ${things(pictures)}` : ''}. The school will look at it, and you get a message here when there is an answer.`,
      { reply_markup: { inline_keyboard: [[{ text: 'Take it back', callback_data: `cancel:${saved.id}` }]] } });
  }
  await spread(bot, token, saved, pictures);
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
  const [, action, digits] = (press.data || '').match(/^(approved|rejected|done|block|ask|cancel|pics):(\d{1,9})$/) || [];
  if (!action) return answer('');
  const id = Number(digits);

  if (action === 'cancel') {
    const { rows: [r] } = await query(
      "UPDATE change_requests SET status = 'cancelled', question = NULL, decided_at = now() WHERE id = $1 AND chat_id = $2 AND status = 'new' RETURNING *", [id, press.from?.id]);
    if (r) await query('DELETE FROM change_request_pictures WHERE request_id = $1', [id]);
    await answer(r ? 'Taken back' : 'This request was already answered.');
    if (!r) return undefined;
    if (press.message) await call(token, 'editMessageText', { chat_id: press.message.chat.id, message_id: press.message.message_id, text: `You took back request ${id}.` }).catch(() => {});
    return refreshCard(bot, token, r);
  }
  if (!isOwner(bot, press.from?.id)) return answer('Only the school can do this.');
  if (action === 'pics') {
    const list = await picturesOf(id);
    await answer(list.length ? '' : 'The pictures are no longer kept.');
    return showPictures(bot.owner_chat, token, id, list);
  }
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
  return bot ? { username: bot.username, linked: Boolean(bot.owner_chat), problem, developers: (await query('SELECT id, name, chat_id IS NOT NULL AS linked FROM telegram_developers ORDER BY id')).rows } : null;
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
  await query('DELETE FROM telegram_developers');
  wake();
}
// A link that connects the Telegram account of whoever opens it first, for 15 minutes.
export async function approverLink() {
  const code = crypto.randomBytes(24).toString('base64url');
  const { rows: [bot] } = await query(
    `UPDATE telegram_bot SET link_hash = $1, link_expires = now() + $2 * interval '1 minute' WHERE id = 1 RETURNING username`, [hash(code), LINK_MINUTES]);
  return bot ? { url: `https://t.me/${bot.username}?start=${code}`, minutes: LINK_MINUTES } : { error: 'Connect the bot first.' };
}

// The same for another developer, who then sees the requests but cannot answer them. Their link works for a day.
export async function developerLink(name) {
  const bot = await loadBot();
  if (!bot) return { error: 'Connect the bot first.' };
  if (!name) return { error: 'Write the name of the developer.' };
  await query('DELETE FROM telegram_developers WHERE chat_id IS NULL AND link_expires < now()');
  if ((await query('SELECT count(*)::int AS n FROM telegram_developers')).rows[0].n >= 10) return { error: 'At most 10 developers.' };
  const code = crypto.randomBytes(24).toString('base64url');
  await query("INSERT INTO telegram_developers (name, link_hash, link_expires) VALUES ($1, $2, now() + interval '1 day')", [name, hash(code)]);
  return { url: `https://t.me/${bot.username}?start=dev-${code}`, name };
}
export const removeDeveloper = (id) => query('DELETE FROM telegram_developers WHERE id = $1', [id]);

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
    await call(token, 'setMyDescription', { description: `${about}\n\nPress Start, then write what you would like in one message. You can add pictures and videos.` });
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
