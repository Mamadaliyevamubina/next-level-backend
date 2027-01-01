// Profiles: what counts as learned, the streak, levels, badges, pictures and who is online, against the LOCAL test backend.
// DATABASE_URL=<local db> node test/e2e-profile.mjs
import pg from 'pg';
import { loginAs } from './login.mjs';
import { DAY_NEEDS, gainsOf, levelOf, streakOf } from '../src/learning.js';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
let fails = 0;
const check = (name, good, r) => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${JSON.stringify(r)?.slice(0, 500)}`}`); };
const base = `${process.env.API || 'http://localhost:4000'}/api`;
const call = async (method, path, body, u) => {
  const pic = Buffer.isBuffer(body);
  const res = await fetch(base + path, { method, headers: { ...(u && { Authorization: `Bearer ${u.token}` }), ...(body && { 'Content-Type': pic ? 'image/jpeg' : 'application/json' }) }, body: body && (pic ? body : JSON.stringify(body)) });
  return { status: res.status, data: await res.json().catch(() => null) };
};

// The rules, without the server.
{
  const t = (id, q, awarded, day, more = {}) => ({ id, question_id: q, awarded, marks: 2, marked_by: 'ai', day, ms: id * 60000, ...more });
  const sum = (list) => gainsOf(list).gains.reduce((a, g) => a + g.points, 0);
  check('a first try gives its marks', sum([t(1, 'a', 2, '2027-01-01')]) === 2);
  check('the same question again gives nothing', sum([t(1, 'a', 2, '2027-01-01'), t(2, 'a', 2, '2027-01-01'), t(3, 'a', 2, '2027-01-02')]) === 2);
  check('copying the shown answer at once gives nothing', sum([t(1, 'a', 0, '2027-01-01'), t(2, 'a', 2, '2027-01-01')]) === 0);
  const fixed = gainsOf([t(1, 'a', 0, '2027-01-01'), t(2, 'a', 2, '2027-01-01'), t(3, 'a', 2, '2027-01-02')]).gains;
  check('putting it right on a later day counts once', fixed.length === 1 && fixed[0].points === 2 && fixed[0].fixed && fixed[0].day === '2027-01-02', fixed);
  check('only the missing marks count then', sum([t(1, 'a', 1, '2027-01-01'), t(2, 'a', 2, '2027-01-03')]) === 2);
  check('a mark students gave themselves gives nothing', sum([t(1, 'a', 2, '2027-01-01', { marked_by: 'self' })]) === 0);
  check('guessing fast gives nothing', sum([t(1, 'a', 2, '2027-01-01', { marked_by: 'auto', ms: 100000 }), t(2, 'b', 2, '2027-01-01', { marked_by: 'auto', ms: 101000 })]) === 2);
  check('homework sent together is not guessing', sum([t(1, 'a', 2, '2027-01-01', { marked_by: 'auto', ms: 100000, assignment_id: 1 }), t(2, 'b', 2, '2027-01-01', { marked_by: 'auto', ms: 100100, assignment_id: 1 })]) === 4);
  const days = (...list) => Object.fromEntries(list.map((d) => [`2027-01-${String(d).padStart(2, '0')}`, DAY_NEEDS]));
  const s = (list, today) => streakOf(days(...list), `2027-01-${today}`);
  check('days in a row', s([1, 2, 3], '03').streak === 3);
  check('today is not over yet', s([1, 2, 3], '04').streak === 3);
  check('one missed day is a rest day', s([1, 2, 4], '04').streak === 3 && s([1, 2], '04').resting);
  check('two missed days end it', s([1, 2, 5], '05').streak === 1 && s([1, 2, 5], '05').longest === 2);
  check('only one rest day a week', s([1, 2, 4, 6], '06').streak === 1, s([1, 2, 4, 6], '06'));
  check('a day needs more than one question', streakOf({ '2027-01-01': DAY_NEEDS - 1 }, '2027-01-01').streak === 0);
  check('levels', levelOf(0).level === 1 && levelOf(19).level === 1 && levelOf(20).level === 2 && levelOf(60).level === 3);
}

