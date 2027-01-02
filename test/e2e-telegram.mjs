// The Telegram bot for website requests, against the LOCAL test backend and a pretend Telegram that this file runs.
// Start the server with TELEGRAM_API=http://127.0.0.1:4999, then:
// DATABASE_URL=<local db> JWT_SECRET=<same as the server> node test/e2e-telegram.mjs
import http from 'node:http';
import pg from 'pg';
import { loginAs } from './login.mjs';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
let fails = 0;
const check = (name, good, r) => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${JSON.stringify(r)?.slice(0, 300)}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* The pretend Telegram */
const TOKEN = `123456789:${'A'.repeat(35)}`;
const JPEG = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(400, 9)]); const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(400, 8)]);
const FILES = { small: JPEG, good: JPEG, png: PNG, page: Buffer.from('<script>alert(1)</script>'), big: Buffer.concat([JPEG, Buffer.alloc(3_100_000)]), clip: Buffer.concat([Buffer.from('00000018', 'hex'), Buffer.from('ftypmp42'), Buffer.alloc(500, 7)]), fakeclip: Buffer.from('<script>alert(1)</script>') }; const asked = [];
let messageId = 100; const profile = [];
let updates = []; let sent = []; let nextId = 1; let waiting = [];
const telegram = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    const file = req.url.match(/^\/file\/bot([^/]+)\/photos\/(\w+)\.jpg$/);
    if (file) { if (file[1] !== TOKEN || !FILES[file[2]]) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); return res.end(FILES[file[2]]); }
    const [, token, method] = req.url.match(/^\/bot([^/]+)\/(\w+)$/) || [];
    const reply = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (token !== TOKEN) return reply(401, { ok: false, description: 'Unauthorized' });
    const body = raw ? JSON.parse(raw) : {};
    if (method === 'getFile') { asked.push(body.file_id); return reply(200, { ok: true, result: { file_path: body.file_id === 'path' ? '../../etc/passwd' : `photos/${body.file_id}.jpg`, file_size: body.file_id === 'longclip' ? 60_000_000 : FILES[body.file_id]?.length } }); }
    if (method === 'getMe') return reply(200, { ok: true, result: { username: 'pretend_bot' } });
    if (method === 'getUpdates') {
      const answer = () => { const list = updates.filter((u) => u.update_id >= body.offset); if (!list.length) return false; reply(200, { ok: true, result: list }); return true; };
      if (!answer()) waiting.push(answer);
      return undefined;
    }
    if (method === 'getMyName') return reply(200, { ok: true, result: { name: 'nxt' } });
    if (/^setMy/.test(method)) { profile.push(method); return reply(200, { ok: true, result: true }); }
    sent.push({ method, ...body });
    if (body.chat_id === 666) return reply(403, { ok: false, description: 'Forbidden: bot was blocked by the user' });
    return reply(200, { ok: true, result: method === 'sendMessage' ? { message_id: ++messageId } : true });
  });
});
await new Promise((r) => telegram.listen(4999, '127.0.0.1', r));
const deliver = async (u) => {
  sent = [];
  const update = { update_id: nextId++, ...u };
  updates.push(update);
  const list = waiting; waiting = [];
  list.forEach((answer) => answer());
  await sleep(350);
  return update;
};
const write = (chat, text, extra = {}) => deliver({ message: { chat: { id: chat, type: 'private' }, from: { id: chat, first_name: `P${chat}` }, text, ...extra } });
const press = (from, data) => deliver({ callback_query: { id: 'x', from: { id: from }, data, message: { chat: { id: from }, message_id: 5, text: 'Website request' } } });
const to = (chat) => sent.filter((m) => m.method === 'sendMessage' && m.chat_id === chat).map((m) => m.text).join('\n');

