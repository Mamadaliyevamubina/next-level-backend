// The private study group, checked against the LOCAL test backend and database (never the live site).
// Run: DATABASE_URL=<local db> JWT_SECRET=<same as the server> node test/e2e-group.mjs
import pg from 'pg';
import { loginAs } from './login.mjs';
import { CARDS, ITEMS, NOTES, PLAN, PLAN_IDS, addDays, today } from '../src/studyPlan.js';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
const ROOT = `${process.env.API || 'http://localhost:4000'}/api`;
let fails = 0;
const ok = (name, good, more = '') => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${more}`}`); };
const check = (name, r, status, extra = true) => ok(name, r.status === status && Boolean(extra), `${r.status} ${JSON.stringify(r.data)?.slice(0, 200)}`);
const http = async (who, method, path, body) => {
  const res = await fetch(ROOT + path, { method, headers: { ...(who && { Authorization: `Bearer ${who.token}` }), ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const call = (who, method, path, body) => http(who, method, `/physics-group${path}`, body);
// A server that has just started may still be loading the Physics questions.
for (let i = 0; i < 60; i++) {
  if ((await db.query('SELECT count(*)::int AS n FROM questions WHERE id = ANY($1)', [PLAN_IDS])).rows[0].n === PLAN_IDS.length) break;
  await new Promise((done) => setTimeout(done, 1000));
}
const tag = Date.now().toString(36);
const user = async (n, role, status = 'approved') => {
  const { rows: [u] } = await db.query(
    "INSERT INTO users (name, username, password_hash, role, status, grade) VALUES ($1, $2, 'x', $3, $4, 11) RETURNING id", [n, `group.${n}.${tag}`.toLowerCase(), role, status]);
  return { id: u.id, token: await loginAs(db, u.id) };
};
const boss = await user('Boss', 'super_admin'), boss2 = await user('Boss2', 'super_admin'), admin = await user('Admin', 'admin');
const a = await user('A', 'teacher'), b = await user('B', 'teacher'), out = await user('Out', 'teacher'), student = await user('S', 'student'), pending = await user('P', 'teacher', 'pending');
const chemistry = (await db.query("SELECT id FROM subjects WHERE code = '9701'")).rows[0].id, physics = (await db.query("SELECT id FROM subjects WHERE code = '9702'")).rows[0].id;
for (const t of [a, b, out]) await db.query('INSERT INTO teacher_subjects (teacher_id, subject_id) VALUES ($1, $2)', [t.id, chemistry]);
await db.query('INSERT INTO student_subjects (student_id, subject_id) VALUES ($1, $2)', [student.id, physics]);
let r;

// --- The plan's files ---
const inDb = new Map((await db.query('SELECT id, session, paper, chapter FROM questions WHERE id = ANY($1)', [PLAN_IDS])).rows.map((q) => [q.id, q]));
ok('every question of the plan is on the site, once', inDb.size === PLAN_IDS.length && new Set(PLAN_IDS).size === PLAN_IDS.length, `${inDb.size} of ${PLAN_IDS.length}`);
ok('the plan uses no question of 2025', [...inDb.values()].every((q) => !q.session.endsWith('25')));
ok('every day has a note, cards on its topic and a video', PLAN.days.every((d) => NOTES.some((n) => n.chapter === d.chapter && n.from <= d.n && d.n <= n.to) && CARDS.some((c) => c.chapter === d.chapter && c.day <= d.n) && d.videos.length));
ok('every day has one video to watch first, and at least six new cards', PLAN.days.every((d) => d.best?.length === 4 && /^[\w-]{11}$/.test(d.best[0]) && !d.videos.some((v) => v[0] === d.best[0]) && CARDS.filter((c) => c.day === d.n).length >= 6));
ok('cards have their own question and an answer', new Set(CARDS.map((c) => c.id)).size === CARDS.length && CARDS.every((c) => c.chapter && c.back));
ok('one thing a day, no key twice', new Set(ITEMS.map((i) => i.date)).size === ITEMS.length && new Set(ITEMS.map((i) => i.key)).size === ITEMS.length);
const exams = (await db.query('SELECT DISTINCT paper, exam_code FROM questions WHERE paper = ANY($1)', [PLAN.papers])).rows.map((q) => `${q.paper} ${q.exam_code}`);
ok('every timed paper is on the site', PLAN.mocks.every((m) => exams.includes(`${m.paper} ap-${m.exam}`)));

// --- Before the group exists, and who may start it ---
r = await call(boss, 'GET', '/me'); check('a super admin may start it', r, 200, r.data.can_start && !r.data.member);
r = await call(out, 'GET', '/me'); check('a teacher hears nothing about it', r, 200, JSON.stringify(r.data) === '{"member":false}');
for (const [n, w] of [['a teacher', out], ['an admin', admin], ['a student', student]]) check(`${n} cannot start it`, await call(w, 'POST', '/start'), 404);
check('a super admin starts it', await call(boss, 'POST', '/start'), 201);
check('it cannot be started twice', await call(boss2, 'POST', '/start'), 404);
r = await call(boss2, 'GET', '/me'); check('another super admin hears nothing about it', r, 200, JSON.stringify(r.data) === '{"member":false}');

// --- Members ---
r = await call(boss, 'GET', '/teachers'); check('the lead sees the teachers', r, 200, r.data.teachers.some((t) => t.id === a.id) && !r.data.teachers.some((t) => [student.id, pending.id, boss.id].includes(t.id)));
check('the lead adds a teacher', await call(boss, 'POST', '/members', { user_id: a.id }), 201);
check('and another one', await call(boss, 'POST', '/members', { user_id: b.id }), 201);
check('not twice', await call(boss, 'POST', '/members', { user_id: a.id }), 400);
check('a student cannot be added', await call(boss, 'POST', '/members', { user_id: student.id }), 400);
check('a pending teacher cannot be added', await call(boss, 'POST', '/members', { user_id: pending.id }), 400);
check('a member cannot add', await call(a, 'POST', '/members', { user_id: out.id }), 403);
check('a member cannot list the teachers', await call(a, 'GET', '/teachers'), 403);
check('a member cannot remove another', await call(a, 'DELETE', `/members/${b.id}`), 403);
check('a member cannot take the lead', await call(a, 'PUT', `/members/${a.id}/lead`), 403);

// --- Outsiders get "not found" everywhere ---
const day = PLAN.days[0], p1 = day.questions.find((q) => inDb.get(q).paper === 35), p2 = PLAN_IDS.find((q) => inDb.get(q).paper === 36);
const doors = [['GET', '/plan'], ['PUT', '/done', { item: 'd1', part: 'video', done: true }], ['PUT', '/move', { item: 'd1', date: null }], ['GET', '/sets/d1'], ['GET', '/practice'], ['GET', '/notes'],
  ['GET', '/cards'], ['POST', `/cards/${CARDS[0].id}`, { known: true }], ['GET', '/teachers'], ['POST', '/members', { user_id: out.id }], ['PUT', `/members/${out.id}/lead`], ['DELETE', `/members/${a.id}`],
  ['GET', '/messages'], ['POST', '/messages', { body: 'hi' }], ['DELETE', '/messages/1']];
for (const [n, w] of [['a teacher outside', out], ['a student', student], ['an admin', admin], ['another super admin', boss2]]) {
  const got = await Promise.all(doors.map(([m, p, body]) => call(w, m, p, body)));
  ok(`${n}: every address says not found`, got.every((x) => x.status === 404 && x.data.error === 'Not found.'), got.map((x) => x.status).join(' '));
}
check('without a login nothing opens', await call(null, 'GET', '/plan'), 401);

// --- Questions: members may practise AS Physics, and only practise it ---
check('a teacher of Chemistry outside the group cannot open it', await http(out, 'GET', `/questions/${p1}`), 404);
r = await http(a, 'GET', `/questions/${p1}?group=1`); check('a member can, and the answer is hidden first', r, 200, r.data.question.scheme_hidden && r.data.question.final_answer === '' && !r.data.question.criteria.length);
r = await http(a, 'GET', `/questions/${p2}?group=1`); check('also in Paper 2', r, 200, r.data.question.scheme_hidden || r.data.self_marking);
r = await http(a, 'GET', '/papers'); check('Paper 4 stays closed', r, 200, [35, 36].every((n) => r.data.papers.some((p) => p.number === n)) && !r.data.papers.some((p) => p.number === 37));
r = await http(a, 'GET', '/notes'); check('the school notes of other subjects do not open', r, 200, !r.data.subjects.some((s) => s.code === '9702'));
r = await http(student, 'GET', '/cards'); check('students do not see the group’s cards', r, 200, !r.data.decks.some((d) => d.subject_id === physics));
const right = (await db.query('SELECT final_answer FROM questions WHERE id = $1', [p1])).rows[0].final_answer.trim(), wrong = right === 'A' ? 'B' : 'A';
r = await http(a, 'POST', `/questions/${p1}/check`, { answer: wrong }); check('a member answers', r, 201, r.data.correct === false);
r = await http(a, 'GET', `/questions/${p1}?group=1`); check('then the answer shows', r, 200, r.data.question.final_answer.trim() === right);

// --- Plan and progress ---
r = await call(a, 'GET', '/plan'); check('the plan opens', r, 200, r.data.items.length === ITEMS.length && !r.data.lead && r.data.members.length === 3);
ok('my answer counts in its day', r.data.items.find((i) => i.key === 'd1').questions.tried === 1);
ok('others are shown without marks', r.data.members.every((m) => Object.keys(m).sort().join() === 'finished,id,lead,name,tried') && r.data.members.find((m) => m.id === a.id).tried === 1);
for (const part of ['video', 'note', 'cards']) check(`ticking ${part}`, await call(a, 'PUT', '/done', { item: 'd1', part, done: true }), 200);
check('ticking twice is fine', await call(a, 'PUT', '/done', { item: 'd1', part: 'video', done: true }), 200);
check('the questions cannot be ticked by hand', await call(a, 'PUT', '/done', { item: 'd1', part: 'questions', done: true }), 400);
check('a step that is not there', await call(a, 'PUT', '/done', { item: 'd1', part: 'mix', done: true }), 400);
check('a day that is not there', await call(a, 'PUT', '/done', { item: 'd99', part: 'video', done: true }), 400);
r = await call(b, 'GET', '/plan'); ok('a day is not finished before its questions', !r.data.members.find((m) => m.id === a.id).finished.length && !Object.values(r.data.items.find((i) => i.key === 'd1').parts).some(Boolean));
await db.query("INSERT INTO attempts (user_id, question_id, answer, awarded, marks, marked_by) SELECT $1, id, 'x', marks, marks, 'auto' FROM questions WHERE id = ANY($2) AND id <> $3", [a.id, day.questions, p1]);
r = await call(b, 'GET', '/plan'); ok('then it is, for the others too', r.data.members.find((m) => m.id === a.id).finished.join() === 'd1');
check('a tick is taken back', await call(a, 'PUT', '/done', { item: 'd1', part: 'video', done: false }), 200);
const to = addDays(ITEMS[0].date > today() ? ITEMS[0].date : today(), 3);
check('a day moves', await call(a, 'PUT', '/move', { item: 'd2', date: to }), 200);
r = await call(a, 'GET', '/plan'); const d2 = r.data.items.find((i) => i.key === 'd2'); ok('for me', d2.date === to && d2.planned === PLAN.days[1].date);
r = await call(b, 'GET', '/plan'); ok('and only for me', r.data.items.find((i) => i.key === 'd2').date === PLAN.days[1].date);
check('not into the past', await call(a, 'PUT', '/move', { item: 'd2', date: addDays(today(), -1) }), 400);
check('not to a day that does not exist', await call(a, 'PUT', '/move', { item: 'd2', date: '2027-02-31' }), 400);
check('an exam cannot be moved', await call(a, 'PUT', '/move', { item: 'x2027-05-12', date: to }), 400);
check('and it goes back', await call(a, 'PUT', '/move', { item: 'd2', date: null }), 200);

// --- Lists of questions ---
r = await call(a, 'GET', '/sets/d1'); check('the questions of a day in order', r, 200, r.data.questions.map((q) => q.id).join() === day.questions.join());
ok('without answers in them', !/final_answer|criteria/.test(JSON.stringify(r.data)));
r = await call(a, 'GET', '/sets/t-35-2'); check('a topic without 2025', r, 200, r.data.questions.length > 20 && r.data.questions.every((q) => q.paper === 35 && !/2025/.test(q.exam_label)));
r = await call(a, 'GET', '/sets/x-2027-02-05'); const mix = r.data.questions; check('a mix of ten', r, 200, mix.length === 10 && mix.filter((q) => q.paper === 35).length === 7);
const earlier = new Set(PLAN.days.filter((d) => d.date < '2027-02-01').flatMap((d) => d.questions)); ok('from the topics before that week', mix.every((q) => earlier.has(q.id)));
r = await call(b, 'GET', '/sets/x-2027-02-05'); ok('the same for everybody', r.data.questions.map((q) => q.id).join() === mix.map((q) => q.id).join());
r = await call(a, 'GET', '/sets/x-2027-01-08'); ok('the first week has one too', r.data.questions.length >= 7);
for (const k of ['t-37-2', 't-35-99', 'x-2027-02-04', 'd99', "d1'--", 'x2027-05-12']) check(`no list called ${k}`, await call(a, 'GET', `/sets/${encodeURIComponent(k)}`), 404);
r = await call(a, 'GET', '/sets/mistakes'); check('a mistake of today waits until tomorrow', r, 200, r.data.questions.length === 0);
const attempt = (q, days, good) => db.query("INSERT INTO attempts (user_id, question_id, answer, awarded, marks, marked_by, created_at) SELECT $1, id, 'x', CASE WHEN $4 THEN marks ELSE 0 END, marks, 'auto', now() - make_interval(days => $3) FROM questions WHERE id = $2", [b.id, q, days, good]);
const [m1, m2, m3, m4, m5] = PLAN.days[5].questions;
await attempt(m1, 3, false); await attempt(m2, 15, false); await attempt(m2, 14, true); await attempt(m3, 3, false); await attempt(m3, 2, true); await attempt(m4, 40, false); await attempt(m4, 39, true); await attempt(m5, 15, false); await attempt(m5, 1, true);
r = await call(b, 'GET', '/sets/mistakes'); check('mistakes: still wrong first, then the ones of two weeks ago once more', r, 200, r.data.questions.map((q) => q.id).join() === [m1, m2].join());
await attempt(m1, 0, true); r = await call(b, 'GET', '/sets/mistakes'); ok('the list stays the same while I work through it', r.data.questions.length === 2);
r = await call(b, 'GET', '/practice'); check('the topics with my progress', r, 200, r.data.chapters.length === 11 && r.data.mistakes === 2 && r.data.chapters[1].papers.reduce((t, p) => t + p.tried, 0) === 5);

// --- Notes and cards ---
r = await call(a, 'GET', '/notes'); check('the notes', r, 200, r.data.notes.length === NOTES.length);
r = await call(a, 'GET', '/cards?day=1'); check('the cards of the first day', r, 200, r.data.cards.length > 0 && r.data.cards.every((c) => c.day === 1));
const card = r.data.cards[0].id;
r = await call(a, 'POST', `/cards/${card}`, { known: false }); check('a card I did not know', r, 200, r.data.box === 1);
r = await call(a, 'GET', '/cards?day=2'); ok('comes back with the next day, after the new ones', r.data.cards.some((c) => c.id === card) && r.data.cards[0].day === 2);
r = await call(a, 'POST', `/cards/${card}`, { known: true }); check('a card I knew', r, 200, r.data.box === 2);
r = await call(a, 'GET', '/cards'); ok('rests until its day', !r.data.cards.length && r.data.decks.length === 11);
r = await call(a, 'GET', '/cards?chapter=7'); ok('a whole topic', r.data.cards.length && r.data.cards.every((c) => c.chapter === 7));
check('a card that is not there', await call(a, 'POST', '/cards/nothing', { known: true }), 400);
check('a review without an answer', await call(a, 'POST', `/cards/${card}`, {}), 400);

// --- Chat ---
check('an empty message', await call(a, 'POST', '/messages', { body: '  ' }), 400);
check('a message that is not text', await call(a, 'POST', '/messages', { body: { x: 1 } }), 400);
check('a message that is too long', await call(a, 'POST', '/messages', { body: 'x'.repeat(1001) }), 400);
r = await call(a, 'POST', '/messages', { body: 'Hello <b>all</b>' }); check('a member writes', r, 201); const m = r.data.id;
r = await call(b, 'GET', '/me'); ok('the others have one unread', r.data.unread === 1);
r = await call(a, 'GET', '/me'); ok('not the writer', r.data.unread === 0);
r = await call(b, 'GET', '/messages'); check('they read it as it was written', r, 200, r.data.messages.at(-1).body === 'Hello <b>all</b>');
r = await call(b, 'GET', '/me'); ok('then nothing is unread', r.data.unread === 0);
check('another member cannot delete it', await call(b, 'DELETE', `/messages/${m}`), 404);
check('the lead can', await call(boss, 'DELETE', `/messages/${m}`), 200);
for (let i = 0; i < 9; i++) await call(a, 'POST', '/messages', { body: `n${i}` });
await call(a, 'POST', '/messages', { body: 'n9' }); check('writing very fast is stopped', await call(a, 'POST', '/messages', { body: 'more' }), 429);

// --- Nothing of it reaches the school's pages ---
r = await http(boss2, 'GET', '/leaderboard?period=all'); ok('the competition has no teacher in it', r.status === 200 && ![a, b].some((t) => JSON.stringify(r.data).includes(`"id":${t.id},`)));
await db.query('UPDATE attempts SET created_at = now() WHERE user_id = ANY($1)', [[a.id, b.id]]);
r = await http(admin, 'GET', '/admin/overview'); check('the school’s numbers count students only', r, 200, r.data.activity.attempts_week === 0);
ok('the profile of a member says nothing about it', !/physics|study/i.test(JSON.stringify((await http(a, 'GET', '/auth/me')).data.user)));

// --- Leaving ---
check('the lead cannot leave the others alone', await call(boss, 'DELETE', `/members/${boss.id}`), 409);
check('the lead removes a member', await call(boss, 'DELETE', `/members/${a.id}`), 200);
check('who is out at once', await call(a, 'GET', '/plan'), 404);
check('also of the questions', await http(a, 'GET', `/questions/${p1}`), 404);
check('the lead hands the group over', await call(boss, 'PUT', `/members/${b.id}/lead`), 200);
check('and may leave now', await call(boss, 'DELETE', `/members/${boss.id}`), 200);
check('a stranger cannot be the lead', await call(b, 'PUT', `/members/${out.id}/lead`), 404);
await db.query("UPDATE users SET role = 'student' WHERE id = $1", [b.id]); check('a member who is no teacher any more is out', await call(b, 'GET', '/plan'), 404);
await db.query("UPDATE users SET role = 'teacher' WHERE id = $1", [b.id]);
check('the last one leaves', await call(b, 'DELETE', `/members/${b.id}`), 200);
r = await call(boss, 'GET', '/me'); ok('then it can be started again', r.data.can_start);

await db.query('DELETE FROM users WHERE id = ANY($1)', [[boss, boss2, admin, a, b, out, student, pending].map((u) => u.id)]);
await db.end();
console.log(fails ? `${fails} failed` : 'All good');
process.exit(fails ? 1 : 0);
