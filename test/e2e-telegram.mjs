// The Telegram bot for website requests, against the LOCAL test backend and a pretend Telegram that this file runs.
// Start the server with TELEGRAM_API=http://127.0.0.1:4999, then:
// DATABASE_URL=<local db> JWT_SECRET=<same as the server> node test/e2e-telegram.mjs
import http from 'node:http';
import pg from 'pg';
import jwt from 'jsonwebtoken';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
let fails = 0;
const check = (name, good, r) => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${JSON.stringify(r)?.slice(0, 300)}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* The pretend Telegram */
const TOKEN = `123456789:${'A'.repeat(35)}`;
let messageId = 100; const profile = [];
let updates = []; let sent = []; let nextId = 1; let waiting = [];
const telegram = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    const [, token, method] = req.url.match(/^\/bot([^/]+)\/(\w+)$/) || [];
    const reply = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (token !== TOKEN) return reply(401, { ok: false, description: 'Unauthorized' });
    const body = raw ? JSON.parse(raw) : {};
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
  return jwt.sign({ sub: u.id, v: 0 }, process.env.JWT_SECRET, { expiresIn: '1h' });
};
const boss = await login('super_admin'); const admin = await login('admin');
const call = async (method, path, body, token = boss) => {
  const res = await fetch(`http://localhost:4000/api/admin/requests${path}`, { method, headers: { ...(token && { Authorization: `Bearer ${token}` }), 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const row = async (id) => (await db.query('SELECT * FROM change_requests WHERE id = $1', [id])).rows[0];
const last = async () => (await db.query('SELECT * FROM change_requests ORDER BY id DESC LIMIT 1')).rows[0];
await db.query('TRUNCATE change_requests, telegram_bot, telegram_blocked');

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
await write(20, 'hi'); await write(20, undefined, { photo: [{}] }); await write(20, 'x'.repeat(1001));
await deliver({ message: { chat: { id: -5, type: 'group' }, from: { id: 20 }, text: 'A message in a group' } });
check('request: too short, pictures, too long and groups are not saved', (await last()).id === before);
for (let i = 0; i < 6; i++) await write(30, `Request number ${i}`);
check('request: at most 5 a day from one person', Number((await db.query('SELECT count(*) FROM change_requests WHERE chat_id = 30')).rows[0].count) === 5 && /5 requests today/.test(to(30)), sent);
await write(40, 'Something rude'); q = await last(); await press(1, `block:${q.id}`); await write(40, 'Something rude again');
check('block: rejected, and later messages are ignored', (await row(q.id)).status === 'rejected' && (await last()).id === q.id && !sent.length, sent);
await write(666, 'From someone who blocked the bot'); check('a person who blocked the bot does not stop it', (await last()).chat_id === '666');
await write(1, 'My own idea for the site'); check('approver: own request is approved at once', (await last()).status === 'approved');
const n = (await last()).id; const again = updates.at(-1);
await db.query('UPDATE telegram_bot SET next_update = $1', [again.update_id]); await write(50, 'A new wish after a restart');
check('the same message twice is saved once', Number((await db.query('SELECT count(*) FROM change_requests WHERE chat_id = 1')).rows[0].count) === 1 && (await last()).id > n);

r = await call('DELETE', '/bot'); r = await call('GET', ''); check('disconnect: bot gone, requests stay', r.data.bot === null && r.data.requests.length > 5, r);
await db.query("DELETE FROM users WHERE username LIKE '%' || $1", [tag]);
await db.end();
telegram.closeAllConnections(); telegram.close();
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
