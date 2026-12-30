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

console.log('--- homework with a timer');
r = await call('POST', '/teacher/assignments', { title: 'Timed', question_ids: qs.map((x) => x.id), time_limit_min: 2 }, teacher.token); check('2 minutes is refused', r.status === 400, r);
r = await call('POST', '/teacher/assignments', { title: 'Untimed', question_ids: qs.map((x) => x.id) }, admin.token); check('no timer is allowed', r.status === 201, r);
r = await call('GET', `/teacher/assignments/${r.data.id}`, undefined, admin.token); check('and stays empty', r.data.assignment.time_limit_min === null, r);
r = await call('PATCH', `/teacher/assignments/${a.id}`, { time_limit_min: 70 }, admin.token); check('a timer can be added to homework that is already set', r.status === 200, r);
r = await call('PATCH', `/teacher/assignments/${a.id}`, { title: 'Homework' }, admin.token);
const work = `/assignments/${a.id}`; const try_ = (x) => call('POST', `${work}/questions/${x.id}/attempts`, { answer: 'timed', awarded: 1 }, pupil.token);
r = await call('GET', work, undefined, pupil.token);
check('before Start: 70 minutes, no questions, no clock', r.data.assignment.time_limit_min === 70 && r.data.questions.length === 0 && r.data.to_start.questions === 3 && !r.data.assignment.deadline, r);
r = await try_(qs[2]); check('no answer before Start', r.status === 409, r);
r = await call('POST', `${work}/start`, undefined, outsider.token); check('another student cannot start it', r.status === 404, r);
r = await call('POST', `${work}/start`, undefined, pupil.token);
const ends = r.data.deadline; check('Start gives 70 minutes', Math.abs(new Date(ends) - Date.now() - 70 * 60000) < 5000, r);
r = await call('POST', `${work}/start`, undefined, pupil.token); check('Start again does not restart the clock', r.data.deadline === ends, r);
r = await call('GET', work, undefined, pupil.token); check('the questions and earlier answers are there', r.data.questions.length === 3 && r.data.questions[0].my_attempt && r.data.server_time, r);
r = await try_(qs[2]); check('an answer in time is saved', r.status === 201, r);
const ago = (sql) => db.query(`UPDATE assignment_students SET started_at = now() - interval '${sql}' WHERE assignment_id = $1 AND student_id = $2`, [a.id, pupil.id]);
await ago('70 minutes 10 seconds'); r = await try_(qs[2]); check('the last answer may arrive a few seconds late', r.status === 201, r);
await ago('71 minutes'); r = await try_(qs[2]); check('after that it is refused', r.status === 409, r);
r = await call('GET', work, undefined, pupil.token);
check('handed in by itself, at the end of the time', r.data.assignment.submitted_at && Math.abs(new Date(r.data.assignment.submitted_at) - Date.now() + 60000) < 5000, r.data.assignment);
r = await call('POST', `/teacher/assignments/${a.id}/students/${pupil.id}/reopen`, undefined, admin.token);
r = await call('GET', work, undefined, pupil.token); check('reopened: a fresh clock', !r.data.assignment.submitted_at && !r.data.assignment.started_at, r);
await ago('80 minutes'); r = await call('GET', '/teacher/assignments', undefined, admin.token);
check("the teacher's list counts it as handed in, though the student is away", r.data.assignments.find((x) => x.id === a.id).submitted === 1, r);
r = await db.query('SELECT 1 FROM mock_answers WHERE assignment_id = $1', [a.id]); check('homework never gets mock exam answers', r.rowCount === 0, r);
await call('POST', `/teacher/assignments/${a.id}/students/${pupil.id}/reopen`, undefined, admin.token);
await call('PATCH', `/teacher/assignments/${a.id}`, { time_limit_min: null }, admin.token);
r = await call('GET', work, undefined, pupil.token); check('timer removed: open as before', r.data.questions.length === 3 && !r.data.assignment.deadline, r);

console.log('--- leaving timed homework');
r = await call('POST', `${work}/disqualify`, undefined, pupil.token); check('homework without a timer: nobody is disqualified', r.status === 400, r);
await call('PATCH', `/teacher/assignments/${a.id}`, { time_limit_min: 70 }, admin.token);
r = await call('POST', `${work}/disqualify`, undefined, pupil.token); check('not before Start', r.status === 409, r);
await call('POST', `${work}/start`, undefined, pupil.token);
r = await call('POST', `${work}/disqualify`, undefined, outsider.token); check('not by another student', r.status === 404, r);
r = await call('POST', `${work}/disqualify`, undefined, pupil.token); check('leaving the page disqualifies', r.status === 200 && r.data.disqualified_at, r);
r = await call('GET', work, undefined, pupil.token); check('it is handed in, and the student is told', r.data.assignment.submitted_at && r.data.assignment.disqualified_at, r);
r = await try_(qs[2]); check('no more answers', r.status === 409, r);
r = await call('POST', `${work}/start`, undefined, pupil.token); check('the student cannot start again', r.status === 409, r);
r = await call('GET', `/teacher/assignments/${a.id}`, undefined, teacher.token); check('the teacher sees it', r.data.students.find((x) => x.id === pupil.id).disqualified_at, r);
r = await call('GET', '/teacher/news', undefined, teacher.token); check("it is in the teacher's news", r.data.disqualified.some((x) => x.id === a.id && x.name === 'Pupil') && r.data.handed_in.some((x) => x.id === a.id), r);
r = await call('GET', '/teacher/news', undefined, other.token); check("not in another teacher's news", r.status === 200 && !r.data.disqualified.length && !r.data.handed_in.length && !r.data.first.length, r);
r = await call('GET', '/teacher/news', undefined, pupil.token); check('students have no teacher news', r.status === 403, r);
await call('POST', `/teacher/assignments/${a.id}/students/${pupil.id}/reopen`, undefined, teacher.token);
r = await call('GET', work, undefined, pupil.token); check('Reopen undoes it', !r.data.assignment.disqualified_at && r.data.to_start, r);
await call('POST', `${work}/start`, undefined, pupil.token); await call('POST', `${work}/submit`, undefined, pupil.token);
r = await call('POST', `${work}/disqualify`, undefined, pupil.token); check('not after handing in', r.status === 409, r);

console.log('--- competition, class by class');
await db.query("UPDATE users SET class_name = $2 WHERE id = $1", [pupil.id, `A${tag}`]); await db.query("UPDATE users SET class_name = $2 WHERE id = $1", [outsider.id, `B${tag}`]);
await db.query('INSERT INTO attempts (user_id, question_id, answer, awarded, marks) VALUES ($1, $2, $3, $4, $4)', [outsider.id, qs[0].id, 'x', qs[0].marks]);
r = await call('GET', '/leaderboard?period=week&subject=all', undefined, outsider.token);
const cls = (c) => r.data.class_table.find((x) => x.name === c + tag);
check('every class has a row', cls('A').students === 1 && cls('B').solved === 1 && cls('B').average === 1, r.data.class_table);
check('the better class is higher', cls('B').place < cls('A').place && r.data.my_class === `B${tag}`, r.data.class_table);
r = await call('GET', `/leaderboard?period=week&subject=all&class=A${tag}`, undefined, outsider.token);
check('one class: only its students, all classes in the table', r.data.leaders.every((x) => x.class_name === `A${tag}`) && r.data.competitors === 1 && cls('B'), r);

await db.end();
console.log(fails ? `\n${fails} FAILED` : '\nAll passed');
process.exit(fails ? 1 : 0);
