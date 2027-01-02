// Statistics, notifications, activity and the reading key: the numbers, and who may see them. LOCAL test database only.
// Run: DATABASE_URL=<local db> API=<local server> node test/e2e-statistics.mjs   (the server must have loaded its questions)
import pg from 'pg';
import { loginAs } from './login.mjs';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
let fails = 0;
const check = (name, good, r) => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${r?.status ?? ''} ${JSON.stringify(r?.data ?? r)?.slice(0, 400)}`}`); };
const call = async (method, path, token, body) => {
  const res = await fetch(`${process.env.API || 'http://localhost:4000'}/api${path}`, { method, headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const tag = Date.now().toString(36);
const cls = `S${tag}`;
const make = async (role, name) => {
  const { rows: [u] } = await db.query("INSERT INTO users (name, username, password_hash, role, status, grade, class_name) VALUES ($1, $2, 'x', $3, 'approved', $4, $5) RETURNING id",
    [name, `${name.toLowerCase()}.${tag}`, role, role === 'student' ? 10 : null, role === 'student' ? cls : '']);
  return { id: u.id, token: await loginAs(db, u.id) };
};
const people = [];
for (const a of [['teacher', 'Tess'], ['teacher', 'Otto'], ['admin', 'Ada'], ['super_admin', 'Sue'], ['student', 'Ana'], ['student', 'Ben']]) people.push(await make(...a));
const [teacher, other, admin, boss, ana, ben] = people;
const { rows: subs } = await db.query("SELECT p.subject_id AS id, min(p.number) AS paper FROM papers p WHERE p.subject_id IS NOT NULL AND NOT p.hidden AND EXISTS (SELECT 1 FROM questions q WHERE q.paper = p.number AND q.marks = 2) GROUP BY 1 ORDER BY 1 LIMIT 2");
const pick = async (paper, n) => (await db.query('SELECT id, marks FROM questions WHERE paper = $1 AND marks = 2 ORDER BY id LIMIT $2', [paper, n])).rows;
const mine = await pick(subs[0].paper, 4); const foreign = await pick(subs[1].paper, 1);
for (const s of [ana, ben]) await db.query('INSERT INTO student_subjects (student_id, subject_id, teacher_id) VALUES ($1, $2, $3), ($1, $4, $5)', [s.id, subs[0].id, teacher.id, subs[1].id, other.id]);
const assign = async (kind, title, qs, who) => {
  const { rows: [a] } = await db.query('INSERT INTO assignments (teacher_id, title, kind, time_limit_min) VALUES ($1, $2, $3, $4) RETURNING id', [teacher.id, title, kind, kind === 'mock' ? 30 : null]);
  for (const [i, q] of qs.entries()) await db.query('INSERT INTO assignment_questions VALUES ($1, $2, $3)', [a.id, q.id, i]);
  for (const s of who) await db.query('INSERT INTO assignment_students (assignment_id, student_id) VALUES ($1, $2)', [a.id, s.id]);
  return a.id;
};
const quiz = await assign('practice', 'Quiz one', mine.slice(0, 3), [ana, ben]);
const mock = await assign('mock', 'Mock one', mine.slice(0, 3), [ana]);
const answer = (s, q, awarded, assignment = null, at = 'now()') => db.query(`INSERT INTO attempts (user_id, question_id, answer, awarded, marks, assignment_id, marked_by, created_at) VALUES ($1, $2, 'my answer', $3, $4, $5, 'ai', ${at})`, [s.id, q.id, awarded, q.marks, assignment]);
await answer(ana, mine[0], 2, quiz, "now() - interval '2 minutes'");
await answer(ana, mine[1], 1, quiz, "now() - interval '2 minutes'");
await answer(ana, mine[1], 2, quiz); // the second try must not count
await answer(ana, foreign[0], 2);    // another subject must not count for this teacher
await db.query("INSERT INTO mock_answers (assignment_id, student_id, question_id, answer, ai_mark, mark) VALUES ($1,$2,$3,'a',1,2), ($1,$2,$4,'b',2,NULL), ($1,$2,$5,'c',NULL,NULL)", [mock, ana.id, mine[0].id, mine[1].id, mine[2].id]);
let r;

console.log('--- classes and students');
r = await call('GET', '/teacher/statistics', teacher.token);
const c = r.data?.classes?.[0];
check('the teacher sees one class with one subject', r.data?.classes?.length === 1 && c.class_name === cls && c.subject_id === subs[0].id && c.students === 2, r);
check('first tries of that subject only', c?.answered === 2 && c.correct === 1 && c.earned === 3 && c.available === 4, r);
r = await call('GET', `/teacher/statistics/class?name=${cls}&subject=${subs[0].id}`, teacher.token);
check('both students, in order', r.data?.students?.map((s) => s.name).join() === 'Ana,Ben' && r.data.students[0].correct === 1 && r.data.students[1].answered === 0, r);
r = await call('GET', `/teacher/statistics/class?name=${cls}&subject=${subs[1].id}`, teacher.token); check('a subject of another teacher is not shown', r.status === 404, r);
r = await call('GET', `/teacher/statistics/class?name=${cls}&subject=${subs[0].id}`, other.token); check('another teacher cannot open the class', r.status === 404, r);
r = await call('GET', `/teacher/statistics/class?name=${cls}&subject=abc`, teacher.token); check('a strange subject is 404', r.status === 404, r);
r = await call('GET', '/teacher/statistics', admin.token); check('an admin sees both subjects', r.data?.classes?.filter((x) => x.class_name === cls).length === 2, r);
for (const p of ['', `/class?name=${cls}&subject=${subs[0].id}`, `/students/${ana.id}`]) { r = await call('GET', `/teacher/statistics${p}`, ben.token); check(`a student cannot open statistics${p && ' below'}`, r.status === 403, r); }

console.log('--- the class in numbers');
r = await call('GET', `/teacher/statistics/class?name=${cls}&subject=${subs[0].id}`, teacher.token);
const [anaS, benS] = r.data.students;
const total = (o) => Object.values(o).reduce((t, x) => t + x.answered, 0);
check('topics and kinds add up to the answers', total(anaS.topics) === 2 && total(anaS.kinds) === 2 && r.data.topics.reduce((t, x) => t + x.answered, 0) === 2 && r.data.topics.every((t) => t.name && t.paper_label), r);
check('right again on the same day does not put a mistake right', anaS.lost === 1 && anaS.fixed === 0, anaS);
check('this week, and active days', anaS.week.answered === 2 && anaS.before.answered === 0 && anaS.active_days === 1 && Boolean(anaS.last_answer_at), anaS);
check('a student without answers has empty numbers', benS.answered === 0 && total(benS.topics) === 0 && benS.last_answer_at === null && benS.active_days === 0, benS);
check('fourteen days, today is the last', r.data.days.length === 14 && r.data.days[13].answered === 2, r.data.days);
check('homework is counted for each student', anaS.homework.set === 2 && benS.homework.set === 1 && anaS.homework.finished === 0 && anaS.homework.overdue === 0, anaS.homework);
await db.query("UPDATE assignments SET due_at = now() - interval '1 day' WHERE id = $1", [quiz]);
await answer(ben, mine[1], 0);
r = await call('GET', `/teacher/statistics/class?name=${cls}&subject=${subs[0].id}`, teacher.token);
check('homework that is over and not finished', r.data.students.every((s) => s.homework.overdue === 1 && s.homework.overdue_titles[0] === 'Quiz one'), r);
check('a question that two students lost marks on', r.data.hard.length === 1 && r.data.hard[0].id === mine[1].id && r.data.hard[0].wrong.length === 2 && Boolean(r.data.hard[0].preview), r.data.hard);
check('no logins or email addresses in it', !/"(username|email|student_id)"/.test(JSON.stringify(r.data)));
r = await call('GET', `/teacher/statistics/students/${ben.id}?subject=${subs[0].id}`, teacher.token);
check('what a student still has wrong', r.data.wrong.length === 1 && r.data.wrong[0].id === mine[1].id, r);
r = await call('GET', `/teacher/statistics/students/${ana.id}?subject=${subs[0].id}`, teacher.token); check('right again on the same day is still on the list', r.data.wrong.length === 1, r);
await db.query("UPDATE attempts SET created_at = created_at - interval '1 day' WHERE user_id = $1 AND question_id = $2 AND awarded = 1", [ana.id, mine[1].id]);
r = await call('GET', `/teacher/statistics/students/${ana.id}?subject=${subs[0].id}`, teacher.token); check('not what was put right on a later day', r.data.wrong.length === 0, r);
r = await call('GET', `/teacher/statistics/class?name=${cls}&subject=${subs[0].id}`, teacher.token); check('and the class page counts it', r.data.students[0].fixed === 1, r.data.students[0]);
await db.query("UPDATE attempts SET created_at = created_at + interval '1 day' WHERE user_id = $1 AND question_id = $2 AND awarded = 1", [ana.id, mine[1].id]);
r = await call('GET', `/teacher/statistics/students/${ben.id}?subject=${subs[0].id}`, other.token); check('another teacher does not see it', r.data.wrong.length === 0, r);
await db.query('DELETE FROM attempts WHERE user_id = $1', [ben.id]);

console.log('--- what to revise next, and time');
{
  const { rows: [{ paper, subject_id: subject }] } = await db.query("SELECT q.paper, p.subject_id FROM questions q JOIN papers p ON p.number = q.paper AND NOT p.hidden WHERE q.answer_type = 'multiple-choice' AND p.subject_id <> $1 GROUP BY 1, 2 ORDER BY count(*) DESC, 1 LIMIT 1", [subs[1].id]);
  const { rows: letters } = await db.query(`SELECT id, marks, chapter FROM (SELECT id, marks, chapter, row_number() OVER (PARTITION BY chapter ORDER BY id) n, count(*) OVER (PARTITION BY chapter) c FROM questions WHERE paper = $1 AND answer_type = 'multiple-choice') x WHERE n <= 6 AND c >= 6 ORDER BY chapter, id LIMIT 12`, [paper]);
  const cem = await make('student', 'Cem'); people.push(cem);
  await db.query('INSERT INTO student_subjects (student_id, subject_id, teacher_id) VALUES ($1, $2, $3)', [cem.id, subject, teacher.id]);
  const [weak, strong] = [letters.slice(0, 6), letters.slice(6)];
  r = await call('GET', '/next-steps', cem.token); check('nothing to say without answers', r.status === 200 && r.data.steps.length === 0 && r.data.pace.median === null, r);
  const say = (q, right, secs, by = 'auto') => db.query(`INSERT INTO attempts (user_id, question_id, answer, awarded, marks, marked_by, created_at) VALUES ($1, $2, 'A', $3, $4, $5, now() - interval '2 days' + $6 * interval '1 second')`, [cem.id, q.id, right ? q.marks : 0, q.marks, by, secs]);
  // The weak topic in 5 seconds each and all wrong, the strong one in a minute each and all right.
  for (const [i, q] of weak.entries()) await say(q, false, i * 5);
  for (const [i, q] of strong.entries()) await say(q, true, 100 + i * 60);
  r = await call('GET', '/next-steps', cem.token);
  const [step] = r.data.steps;
  check('only the weak topic is suggested', r.data.steps.length === 1 && step.chapter === weak[0].chapter && step.paper === paper && step.mistakes === 6 && step.here === 6 && step.earned === 0 && Boolean(step.name), r);
  check('it says what there is to revise with', typeof step.notes === 'boolean' && Number.isInteger(step.cards) && step.book === null, step);
  check('fast and careful answers are told apart', r.data.pace.quick.answered === 5 && r.data.pace.quick.earned === 0 && r.data.pace.steady.answered === 6 && r.data.pace.steady.earned === r.data.pace.steady.available, r.data.pace);
  r = await call('GET', `/papers/${paper}/questions?chapter=${weak[0].chapter}&status=mistakes`, cem.token); check('the link opens exactly these mistakes', r.data?.questions?.length === 6, r);
  r = await call('GET', `/teacher/statistics/class?name=${cls}&subject=${subject}`, teacher.token);
  const c1 = r.data.students.find((x) => x.id === cem.id);
  check('the class page has the same times', c1.quick.answered === 5 && c1.steady.answered === 6 && c1.typical_secs > 5 && !c1.secs, c1);
  r = await call('GET', `/teacher/statistics/students/${cem.id}?subject=${subject}`, teacher.token); check('the teacher sees the same plan', r.data.next?.steps[0]?.name === step.name, r);
  r = await call('GET', `/teacher/statistics/students/${cem.id}?subject=${subject}`, other.token); check('another teacher does not', !r.data.next, r);

  const book = (who, pages, chapter = step.chapter) => call('PUT', '/teacher/statistics/book', who.token, { subject, chapter, pages });
  r = await book(teacher, '  Coursebook,  pages 12 to 18 '); check('a teacher writes the pages of the book', r.data?.pages === 'Coursebook, pages 12 to 18', r);
  r = await call('GET', '/next-steps', cem.token); check('and the student sees them', r.data.steps[0].book === 'Coursebook, pages 12 to 18', r);
  r = await book(cem, 'x'); check('a student cannot write them', r.status === 403, r);
  r = await book(other, 'x'); check('a teacher of another subject cannot', r.status === 404, r);
  r = await book(teacher, 'x', 99999); check('an unknown topic is 404', r.status === 404, r);
  r = await book(teacher, 'x'.repeat(121)); check('not too long', r.status === 400, r);
  r = await book(teacher, ''); check('empty takes them away', r.data?.pages === null, r);
  r = await call('GET', '/next-steps', cem.token); check('gone for the student', r.data.steps[0].book === null, r);

  for (const q of weak.slice(0, 2)) await db.query("INSERT INTO attempts (user_id, question_id, answer, awarded, marks, marked_by) VALUES ($1, $2, 'A', $3, $3, 'self')", [cem.id, q.id, q.marks]);
  r = await call('GET', '/next-steps', cem.token); check('a mark they gave themselves puts nothing right', r.data.steps[0].mistakes === 6, r);
  for (const q of weak) await db.query("INSERT INTO attempts (user_id, question_id, answer, awarded, marks, marked_by) VALUES ($1, $2, 'A', $3, $3, 'auto')", [cem.id, q.id, q.marks]);
  r = await call('GET', '/next-steps', cem.token); check('all put right on another day: nothing left to do', r.data.steps.length === 0, r);
  r = await call('GET', '/next-steps'); check('not without logging in', r.status === 401, r);
  await db.query('DELETE FROM attempts WHERE user_id = $1', [cem.id]);
  await db.query('DELETE FROM users WHERE id = $1', [cem.id]);
  people.splice(people.indexOf(cem), 1);
}
await db.query('UPDATE assignments SET due_at = NULL WHERE id = $1', [quiz]);

console.log('--- assignments of one student');
r = await call('GET', `/teacher/statistics/students/${ana.id}`, teacher.token);
const q1 = r.data?.assignments?.find((a) => a.id === quiz); const m1 = r.data?.assignments?.find((a) => a.id === mock);
check('quiz: first tries', q1?.questions === 3 && q1.marks === 6 && q1.answered === 2 && q1.earned === 3 && q1.correct === 1 && q1.unmarked === 0, q1);
check('mock: the teacher’s mark, then the AI’s, then unmarked', m1?.earned === 4 && m1.correct === 2 && m1.answered === 3 && m1.unmarked === 1, m1);
r = await call('GET', `/teacher/statistics/students/${ana.id}`, other.token); check('another teacher of this student sees none of them', r.status === 200 && r.data.assignments.length === 0, r);
console.log('--- reopening from the list');
const works = async (who, page = 'statistics/students') => (await call('GET', `/teacher/${page}/${ana.id}`, who.token)).data.assignments;
const handed = (await works(teacher)).find((x) => x.submitted_at && !x.results_released_at) || (await works(teacher))[0];
const row = async (who, page) => (await works(who, page)).find((x) => x.id === handed.id);
await db.query('UPDATE assignment_students SET submitted_at = now() WHERE assignment_id = $1 AND student_id = $2', [handed.id, ana.id]);
r = await row(teacher); check('handed-in work can be reopened', r.can_reopen === true, r);
r = await row(teacher, 'students'); check('also on the page of the student', r.can_reopen === true && r.teacher_id === teacher.id, r);
r = await row(admin); check('an admin can too', r.can_reopen === true, r);
r = await call('POST', `/teacher/assignments/${handed.id}/students/${ana.id}/reopen`, teacher.token); check('it opens', r.status === 200, r);
r = await row(teacher); check('then there is nothing to reopen', r.can_reopen === false && !r.submitted_at && r.answered === handed.answered, r);
await db.query('UPDATE assignment_students SET submitted_at = now() WHERE assignment_id = $1 AND student_id = $2', [handed.id, ana.id]);
await db.query('UPDATE assignments SET results_released_at = now() WHERE id = $1', [handed.id]);
r = await row(teacher); check('not after the results are out', r.can_reopen === false, r);
await db.query('UPDATE assignments SET results_released_at = $2 WHERE id = $1', [handed.id, handed.results_released_at]);
await db.query('UPDATE assignment_students SET submitted_at = $3 WHERE assignment_id = $1 AND student_id = $2', [handed.id, ana.id, handed.submitted_at]);
r = await call('GET', '/teacher/statistics/students/99999999999', teacher.token); check('a strange student is 404', r.status === 404, r);
r = await call('GET', `/teacher/students/${ana.id}`, teacher.token);
check('the student page has the same assignments', r.data?.assignments?.find((a) => a.id === mock)?.earned === 4, r);
check('activity starts on 27 December 2026 or a year ago', r.data?.activity?.[0]?.day >= '2026-12-27' && r.data.activity.length <= 371, r.data?.activity?.[0]);
check('activity counts questions, not tries', r.data?.activity?.reduce((t, d) => t + d.attempts, 0) === 3, r.data?.activity);

console.log('--- the bell');
const bell = async (u) => (await call('GET', '/notifications', u.token)).data;
const kinds = (d) => d.items.map((n) => n.kind).sort().join();
let b = await bell(ana);
check('a student sees new work', kinds(b) === 'new_homework,new_mock' && b.unread === 2, b);
check('nothing about other people', !JSON.stringify(b).includes('Ben'), b);
await call('POST', '/notifications/seen', ana.token);
b = await bell(ana); check('opening the bell makes it read', b.unread === 0 && b.items.length === 2, b);
await db.query('UPDATE attempts SET checked_at = now() WHERE user_id = $1 AND assignment_id = $2 AND question_id = $3 AND awarded = 2', [ana.id, quiz, mine[0].id]);
await db.query("UPDATE assignments SET results_released_at = now(), due_at = now() + interval '2 hours' WHERE id = ANY($1)", [[mock]]);
await db.query("UPDATE assignments SET due_at = now() + interval '2 hours' WHERE id = $1", [quiz]);
b = await bell(ana); check('checked homework and a due date', kinds(b) === 'checked,due,due,new_homework,new_mock', b);
await db.query('UPDATE assignment_students SET submitted_at = now() WHERE student_id = $1', [ana.id]);
b = await bell(ana); check('handed in: no due date, mock results ready', kinds(b) === 'checked,new_homework,new_mock,results', b);
b = await bell(teacher); check('the teacher sees who handed in', kinds(b) === 'ask_check,mock_in' && b.items.every((n) => n.kind === 'ask_check' ? n.count === 1 : n.who === 'Ana' && n.student_id === ana.id), b);
await db.query("UPDATE assignment_students SET left_at = now(), left_count = 2 WHERE student_id = $1 AND assignment_id = $2", [ben.id, quiz]);
await db.query("UPDATE assignments SET due_at = now() - interval '1 minute' WHERE id = $1", [quiz]);
b = await bell(teacher); check('not finished; leaving the page is no message', kinds(b) === 'ask_check,mock_in,unfinished' && b.items.find((n) => n.kind === 'unfinished').count === 2, b);
b = await bell(other); check('another teacher sees nothing of it', b.items.length === 0, b);
r = await call('GET', '/notifications'); check('not without a login', r.status === 401, r);

console.log('--- the reading key');
const { rows: [old] } = await db.query('SELECT * FROM request_key');
const { rows: [asked] } = await db.query("INSERT INTO change_requests (update_id, chat_id, sender, body, status) VALUES ($1, 1, 'Somebody Private', $2, 'approved') RETURNING id", [Date.now(), `wish ${tag}`]);
await db.query("INSERT INTO change_requests (update_id, chat_id, body, status) VALUES ($1, 2, $2, 'new')", [Date.now(), `waiting ${tag}`]);
for (const [who, u] of [['an admin', admin], ['a teacher', teacher], ['a student', ana]]) { r = await call('POST', '/admin/requests/key', u.token); check(`${who} cannot make a key`, r.status === 403 && r.data.code !== 'confirm', r); }
await db.query('UPDATE user_sessions SET confirmed_at = to_timestamp(0) WHERE user_id = $1', [boss.id]);
r = await call('POST', '/admin/requests/key', boss.token); check('the super admin must type the password first', r.status === 403 && r.data.code === 'confirm', r);
await db.query('UPDATE user_sessions SET confirmed_at = now() WHERE user_id = $1', [boss.id]);
r = await call('POST', '/admin/requests/key', boss.token); const key = r.data?.key; check('then the key is made', r.status === 201 && /^nlread_.{40,}$/.test(key), r);
check('only a hash is kept', !JSON.stringify((await db.query('SELECT * FROM request_key')).rows).includes(key));
r = await call('GET', '/admin/requests', boss.token); check('the page shows that there is a key, not the key', r.data.key?.created_at && !JSON.stringify(r.data).includes(key) && !('key_hash' in r.data.key), r.data.key);
r = await call('GET', '/approved-requests', key);
check('the key reads the approved requests only', r.status === 200 && r.data.requests.some((x) => x.id === asked.id) && !JSON.stringify(r.data).includes(`waiting ${tag}`), r);
check('without the name of the person', !JSON.stringify(r.data).includes('Somebody Private'), r);
for (const [m, p] of [['GET', '/admin/requests'], ['PATCH', `/admin/requests/${asked.id}`], ['GET', '/teacher/students'], ['GET', '/notifications'], ['GET', '/account']]) { r = await call(m, p, key, m === 'PATCH' ? { status: 'done' } : undefined); check(`the key opens nothing else: ${m} ${p.replace(/\d+/, 'n')}`, [401, 404].includes(r.status), r); }
for (const [name, k] of [['no key', ''], ['a wrong key', `${key}x`], ['a login', boss.token]]) { r = await call('GET', '/approved-requests', k); check(`${name} is refused`, r.status === 401, r); }
r = await call('POST', '/admin/requests/key', boss.token); const second = r.data.key; r = await call('GET', '/approved-requests', key); check('a new key ends the old one', r.status === 401, r);
await call('DELETE', '/admin/requests/key', boss.token); r = await call('GET', '/approved-requests', second); check('a deleted key no longer works', r.status === 401, r);

await db.query('DELETE FROM change_requests WHERE body LIKE $1', [`%${tag}`]);
if (old) await db.query('INSERT INTO request_key (key_hash, created_at, used_at) VALUES ($1, $2, $3)', [old.key_hash, old.created_at, old.used_at]);
await db.query('DELETE FROM assignments WHERE teacher_id = $1', [teacher.id]);
await db.query('DELETE FROM users WHERE id = ANY($1)', [[teacher, other, admin, boss, ana, ben].map((u) => u.id)]);
await db.end();
console.log(fails ? `\n${fails} FAILED` : '\nAll passed');
process.exit(fails ? 1 : 0);