const tag = Date.now().toString(36);
const login = async (role) => {
  const { rows: [u] } = await db.query("INSERT INTO users (name, username, password_hash, role, status) VALUES ($1, $2, 'x', $1, 'approved') RETURNING id", [role, `${role}.${tag}`.replace('_', '.')]);
  return loginAs(db, u.id);
};
const boss = await login('super_admin'); const admin = await login('admin');
const call = async (method, path, body, token = boss) => {
  const res = await fetch(`${process.env.API || 'http://localhost:4000'}/api/admin/requests${path}`, { method, headers: { ...(token && { Authorization: `Bearer ${token}` }), 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const row = async (id) => (await db.query('SELECT * FROM change_requests WHERE id = $1', [id])).rows[0];
const last = async () => (await db.query('SELECT * FROM change_requests ORDER BY id DESC LIMIT 1')).rows[0];
await db.query('TRUNCATE change_requests, change_request_pictures, telegram_bot, telegram_blocked, telegram_developers');

let r = await call('GET', '', undefined, null); check('list: needs a login', r.status === 401, r);
r = await call('GET', '', undefined, admin); check('list: super admin only', r.status === 403, r);
r = await call('PUT', '/bot', { token: 'hello' }); check('bot: refuses something that is no token', r.status === 400, r);
r = await call('PUT', '/bot', { token: `999999999:${'B'.repeat(35)}` }); check('bot: refuses a token Telegram does not know', r.status === 400 && !JSON.stringify(r.data).includes('BBBB'), r);
r = await call('POST', '/link'); check('link: needs a bot first', r.status === 400, r);
r = await call('PUT', '/bot', { token: TOKEN }); check('bot: connects', r.status === 200, r);
r = await call('GET', ''); check('bot: shown without its token', r.data.bot?.username === 'pretend_bot' && !r.data.bot.linked && !JSON.stringify(r.data).includes('AAAA'), r);
check('bot: token is encrypted in the database', !(await db.query('SELECT token_enc FROM telegram_bot')).rows[0].token_enc.includes('AAAA'));
await sleep(500);
check('bot: sets its name, description and commands', ['setMyName', 'setMyDescription', 'setMyCommands'].every((m) => profile.includes(m)), profile);

await write(10, '/start'); check('start: explains the bot', /what you would like/.test(to(10)), sent);
await write(10, 'Add a dark blue theme please'); let q = await last();
check('request: saved and waiting', q?.status === 'new' && q.body === 'Add a dark blue theme please', q);
check('request: the person gets an answer', /Thank you/.test(to(10)), sent);
await press(10, `approved:${q.id}`); check('button: only the approver can use it', (await row(q.id)).status === 'new');
await write(10, '/start AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'); check('link: a wrong code does not work', /old or already used/.test(to(10)), sent);

r = await call('POST', '/link'); const code = new URL(r.data.url).searchParams.get('start');
await write(1, `/start ${code}`); check('link: connects the approver', /Connected/.test(to(1)), sent);
await write(10, `/start ${code}`); check('link: works once', /old or already used/.test(to(10)), sent);
r = await call('GET', ''); check('link: shown on the page', r.data.bot.linked, r);

await write(20, 'More physics questions'); q = await last();
const card = sent.find((m) => m.chat_id === 1);
check('request: the approver gets it with buttons', /More physics questions/.test(card?.text) && JSON.stringify(card.reply_markup).includes(`approved:${q.id}`), sent);
await press(1, `approved:${q.id}`); check('button: approves', (await row(q.id)).status === 'approved');
check('button: tells the person', /was approved/.test(to(20)), sent);
const edits = () => sent.filter((m) => m.method === 'editMessageText');
check('button: the card now offers to finish it', edits().some((m) => /to build/.test(m.text) && JSON.stringify(m.reply_markup).includes(`done:${q.id}`)), sent);
await press(1, `rejected:${q.id}x`); check('button: nonsense changes nothing', (await row(q.id)).status === 'approved');
sent = []; r = await call('PATCH', `/${q.id}`, { status: 'done' }); check('page: marks it done', r.status === 200 && (await row(q.id)).status === 'done', r);
check('page: tells the person it is ready', /is ready/.test(to(20)), sent);
r = await call('PATCH', `/${q.id}`, { status: 'rejected' }); check('page: a finished request stays finished', r.status === 409, r);
r = await call('PATCH', '/99999999999', { status: 'done' }); check('page: unknown request', r.status === 404, r);
r = await call('PATCH', `/${q.id}`, { status: 'hacked' }); check('page: unknown answer', r.status === 400, r);
r = await call('PATCH', `/${q.id}`, { status: 'approved' }, admin); check('page: super admin only', r.status === 403, r);

check('page: the card in Telegram follows', edits().some((m) => /on the website/.test(m.text)), sent);

/* Pictures */
const photo = (id, caption, extra = {}) => ({ photo: [{ file_id: 'small', width: 90, height: 90 }, { file_id: id, width: 1280, height: 900 }, { file_id: 'huge', width: 2560, height: 1800 }], caption, ...extra });
const pics = async (id) => (await db.query('SELECT * FROM change_request_pictures WHERE request_id = $1 ORDER BY id', [id])).rows;
const shown = () => sent.filter((m) => /^send(Photo|Document)$/.test(m.method) && m.chat_id === 1);
await write(60, undefined, photo('good', 'This button does not work')); q = await last(); let p = await pics(q.id);
check('picture: words and picture in one message', q.body === 'This button does not work' && p.length === 1 && p[0].image.equals(JPEG) && p[0].media === 'image/jpeg' && asked.at(-1) === 'good' && /with your picture/.test(to(60)), { q, sent });
check('picture: the approver sees it, with a button to see it again', shown().length === 1 && shown()[0].photo === 'good' && sent.some((m) => m.chat_id === 1 && JSON.stringify(m.reply_markup || '').includes(`pics:${q.id}`)), sent);
await press(1, `pics:${q.id}`); check('picture: the button shows it again', shown().length === 1, sent);
await press(60, `pics:${q.id}`); check('picture: only for the approver', !sent.some((m) => m.method === 'sendPhoto'), sent);
await write(60, undefined, photo('good')); check('picture: one more after the words is added', (await pics(q.id)).length === 2 && /Added to your request/.test(to(60)) && shown().length === 1, sent);
await write(61, undefined, photo('good')); check('picture: first a picture, then the bot asks for words', /Now write in one message/.test(to(61)) && (await last()).id === q.id, sent);
await write(61, 'Make this table bigger'); let q2 = await last(); check('picture: the words after it get the picture', q2.chat_id === '61' && (await pics(q2.id)).length === 1 && shown().length === 1, sent);
await write(62, undefined, photo('good', 'Three screenshots of it', { media_group_id: 'g1' })); const three = await last(); await write(62, undefined, photo('good', undefined, { media_group_id: 'g1' })); const quietly = to(62); await write(62, undefined, photo('good', undefined, { media_group_id: 'g1' }));
check('picture: several sent together make one request', (await last()).id === three.id && (await pics(three.id)).length === 3 && !quietly && !to(62), sent);
for (let i = 0; i < 4; i++) await write(62, undefined, photo('good', undefined, { media_group_id: 'g1' })); check('picture: at most 5, said once', (await pics(three.id)).length === 5 && !to(62), sent);
await write(63, undefined, { document: { file_id: 'png', mime_type: 'image/png', file_size: 408 }, caption: 'A picture sent as a file' }); q2 = await last(); p = await pics(q2.id); check('picture: sent as a file', p[0]?.media === 'image/png' && p[0].kind === 'document' && shown()[0]?.document === 'png', sent);
await press(1, `ask:${q2.id}`); await write(1, 'Show me where', { reply_to_message: { text: `Your question about request ${q2.id}: write` } }); await write(63, undefined, photo('good')); check('picture: as the answer to a question', /Answer: \(a picture\)$/.test((await row(q2.id)).body) && (await pics(q2.id)).length === 2, await row(q2.id));
const count = async () => Number((await db.query('SELECT count(*) FROM change_request_pictures')).rows[0].count); let had = await count();
await write(64, undefined, photo('page')); check('picture: a file that is no picture is refused', /did not arrive/.test(to(64)) && await count() === had, sent);
await write(64, undefined, photo('path')); check('picture: a strange path is refused', /did not arrive/.test(to(64)) && await count() === had, sent);
await write(64, undefined, photo('big')); check('picture: too big', /too big/.test(to(64)) && await count() === had, sent);
await write(64, undefined, photo('page', 'The words still count')); q2 = await last(); check('picture: when it fails, the words are still saved', q2.body === 'The words still count' && !(await pics(q2.id)).length, sent);
await write(64, undefined, { document: { file_id: 'x', mime_type: 'application/pdf' } }); check('picture: other files are not read', /cannot be read/.test(to(64)) && await count() === had, sent);
await write(1, undefined, photo('good', 'Move this to the left')); q2 = await last(); check('picture: the approver can send one too', q2.status === 'approved' && (await pics(q2.id)).length === 1, sent);
const base = process.env.API || 'http://localhost:4000'; const get = (path, key) => fetch(base + path, { headers: key ? { Authorization: `Bearer ${key}` } : {} });
r = await call('GET', ''); const listed = r.data.requests.find((x) => x.id === three.id); check('picture: listed on the page', listed?.pictures.length === 5, listed);
let f = await get(`/api/admin/requests/pictures/${listed.pictures[0]}`, boss); check('picture: shown on the page', f.status === 200 && f.headers.get('content-type') === 'image/jpeg' && Buffer.from(await f.arrayBuffer()).equals(JPEG), f.status);
check('picture: super admin only', (await get(`/api/admin/requests/pictures/${listed.pictures[0]}`, admin)).status === 403 && (await get(`/api/admin/requests/pictures/${listed.pictures[0]}`)).status === 401 && (await get('/api/admin/requests/pictures/abc', boss)).status === 404);
const key = (await call('POST', '/key')).data?.key; const approved = key && await (await get('/api/approved-requests', key)).json(); const mine = approved?.requests.find((x) => x.id === q2.id);
check('picture: the reading key sees those of approved requests only', mine?.pictures.length === 1 && (await get(`/api/approved-requests/pictures/${mine.pictures[0]}`, key)).status === 200 && (await get(`/api/approved-requests/pictures/${listed.pictures[0]}`, key)).status === 404 && (await get(`/api/approved-requests/pictures/${mine.pictures[0]}`, 'nlread_x')).status === 401, { key: Boolean(key), mine });
await press(62, `cancel:${three.id}`); check('picture: taking a request back deletes its pictures', !(await pics(three.id)).length);

/* Videos, and other developers */
const video = (id, caption, extra = {}) => ({ video: { file_id: id, mime_type: 'video/mp4', file_size: 516 }, caption, ...extra });
r = await call('POST', '/developers', { name: 'Dev One' }); check('developer: a link', /start=dev-[\w-]{32}$/.test(r.data.url), r);
check('developer: super admin only', (await call('POST', '/developers', { name: 'X' }, admin)).status === 403);
const dev = r.data.url.split('start=')[1]; await write(900, `/start ${dev}`); check('developer: connected', /Connected/.test(to(900)), sent);
await write(901, `/start ${dev}`); check('developer: the link works once', /already used/.test(to(901)), sent);
await write(902, `/start ${dev.slice(4)}`); check('developer: it does not make an approver', (await db.query('SELECT owner_chat FROM telegram_bot')).rows[0].owner_chat === '1');
await write(70, undefined, video('clip', 'The page jumps, see the video')); q = await last(); p = await pics(q.id);
check('video: kept with the words', q.body === 'The page jumps, see the video' && p.length === 1 && p[0].media === 'video/mp4' && p[0].image === null && /with your video/.test(to(70)), { p, sent });
const films = () => sent.filter((m) => m.method === 'sendVideo').map((m) => m.chat_id).sort().join();
check('video: the approver and the developer see it', films() === '1,900' && /The page jumps/.test(to(900)) && sent.some((m) => m.chat_id === 1 && /Show the video/.test(JSON.stringify(m.reply_markup || ''))), sent);
check('video: the developer has no buttons', !sent.some((m) => m.chat_id === 900 && m.reply_markup?.inline_keyboard), sent);
await press(900, `approved:${q.id}`); check('developer: cannot approve', (await row(q.id)).status === 'new');
r = await call('GET', ''); let seen = r.data.requests.find((x) => x.id === q.id); check('video: listed on the page, not as a picture', seen.videos.length === 1 && !seen.pictures.length && r.data.bot.developers[0].linked, seen);
f = await get(`/api/admin/requests/pictures/${seen.videos[0]}`, boss); check('video: watched on the page', f.status === 200 && f.headers.get('content-type') === 'video/mp4' && Buffer.from(await f.arrayBuffer()).equals(FILES.clip), f.status);
check('video: super admin only', (await get(`/api/admin/requests/pictures/${seen.videos[0]}`, admin)).status === 403);
await write(71, undefined, video('longclip')); check('video: first a video, then the bot asks for words', /The video is here/.test(to(71)), sent);
await write(71, 'This is a very long video'); q = await last(); seen = (await call('GET', '')).data.requests.find((x) => x.id === q.id); f = await get(`/api/admin/requests/pictures/${seen.videos[0]}`, boss);
check('video: a long one is shown in Telegram, and the page says so', films() === '1,900' && f.status === 502 && /too big/.test((await f.json()).error), f.status);
await write(72, undefined, video('fakeclip', 'This is not really a video')); q = await last(); f = await get(`/api/admin/requests/pictures/${(await pics(q.id))[0].id}`, boss); check('video: a file that is no video is not sent to the page', f.status === 502 && !/script/.test(await f.text()), f.status);
await write(73, undefined, { animation: { file_id: 'clip', mime_type: 'video/mp4' }, document: { file_id: 'clip', mime_type: 'video/mp4' }, caption: 'A moving picture of it' }); check('video: a moving picture too', sent.filter((m) => m.method === 'sendAnimation').length === 2, sent);
await write(74, undefined, { document: { file_id: 'x', mime_type: 'application/pdf' }, caption: 'Please add this file' }); q = await last(); check('other files: the words count, and the person is told', q.body === 'Please add this file' && /cannot be kept/.test(to(74)), sent);
await write(900, 'I am a developer with an idea'); check('developer: their own request goes to the approver, not back to them', /I am a developer/.test(to(1)) && !/Website request/.test(to(900)), sent);
const devId = (await call('GET', '')).data.bot.developers[0].id; await call('DELETE', `/developers/${devId}`); await write(75, 'Nobody else sees this one'); check('developer: removed', !to(900) && /Nobody else/.test(to(1)), sent);
await db.query("UPDATE change_requests SET status = 'rejected' WHERE chat_id BETWEEN 70 AND 75 OR chat_id = 900"); // the list below shows only the oldest ten

/* A conversation about a request */
await write(21, 'Make the quiz better'); q = await last(); const first = q.id;
await press(22, `cancel:${first}`); check('take back: only your own request', (await row(first)).status === 'new');
await press(1, `ask:${first}`); const prompt = sent.find((m) => m.reply_markup?.force_reply)?.text;
check('ask: the approver is asked to write the question', prompt?.includes(first), sent);
await write(1, 'Which quiz?', { reply_to_message: { text: prompt } });
check('ask: the person gets the question', /Which quiz\?/.test(to(21)) && (await row(first)).question === 'Which quiz?', sent);
await write(21, 'My requests'); check('my requests: shows the question', /asked you a question/.test(to(21)) && (await row(first)).question, sent);
await write(21, 'Bio'); q = await row(first);
check('ask: a short answer is added and the approver sees it', /Question: Which quiz\?\nAnswer: Bio$/.test(q.body) && !q.question && /Answer: Bio/.test(to(1)), { q, sent });
await press(1, `ask:${first}`); await write(1, 'Is that all?', { reply_to_message: { text: prompt } }); await write(21, 'ok');
check('ask: a word like ok counts as an answer', /Answer: ok$/.test((await row(first)).body), sent);
await write(21, 'Another separate wish'); const second = (await last()).id; check('ask: the message after it is a new request', second > first);
await write(22, 'I want to see all'); const third = (await last()).id;
await write(666, 'From a person who cannot be reached'); q = await last();
await write(1, 'Hello?', { reply_to_message: { text: `Your question about request ${q.id}: write` } });
check('ask: says so when the person cannot be reached', /could not be sent/.test(to(1)) && !(await row(q.id)).question, sent);
await write(22, 'Which one?', { reply_to_message: { text: `Your question about request ${second}: write` } });
check('ask: nobody else can ask', !(await row(second)).question && !to(21), sent);
await press(22, `cancel:${third}`); check('take back: works, and the card says so', (await row(third)).status === 'cancelled' && edits().some((m) => m.chat_id === 1 && /Taken back/.test(m.text)), sent);
await press(1, `approved:${third}`); check('take back: cannot be approved any more', (await row(third)).status === 'cancelled');
await press(1, `approved:${first}`); await press(21, `cancel:${first}`); check('take back: not after the answer', (await row(first)).status === 'approved');
await write(1, 'Waiting'); check('lists: waiting', to(1).includes('Another separate wish') && !to(1).includes('Make the quiz better'), sent);
await write(1, 'To build'); check('lists: to build', to(1).includes('Make the quiz better') && !to(1).includes('separate wish'), sent);
await write(21, 'To build'); check('lists: only for the approver', !to(21).includes('Make the quiz better'), sent);
await press(1, `done:${first}`); check('button: marks it finished and tells the person', (await row(first)).status === 'done' && /is ready/.test(to(21)), sent);
await write(23, 'Hello there!'); check('greeting: explains instead of saving', (await last()).chat_id !== '23' && /what you would like/.test(to(23)), sent);

const before = (await last()).id;
await write(20, 'hi'); await write(20, undefined, { voice: {} }); await write(20, 'x'.repeat(1001));
await deliver({ message: { chat: { id: -5, type: 'group' }, from: { id: 20 }, text: 'A message in a group' } });
check('request: too short, voice, too long and groups are not saved', (await last()).id === before);
for (let i = 0; i < 6; i++) await write(30, `Request number ${i}`);
check('request: at most 5 a day from one person', Number((await db.query('SELECT count(*) FROM change_requests WHERE chat_id = 30')).rows[0].count) === 5 && /5 requests today/.test(to(30)), sent);
await write(40, 'Something rude'); q = await last(); await press(1, `block:${q.id}`); await write(40, 'Something rude again');
check('block: rejected, and later messages are ignored', (await row(q.id)).status === 'rejected' && (await last()).id === q.id && !sent.length, sent);
await write(666, 'From someone who blocked the bot'); check('a person who blocked the bot does not stop it', (await last()).chat_id === '666');
await write(1, 'My own idea for the site'); check('approver: own request is approved at once', (await last()).status === 'approved');
const n = (await last()).id; const again = updates.at(-1);
await db.query('UPDATE telegram_bot SET next_update = $1', [again.update_id]); await write(50, 'A new wish after a restart');
check('the same message twice is saved once', Number((await db.query('SELECT count(*) FROM change_requests WHERE chat_id = 1')).rows[0].count) === 2 && (await last()).id > n);

r = await call('DELETE', '/bot'); r = await call('GET', ''); check('disconnect: bot gone, requests stay', r.data.bot === null && r.data.requests.length > 5, r);
await db.query("DELETE FROM users WHERE username LIKE '%' || $1", [tag]);
await db.end();
telegram.closeAllConnections(); telegram.close();
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