for (let i = 0; i < 100 && !(await db.query("SELECT 1 FROM content_files WHERE name = 'biology-paper4.json'")).rowCount; i++) await new Promise((ok) => setTimeout(ok, 300));
const tag = Date.now().toString(36);
const bio = (await db.query("SELECT id FROM subjects WHERE code = '0610'")).rows[0]?.id;
const make = async (role, name, status = 'approved') => {
  const { rows: [u] } = await db.query("INSERT INTO users (name, username, password_hash, role, status, grade, class_name) VALUES ($1, $2, 'x', $3, $4, 9, '9U') RETURNING id", [name, `${name.toLowerCase()}.p${tag}`, role, status]);
  if (role === 'student') await db.query('INSERT INTO student_subjects (student_id, subject_id) VALUES ($1, $2)', [u.id, bio]);
  return { id: u.id, token: await loginAs(db, u.id) };
};
const me = await make('student', 'Learner'); const mate = await make('student', 'Mate'); const teacher = await make('teacher', 'Teach'); const waiting = await make('student', 'Waiting', 'pending');

// Biology is there and is marked.
const papers = (await call('GET', '/papers', undefined, me)).data.papers.filter((p) => p.subject_code === '0610');
check('Biology IGCSE has its two papers', papers.length === 2 && papers[0].questions === 1000 && papers[1].questions === 829 && papers[0].chapters.length === 21, papers.map((p) => [p.number, p.questions]));
const { rows: mcq } = await db.query("SELECT id, final_answer FROM questions WHERE paper = 56 ORDER BY id LIMIT 12");
check('its answers are letters', mcq.every((q) => /^[A-D]$/.test(q.final_answer.trim())), mcq[0]);
const wrong = (q) => (q.final_answer.trim() === 'A' ? 'B' : 'A');
const answer = (q, a) => call('POST', `/questions/${q.id}/check`, { answer: a }, me);
// Real students need longer than this test: move the answers that are there back in time.
const age = (how) => db.query(`UPDATE attempts SET created_at = created_at - interval '${how}' WHERE user_id = $1`, [me.id]);

let r = await answer(mcq[0], mcq[0].final_answer.trim());
check('a right letter', r.status === 201 && r.data.correct, r);
let g = await call('GET', `/profiles/gain/${r.data.attempt.id}`, undefined, me);
check('its point shows at once', g.data.gained === 1 && g.data.points === 1 && g.data.level === 1 && g.data.next === 20 && g.data.today === 1, g);
r = await answer(mcq[1], mcq[1].final_answer.trim());
g = await call('GET', `/profiles/gain/${r.data.attempt.id}`, undefined, me);
check('a second answer within seconds gives none', g.data.gained === 0 && g.data.points === 1, g);
for (const q of mcq.slice(2, 4)) { await age('1 minute'); r = await answer(q, q.final_answer.trim()); }
g = await call('GET', `/profiles/gain/${r.data.attempt.id}`, undefined, me);
check('the third question makes it a day', g.data.new_day && g.data.streak === 1, g);
await age('1 minute'); await answer(mcq[4], wrong(mcq[4]));
let p = await call('GET', '/profiles/me', undefined, me);
check('my profile', p.status === 200 && p.data.own && p.data.points === 3 && p.data.streak === 1 && p.data.today === 3 && p.data.goal === 10 && p.data.subjects[0].full === 3 && p.data.subjects[0].answered === 5, p);
check('no mistake to put right on the same day', p.data.redo.count === 0, p.data.redo);
await age('1 day');
p = await call('GET', '/profiles/me', undefined, me);
check('the next day the mistakes wait', p.data.redo.count === 2 && p.data.redo.next === mcq[1].id && p.data.today === 0 && p.data.streak === 1, p.data);
await answer(mcq[4], mcq[4].final_answer.trim());
p = await call('GET', '/profiles/me', undefined, me);
check('a mistake put right', p.data.points === 4 && p.data.badges.find((b) => b.key === 'fixer').value === 1 && p.data.redo.count === 1 && p.data.days[0].subjects[0].fixed === 1, p.data);
const st = await call('GET', '/stats', undefined, me);
check('My progress shows the same streak', st.data.streak === p.data.streak, [st.data.streak, p.data.streak]);

