// The official test: fair, and no way to cheat through the website, against the LOCAL test backend.
// Run: DATABASE_URL=<local db> node test/e2e-test.mjs
import pg from 'pg';
import { loginAs } from './login.mjs';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
let fails = 0;
const check = (name, good, r) => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${JSON.stringify(r?.data ?? r)?.slice(0, 400)}`}`); };
let asked = 0;
const call = async (method, path, body, who) => {
  asked += 1;
  const res = await fetch(`${process.env.API || 'http://localhost:4000'}/api${path}`, { method, headers: { ...(who && { Authorization: `Bearer ${who.token}` }), ...(body !== undefined && { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const tag = Date.now().toString(36);
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const make = async (role, name, cls = '', grade = null) => {
  const { rows: [u] } = await db.query("INSERT INTO users (name, username, password_hash, role, status, grade, class_name) VALUES ($1, $2, 'x', $3, 'approved', $4, $5) RETURNING id", [name, `${name.toLowerCase().replace(/\W/g, '')}.q${tag}`, role, grade, cls]);
  return { id: u.id, name, token: await loginAs(db, u.id) };
};
const teacher = await make('teacher', 'Quiz Teacher'); const other = await make('teacher', 'Other Teacher'); const boss = await make('super_admin', 'Quiz Boss');
const [ali, lola, umar] = [await make('student', 'Ali', '5Q', 5), await make('student', 'Lola', '5Q', 5), await make('student', 'Umar', '5Q', 5)];
const outsider = await make('student', 'Outsider', '9Q', 9);
await db.query("INSERT INTO classes (name, grade, teacher_id) VALUES ('5Q', 5, $1), ('9Q', 9, $2)", [teacher.id, other.id]);
import { newLayout } from '../src/classTest.js';
let r;
const ids = new Map([[ali, 'device-ali-1'], [lola, 'device-lola-1'], [umar, 'device-umar-1'], [outsider, 'device-out-1']]);
const look = async (who, id, device = ids.get(who)) => call('GET', `/tests/${id}?device=${device}`, undefined, who);
const join = (who, id, more) => call('POST', `/tests/${id}/join`, { device: ids.get(who), ...more }, who);
const send = (who, id, answers, device = ids.get(who)) => call('POST', `/tests/${id}/answers`, { device, answers }, who);
const lead = (id, what, body = {}) => call('POST', `/teacher/tests/${id}/${what}`, body, teacher);
const past = (id, s) => db.query("UPDATE class_tests SET ends_at = now() - make_interval(secs => $2) WHERE id = $1", [id, s]);

// --- Orders ---
const QS = Array.from({ length: 12 }, (_, i) => ({ text: `Question ${i}?`, options: [`right${i}`, `b${i}`, `c${i}`, `d${i}`], right: 0, seconds: 20, why: `Secret reason ${i}.` }));
QS.push({ text: 'Yes or no?', options: ['True', 'False'], right: 1, seconds: 20, why: 'Secret reason 12.' });
const many = Array.from({ length: 200 }, () => newLayout(QS));
check('every order has each question once and each answer once', many.every((l) => new Set(l.q).size === 13 && l.q.every((i, n) => new Set(l.o[n]).size === QS[i].options.length)));
check('200 students: 200 different orders', new Set(many.map((l) => JSON.stringify(l))).size === 200);
const first = Array(4).fill(0); many.forEach((l) => l.o.forEach((o) => o.length === 4 && (first[o.indexOf(0)] += 1)));
check('the right answer stands in every place equally often', first.every((n) => n > 480 && n < 720), first);
check('True stays before False', many.every((l) => l.o[l.q.indexOf(12)].join() === '0,1'));

// --- Opening one ---
const quiz = (await call('POST', '/teacher/quizzes', { title: 'Unit test', questions: QS }, teacher)).data.id;
const open = (more, who = teacher) => call('POST', '/teacher/tests', { quiz, class_name: '5Q', minutes: 20, ...more }, who);
r = await open({ minutes: 7 }); check('a strange length is refused', r.status === 400, r);
r = await open({ class_name: '9Q' }); check('a class of somebody else is refused', r.status === 400, r);
r = await open({}, other); check("somebody else's quiz is refused", r.status === 404, r);
r = await open({}, ali); check('students cannot open a test', r.status === 403, r);
r = await open({}); const id = r.data.id; check('a test is opened', r.status === 201 && id, r);
r = await open({}); check('only one open test for a class', r.status === 409, r);
r = await call('GET', '/quiz/now', undefined, ali); check('the class sees it', r.data.test?.id === id && !r.data.test.result, r);
r = await call('GET', '/quiz/now', undefined, outsider); check('another class does not', r.data.test === null, r);
r = await look(outsider, id); check('nor can it be opened from another class', r.status === 404, r);
r = await join(outsider, id); check('or joined', r.status === 404, r);
for (const [who, what] of [[other, 'another teacher'], [ali, 'a student']]) { r = await call('GET', `/teacher/tests/${id}`, undefined, who); check(`${what} cannot see the teacher's page`, [403, 404].includes(r.status), r); }

// --- Before the start ---
r = await join(ali, id); check('joined, and no question is sent yet', r.data.state === 'waiting' && r.data.joined && !r.data.questions, r);
await join(lola, id);
r = await send(ali, id, { 0: 0 }); check('no answers before the start', r.status === 409, r);
r = await call('GET', `/teacher/tests/${id}`, undefined, teacher); check('the teacher sees who is ready', r.data.students.map((s) => s.status).join() === 'ready,ready,absent', r);
const waiting = look(ali, `${id}`, `${ids.get(ali)}&key=${encodeURIComponent((await look(ali, id)).data.key)}`); await wait(200);
const t0 = Date.now(); r = await lead(id, 'start'); const news = await waiting;
check('everybody gets the questions the moment it starts', news.data.state === 'running' && news.data.questions.length === 13 && Date.now() - t0 < 1500, news);
r = await lead(id, 'start'); check('it starts once', r.status === 409, r);

// --- Writing ---
const a = (await look(ali, id)).data; const l = (await look(lola, id)).data;
check('two students: a different order', JSON.stringify(a.questions) !== JSON.stringify(l.questions) && [...a.questions.map((q) => q.text)].sort().join() === [...l.questions.map((q) => q.text)].sort().join());
check('the same order after loading the page again', JSON.stringify((await look(ali, id)).data.questions) === JSON.stringify(a.questions));
check('no right answers and no reasons are sent', !/Secret|"right"|correct|cancelled/.test(JSON.stringify(a)), a);
check('the same time for both', Math.abs(a.ends_in - l.ends_in) < 1000 && a.ends_in > 1190000, a.ends_in);
const at = (v, i) => v.questions.findIndex((q) => q.text === QS[i].text); const opt = (v, i, k) => v.questions[at(v, i)].options.indexOf(QS[i].options[k]);
const pick = (v, list) => Object.fromEntries(list.map(([i, k]) => [at(v, i), opt(v, i, k)]));
r = await send(ali, id, pick(a, [[0, 0], [1, 0], [2, 1]])); check('answers are saved, and nobody is told if they are right', r.status === 200 && JSON.stringify(r.data) === '{"ok":true}', r);
r = await send(ali, id, pick(a, [[2, 0]])); r = (await look(ali, id)).data; check('a choice can be changed, and comes back after a reload', r.answers[at(a, 2)] === opt(a, 2, 0) && r.answers.filter((x) => x !== null).length === 3, r.answers);
for (const [what, bad] of [['no such question', { 13: 0 }], ['no such answer', { [at(a, 12)]: 2 }], ['words', { 0: 'x' }], ['a strange key', { __proto__x: 0 }], ['a list', null]]) { r = await send(ali, id, bad); check(`refused: ${what}`, [400, 409].includes(r.status), r); }
r = await send(umar, id, { 0: 0 }); check('no answers without joining', r.status === 409, r);
r = await call('GET', `/teacher/tests/${id}`, undefined, teacher); check('the teacher sees how far they are, and no scores', r.data.students[0].answered === 3 && r.data.students[0].status === 'writing' && !/"right"|Secret/.test(JSON.stringify(r.data)), r);
r = await call('GET', '/tests', undefined, ali); check('nor are scores in the list of my tests', !/right|total/.test(JSON.stringify(r.data.tests)), r);

// --- Another device ---
r = await look(ali, id, 'device-friend'); check('on a second device there are no questions', r.data.taken && !r.data.questions, r);
r = await send(ali, id, { 0: 0 }, 'device-friend'); check('and no answers are taken from it', r.status === 409, r);
r = await call('POST', `/tests/${id}/join`, { device: 'device-tablet' }, ali); check('opening it does not move the test', r.data.taken, r);
r = await call('POST', `/tests/${id}/join`, { device: 'device-tablet', take: true }, ali); check('"Go on here" moves it, with the answers', r.data.questions?.length === 13 && r.data.answers.filter((x) => x !== null).length === 3, r);
r = await send(ali, id, { 0: 0 }); check('the old device is closed then', r.status === 409, r); ids.set(ali, 'device-tablet');
r = await call('POST', `/tests/${id}/join`, { device: 'x y' }, ali); check('a strange device name is refused', r.status === 400, r);

// --- The chat is closed meanwhile ---
await db.query("INSERT INTO subjects (id, name) VALUES ('cs-test', 'CS Test') ON CONFLICT DO NOTHING").catch(() => {});
const { rows: [room] } = await db.query("INSERT INTO classes (name, grade, teacher_id, chat_open) VALUES ('10Q', 10, $1, true) RETURNING id", [teacher.id]);
const [nora, otabek] = [await make('student', 'Nora', '10Q', 10), await make('student', 'Otabek', '10Q', 10)]; ids.set(nora, 'device-nora'); ids.set(otabek, 'device-otabek');
for (const s of [nora, otabek]) await db.query('INSERT INTO student_subjects (student_id, subject_id, teacher_id, class_id) SELECT $1, id, $2, $3 FROM subjects LIMIT 1', [s.id, teacher.id, room.id]);
const say = (who) => call('POST', `/chat/${room.id}/messages`, { body: 'Number 3 is B' }, who);
r = await say(nora); const spoke = r.status; check('before a test they can write in the chat', [200, 201].includes(spoke), r);
const second = (await open({ class_name: '10Q', minutes: 10 })).data.id; await join(nora, second); await lead(second, 'start');
r = await say(nora); check('during the test they cannot', r.status === 409 && /writing a test/.test(r.data.error), r);
await call('POST', `/tests/${second}/submit`, { device: 'device-nora' }, nora); r = await say(nora); check('also not after handing in early', r.status === 409, r);
r = await say(teacher); check('the teacher can', [200, 201].includes(r.status), r);
await lead(second, 'end'); r = await say(nora); check('after the test they can again', [200, 201].includes(r.status), r);

// --- The end ---
r = await call('POST', `/tests/${id}/submit`, { device: 'device-friend' }, ali); check('nobody hands it in from another device', r.data.state === 'running' || r.data.taken, r);
r = await call('POST', `/tests/${id}/submit`, { device: ids.get(ali) }, ali); check('handed in: no score and no answers yet', r.data.state === 'done' && r.data.answered === 3 && !/"right"|Secret/.test(JSON.stringify(r.data)), r);
r = await send(ali, id, { 0: 1 }); check('nothing changes after handing in', r.status === 409, r);
await send(lola, id, pick(l, [[0, 0], [5, 2]]));
r = await lead(id, 'time', { minutes: 5 }); check('more time for everybody', r.data.ends_in > 1450000, r.data.ends_in);
r = await look(lola, id); check('the student has it too', r.data.ends_in > 1450000, r);
await past(id, 1); r = await send(lola, id, pick(l, [[1, 0]])); check('an answer of the last second still counts (slow internet)', r.status === 200, r);
await past(id, 5); r = await send(lola, id, pick(l, [[2, 0]])); check('later answers do not', r.status === 409, r);
r = await join(umar, id); check('too late to join', r.data.state === 'missed', r);
r = await call('GET', `/teacher/tests/${id}`, undefined, teacher); check('over by itself, with the scores', r.data.state === 'over' && r.data.students.map((s) => s.right).join() === '3,2,', r);
check('what was chosen for each question', r.data.questions[5].chose.join() === '0,0,1,0' && r.data.questions[0].chose.join() === '2,0,0,0', r.data.questions);
r = await look(ali, id); check('the student sees no result before it is shared', r.data.state === 'done' && !/"right"|Secret/.test(JSON.stringify(r.data)), r);

// --- Somebody was ill ---
r = await lead(id, 'time', { minutes: 20, student: outsider.id }); check('no time for a student of another class', r.status === 404, r);
r = await lead(id, 'time', { minutes: 20, student: umar.id }); check('time for somebody who was not there', r.data.state === 'running' && r.data.students[2].status === 'writing' && r.data.students[2].ends_in > 1190000, r);
r = await lead(id, 'share'); check('no sharing while somebody writes', r.status === 409, r);
r = await call('GET', '/quiz/now', undefined, umar); check('only that student is called', r.data.test?.id === id && (await call('GET', '/quiz/now', undefined, lola)).data.test === null, r);
r = await join(umar, id); check('they write on their own device', r.data.state === 'running' && r.data.questions.length === 13 && r.data.ends_in > 1190000, r);
await send(umar, id, pick(r.data, [[3, 0]])); r = await send(lola, id, pick(l, [[2, 0]])); check('the others cannot go on', r.status === 409, r);
r = await lead(id, 'end'); check('the teacher ends it', r.data.state === 'over' && r.data.students[2].right === 1, r);
r = await lead(id, 'time', { minutes: 1, student: lola.id }); const again = r.data.students[1]; check('a second chance is as long as the teacher says', again.status === 'writing' && again.ends_in > 50000 && again.ends_in <= 61000, r); await lead(id, 'end');

// --- A bad question, and the results ---
r = await lead(id, 'cancel', { question: 1, cancelled: true }); check('a cancelled question counts for nobody', r.data.students.map((s) => `${s.right}/${s.total}`).join() === '2/12,1/12,1/12', r.data.students);
r = await lead(id, 'cancel', { question: 99, cancelled: true }); check('no such question', r.status === 400, r);
r = await lead(id, 'share'); check('shared', r.data.shared, r);
r = await call('GET', '/quiz/now', undefined, ali); check('the student is told once', r.data.test?.result && r.data.test.id === id, r);
r = await call('GET', '/notifications', undefined, ali); check('and by the bell', r.data.items.some((n) => n.kind === 'test_result' && n.id === id), r);
r = await look(ali, id); check('the student sees score, right answers and reasons', r.data.state === 'shared' && r.data.right === 2 && r.data.total === 12 && r.data.questions.length === 13 && /Secret reason/.test(JSON.stringify(r.data)) && r.data.questions.filter((q) => q.cancelled).length === 1, r);
r = await call('GET', '/quiz/now', undefined, ali); check('then not again', r.data.test === null, r);
r = await call('GET', '/tests', undefined, ali); check('it stays in the list', r.data.tests[0].right === 2 && r.data.tests[0].total === 12, r);
r = await lead(id, 'time', { minutes: 5, student: lola.id }); check('no more time once the answers are known', r.status === 409, r);
r = await call('PUT', `/teacher/quizzes/${quiz}`, { title: 'Changed', questions: QS.slice(0, 1) }, teacher); r = await look(ali, id); check('changing the quiz does not change the test', r.data.total === 12 && r.data.title === 'Unit test', r);
r = await call('GET', `/teacher/tests/${id}`, undefined, boss); check('an admin can look', r.status === 200, r);

// --- A whole class at once ---
const big = []; for (let i = 0; i < 30; i++) { const s = await make('student', `Pupil${i}`, '7Q', 7); ids.set(s, `device-pupil-${i}`); big.push(s); }
await db.query("INSERT INTO classes (name, grade, teacher_id) VALUES ('7Q', 7, $1)", [teacher.id]);
await call('PUT', `/teacher/quizzes/${quiz}`, { title: 'Big', questions: QS }, teacher);
const full = (await open({ class_name: '7Q', minutes: 30 })).data.id; await Promise.all(big.map((s) => join(s, full))); await lead(full, 'start');
const began = Date.now();
const done = await Promise.all(big.map(async (s, n) => { const v = (await look(s, full)).data; let slow = 0; for (let i = 0; i < 13; i++) { const t = Date.now(); const x = await send(s, full, pick(v, [[i, i < n % 13 ? QS[i].right : (QS[i].right + 1) % QS[i].options.length]])); slow = Math.max(slow, Date.now() - t); if (x.status !== 200) return 9e9; } await call('POST', `/tests/${full}/submit`, { device: ids.get(s) }, s); return slow; }));
check(`30 students send 390 answers in ${Date.now() - began} ms, the slowest took ${Math.max(...done)} ms`, Math.max(...done) < 2000, done);
r = await lead(full, 'end'); check('every score is right', r.data.students.length === 30 && r.data.students.every((s) => s.right === Number(s.name.slice(5)) % 13 && s.status === 'sent'), r.data.students);
r = await call('DELETE', `/teacher/tests/${full}`, undefined, other); check('another teacher cannot delete it', r.status === 404, r);
r = await call('DELETE', `/teacher/tests/${full}`, undefined, teacher); check('the teacher can', r.status === 200 && (await db.query('SELECT 1 FROM class_test_answers WHERE test_id = $1', [full])).rowCount === 0, r);

console.log(fails ? `${fails} FAILED` : 'All test checks passed');
await db.end(); process.exit(fails ? 1 : 0);
