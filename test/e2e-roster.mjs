// Name + school ID login and "start again from a school list", against the LOCAL test backend and database only.
// It deletes every account in that database.
// Run: DATABASE_URL=<local db> JWT_SECRET=<same as the server> node test/e2e-roster.mjs
import pg from 'pg';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
let fails = 0;
const check = (name, good, r) => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${r?.status} ${JSON.stringify(r?.data)?.slice(0, 300)}`}`); };
const call = async (method, path, body, token) => {
  const res = await fetch(`http://localhost:4000/api${path}`, { method, headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const n = async (sql) => Number((await db.query(`SELECT count(*) FROM ${sql}`)).rows[0].count);
const tag = Date.now().toString(36);
const make = async (role) => {
  const { rows: [u] } = await db.query(`INSERT INTO users (name, username, password_hash, role, status) VALUES ($1, $2, $3, $4, 'approved') RETURNING id`, [role, `${role}.${tag}`.replace('_', '.'), await bcrypt.hash('Boss-pass-77', 10), role]);
  return { id: u.id, token: jwt.sign({ sub: u.id, v: 0 }, process.env.JWT_SECRET, { expiresIn: '1h' }) };
};
const boss = await make('super_admin'); const admin = await make('admin'); const teacher = await make('teacher');

const roster = {
  subjects: [{ code: '0478', name: 'Computer Science IGCSE (0478)' }, { code: '0625', name: 'Physics IGCSE (0625)' }],
  teachers: [{ username: 'cs.t', name: 'CS Teacher', subjects: ['0478'] }, { username: 'ph.t', name: 'Physics Teacher', subjects: ['0625'] }],
  classes: [
    { name: '9X', grade: 9, teachers: { '0478': 'cs.t', '0625': 'ph.t' }, students: [{ name: "Yo'ldosheva Test", student_id: 'DIS990001' }, { name: 'Karimov Sample', student_id: 'DIS990002' }] },
    { name: '10X', grade: 10, teachers: { '0625': 'ph.t' }, students: [{ name: 'Aliyev Example', student_id: 'DIS990003' }] },
  ],
};
const good = { roster, confirm: 'DELETE EVERYTHING', password: 'Boss-pass-77' };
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

const login = (name, student_id) => call('POST', '/auth/student', { name, student_id });
r = await login("Yo'ldosheva Test", 'DIS990001');
check('student: name and ID', r.status === 200 && r.data.user.class_name === '9X' && r.data.user.subjects.length === 2, r);
const student = r.data.token;
for (const [what, a, b] of [['other order, small letters, no apostrophe', ' test  yoldosheva ', 'dis990001'], ['curly apostrophe', 'Yo‘ldosheva Test', 'DIS 990001'], ['number without DIS', 'Yoʻldosheva Test', '990001']]) {
  r = await login(a, b); check(`student: ${what}`, r.status === 200, r);
}
r = await login('Karimov Sample', 'DIS990001'); check("student: a classmate's ID with my name", r.status === 401, r);
const wrongName = r.data.error;
r = await login('Karimov', 'DIS990002'); check('student: half a name is not enough', r.status === 401, r);
r = await login('Karimov Sample', 'DIS999999'); check('student: unknown ID gives the same message', r.status === 401 && r.data.error === wrongName, r);
r = await login('', ''); check('student: empty', r.status === 400, r);
r = await login({ a: 1 }, ['x']); check('student: odd values do not crash', r.status === 401, r);
r = await login('CS Teacher', 'cs.t'); check('student: a teacher cannot log in this way', r.status === 401, r);
const tries = []; for (let i = 0; i < 7; i++) tries.push((await login(`Guess ${i}`, 'DIS990003')).status);
check('student: guessing names is paused after 5 tries', tries.join() === '401,401,401,401,401,429,429', { status: tries.join() });
r = await call('GET', '/admin/roster', undefined, student); check('student: no way into the reset', r.status === 403, r);

r = await call('POST', '/auth/login', { username: 'ph.t', password: passwords['ph.t'], as: 'teacher' }); check('teacher: the new password works', r.status === 200, r);
const ph = r.data.token;
r = await call('GET', '/teacher/students', undefined, ph); check('teacher: sees the students of both classes', r.status === 200 && r.data.students.length === 3, r);
r = await call('POST', '/teacher/students', { name: 'New Pupil', student_id: 'DIS990009', grade: 9, class_name: '9X', subjects: [(await db.query("SELECT id FROM subjects WHERE code = '0625'")).rows[0].id] }, ph);
check('teacher: adds a student without a password', r.status === 201, r);
r = await login('New Pupil', 'DIS990009'); check('student: added later, logs in', r.status === 200, r);
await db.end();
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