// Others.
p = await call('GET', `/profiles/${me.id}`, undefined, mate);
check('a classmate sees the profile', p.status === 200 && !p.data.own && p.data.points === 4 && !p.data.redo && !p.data.questions && !JSON.stringify(p.data).includes(mcq[0].id), p.data);
check('no login, no profile', (await call('GET', `/profiles/${me.id}`)).status === 401);
check('not before approval', (await call('GET', `/profiles/${me.id}`, undefined, waiting)).status === 403);
check('teachers have no profile', (await call('GET', `/profiles/${teacher.id}`, undefined, mate)).status === 404);
check('a broken address', (await call('GET', '/profiles/x%27', undefined, mate)).status === 404);
check('the gain of somebody else’s answer is nothing', (await call('GET', `/profiles/gain/${r.data.attempt.id}`, undefined, mate)).data.gained === 0);

// Pictures.
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(5000, 7)]);
check('a small picture', (await call('PUT', '/profiles/picture', jpeg, me)).status === 200);
r = await call('GET', `/profiles/pictures?ids=${me.id},${mate.id},x`, undefined, mate);
check('classmates get it', r.data.pictures[me.id] === jpeg.toString('base64') && !(mate.id in r.data.pictures), Object.keys(r.data.pictures));
check('not without a login', (await call('GET', `/profiles/pictures?ids=${me.id}`)).status === 401);
check('a big picture is refused', (await call('PUT', '/profiles/picture', Buffer.concat([jpeg, Buffer.alloc(22_000)]), me)).status === 413);
check('a huge one too', (await call('PUT', '/profiles/picture', Buffer.concat([jpeg, Buffer.alloc(90_000)]), me)).status === 413);
check('something else is refused', (await call('PUT', '/profiles/picture', Buffer.from('<svg onload=alert(1)>'), me)).status === 400);
check('students cannot remove another picture', (await call('DELETE', `/profiles/${me.id}/picture`, undefined, mate)).status === 403);
check('a teacher can', (await call('DELETE', `/profiles/${me.id}/picture`, undefined, teacher)).status === 200 && !Object.keys((await call('GET', `/profiles/pictures?ids=${me.id}`, undefined, mate)).data.pictures).length);
await call('PUT', '/profiles/picture', jpeg, me);
check('and I can remove my own', (await call('DELETE', '/profiles/picture', undefined, me)).status === 200 && !(await db.query('SELECT 1 FROM profile_pictures WHERE user_id = $1', [me.id])).rowCount);

// Who is online.
await call('POST', '/profiles/here', { question: mcq[0].id }, me);
r = await call('POST', '/profiles/here', {}, mate);
check('one other is online', r.data.online === 1, r);
r = await call('GET', '/profiles/online', undefined, mate);
const line = (u) => r.data.students.find((s) => s.id === u.id);
check('solving Biology', r.data.my_class === '9U' && line(me)?.solving && /Biology/.test(line(me).subject) && !line(mate).solving && line(mate).me, r.data);
check('not which question', !JSON.stringify(r.data).includes(mcq[0].id));
await call('POST', '/profiles/here', { work: 'assignment' }, me);
r = await call('GET', '/profiles/online', undefined, teacher);
check('teachers see it too', line(me)?.work === 'assignment' && !r.data.students.some((s) => s.id === teacher.id), r.data);
await call('PATCH', '/account/settings', { settings: { showOnline: false } }, me);
await call('POST', '/profiles/here', { question: mcq[0].id }, me);
r = await call('GET', '/profiles/online', undefined, mate);
check('a student can hide', !line(me) && (await call('POST', '/profiles/here', {}, mate)).data.online === 0, r.data);

await db.query('DELETE FROM users WHERE id = ANY($1)', [[me.id, mate.id, teacher.id, waiting.id]]);
await db.end();
console.log(fails ? `${fails} FAILED` : 'All passed.');
process.exit(fails ? 1 : 0);
