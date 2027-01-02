// Name + school ID login and "start again from a school list", against the LOCAL test backend and database only.
// It deletes every account in that database.
// Run: DATABASE_URL=<local db> JWT_SECRET=<same as the server> node test/e2e-roster.mjs
import { gradeTenToALevel } from '../src/gradeTen.js';
import pg from 'pg';
import { loginAs } from './login.mjs';
import bcrypt from 'bcryptjs';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
let fails = 0;
const check = (name, good, r) => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${r?.status} ${JSON.stringify(r?.data)?.slice(0, 300)}`}`); };
const call = async (method, path, body, token) => {
  const res = await fetch(`${process.env.API || 'http://localhost:4000'}/api${path}`, { method, headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const n = async (sql) => Number((await db.query(`SELECT count(*) FROM ${sql}`)).rows[0].count);
const tag = Date.now().toString(36);
const make = async (role) => {
  const { rows: [u] } = await db.query(`INSERT INTO users (name, username, password_hash, role, status) VALUES ($1, $2, $3, $4, 'approved') RETURNING id`, [role, `${role}.${tag}`.replace('_', '.'), await bcrypt.hash('Boss-pass-77', 10), role]);
  return { id: u.id, token: await loginAs(db, u.id) };
};
const boss = await make('super_admin'); const admin = await make('admin'); const teacher = await make('teacher');

const roster = {
  subjects: [{ code: '0478', name: 'Computer Science IGCSE (0478)' }, { code: '0625', name: 'Physics IGCSE (0625)' }, { code: '9702', name: 'Physics (9702)' }],
  teachers: [{ username: 'cs.t', name: 'CS Teacher', subjects: ['0478'] }, { username: 'ph.t', name: 'Physics Teacher', subjects: ['0625', '9702'] }],
  classes: [
    { name: '9X', grade: 9, teachers: { '0478': 'cs.t', '0625': 'ph.t' }, students: [{ name: "Yo'ldosheva Test", student_id: 'DIS990001' }, { name: 'Karimov Sample', student_id: 'DIS990002' }] },
    { name: '10X', grade: 10, teachers: { '9702': 'ph.t' }, students: [{ name: 'Aliyev Example', student_id: 'DIS990003' }] },
  ],
};
const good = { roster, confirm: 'DELETE EVERYTHING', password: 'Boss-pass-77' };
// The server loads new question files just after it starts: count only when that is done.
const loaded = async () => (await db.query("SELECT 1 FROM content_files WHERE name = 'physics-alevel-paper4.json'")).rowCount > 0;
for (let i = 0; i < 100 && !(await loaded()); i += 1) await new Promise((done) => { setTimeout(done, 200); });
check('new question files are loaded', await loaded());
const before = await n('users'); const questions = await n('questions'); const notes = await n('notes');
let r;
r = await call('POST', '/admin/roster', good); check('reset: needs a login', r.status === 401, r);
r = await call('POST', '/admin/roster', good, teacher.token); check('reset: not for teachers', r.status === 403, r);
r = await call('POST', '/admin/roster', good, admin.token); check('reset: not for plain admins', r.status === 403, r);
r = await call('GET', '/admin/roster/copy', undefined, admin.token); check('copy: not for plain admins', r.status === 403, r);
r = await call('POST', '/admin/roster', { ...good, confirm: 'yes' }, boss.token); check('reset: needs the exact words', r.status === 400, r);
r = await call('POST', '/admin/roster', { ...good, password: 'nope' }, boss.token); check('reset: needs the right password', r.status === 403, r);
const bad = (change) => { const c = structuredClone(roster); change(c); return { ...good, roster: c }; };
for (const [name, body] of [
  ['same ID twice', bad((c) => { c.classes[1].students[0].student_id = 'DIS990001'; })],
  ['unknown teacher', bad((c) => { c.classes[0].teachers['0478'] = 'nobody'; })],
  ['A Level subject in Grade 9', bad((c) => { c.subjects.push({ code: '9618', name: 'x' }); c.teachers[0].subjects.push('9618'); c.classes[0].teachers['9618'] = 'cs.t'; })],
  ['student without ID', bad((c) => { delete c.classes[0].students[0].student_id; })],
  ['no list', { ...good, roster: null }],
]) { r = await call('POST', '/admin/roster', body, boss.token); check(`reset: refuses ${name}`, r.status === 400, r); }
check('nothing was deleted by the refused tries', await n('users') === before);
r = await call('GET', '/admin/roster/copy', undefined, boss.token);
check('copy: has the accounts but no password hashes', r.status === 200 && r.data.users.length === before && !JSON.stringify(r.data).includes('$2'), r);

r = await call('POST', '/admin/roster', good, boss.token);
check('reset: works', r.status === 201 && r.data.students === 3 && r.data.teachers.length === 2, r);
const passwords = Object.fromEntries((r.data.teachers || []).map((t) => [t.username, t.password]));
check('only the super admin, 2 teachers and 3 students are left', await n('users') === 6);
check('old classes and answers are gone', await n('classes') === 3 && await n('attempts') === 0 && await n('assignments') === 0);
check('questions and notes stay', await n('questions') === questions && await n('notes') === notes);
r = await call('GET', '/auth/me', undefined, teacher.token); check('old logins stop working', r.status === 401, r);

const login = (name, student_id, more = {}) => call('POST', '/auth/student', { name, student_id, ...more });
const yo = ["Yo'ldosheva Test", 'DIS990001'];
const codesOf = async (class_name, token = boss.token) => call('POST', '/teacher/start-codes', { class_name }, token);
r = await codesOf('9X'); check('start codes: one for each student of the class', r.status === 201 && r.data.students.length >= 1 && r.data.students.every((s) => /^[A-Z2-9]{3}-[A-Z2-9]{3}$/.test(s.code)), r);
const oldCode = r.data.students.find((s) => s.student_id === 'DIS990001').code;
r = await codesOf('9X');
const start_code = r.data.students.find((s) => s.student_id === 'DIS990001').code;
const otherCode = (r.data.students.find((s) => s.student_id !== 'DIS990001') || (await codesOf('10X')).data.students[0]).code;
check('the database keeps no start code', !JSON.stringify((await db.query('SELECT * FROM users')).rows).includes(start_code.replace('-', '')));
r = await login(...yo); check('first login: asks for a new PIN, gives no token', r.status === 200 && r.data.next === 'new_pin' && !r.data.token && !r.data.user, r);
for (const [what, code] of [['no start code', undefined], ['an older code', oldCode], ["a classmate's code", otherCode], ['a guess', 'ABC-DEF']]) {
  r = await login(...yo, { new_pin: '739164', start_code: code }); check(`a classmate with the name and number cannot take the account: ${what}`, r.status === 401 && r.data.field === 'code' && !r.data.token, r);
}
await db.query('DELETE FROM login_attempts');
for (const p of ['123456', '987654', '111111', '121212', '483483', '990001', '140310', '4826', '12345', 'abcdef', '', null, { a: 1 }]) {
  r = await login(...yo, { new_pin: p, start_code }); check(`new PIN refused: ${JSON.stringify(p)}`, r.status === 400 && !r.data.token, r);
}
r = await login(...yo, { pin: '739164' }); check('no PIN yet: a guessed one does not log in', r.data.next === 'new_pin' && !r.data.token, r);
const both = await Promise.all([login(...yo, { new_pin: '739164', start_code }), login(...yo, { new_pin: '582043', start_code: ` ${start_code.toLowerCase().replace('-', '')}` })]);
check('two people choosing at once: only one gets in', both.filter((x) => x.data.token).length === 1 && both.filter((x) => x.data.next === 'pin' || x.data.field === 'code').length === 1, both[0]);
const winner = both.find((x) => x.data.token); const pin = both[0] === winner ? '739164' : '582043';
check('first login: right class and subjects', winner.data.user.class_name === '9X' && winner.data.user.subjects.length === 2, winner);
check('the PIN and its hash are never sent', !JSON.stringify(winner.data).includes(pin) && !/pin_hash|\$2/.test(JSON.stringify(winner.data)));
check('the PIN is stored only as a hash', (await db.query("SELECT pin_hash FROM users WHERE student_id = 'DIS990001'")).rows[0].pin_hash.startsWith('$2'));
r = await login(...yo); check('next login: asks for the PIN', r.data.next === 'pin' && !r.data.token, r);
r = await login(...yo, { new_pin: '482639' }); check('a new PIN cannot replace the old one at login', r.data.next === 'pin' && !r.data.token, r);
r = await login(...yo, { pin }); check('login with the PIN', r.status === 200 && r.data.token, r);
let student = r.data.token;
for (const [what, a, b] of [['other order, small letters, no apostrophe', ' test  yoldosheva ', 'dis990001'], ['curly apostrophe', 'Yo‘ldosheva Test', 'DIS 990001'], ['number without DIS', 'Yoʻldosheva Test', '990001']]) {
  r = await login(a, b, { pin }); check(`student: ${what}`, r.status === 200 && r.data.token, r);
}
r = await login('Karimov Sample', 'DIS990001', { pin }); check("a classmate's ID with my name, even with the PIN", r.status === 401, r);
const wrongName = r.data.error;
r = await login('Karimov', 'DIS990002'); check('half a name is not enough', r.status === 401, r);
r = await login('Karimov Sample', 'DIS999999'); check('unknown ID gives the same message', r.status === 401 && r.data.error === wrongName, r);
r = await login('', ''); check('empty', r.status === 400, r);
r = await login({ a: 1 }, ['x'], { pin: ['1'] }); check('odd values do not crash', r.status === 401, r);
r = await login('CS Teacher', 'cs.t'); check('a teacher cannot log in this way', r.status === 401, r);
let tries = []; for (let i = 0; i < 7; i++) tries.push((await login(`Guess ${i}`, 'DIS990003')).status);
check('guessing names is paused after 5 tries', tries.join() === '401,401,401,401,401,429,429', { status: tries.join() });
// Asking with the right name in between must not give more tries at the PIN.
tries = []; for (let i = 0; i < 7; i++) { await login(...yo); tries.push((await login(...yo, { pin: `0070${40 + i}` })).status); }
check('guessing PINs is paused after 5 tries', tries.join() === '401,401,401,401,401,429,429', { status: tries.join() });
r = await login(...yo, { pin }); check('the right PIN also waits during the pause', r.status === 429 && !r.data.token, r);
r = await call('GET', '/admin/roster', undefined, student); check('student: no way into the reset', r.status === 403, r);

r = await call('POST', '/auth/login', { username: 'ph.t', password: passwords['ph.t'], as: 'teacher' }); check('teacher: the new password works', r.status === 200, r);
const ph = r.data.token;
r = await call('POST', '/auth/login', { username: 'cs.t', password: passwords['cs.t'], as: 'teacher' }); const cs = r.data.token;
r = await call('GET', '/teacher/students', undefined, ph);
const pupil = r.data.students?.find((s) => s.student_id === 'DIS990001'); const other = r.data.students?.find((s) => s.student_id === 'DIS990003');
check('teacher: sees both classes and who has a PIN, not the PIN', r.data.students.length === 3 && pupil.has_pin && !other.has_pin && !/pin_hash|\$2/.test(JSON.stringify(r.data)), r);
r = await call('DELETE', `/teacher/students/${other.id}/pin`, undefined, cs); check("teacher: cannot reset another class's student", r.status === 404, r);
r = await call('DELETE', `/teacher/students/${pupil.id}/pin`, undefined, student); check('student: cannot reset PINs', r.status === 403, r);
r = await call('DELETE', `/teacher/students/${pupil.id}/pin`, undefined, ph); check('teacher: resets a PIN and gets a start code', r.status === 200 && r.data.start_code, r);
const again = r.data.start_code;
r = await call('GET', '/auth/me', undefined, student); check('reset: the old session ends', r.status === 401, r);
r = await login(...yo, { new_pin: '482639', start_code }); check('reset: the used code does not work again', r.status === 401 && !r.data.token, r);
r = await login(...yo, { new_pin: '482639', start_code: again }); check('reset: the student chooses a new PIN at once', r.status === 200 && r.data.token, r);
student = r.data.token;

r = await call('POST', '/account/pin', { current: '000000', next: '739164' }, student); check('change PIN: needs the current one', r.status === 400, r);
r = await call('POST', '/account/pin', { current: '482639', next: '123456' }, student); check('change PIN: refuses an easy one', r.status === 400, r);
r = await call('POST', '/account/pin', { current: '482639', next: '739164' }, student); check('change PIN: works', r.status === 200 && r.data.token, r);
let fresh = r.data.token;
r = await call('GET', '/auth/me', undefined, student); check('change PIN: other sessions end', r.status === 401, r);
r = await call('PATCH', '/account/profile', { name: 'Someone Else' }, fresh); check('student: cannot change the name they log in with', r.status === 200 && r.data.user.name === "Yo'ldosheva Test", r);
r = await login(...yo, { pin: '739164' }); check('login with the changed PIN', r.status === 200 && r.data.token, r);

r = await call('POST', '/teacher/students', { name: 'New Pupil', student_id: 'DIS990009', grade: 9, class_name: '9X', subjects: [(await db.query("SELECT id FROM subjects WHERE code = '0625'")).rows[0].id] }, ph);
check('teacher: adds a student without a password', r.status === 201 && r.data.start_code, r);
r = await login('New Pupil', 'DIS990009', { new_pin: '604718', start_code: r.data.start_code }); check('student added later: chooses a PIN and logs in', r.status === 200 && r.data.token, r);
await db.query("UPDATE users SET status = 'rejected' WHERE student_id = 'DIS990009'");
r = await login('New Pupil', 'DIS990009', { pin: '604718' }); check('blocked student: refused', r.status === 403, r);
r = await codesOf('9X', cs); check("start codes: only a teacher's own students", r.status === 201 && r.data.students.every((s) => s.student_id !== 'DIS990009'), r);
r = await codesOf('9X', fresh); check('start codes: not for students', r.status === 403, r);
tries = []; await call('DELETE', `/teacher/students/${pupil.id}/pin`, undefined, ph);
for (let i = 0; i < 7; i++) tries.push((await login(...yo, { new_pin: '739164', start_code: `AAA-BB${'CDEFGHJ'[i]}` })).status);
check('guessing start codes is paused after 5 tries', tries.join() === '401,401,401,401,401,429,429', { status: tries.join() });
await db.query('DELETE FROM login_attempts');
const late = (await codesOf('9X', ph)).data.students.find((s) => s.student_id === 'DIS990001').code;
await db.query("UPDATE users SET first_code_until = now() - interval '1 minute' WHERE id = $1", [pupil.id]);
r = await login(...yo, { new_pin: '739164', start_code: late }); check('an old start code ends after its last day', r.status === 401, r);
const last = (await codesOf('9X', ph)).data.students.find((s) => s.student_id === 'DIS990001').code;
fresh = (await login(...yo, { new_pin: '739164', start_code: last })).data.token;
// The younger classes: added to what is there, Computer Science only, away from the older students.
const young = { teachers: [{ key: 'A', name: 'Young Teacher', username: 'young.t' }], classes: [
  { name: '4X', grade: 4, teacher: 'A', students: [{ name: 'Small One', id: 'DIS880001' }, { name: 'Small Two', id: 'DIS880002' }] },
  { name: '8X', grade: 8, teacher: 'A', students: [{ name: 'Small Three', id: 'DIS880003' }] }] };
const usersBefore = await n('users'); const classesBefore = await n('classes');
r = await call('POST', '/admin/roster/classes', young, ph); check('young classes: not for teachers', r.status === 403, r);
const change = (f) => { const c = structuredClone(young); f(c); return c; };
for (const [what, body] of [
  ['grade 9', change((c) => { c.classes[0].grade = 9; })], ['no teacher', change((c) => { c.classes[0].teacher = 'B'; })], ['a student twice', change((c) => { c.classes[1].students[0].id = 'dis880001'; })],
  ['a wrong number', change((c) => { c.classes[1].students[0].id = '<b>'; })], ['a student who is here already', change((c) => { c.classes[1].students[0].id = 'DIS990001'; })],
  ['a class that is here already', change((c) => { c.classes[0].name = '9x'; })], ['a taken login name', change((c) => { c.teachers[0].username = 'ph.t'; })], ['nothing', {}], ['odd values', { classes: [null, 4], teachers: 'x' }],
]) { r = await call('POST', '/admin/roster/classes', body, boss.token); check(`young classes refused: ${what}`, r.status === 400 || r.status === 409, r); }
check('nothing was added by the refused lists', await n('users') === usersBefore && await n('classes') === classesBefore);
r = await call('POST', '/admin/roster/classes', young, boss.token);
check('young classes: added, and nothing else changed', r.status === 201 && r.data.students === 3 && r.data.teachers[0].code && await n('users') === usersBefore + 4 && await n('classes') === classesBefore + 2, r);
r = await call('POST', '/admin/roster/classes', young, boss.token); check('young classes: a second press adds nothing', r.status === 409 && await n('users') === usersBefore + 4, r);
r = await call('GET', '/auth/options'); check('the public sign-up page does not name the young classes', !JSON.stringify(r.data).includes('4X') && !JSON.stringify(r.data.subjects).includes('0059'), r);
r = await call('GET', '/auth/options', undefined, boss.token); check('staff see them', JSON.stringify(r.data).includes('4X') && r.data.subjects.some((s) => s.level === 'primary'), r);
r = await call('POST', '/auth/register', { name: 'Stranger', username: 'stranger.x', password: 'river-lamp-42', grade: 4, class_name: '4X', subjects: [] }); check('nobody can sign up into a young class', r.status === 400, r);
const slip = (await codesOf('4X')).data.students[0];
r = await login(slip.name, slip.student_id, { new_pin: '739164', start_code: slip.code });
const small = r.data.token; check('young student: logs in, one subject, own class', r.status === 200 && small && r.data.user.subjects.length === 1 && r.data.user.level === 'primary' && r.data.user.class_name === '4X', r);
for (const path of ['/chat/rooms', '/arena/me', '/arena/duels', '/leaderboard', '/profiles/online', `/profiles/${pupil.id}`]) { r = await call('GET', path, undefined, small); check(`young student: no way to ${path.replace(/\d+/, 'a profile')}`, r.status === 403, r); }
r = await call('GET', '/assignments', undefined, small); check('young student: assignments open', r.status === 200, r);
r = await call('GET', '/leaderboard', undefined, boss.token); check('young students are not in the competition', r.status === 200 && !JSON.stringify(r.data).includes('Small') && !JSON.stringify(r.data).includes('4X'), r);
r = await call('GET', '/chat/rooms', undefined, boss.token); check('young classes have no chat', !JSON.stringify(r.data).includes('4X'), r);
const smallClass = (await db.query("SELECT id, subject_id FROM classes WHERE name = '4X'")).rows[0];
r = await call('GET', `/teacher/statistics/class?class_name=4X&class=4X&subject=${smallClass.subject_id}&subject_id=${smallClass.subject_id}`, undefined, boss.token); check('statistics of a class without questions do not crash', r.status < 500, r);

// A teacher for one more subject in whole classes. Business is A Level but open to grade 9.
const subjectId = async (code) => (await db.query('SELECT id FROM subjects WHERE code = $1', [code])).rows[0].id;
const business = await subjectId('9609');
const add = { subject_id: business, classes: ['9x', '10X'], name: 'Business Teacher', username: 'biz.t' };
r = await call('POST', '/admin/roster/teacher', add, ph); check('add teacher: not for teachers', r.status === 403, r);
r = await call('POST', '/admin/roster/teacher', { ...add, subject_id: await subjectId('9618') }, boss.token); check('add teacher: refuses an A Level subject in grade 9', r.status === 400, r);
r = await call('POST', '/admin/roster/teacher', { ...add, classes: ['9X', 'Nowhere'] }, boss.token); check('add teacher: refuses an unknown class', r.status === 404, r);
r = await call('POST', '/admin/roster/teacher', { ...add, username: 'ph.t' }, boss.token); check('add teacher: refuses a taken login name', r.status === 409, r);
check('add teacher: a refused request changes nothing', await n(`student_subjects WHERE subject_id = ${business}`) === 0 && await n("users WHERE username = 'biz.t'") === 0);
r = await call('POST', '/admin/roster/teacher', add, boss.token);
check('add teacher: both classes get the subject', r.status === 201 && r.data.classes.length === 2 && r.data.students === await n(`student_subjects WHERE subject_id = ${business}`) && r.data.teacher.password.length >= 10, r);
const bizPassword = r.data.teacher.password;
r = await call('POST', '/admin/roster/teacher', { ...add, username: 'biz.t2' }, boss.token); check('add teacher: not twice for the same class', r.status === 409, r);
r = await call('POST', '/auth/login', { username: 'biz.t', password: bizPassword, as: 'teacher' }); check('add teacher: the teacher logs in', r.status === 200, r);
r = await call('GET', '/teacher/students', undefined, r.data.token); check('add teacher: sees the students of both classes', r.status === 200 && new Set(r.data.students.map((s) => s.class_name)).size === 2, r);
r = await call('GET', '/papers', undefined, fresh); check('grade 9 student: sees the Business papers and still the others', r.data.papers.some((p) => p.number === 61) && r.data.papers.some((p) => p.number === 11) && !r.data.papers.some((p) => p.number === 71), r);
r = await call('GET', '/auth/me', undefined, fresh); check('grade 9 student: the new subject comes last', r.data.user.subjects.at(-1).code === '9609' && r.data.user.subjects.length === 3, r);

// A–D questions are marked by the server without the AI.
const mcq = (await db.query("SELECT id, trim(final_answer) AS key FROM questions WHERE paper = 63 AND answer_type = 'multiple-choice' LIMIT 1")).rows[0];
r = await call('GET', `/questions/${mcq.id}`, undefined, fresh); check('A–D question: marked as one for the site', r.data.question.choice === true, r);
r = await call('POST', `/questions/${mcq.id}/check`, { answer: mcq.key }, fresh); check('A–D question: right letter earns the mark', r.status === 201 && r.data.correct, r);
r = await call('POST', `/questions/${mcq.id}/check`, { answer: mcq.key === 'A' ? 'B' : 'A' }, fresh); check('A–D question: wrong letter does not', r.status === 201 && !r.data.correct && !JSON.stringify(r.data).includes('key is'), r);
check('examiner reports: loaded for Business and Economics', await n("examiner_comments WHERE exam_code LIKE 'bu-%'") > 500 && await n("examiner_comments WHERE exam_code LIKE 'ec-%'") > 300);

// Grade 10 moved from IGCSE to A Level: the one-time switch of classes from before that.
const code = async (sql) => (await db.query(`SELECT s.code FROM ${sql}`)).rows.map((x) => x.code).sort().join();
const [ig, al] = [await subjectId('0625'), await subjectId('9702')];
const { rows: [ten] } = await db.query('UPDATE classes SET subject_id = $1 WHERE name = $2 AND subject_id = $3 RETURNING id, teacher_id', [ig, '10X', al]);
const { rows: [kid] } = await db.query("UPDATE users SET subject_id = $1 WHERE student_id = 'DIS990003' RETURNING id", [ig]);
await db.query('UPDATE student_subjects SET subject_id = $1 WHERE student_id = $2 AND subject_id = $3', [ig, kid.id, al]);
await db.query('DELETE FROM teacher_subjects WHERE teacher_id = $1 AND subject_id = $2', [ten.teacher_id, al]);
await db.query("INSERT INTO class_messages (class_id, user_id, author_name, body) VALUES ($1, $2, 'x', 'hello')", [ten.id, kid.id]);
await db.query("DELETE FROM content_files WHERE name = 'grade-10-a-level'");
const nine = await n('student_subjects ss JOIN users u ON u.id = ss.student_id WHERE u.grade = 9');
const said = await gradeTenToALevel(db);
check('grade 10 switch: says what it did', /1 classes, 1 student/.test(said), said);
check('grade 10 switch: same class, chat and teacher, new subject', await code(`classes c JOIN subjects s ON s.id = c.subject_id WHERE c.id = ${ten.id} AND c.teacher_id = ${ten.teacher_id}`) === '9702' && await n(`class_messages WHERE class_id = ${ten.id}`) === 1);
check('grade 10 switch: the student has the A Level subject in the same class', await n(`student_subjects WHERE student_id = ${kid.id} AND subject_id = ${al} AND class_id = ${ten.id} AND teacher_id = ${ten.teacher_id}`) === 1 && await n(`student_subjects WHERE student_id = ${kid.id} AND subject_id = ${ig}`) === 0 && await n(`users WHERE id = ${kid.id} AND subject_id = ${al}`) === 1);
check('grade 10 switch: the teacher teaches both', await code(`teacher_subjects ts JOIN subjects s ON s.id = ts.subject_id WHERE ts.teacher_id = ${ten.teacher_id}`) === '0625,9702');
check('grade 10 switch: grade 9 is untouched', await n('student_subjects ss JOIN users u ON u.id = ss.student_id WHERE u.grade = 9') === nine && await n(`classes WHERE name = '9X' AND subject_id = ${ig}`) === 1);
check('grade 10 switch: only once', await gradeTenToALevel(db) === null);
r = await call('GET', '/papers', undefined, await loginAs(db, kid.id)); check('grade 10 student: no IGCSE papers', r.status === 200 && r.data.papers.length > 0 && !r.data.papers.some((p) => [11, 12, 21, 32, 82].includes(p.number)), r);
await db.end();
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
