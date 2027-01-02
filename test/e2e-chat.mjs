// Class chat checks against the LOCAL test backend and database (never the live site).
// Run: DATABASE_URL=<local db> JWT_SECRET=<same as the server> node test/e2e-chat.mjs
import pg from 'pg';
import { loginAs } from './login.mjs';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
const B = `${process.env.API || 'http://localhost:4000'}/api/chat`;
let fails = 0;
const check = (name, r, status, extra = true) => {
  const good = r.status === status && Boolean(extra);
  if (!good) fails++;
  console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${r.status} ${JSON.stringify(r.data)?.slice(0, 200)}`}`);
};
const call = async (who, method, path, body) => {
  const res = await fetch(B + path, { method, headers: { ...(who && { Authorization: `Bearer ${who.token}` }), ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const tag = Date.now().toString(36);
const user = async (n, role, status = 'approved', className = '') => {
  const { rows: [u] } = await db.query(
    `INSERT INTO users (name, username, password_hash, role, status, class_name, grade) VALUES ($1, $2, 'x', $3, $4, $5, 11) RETURNING id, token_version`,
    [n, `chat.${n}.${tag}`.toLowerCase(), role, status, className]);
  return { id: u.id, token: await loginAs(db, u.id) };
};
const subject = (await db.query('SELECT id FROM subjects ORDER BY id LIMIT 1')).rows[0].id;
const addClass = async (n, teacher, sub) => (await db.query('INSERT INTO classes (name, grade, teacher_id, subject_id, capacity) VALUES ($1, 11, $2, $3, 20) RETURNING id', [n + tag, teacher?.id ?? null, sub])).rows[0].id;
const join = (s, t, c) => db.query('INSERT INTO student_subjects (student_id, subject_id, teacher_id, class_id) VALUES ($1, $2, $3, $4)', [s.id, subject, t?.id ?? null, c]);

const t1 = await user('T1', 'teacher'), t2 = await user('T2', 'teacher'), admin = await user('Admin', 'admin');
const c1 = await addClass('X', t1, subject), c2 = await addClass('Y', t2, subject), old = await addClass('Old', t1, null), none = await addClass('None', null, subject);
const a = await user('A', 'student'), b = await user('B', 'student'), other = await user('Other', 'student'), waiting = await user('Waiting', 'student', 'pending');
const oldIn = await user('OldIn', 'student', 'approved', `Old${tag}`), sneaky = await user('Sneaky', 'student', 'approved', `Old${tag}`), orphan = await user('Orphan', 'student');
await join(a, t1, c1); await join(b, t1, c1); await join(waiting, t1, c1); await join(other, t2, c2);
await join(oldIn, t1, null); await join(sneaky, t2, null); await join(orphan, null, none);
const M = `/${c1}/messages`;
let r;

check('no login is refused', await call(null, 'GET', '/rooms'), 401);
check('a pending student is refused', await call(waiting, 'GET', M), 403);
check('another class cannot read', await call(other, 'GET', M), 404);
check('another class cannot write', await call(other, 'POST', M, { body: 'hi' }), 404);
check('another teacher cannot read', await call(t2, 'GET', M), 404);
check('another teacher cannot open the chat', await call(t2, 'PATCH', `/${c1}`, { open: true }), 404);
check('a made-up class id is safe', await call(a, 'GET', '/abc/messages'), 404);
r = await call(a, 'GET', '/rooms'); check('a student sees only their class', r, 200, r.data.rooms.length === 1 && r.data.rooms[0].id === c1 && !r.data.rooms[0].supervisor);
r = await call(t1, 'GET', '/rooms'); check('a teacher sees only their classes', r, 200, r.data.rooms.length === 2 && r.data.rooms.every((x) => x.supervisor));
check('older class: its student gets in', await call(oldIn, 'GET', `/${old}/messages`), 200);
check('older class: typing the class name is not enough', await call(sneaky, 'GET', `/${old}/messages`), 404);

check('closed at first: students cannot write', await call(a, 'POST', M, { body: 'hi' }), 409);
check('a student cannot open the chat', await call(a, 'PATCH', `/${c1}`, { open: true }), 403);
check('a chat with no teacher cannot open', await call(admin, 'PATCH', `/${none}`, { open: true }), 409);
check('the teacher opens the chat', await call(t1, 'PATCH', `/${c1}`, { open: true }), 200);
check('an empty message is refused', await call(a, 'POST', M, { body: '   ' }), 400);
check('a message that is not text is refused', await call(a, 'POST', M, { body: { x: 1 } }), 400);
check('501 characters are refused', await call(a, 'POST', M, { body: 'x'.repeat(501) }), 400);
r = await call(a, 'POST', M, { body: 'first secret' }); check('a student writes', r, 201); const m1 = r.data.id;
r = await call(b, 'GET', '/rooms'); check('a classmate has 1 unread', r, 200, r.data.rooms[0].unread === 1);
r = await call(b, 'GET', M); check('a classmate reads it', r, 200, r.data.messages[0].body === 'first secret' && !r.data.students && !('reports' in r.data.messages[0]));
r = await call(b, 'GET', '/rooms'); check('then nothing is unread', r, 200, r.data.rooms[0].unread === 0);
const react = (who, emoji, id = m1, room = c1) => call(who, 'PUT', `/${room}/messages/${id}/reaction`, { emoji });
const seen = async (who) => (await call(who, 'GET', M)).data.messages.find((m) => m.id === m1).reactions;
r = await react(b, '👍'); check('reaction: a classmate reacts', r, 200, r.data.reactions.length === 1 && r.data.reactions[0].emoji === '👍' && r.data.reactions[0].count === 1 && r.data.reactions[0].mine);
r = await react(t1, '👍'); check('reaction: the teacher too, counted together', r, 200, r.data.reactions.length === 1 && r.data.reactions[0].count === 2 && r.data.reactions[0].who.length === 2);
r = await react(b, '❤️'); check('reaction: another one takes the place of the first', r, 200, r.data.reactions.length === 2 && r.data.reactions.every((x) => x.count === 1));
r = await seen(a); check('reaction: the writer sees them, none is theirs', { status: 200, data: r }, 200, r.length === 2 && r.every((x) => !x.mine));
r = await react(b, null); check('reaction: taken back', r, 200, r.data.reactions.length === 1 && !r.data.reactions[0].mine);
check('reaction: only from the list', await react(b, '💩'), 400); check('reaction: text is refused', await react(b, '<b>'), 400); check('reaction: an object is refused', await react(b, { x: 1 }), 400);
check('reaction: not from another class', await react(other, '👍'), 404); check('reaction: not through another class', await react(t2, '👍', m1, c2), 404); check('reaction: needs a login', await react(null, '👍'), 401);
await call(t1, 'PUT', `/${c1}/mutes/${b.id}`); check('reaction: not when muted', await react(b, '👍'), 403); await call(t1, 'DELETE', `/${c1}/mutes/${b.id}`);
await call(t1, 'PATCH', `/${c1}`, { open: false }); check('reaction: not when the chat is closed', await react(b, '👍'), 409); await call(t1, 'PATCH', `/${c1}`, { open: true });
check('a classmate cannot remove it', await call(b, 'DELETE', `${M}/${m1}`), 403);
check('nobody reports their own message', await call(a, 'POST', `${M}/${m1}/report`), 400);
check('a classmate reports it', await call(b, 'POST', `${M}/${m1}/report`), 200);
r = await call(t1, 'GET', '/rooms'); check('the teacher sees 1 report', r, 200, r.data.rooms.find((x) => x.id === c1).reports === 1);
check('a student cannot clear reports', await call(a, 'POST', `${M}/${m1}/keep`), 403);
check('a message is not reachable through another class', await call(t2, 'DELETE', `/${c2}/messages/${m1}`), 404);
check('the author removes it', await call(a, 'DELETE', `${M}/${m1}`), 200);
r = await seen(b); check('reaction: gone with the message', { status: 200, data: r }, 200, r.length === 0); check('reaction: not to a removed message', await react(b, '👍'), 409);
r = await call(b, 'GET', M); check('students no longer get the text', r, 200, r.data.messages[0].removed && r.data.messages[0].body === null && !JSON.stringify(r.data).includes('secret'));
r = await call(t1, 'GET', M); check('the teacher still sees the text and the report', r, 200, r.data.messages[0].body === 'first secret' && r.data.messages[0].reports === 1 && r.data.students.length === 2);
check('the teacher checks the report', await call(t1, 'POST', `${M}/${m1}/keep`), 200);
r = await call(t1, 'GET', '/rooms'); check('the report is closed', r, 200, r.data.rooms.find((x) => x.id === c1).reports === 0);

check('a student cannot mute', await call(a, 'PUT', `/${c1}/mutes/${b.id}`), 403);
check('the teacher cannot mute a student of another class', await call(t1, 'PUT', `/${c1}/mutes/${other.id}`), 404);
check('the teacher mutes a student', await call(t1, 'PUT', `/${c1}/mutes/${b.id}`), 200);
check('muting twice is fine', await call(t1, 'PUT', `/${c1}/mutes/${b.id}`), 200);
check('a muted student cannot write', await call(b, 'POST', M, { body: 'hi' }), 403);
check('a muted student can read', await call(b, 'GET', M), 200);
check('the teacher unmutes', await call(t1, 'DELETE', `/${c1}/mutes/${b.id}`), 200);
check('the student writes again', await call(b, 'POST', M, { body: 'hi' }), 201);
r = await call(t1, 'POST', M, { body: 'hello class' }); check('the teacher writes', r, 201);
check('a teacher message cannot be reported', await call(b, 'POST', `${M}/${r.data.id}/report`), 400);
check('an admin reads every class', await call(admin, 'GET', M), 200);
for (let i = 0; i < 7; i++) await call(a, 'POST', M, { body: `fast ${i}` });
check('writing too fast is stopped', await call(a, 'POST', M, { body: 'fast' }), 429);
await db.query(`INSERT INTO class_messages (class_id, user_id, author_name, body) SELECT $1, $2, 'A', 'n' || g FROM generate_series(1, 60) g`, [c1, a.id]);
r = await call(b, 'GET', M); check('the newest 50 come first', r, 200, r.data.messages.length === 50 && r.data.more && r.data.messages.at(-1).body === 'n60');
r = await call(b, 'GET', `${M}?before=${r.data.messages[0].id}`); check('older messages load', r, 200, r.data.messages.at(-1).body === 'n10' && !r.data.more);
// Replies, the pinned message, who has seen a message, and the list of chats. (Written straight into the database: 8 messages in 30 seconds is the limit.)
const write = async (u, body, extra = {}) => (await db.query('INSERT INTO class_messages (class_id, user_id, author_name, by_teacher, body, reply_to) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [extra.room || c1, u.id, 'N', u === t1, body, extra.reply || null])).rows[0].id;
await db.query('DELETE FROM class_chat_reads WHERE class_id = $1', [c1]);
const ask = await write(a, 'my question'), foreign = await write(other, 'other class', { room: c2 });
r = await call(t1, 'GET', '/rooms'); let mine1 = r.data.rooms.find((x) => x.id === c1);
check('the list shows the last message and the unread count', r, 200, mine1.last.body === 'my question' && mine1.unread > 0 && mine1.students === 2);
r = await call(t1, 'POST', M, { body: 'my answer', reply_to: ask }); check('the teacher replies', r, 201); const reply = r.data.id;
r = await call(t1, 'POST', M, { body: 'sneaky reply', reply_to: foreign }); const bad = r.data.id;
r = await call(b, 'GET', M); const got = (id) => r.data.messages.find((x) => x.id === id);
check('the reply shows the question', r, 200, got(reply).reply.body === 'my question' && !('user_id' in got(reply)));
check('a reply never shows another class', r, 200, got(bad).reply === null);
r = await call(t1, 'GET', M); check('the teacher sees how many have seen it, and may mute the writer', r, 200, got(reply).seen === 1 && got(ask).user_id === a.id && r.data.read_to < ask);
check('a student cannot pin', await call(a, 'PUT', `/${c1}/pin/${reply}`), 403);
check('a message of another class cannot be pinned', await call(t1, 'PUT', `/${c1}/pin/${foreign}`), 404);
check('the teacher pins', await call(t1, 'PUT', `/${c1}/pin/${ask}`), 200); await call(t1, 'PUT', `/${c1}/pin/${reply}`);
r = await call(b, 'GET', M); check('one message is pinned, the newest choice', r, 200, r.data.pinned.id === reply);
await call(t1, 'DELETE', `${M}/${ask}`);
r = await call(b, 'GET', M); check('students do not see a removed message inside a reply', r, 200, got(reply).reply.body === null);
await call(t1, 'DELETE', `/${c1}/pin`);
r = await call(b, 'GET', M); check('unpinned', r, 200, r.data.pinned === null);

// One chat for the whole class: the subjects are tags.
const bio = (await db.query('SELECT id FROM subjects ORDER BY id OFFSET 1 LIMIT 1')).rows[0].id;
const tb = await user('TBio', 'teacher'), onlyBio = await user('OnlyBio', 'student');
const both = (await db.query("INSERT INTO classes (name, grade, teacher_id, subject_id, capacity) VALUES ($1, 11, $2, $3, 20), ($4, 10, $2, $3, 20) RETURNING id", [` x${tag} `, tb.id, bio, `X${tag}`])).rows.map((x) => x.id);
const cb = both[0];
await db.query('INSERT INTO student_subjects (student_id, subject_id, teacher_id, class_id) VALUES ($1, $3, $4, $5), ($2, $3, $4, $5)', [a.id, onlyBio.id, bio, tb.id, cb]);
await db.query("UPDATE class_messages SET created_at = now() - interval '1 hour' WHERE user_id = ANY($1)", [[a.id, t1.id]]);
r = await call(a, 'GET', '/rooms'); check('one chat for the class, with a tag for each subject', r, 200, r.data.rooms.length === 1 && r.data.rooms[0].id === c1 && r.data.rooms[0].tags.length === 2 && r.data.rooms[0].tags.every((x) => x.mine));
r = await call(tb, 'GET', '/rooms'); check('the same name in another grade is another class', r, 200, r.data.rooms.length === 2 && r.data.rooms.find((x) => x.id === c1)?.open === true);
check('a student of two subjects must choose the tag', await call(a, 'POST', M, { body: 'no tag' }), 400);
check('a tag of another class is refused', await call(a, 'POST', M, { body: 'x', tag: c2 }), 400);
check('a subject the student does not take is refused', await call(onlyBio, 'POST', M, { body: 'x', tag: c1 }), 400);
await call(tb, 'GET', M);
r = await call(a, 'POST', M, { body: 'about biology', tag: cb }); check('a tagged message', r, 201); const tagged = r.data.id;
r = await call(a, 'POST', M, { body: 'about the other one', tag: c1, reply_to: tagged }); check('a reply may have another tag', r, 201); const second = r.data.id;
r = await call(tb, 'GET', '/rooms'); const his = r.data.rooms.find((x) => x.id === c1); check('the teacher sees all, and how many are about their subject', r, 200, his.unread === 2 && his.unread_mine === 1);
const bells = async (u) => (await (await fetch(B.replace('/chat', '/notifications'), { headers: { Authorization: `Bearer ${u.token}` } })).json()).items.find((x) => x.kind === 'chat');
check('the bell counts only the teacher’s subject', { status: 200 }, 200, (await bells(tb))?.count === 1);
r = await call(tb, 'GET', `/${cb}/messages`); check('any class of the room opens the same chat', r, 200, got(tagged)?.tag === cb && got(second)?.tag === c1 && got(second).reply.body === 'about biology' && r.data.students.length === 3);
check('either teacher can look after every message', await call(tb, 'DELETE', `${M}/${second}`), 200);
check('a teacher mutes for the whole class chat', await call(tb, 'PUT', `/${c1}/mutes/${b.id}`), 200);
check('a muted student cannot use another tag', await call(b, 'POST', M, { body: 'hi', tag: c1 }), 403);
check('the other teacher unmutes', await call(t1, 'DELETE', `/${c1}/mutes/${b.id}`), 200);
await call(t1, 'PUT', `/${c1}/pin/${tagged}`); r = await call(onlyBio, 'GET', M); check('the pin is for the whole class', r, 200, r.data.pinned?.id === tagged && r.data.messages.length === 50 && !r.data.students);
check('a student of another class still gets nothing', await call(other, 'GET', `/${cb}/messages`), 404);

check('the teacher closes the chat', await call(t1, 'PATCH', `/${c1}`, { open: false }), 200);
check('then students cannot write', await call(b, 'POST', M, { body: 'hi' }), 409);
check('in no subject', await call(onlyBio, 'POST', M, { body: 'hi' }), 409);
await db.query('DELETE FROM student_subjects WHERE student_id = $1', [b.id]);
check('a student who leaves the class loses the chat', await call(b, 'GET', M), 404);

await db.query('DELETE FROM classes WHERE id = ANY($1)', [[c1, c2, old, none, ...both]]);
await db.query('DELETE FROM users WHERE id = ANY($1)', [[t1, t2, admin, a, b, other, waiting, oldIn, sneaky, orphan, tb, onlyBio].map((u) => u.id)]);
await db.end();
console.log(fails ? `\n${fails} failed` : '\nAll chat checks passed');
process.exit(fails ? 1 : 0);
