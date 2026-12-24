// Class chat checks against the LOCAL test backend and database (never the live site).
// Run: DATABASE_URL=<local db> JWT_SECRET=<same as the server> node test/e2e-chat.mjs
import pg from 'pg';
import jwt from 'jsonwebtoken';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
const B = 'http://localhost:4000/api/chat';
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
  return { id: u.id, token: jwt.sign({ sub: u.id, v: u.token_version }, process.env.JWT_SECRET, { expiresIn: '1h' }) };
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
check('a classmate cannot remove it', await call(b, 'DELETE', `${M}/${m1}`), 403);
check('nobody reports their own message', await call(a, 'POST', `${M}/${m1}/report`), 400);
check('a classmate reports it', await call(b, 'POST', `${M}/${m1}/report`), 200);
r = await call(t1, 'GET', '/rooms'); check('the teacher sees 1 report', r, 200, r.data.rooms.find((x) => x.id === c1).reports === 1);
check('a student cannot clear reports', await call(a, 'POST', `${M}/${m1}/keep`), 403);
check('a message is not reachable through another class', await call(t2, 'DELETE', `/${c2}/messages/${m1}`), 404);
check('the author removes it', await call(a, 'DELETE', `${M}/${m1}`), 200);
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
check('the teacher closes the chat', await call(t1, 'PATCH', `/${c1}`, { open: false }), 200);
check('then students cannot write', await call(b, 'POST', M, { body: 'hi' }), 409);
await db.query('DELETE FROM student_subjects WHERE student_id = $1', [b.id]);
check('a student who leaves the class loses the chat', await call(b, 'GET', M), 404);

await db.query('DELETE FROM classes WHERE id = ANY($1)', [[c1, c2, old, none]]);
await db.query('DELETE FROM users WHERE id = ANY($1)', [[t1, t2, admin, a, b, other, waiting, oldIn, sneaky, orphan].map((u) => u.id)]);
await db.end();
console.log(fails ? `\n${fails} failed` : '\nAll chat checks passed');
process.exit(fails ? 1 : 0);
