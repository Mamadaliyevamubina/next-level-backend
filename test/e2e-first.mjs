// A teacher's first login with a link. LOCAL test database only.
// Run: DATABASE_URL=<local db> API=<local server> node test/e2e-first.mjs
import pg from 'pg';
import { loginAs } from './login.mjs';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
let fails = 0;
const check = (name, good, r) => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${r?.status ?? ''} ${JSON.stringify(r?.data ?? r)?.slice(0, 300)}`}`); };
const call = async (method, path, token, body) => {
  const res = await fetch(`${process.env.API || 'http://localhost:4000'}/api${path}`, { method, headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const tag = Date.now().toString(36);
const people = {};
for (const role of ['teacher', 'admin', 'student']) {
  const { rows: [u] } = await db.query("INSERT INTO users (name, username, password_hash, role, status, class_name) VALUES ($1, $2, 'x', $3, 'approved', '') RETURNING id, username", [`First ${role}`, `first.${role}.${tag}`, role]);
  people[role] = u;
}
const { teacher, admin, student } = people;
const boss = await loginAs(db, admin.id);
const old = await loginAs(db, teacher.id);
const make = (id, token = boss) => call('POST', `/admin/users/${id}/first-code`, token);
let r = await make(teacher.id, old); check('a teacher cannot make codes', r.status === 403, r);
await db.query("UPDATE user_sessions SET confirmed_at = now() - interval '1 day' WHERE user_id = $1", [admin.id]);
r = await make(teacher.id); check('an admin types their password first', r.status === 403 && r.data.code === 'confirm', r);
await db.query('UPDATE user_sessions SET confirmed_at = now() WHERE user_id = $1', [admin.id]);
r = await make(student.id); check('only for teachers', r.status === 400, r);
r = await make(teacher.id); const first = r.data.code; check('an admin makes a code', r.status === 201 && /^[A-Z2-9]{5}-[A-Z2-9]{5}$/.test(first), r);
r = await db.query('SELECT first_code_hash FROM users WHERE id = $1', [teacher.id]); check('only its hash is kept', r.rows[0].first_code_hash.length === 64 && !JSON.stringify(r.rows).includes(first), r.rows);
r = await make(teacher.id); const code = r.data.code;
r = await call('POST', '/auth/first', null, { code: first }); check('a new code ends the old one', r.status === 404, r);
r = await call('POST', '/auth/first', null, { code: 'AAAAA-AAAAA' }); check('a guess does not work', r.status === 404, r);
r = await call('POST', '/auth/first', null, {}); check('nor an empty one', r.status === 404, r);
r = await call('POST', '/auth/first', null, { code: ` ${code.toLowerCase().replace('-', ' ')}` }); check('the code shows who it is for, small letters are fine', r.data?.username === teacher.username && !r.data.token, r);
r = await call('GET', '/auth/me', old); check('looking changes nothing', r.status === 200, r);
r = await call('POST', '/auth/first', null, { code, password: '12345678' }); check('a weak password is refused', r.status === 400 && r.data.field === 'password', r);
const password = `Blue-river-${tag}`;
const both = await Promise.all([1, 2].map(() => call('POST', '/auth/first', null, { code, password })));
check('it works once, also when sent twice at the same moment', both.filter((x) => x.status === 200).length === 1, both.map((x) => x.status));
r = both.find((x) => x.status === 200); check('and logs the teacher in', r.data.token && r.data.user.id === teacher.id, r);
r = await call('GET', '/teacher/statistics', r.data.token); check('with a working login', r.status === 200, r);
r = await call('GET', '/auth/me', old); check('logins from before have ended', r.status === 401, r);
r = await call('POST', '/auth/login', null, { username: teacher.username, password, as: 'teacher' }); check('the password works next time', r.status === 200 && r.data.token, r);
const late = (await make(teacher.id)).data.code; await db.query("UPDATE users SET first_code_until = now() - interval '1 minute' WHERE id = $1", [teacher.id]);
r = await call('POST', '/auth/first', null, { code: late }); check('an old code has ended', r.status === 404, r);
const unused = (await make(teacher.id)).data.code; await call('POST', `/admin/users/${teacher.id}/password`, boss, { password: `Green-hill-${tag}` });
r = await call('POST', '/auth/first', null, { code: unused }); check('a new password cancels a waiting code', r.status === 404, r);
const blocked = (await make(teacher.id)).data.code; await db.query("UPDATE users SET status = 'rejected' WHERE id = $1", [teacher.id]);
r = await call('POST', '/auth/first', null, { code: blocked }); check('a blocked teacher cannot use one', r.status === 404, r);
r = await call('GET', '/admin/first-logins', boss); check('the list has no codes in it', r.status === 200 && !JSON.stringify(r.data).includes('hash'), r);
await db.query('DELETE FROM users WHERE id = ANY($1)', [[teacher.id, admin.id, student.id]]);
await db.end();
console.log(fails ? `${fails} FAILED` : 'All passed');
process.exit(fails ? 1 : 0);
