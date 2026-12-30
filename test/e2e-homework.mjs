// Checking homework: who may do it, what is saved, and what the student sees. LOCAL test database only.
// Run: DATABASE_URL=<local db> node test/e2e-homework.mjs   (the server must have loaded its questions, with no AI key)
import pg from 'pg';
import { loginAs } from './login.mjs';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
let fails = 0;
const check = (name, good, r) => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${r?.status ?? ''} ${JSON.stringify(r?.data ?? r)?.slice(0, 300)}`}`); };
const call = async (method, path, body, token) => {
  const res = await fetch(`${process.env.API || 'http://localhost:4000'}/api${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const tag = Date.now().toString(36);
const make = async (role, name) => {
  const { rows: [u] } = await db.query("INSERT INTO users (name, username, password_hash, role, status, grade, class_name) VALUES ($1, $2, 'x', $3, 'approved', 10, '10T') RETURNING id", [name, `${name.toLowerCase()}.${tag}`, role]);
  return { id: u.id, token: await loginAs(db, u.id) };
};
const teacher = await make('teacher', 'Teacher'); const other = await make('teacher', 'Other'); const admin = await make('admin', 'Admin');
const pupil = await make('student', 'Pupil'); const outsider = await make('student', 'Outsider');
const { rows: qs } = await db.query("SELECT id, marks, paper FROM questions WHERE marks >= 2 AND answer_type = 'text' AND jsonb_array_length(to_jsonb(criteria)) >= 2 ORDER BY id LIMIT 3");
const { rows: [a] } = await db.query("INSERT INTO assignments (teacher_id, title) VALUES ($1, 'Homework') RETURNING id", [teacher.id]);
const { rows: [mock] } = await db.query("INSERT INTO assignments (teacher_id, title, kind, time_limit_min) VALUES ($1, 'Mock', 'mock', 30) RETURNING id", [teacher.id]);
for (const [i, q] of qs.entries()) await db.query('INSERT INTO assignment_questions VALUES ($1, $2, $3)', [a.id, q.id, i]);
await db.query('INSERT INTO assignment_students (assignment_id, student_id) VALUES ($1, $3), ($2, $3)', [a.id, mock.id, pupil.id]);
const answer = (q, awarded, text, by = 'ai') => db.query('INSERT INTO attempts (user_id, question_id, answer, awarded, marks, assignment_id, marked_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [pupil.id, q.id, text, awarded, q.marks, a.id, by]);
await answer(qs[0], 0, 'first try');
await answer(qs[0], qs[0].marks, 'second try');
await answer(qs[1], 1, 'only try', 'self');
const base = `/teacher/assignments/${a.id}/students/${pupil.id}`;
const put = (q, body, token = teacher.token) => call('PUT', `${base}/check/${q.id}`, body, token);
let r;

console.log('--- who may check');
for (const [who, u] of [['another teacher', other], ['the student', pupil], ['a different student', outsider]]) {
  r = await call('GET', `${base}/check`, undefined, u.token); check(`${who} cannot open it`, [403, 404].includes(r.status), r);
  r = await put(qs[0], { mark: 2 }, u.token); check(`${who} cannot mark`, [403, 404].includes(r.status), r);
  r = await call('POST', `${base}/check-all`, undefined, u.token); check(`${who} cannot agree with all`, [403, 404].includes(r.status), r);
}
r = await call('GET', `${base}/check`, undefined, admin.token); check('an admin can open it', r.status === 200, r);

console.log('--- what the teacher sees');
r = await call('GET', `${base}/check`, undefined, teacher.token);
check('all questions, in order', r.data?.questions?.map((q) => q.id).join() === qs.map((q) => q.id).join(), r);
check('the first try is shown, not the second', r.data.questions[0].answer === 'first try' && r.data.questions[0].awarded === 0, r);
check('an unanswered question has no attempt', r.data.questions[2].attempt_id === null, r);
r = await call('GET', `/teacher/assignments/${mock.id}/students/${pupil.id}/check`, undefined, teacher.token); check('a mock exam is refused here', r.status === 400, r);
r = await call('GET', `/teacher/assignments/${a.id}/students/${pupil.id}/mock`, undefined, teacher.token); check('homework is refused on the mock page', r.status === 400, r);

console.log('--- marking');
for (const [what, mark] of [['above the maximum', qs[0].marks + 1], ['negative', -1], ['half', 0.5], ['empty', null], ['text', '1']]) {
  r = await put(qs[0], { mark }); check(`a mark that is ${what} is refused`, r.status === 400, r);
}
r = await put(qs[2], { mark: 1 }); check('an unanswered question cannot be marked', r.status === 409, r);
r = await put({ id: 'nope' }, { mark: 1 }); check('a question outside the homework is refused', r.status === 404, r);
r = await put(qs[0], { mark: 2, ticked: [0, 1, 1, 99, -1], comment: '  Good, but say why.  ' }); check('mark and comment saved', r.status === 200, r);
r = await put(qs[0], { mark: 1, ticked: [0], comment: 'Say why.' }); check('changed again', r.status === 200, r);
r = await call('GET', `${base}/check`, undefined, teacher.token);
let q = r.data.questions[0];
check('new mark, points and comment', q.awarded === 1 && q.ticked.join() === '0' && q.teacher_comment === 'Say why.' && q.marked_by === 'teacher', q);
check("the AI's mark is still known after two changes", q.first_mark === 0 && q.first_marked_by === 'ai', q);
r = await call('GET', `/teacher/assignments/${a.id}`, undefined, teacher.token);
let row = r.data.students[0];
check('the results table: 1 of 2 checked, 2 marks', row.checked === 1 && row.answered === 2 && row.earned === 2, row);
r = await call('POST', `${base}/check-all`, undefined, teacher.token); check('agree with the rest: only the unchecked one', r.data?.checked === 1, r);
const { rows: tries } = await db.query('SELECT answer, awarded, checked_at FROM attempts WHERE assignment_id = $1 ORDER BY id', [a.id]);
check('the second try is untouched', tries[1].awarded === qs[0].marks && tries[1].checked_at === null, tries);
r = await call('GET', `${base}/check`, undefined, teacher.token);
check('agreeing keeps the earlier mark and comment', r.data.questions[0].awarded === 1 && r.data.questions[0].teacher_comment === 'Say why.' && r.data.questions[1].awarded === 1, r);
r = await call('PUT', `${base}/comment`, { comment: 'Well done' }, teacher.token); check('overall comment saved', r.status === 200, r);

console.log('--- what the student sees');
r = await call('GET', `/assignments/${a.id}`, undefined, pupil.token);
q = r.data.questions[0];
check('mark and comment', q.my_attempt.awarded === 1 && q.my_attempt.teacher_comment === 'Say why.' && q.my_attempt.marked_by === 'teacher', q.my_attempt);
check('overall comment', r.data.assignment.teacher_comment === 'Well done', r.data.assignment);
r = await call('GET', '/assignments', undefined, pupil.token);
check('the list has the new score', r.data.assignments.find((x) => x.id === a.id).earned === 2, r);

await db.end();
console.log(fails ? `\n${fails} FAILED` : '\nAll passed');
process.exit(fails ? 1 : 0);
