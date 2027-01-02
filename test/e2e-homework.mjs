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

console.log('--- homework first');
{
  const keen = await make('student', 'Keen'); const rival = await make('student', 'Rival');
  const { rows: [sub] } = await db.query('SELECT p.subject_id AS id, q.paper FROM questions q JOIN papers p ON p.number = q.paper WHERE q.id = $1', [qs[0].id]);
  for (const u of [keen, rival]) await db.query('INSERT INTO student_subjects (student_id, subject_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [u.id, sub.id]);
  const { rows: [free] } = await db.query('SELECT id FROM questions WHERE paper = $1 AND NOT (id = ANY($2)) ORDER BY id DESC LIMIT 1', [sub.paper, qs.map((q) => q.id)]);
  const { rows: [hw] } = await db.query("INSERT INTO assignments (teacher_id, title) VALUES ($1, 'First') RETURNING id", [teacher.id]);
  await db.query('INSERT INTO assignment_questions VALUES ($1, $2, 0)', [hw.id, qs[0].id]);
  const open = async (token = keen.token) => [await call('GET', `/papers/${sub.paper}/questions`, undefined, token), await call('GET', `/papers/${sub.paper}/next`, undefined, token), await call('GET', `/questions/${free.id}`, undefined, token)];
  const all = (list, status) => list.every((x) => x.status === status && (status !== 409 || x.data.code === 'homework_first'));
  let o = await open(); check('no homework: practice is open', all(o, 200), o);
  await db.query('INSERT INTO assignment_students (assignment_id, student_id) VALUES ($1, $2)', [mock.id, keen.id]);
  o = await open(); check('a mock exam does not close practice', all(o, 200), o);
  await db.query('INSERT INTO assignment_students (assignment_id, student_id) VALUES ($1, $2)', [hw.id, keen.id]);
  o = await open(); check('new homework: lists are closed, the question already open can be finished', o[0].status === 409 && o[1].status === 409 && o[2].status === 200, o);
  await db.query("UPDATE assignment_students SET assigned_at = now() - interval '3 hours' WHERE assignment_id = $1", [hw.id]);
  o = await open(); check('homework waiting: practice is closed', all(o, 409), o);
  let x = await call('POST', `/questions/${free.id}/check`, { answer: 'x' }, keen.token); check('homework waiting: no practice answers', x.status === 409 && x.data.code === 'homework_first', x);
  x = await call('POST', `/questions/${free.id}/attempts`, { answer: 'x', awarded: 1 }, keen.token); check('homework waiting: no self-marked answers', x.status === 409, x);
  x = await call('POST', '/arena/duels', { opponent: rival.id, subject: sub.id }, keen.token); check('homework waiting: no new duels', x.status === 409 && x.data.code === 'homework_first', x);
  o = await open(rival.token); check('other students are not closed', all(o, 200), o);
  const { rows: [d] } = await db.query('INSERT INTO duels (subject_id, challenger_id, opponent_id, questions) VALUES ($1, $2, $3, $4) RETURNING id', [sub.id, rival.id, keen.id, [free.id]]);
  x = await call('POST', `/arena/duels/${d.id}/start`, undefined, keen.token); check('homework waiting: a duel cannot be started', x.status === 409 && x.data.code === 'homework_first', x);
  await db.query('UPDATE duels SET opponent_started = now() WHERE id = $1', [d.id]);
  x = await call('GET', `/questions/${free.id}`, undefined, keen.token); check('a duel that is running can be finished', x.status === 200, x);
  await db.query("UPDATE duels SET opponent_started = now() - interval '1 hour' WHERE id = $1", [d.id]);
  x = await call('GET', `/questions/${free.id}`, undefined, keen.token); check('an old duel opens nothing', x.status === 409, x);
  const still = [await call('GET', '/notes', undefined, keen.token), await call('GET', '/cards', undefined, keen.token), await call('GET', `/assignments/${hw.id}`, undefined, keen.token), await call('GET', '/papers', undefined, keen.token)];
  check('notes, flashcards and the homework stay open', all(still, 200), still);
  x = await call('POST', `/assignments/${hw.id}/submit`, undefined, keen.token); o = await open(); check('handed in: practice is open again', x.status === 200 && all(o, 200), [x, ...o]);
  await db.query('UPDATE assignment_students SET submitted_at = NULL WHERE assignment_id = $1', [hw.id]); o = await open(); check('given back: closed again', all(o, 409), o);
  await db.query('DELETE FROM duels WHERE id = $1', [d.id]); await db.query('DELETE FROM assignments WHERE id = $1', [hw.id]); await db.query('DELETE FROM users WHERE id = ANY($1)', [[keen.id, rival.id]]);
}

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

console.log('--- who did not finish');
const seen = async (id = a.id) => (await call('GET', `/teacher/assignments/${id}`, undefined, teacher.token)).data.students.map((s) => [s.completed, s.finished]).join('|');
const listed = async (id = a.id) => (await call('GET', '/teacher/assignments', undefined, teacher.token)).data.assignments.find((x) => x.id === id).unfinished;
const inNews = async () => (await call('GET', '/teacher/news', undefined, teacher.token)).data.unfinished;
const set = (sql) => db.query(`UPDATE assignment_students SET ${sql} WHERE assignment_id = $1`, [a.id]);
check('two of three answered, not handed in: not finished', await seen() === '2,false' && await listed() === 1, await seen());
await set('submitted_at = now()'); check('handed in with a question empty: still not finished', await seen() === '2,false' && await listed() === 1, await seen());
check('no due date: not in the news', (await inNews()).length === 0, await inNews());
await db.query("UPDATE assignments SET due_at = now() + interval '1 hour' WHERE id = $1", [a.id]); check('not due yet: not in the news', (await inNews()).length === 0, await inNews());
await db.query("UPDATE assignments SET due_at = now() - interval '1 hour' WHERE id = $1", [a.id]);
check('due and not finished: in the news of that teacher', JSON.stringify((await inNews()).map((x) => [x.id, x.students])) === JSON.stringify([[a.id, 1]]), await inNews());
r = await call('GET', '/teacher/news', undefined, other.token); check('another teacher does not see it', r.data.unfinished.length === 0, r);
const { rows: [extra] } = await db.query('INSERT INTO attempts (user_id, question_id, answer, awarded, marks, assignment_id) VALUES ($1, $2, $3, 0, $4, $5) RETURNING id', [pupil.id, qs[2].id, 'third', qs[2].marks, a.id]);
check('everything answered and handed in: finished', await seen() === '3,true' && await listed() === 0 && (await inNews()).length === 0, await seen());
await set('disqualified_at = now()'); check('disqualified: not finished', await seen() === '3,false', await seen());
await set('disqualified_at = NULL, submitted_at = NULL'); check('all answered but not handed in: not finished', await seen() === '3,false', await seen());
await db.query('DELETE FROM attempts WHERE id = $1', [extra.id]); await db.query('UPDATE assignments SET due_at = NULL WHERE id = $1', [a.id]);
check('mock exam not started: not finished', await seen(mock.id) === '0,false' && await listed(mock.id) === 1, await seen(mock.id));
for (const q of qs) await db.query('INSERT INTO assignment_questions VALUES ($1, $2, $3)', [mock.id, q.id, qs.indexOf(q)]);
for (const [i, q] of qs.entries()) await db.query('INSERT INTO mock_answers (assignment_id, student_id, question_id, answer) VALUES ($1, $2, $3, $4)', [mock.id, pupil.id, q.id, i ? 'x' : ' ']);
check('mock exam: a blank answer does not count', await seen(mock.id) === '2,false', await seen(mock.id));
await db.query('DELETE FROM mock_answers WHERE assignment_id = $1', [mock.id]); await db.query('DELETE FROM assignment_questions WHERE assignment_id = $1', [mock.id]);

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
await db.query('DELETE FROM attempts WHERE assignment_id = $1 AND question_id = $2', [a.id, qs[2].id]); await ago('70 minutes 10 seconds'); r = await try_(qs[2]); check('the last answer may arrive a few seconds late', r.status === 201, r);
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
r = await call('POST', `${work}/disqualify`, undefined, pupil.token); check('leaving the page is counted (address of older pages)', r.status === 200 && r.data.left_count === 1, r);
r = await call('POST', `${work}/left`, undefined, pupil.token); check('a repeat at once is the same time', r.status === 200 && r.data.left_count === 1, r);
await db.query("UPDATE assignment_students SET left_at = now() - interval '1 minute' WHERE student_id = $1", [pupil.id]);
r = await call('POST', `${work}/left`, undefined, pupil.token); check('leaving again counts again', r.data.left_count === 2, r);
r = await call('GET', work, undefined, pupil.token); check('the student goes on working', !r.data.assignment.submitted_at && !r.data.assignment.disqualified_at && r.data.assignment.left_count === 2 && r.data.questions.length > 0, r);
r = await call('GET', '/teacher/news', undefined, teacher.token); check("it is in the teacher's news", r.data.left.some((x) => x.id === a.id && x.name === 'Pupil' && x.left_count === 2), r);
r = await call('GET', '/teacher/news', undefined, other.token); check("not in another teacher's news of students who left", r.data.left.length === 0, r);
const stop = `/teacher/assignments/${a.id}/students/${pupil.id}/disqualify`;
r = await call('POST', stop, undefined, pupil.token); check('a student cannot disqualify', r.status === 403, r);
r = await call('POST', stop, undefined, other.token); check('another teacher cannot disqualify', r.status === 404, r);
r = await call('POST', stop, undefined, teacher.token); check('the teacher can disqualify', r.status === 200, r);
r = await call('GET', work, undefined, pupil.token); check('then it is handed in, and the student is told', r.data.assignment.submitted_at && r.data.assignment.disqualified_at, r);
r = await try_(qs[2]); check('no more answers', r.status === 409, r);
r = await call('POST', `${work}/start`, undefined, pupil.token); check('the student cannot start again', r.status === 409, r);
r = await call('GET', `/teacher/assignments/${a.id}`, undefined, teacher.token); check('the teacher sees it', r.data.students.find((x) => x.id === pupil.id).disqualified_at, r);
r = await call('GET', '/teacher/news', undefined, teacher.token); check("handed-in work is in the teacher's news", r.data.handed_in.some((x) => x.id === a.id), r);
r = await call('GET', '/teacher/news', undefined, other.token); check("not in another teacher's news", r.status === 200 && !r.data.disqualified.length && !r.data.handed_in.length && !r.data.first.length, r);
r = await call('GET', '/teacher/news', undefined, pupil.token); check('students have no teacher news', r.status === 403, r);
await call('POST', `/teacher/assignments/${a.id}/students/${pupil.id}/reopen`, undefined, teacher.token);
r = await call('GET', work, undefined, pupil.token); check('Reopen undoes it', !r.data.assignment.disqualified_at && r.data.assignment.left_count === 0 && r.data.to_start, r);
await call('POST', `${work}/start`, undefined, pupil.token); await call('POST', `${work}/submit`, undefined, pupil.token);
r = await call('POST', `${work}/disqualify`, undefined, pupil.token); check('not after handing in', r.status === 409, r);

console.log('--- leaving: the subject teacher decides');
const sub = (await db.query('SELECT p.subject_id FROM assignment_questions aq JOIN questions q ON q.id = aq.question_id JOIN papers p ON p.number = q.paper WHERE aq.assignment_id = $1 LIMIT 1', [a.id])).rows[0].subject_id;
const was = (await db.query('SELECT subject_id, teacher_id FROM student_subjects WHERE student_id = $1', [pupil.id])).rows;
const one = `/teacher/assignments/${a.id}/students/${pupil.id}`;
const bell = async (who) => (await call('GET', '/notifications', undefined, who.token)).data.items.filter((n) => n.kind === 'left' && n.id === a.id);
await call('POST', `${one}/reopen`, undefined, teacher.token); await call('POST', `${work}/start`, undefined, pupil.token);
r = await call('POST', `${work}/left`, { kind: 'copy' }, pupil.token); check('copying is counted apart', r.data.copy_count === 1 && r.data.left_count === 0, r);
r = await call('POST', `${work}/left`, undefined, pupil.token); check('leaving too', r.data.copy_count === 1 && r.data.left_count === 1, r);
r = await call('GET', `${one}/left`, undefined, other.token); check('a teacher of something else sees nothing', r.status === 404 && (await bell(other)).length === 0, r);
await db.query('INSERT INTO student_subjects (student_id, subject_id, teacher_id) VALUES ($1, $2, $3) ON CONFLICT (student_id, subject_id) DO UPDATE SET teacher_id = EXCLUDED.teacher_id', [pupil.id, sub, other.id]);
r = await bell(other); check("the student's teacher of the subject gets the message, without admin rights", r.length === 1 && r[0].student_id === pupil.id && r[0].copies === 1, r);
r = await bell(teacher); check('so does the teacher who set it', r.length === 1, r);
r = await bell(admin); check('an admin who does not teach them does not', r.length === 0, r);
r = await call('GET', `${one}/left`, undefined, other.token); check('the subject teacher can read what happened', r.status === 200 && r.data.waiting && r.data.can_open === false && r.data.deadline, r);
r = await call('GET', `/teacher/assignments/${a.id}`, undefined, other.token); check('but not open all of the work', r.status === 404, r);
r = await call('GET', work, undefined, pupil.token); check('nothing happened to the student', !r.data.assignment.submitted_at && r.data.questions.length > 0, r);
r = await call('POST', `${one}/allow`, undefined, pupil.token); check('a student cannot decide', r.status === 403, r);
r = await call('POST', `${one}/allow`, undefined, other.token); check('let them go on', r.status === 200 && (await bell(teacher)).length === 0, r);
await db.query("UPDATE assignment_students SET left_at = now() - interval '1 minute', left_decided_at = now() - interval '50 seconds' WHERE student_id = $1", [pupil.id]);
await call('POST', `${work}/left`, undefined, pupil.token); r = await bell(other); check('again: a new message', r.length === 1 && r[0].count === 2, r);
r = await call('POST', `${one}/disqualify`, undefined, other.token); check('the subject teacher can stop it', r.status === 200, r);
r = await call('GET', work, undefined, pupil.token); check('the student is told', r.data.assignment.disqualified_at, r);
r = await call('POST', `${one}/reopen`, undefined, other.token); check('and give it back', r.status === 200, r);
await db.query('DELETE FROM student_subjects WHERE student_id = $1', [pupil.id]);
for (const w of was) await db.query('INSERT INTO student_subjects (student_id, subject_id, teacher_id) VALUES ($1, $2, $3)', [pupil.id, w.subject_id, w.teacher_id]);
await call('POST', `${work}/start`, undefined, pupil.token); await call('POST', `${work}/submit`, undefined, pupil.token);

console.log('--- competition, class by class');
await db.query("UPDATE users SET class_name = $2 WHERE id = $1", [pupil.id, `A${tag}`]); await db.query("UPDATE users SET class_name = $2 WHERE id = $1", [outsider.id, `B${tag}`]);
await db.query("INSERT INTO attempts (user_id, question_id, answer, awarded, marks, marked_by) VALUES ($1, $2, $3, $4, $4, 'self')", [outsider.id, qs[0].id, 'x', qs[0].marks]);
r = await call('GET', '/leaderboard?period=week&subject=all', undefined, outsider.token);
const cls = (c) => r.data.class_table.find((x) => x.name === c + tag);
check('a mark students gave themselves does not count', cls('B').solved === 0, r.data.class_table);
await db.query("UPDATE attempts SET marked_by = 'teacher' WHERE user_id = $1 AND question_id = $2", [outsider.id, qs[0].id]);
r = await call('GET', '/leaderboard?period=week&subject=all', undefined, outsider.token);
check('every class has a row', cls('A').students === 1 && cls('B').solved === 1 && cls('B').average === 1, r.data.class_table);
check('the better class is higher', cls('B').place < cls('A').place && r.data.my_class === `B${tag}`, r.data.class_table);
r = await call('GET', `/leaderboard?period=week&subject=all&class=A${tag}`, undefined, outsider.token);
check('one class: only its students, all classes in the table', r.data.leaders.every((x) => x.class_name === `A${tag}`) && r.data.competitors === 1 && cls('B'), r);

{
console.log('--- the AI marks, the teacher is asked');
{
  const { rows: [h] } = await db.query("INSERT INTO assignments (teacher_id, title) VALUES ($1, 'Asked') RETURNING id", [teacher.id]);
  await db.query('INSERT INTO assignment_questions VALUES ($1, $2, 0)', [h.id, qs[0].id]); await db.query('INSERT INTO assignment_students (assignment_id, student_id) VALUES ($1, $2)', [h.id, pupil.id]);
  const mine = async () => (await call('GET', `/assignments/${h.id}`, undefined, pupil.token)).data; const url = `/teacher/assignments/${h.id}`;
  const bell = async (who) => (await call('GET', '/notifications', undefined, who.token)).data.items.filter((n) => n.id === h.id).map((n) => n.kind).sort().join();
  let d = await mine(); check('without the AI too: no self-marking and no answer before the first try', !d.questions[0].self_marking && d.questions[0].scheme_hidden && !d.questions[0].criteria.length, d.questions[0]);
  r = await call('POST', `/assignments/${h.id}/questions/${qs[0].id}/attempts`, { answer: 'mine', ticked: [0, 1], awarded: 99 }, pupil.token); check("a mark the student sends is ignored", r.status === 201 && r.data.waiting && r.data.attempt.awarded === null, r);
  check('not handed in: the teacher is not asked', await bell(teacher) === '', await bell(teacher));
  await call('POST', `/assignments/${h.id}/submit`, undefined, pupil.token);
  check('handed in: the teacher is asked', await bell(teacher) === 'ask_check', await bell(teacher)); check('an admin only sees that it is in', await bell(admin) === 'homework_in', await bell(admin)); check('another teacher sees nothing', await bell(other) === '', await bell(other));
  r = await call('GET', '/teacher/news', undefined, teacher.token); check('also after login, and only once', r.data.ask.some((x) => x.id === h.id && x.students === 1) && !r.data.handed_in.some((x) => x.id === h.id), r);
  r = await call('PUT', `${url}/review`, { by: 'ai' }, other.token); check('another teacher cannot answer', r.status === 404, r);
  r = await call('PUT', `${url}/review`, { by: 'ai' }, pupil.token); check('a student cannot answer', r.status === 403, r);
  r = await call('PUT', `${url}/review`, { by: 'me' }, teacher.token); check('only the two answers', r.status === 400, r);
  r = await call('PUT', `/teacher/assignments/${mock.id}/review`, { by: 'ai' }, teacher.token); check('not for a mock exam', r.status === 400, r);
  r = await call('PUT', `${url}/review`, { by: 'ai' }, teacher.token); check('no: the AI is enough, and the student knows', r.status === 200 && (await mine()).assignment.review === 'ai' && await bell(teacher) === 'homework_in', r);
  await db.query("UPDATE attempts SET created_at = now() - interval '2 hours' WHERE assignment_id = $1", [h.id]); check('an answer the AI could not mark for an hour goes to the teacher', await bell(teacher) === 'homework_in,to_mark', await bell(teacher));
  r = await call('GET', url, undefined, teacher.token); check("the teacher's page counts it as waiting", r.data.students[0].waiting === 1 && r.data.students[0].results[0].awarded === null, r.data.students);
  await db.query('UPDATE assignments SET review = NULL WHERE id = $1', [h.id]);
  r = await call('PUT', `${url}/students/${pupil.id}/check/${qs[0].id}`, { mark: 1 }, teacher.token); d = await mine();
  check('marking it answers the question too', r.status === 200 && d.assignment.review === 'teacher' && d.questions[0].my_attempt.awarded === 1 && d.questions[0].my_attempt.marked_by === 'teacher' && await bell(teacher) === 'homework_in', d.questions[0].my_attempt);
  await db.query('DELETE FROM assignments WHERE id = $1', [h.id]);
}

console.log('--- competition by accuracy, and one student for teachers');
await db.query('DELETE FROM attempts WHERE user_id = ANY($1)', [[pupil.id, outsider.id]]);
const many = (await db.query("SELECT q.id, q.marks, p.subject_id FROM questions q JOIN papers p ON p.number = q.paper WHERE NOT p.hidden AND q.answer_type <> 'drawing' AND q.marks >= 2 AND p.subject_id = $1 ORDER BY q.id LIMIT 12", [sub])).rows;
const answer = (who, q, awarded) => db.query("INSERT INTO attempts (user_id, question_id, answer, awarded, marks, marked_by) VALUES ($1, $2, $3, $4, $5, 'teacher')", [who.id, q.id, 'x', awarded, q.marks]);
for (const [i, q] of many.entries()) await answer(pupil, q, i < 8 ? q.marks : 1); // 8 solved of 12
for (const q of many.slice(0, 9)) await answer(outsider, q, q.marks); // all right, but only 9
const board = async (by) => (await call('GET', `/leaderboard?period=week&subject=all&by=${by}`, undefined, outsider.token)).data;
const of = (b, who) => b.leaders.find((x) => x.id === who.id);
let b = await board('accuracy'); check('9 right answers: no place for accuracy yet', of(b, outsider).place === null && b.me.place === null && b.min_answers === 10, b.me);
check('12 answers: a place, above those without one', of(b, pupil).place >= 1 && b.leaders.indexOf(of(b, pupil)) < b.leaders.indexOf(of(b, outsider)), b.leaders);
check('a class needs 10 answers too', b.class_table.find((c) => c.name === `B${tag}`).place === null && b.class_table.find((c) => c.name === `A${tag}`).place >= 1, b.class_table);
b = await board('solved'); check('most solved: the one with 9 is ahead of 8', of(b, outsider).place < of(b, pupil).place, b.leaders);
await answer(outsider, many[9], many[9].marks);
b = await board('accuracy'); check('the tenth answer brings the place, and 100% is ahead', of(b, outsider).place < of(b, pupil).place, b.leaders);
await answer(outsider, many[0], 0); b = await board('accuracy'); check('a second try changes nothing', of(b, outsider).earned === of(b, outsider).available, of(b, outsider));
const person = `/leaderboard/students/${pupil.id}?period=week`;
r = await call('GET', person, undefined, outsider.token); check('students cannot open each other', r.status === 403, r);
r = await call('GET', person, undefined, other.token); const row = r.data.subjects?.[0];
check('a teacher sees the results by subject', r.status === 200 && r.data.subjects.length === 1 && row.id === sub && row.tried === 12 && row.solved === 8 && row.partly === 4 && row.wrong === 0, r);
check('homework pages open only for their own teacher', r.data.own === false && (await call('GET', person, undefined, admin.token)).data.own === true, r);
r = await call('GET', `/leaderboard/students/${teacher.id}`, undefined, admin.token); check('only students can be opened', r.status === 404, r);
r = await call('GET', '/leaderboard/students/abc', undefined, admin.token); check('a wrong address is no error', r.status === 404, r);
}

await db.end();
console.log(fails ? `\n${fails} FAILED` : '\nAll passed');
process.exit(fails ? 1 : 0);
