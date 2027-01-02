// Tries to break into the LOCAL test backend: forged and stolen logins, guessing, spoofed addresses, more rights than
// an account has. Never point it at the live site.
// Run: DATABASE_URL=<local db> JWT_SECRET=<same as the server> node test/e2e-security.mjs
import fs from 'node:fs';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { loginAs } from './login.mjs';
import { clientIp } from '../src/security.js';
import { codeAt, currentStep } from '../src/twoStep.js';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
let fails = 0;
const check = (name, good, r) => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${r?.status ?? ''} ${JSON.stringify(r?.data ?? r)?.slice(0, 300)}`}`); };
const call = async (method, path, body, token, headers = {}) => {
  const res = await fetch(`${process.env.API || 'http://localhost:4000'}/api${path}`, { method, headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }), ...headers }, body: body && JSON.stringify(body) });
  return { status: res.status, headers: res.headers, data: await res.json().catch(() => null) };
};
const tag = Date.now().toString(36);
const PASSWORD = 'river-lamp-42';
const hash = await bcrypt.hash(PASSWORD, 10);
let n = 0;
const make = async (role) => {
  const username = `${role.slice(0, 5).replace('_', '')}${++n}.${tag}`;
  const { rows: [u] } = await db.query("INSERT INTO users (name, username, password_hash, role, status, grade, email) VALUES ('Test Person', $1, $2, $3, 'approved', 10, $4) RETURNING id", [username, hash, role, `${username}@test.example`]);
  return { id: u.id, username, token: await loginAs(db, u.id) };
};
const signIn = (who, more = {}) => call('POST', '/auth/login', { username: who.username, password: PASSWORD, ...more });
const me = (token) => call('GET', '/auth/me', undefined, token);
const clearTries = () => db.query('DELETE FROM login_attempts');
const boss = await make('super_admin'); const admin = await make('admin'); const teacher = await make('teacher'); const pupil = await make('student');
let r;

console.log('--- forged and stolen logins');
for (const [what, t] of [
  ['an old-style token signed with the real JWT_SECRET', jwt.sign({ sub: boss.id, v: 0 }, process.env.JWT_SECRET)],
  ['an unsigned token', `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(`{"sub":${boss.id}}`).toString('base64url')}.`],
  ['a token with one letter changed', boss.token.slice(0, -1) + (boss.token.endsWith('A') ? 'B' : 'A')],
  ['the hash out of the database', (await db.query('SELECT token_hash FROM user_sessions WHERE user_id = $1', [boss.id])).rows[0].token_hash],
  ['SQL in the token', "' OR '1'='1"],
]) { r = await me(t); check(`refused: ${what}`, r.status === 401, r); }
const kept = JSON.stringify((await db.query('SELECT * FROM user_sessions')).rows);
check('the database never holds a usable token', !kept.includes(boss.token));

r = await signIn(teacher); const phone = r.data.token;
check('login: a token and how long it may lie unused', r.status === 200 && r.data.session.idle_minutes === 720, r);
r = await signIn(teacher); const laptop = r.data.token;
r = await call('POST', '/auth/logout', {}, phone); check('logout works', r.status === 200, r);
r = await me(phone); check('after logout a copied token is worth nothing', r.status === 401, r);
r = await me(laptop); check('the other device stays logged in', r.status === 200, r);
r = await call('POST', '/auth/logout', {}, phone); check('logging out twice does no harm', r.status === 401, r);

console.log('--- logins that nobody uses');
const ageOf = (who, column, hours) => db.query(`UPDATE user_sessions SET ${column} = now() - make_interval(hours => $2) WHERE user_id = $1`, [who.id, hours]);
for (const [role, column, ok, over] of [['student', 'last_seen_at', 47, 49], ['teacher', 'last_seen_at', 11, 13], ['admin', 'last_seen_at', 1, 3], ['super_admin', 'created_at', 11, 13], ['student', 'created_at', 167, 169]]) {
  const who = await make(role);
  await ageOf(who, column, ok); const before = await me(who.token);
  await ageOf(who, column, over); const after = await me(who.token);
  check(`${role}: ends after ${column === 'created_at' ? 'the longest time' : 'being unused'} (${ok}h ok, ${over}h ended)`, before.status === 200 && after.status === 401, after);
  check('  and cannot be woken up again', (await me(who.token)).status === 401 && !(await db.query('SELECT 1 FROM user_sessions WHERE user_id = $1', [who.id])).rowCount);
}
const visitor = await make('student');
r = await signIn(visitor, { shared: true }); check('shared computer: 1 hour', r.data.session.shared && r.data.session.idle_minutes === 60, r);
await ageOf(visitor, 'last_seen_at', 2); check('shared computer: ended after 2 hours', (await me(r.data.token)).status === 401);

console.log('--- devices');
r = await call('GET', '/account/security', undefined, laptop);
const mine = r.data.sessions; const current = mine.find((s) => s.current);
check('device list: own devices only, no token or hash', r.status === 200 && mine.length === 2 && current && !/token|hash/.test(JSON.stringify(r.data)), r);
check('security record: shows the logins', r.data.events.some((e) => e.kind === 'login'), r);
r = await call('DELETE', `/account/sessions/${current.id}`, undefined, pupil.token); check("cannot log out somebody else's device", r.status === 404 && (await me(laptop)).status === 200, r);
r = await call('DELETE', '/account/sessions/1%20OR%201=1', undefined, pupil.token); check('SQL in the device number', r.status === 404, r);
r = await call('DELETE', '/account/sessions', undefined, laptop);
check('log out all other devices', r.status === 200 && (await me(teacher.token)).status === 401 && (await me(laptop)).status === 200, r);
teacher.token = await loginAs(db, teacher.id);

console.log('--- a login left open or stolen: harmful actions need the password');
const stale = (who) => db.query("UPDATE user_sessions SET confirmed_at = now() - interval '16 minutes' WHERE user_id = $1", [who.id]);
await stale(boss); await stale(teacher);
const wants = (x) => x.status === 403 && x.data.code === 'confirm';
for (const [what, method, path, body, who] of [
  ['delete an account', 'DELETE', `/admin/users/${pupil.id}`, undefined, boss],
  ['make somebody super admin', 'POST', `/admin/users/${pupil.id}/role`, { role: 'super_admin' }, boss],
  ['create an admin', 'POST', '/admin/users', { role: 'admin', name: 'Eve', username: `eve.${tag}`, password: 'garden-stone-9' }, boss],
  ["set a teacher's password", 'POST', `/admin/users/${teacher.id}/password`, { password: 'garden-stone-9' }, boss],
  ["download the school's records", 'GET', '/admin/roster/copy', undefined, boss],
  ['change an AI key', 'PUT', '/admin/ai/groq', { key: 'x' }, boss],
  ['connect another Telegram bot', 'PUT', '/admin/requests/bot', { token: 'x' }, boss],
  ['change the email', 'PATCH', '/account/profile', { email: 'thief@test.example' }, teacher],
  ['change the login name', 'PATCH', '/account/profile', { username: `thief.${tag}` }, teacher],
  ['disconnect Google', 'DELETE', '/account/google', undefined, teacher],
  ['turn on two-step login', 'POST', '/account/two-step', {}, teacher],
]) { r = await call(method, path, body, who.token); check(`asks for the password: ${what}`, wants(r), r); }
check('nothing was changed', (await db.query('SELECT role FROM users WHERE id = $1', [pupil.id])).rows[0].role === 'student' && (await db.query('SELECT email FROM users WHERE id = $1', [teacher.id])).rows[0].email.startsWith(teacher.username));
r = await call('PATCH', '/account/profile', { name: 'New Name', username: teacher.username, email: `${teacher.username}@test.example` }, teacher.token); check('changing only the name does not ask', r.status === 200, r);
r = await call('POST', '/auth/confirm', { password: 'wrong' }, boss.token); check('confirm: wrong password', r.status === 400, r);
r = await call('POST', '/auth/confirm', { password: PASSWORD }, boss.token); check('confirm: right password', r.status === 200, r);
r = await call('GET', '/admin/roster/copy', undefined, boss.token); check('then it works', r.status === 200, r);
check('the copy has no secrets', !/password_hash|pin_hash|totp|token_hash|backup_codes/.test(JSON.stringify(r.data)));

console.log('--- every door of the server, tried by people who should not get in');
// The addresses are read from the code, so a new one that somebody forgets to lock fails here.
const src = (f) => fs.readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
const index = src('index.js');
const files = new Map([...index.matchAll(/import (?:(\w+)|\{([^}]+)\}|(\w+), \{([^}]+)\}) from '\.\/(routes\/\w+\.js)'/g)].flatMap((m) => [m[1], m[3], ...(m[2] || m[4] || '').split(',')].filter(Boolean).map((x) => [x.trim().split(' as ').pop(), m[5]])));
const doors = [];
for (const [, mount, name] of index.matchAll(/app\.use\('(\/api[^']*)', (\w+)\);/g)) {
  if (!files.has(name)) continue;
  for (const [, router, method, path] of src(files.get(name)).matchAll(/^(\w+)\.(get|post|put|patch|delete)\('([^']+)'/gm)) {
    if (router === 'router' || router === name) doors.push([method.toUpperCase(), `${mount.slice(4)}${path === '/' ? '' : path}`.replace(/:\w+\??(\([^)]*\))?/g, '1')]);
  }
}
for (const [, method, path] of src('routes/practice.js').matchAll(/^router\.(get|post|put|patch|delete)\('([^']+)'/gm)) doors.push([method.toUpperCase(), path.replace(/:\w+/g, '1')]);
check(`found the addresses in the code (${doors.length})`, doors.length > 120, doors.length);
const OPEN = /^\/(auth\/(setup|options|register|login|student|first|google)|catalog|approved-requests)/; // for people without a login; approved-requests has its own key
const tryAll = async (list, token) => {
  const out = [];
  for (let i = 0; i < list.length; i += 20) out.push(...await Promise.all(list.slice(i, i + 20).map(async ([m, p]) => [m, p, (await call(m, p, m === 'GET' ? undefined : {}, token)).status])));
  return out;
};
let got = await tryAll(doors.filter(([, p]) => !OPEN.test(p)));
let leaks = got.filter(([, , s]) => s !== 401); check(`without a login: all ${got.length} are shut`, !leaks.length, leaks);
const staffDoors = doors.filter(([, p]) => /^\/(teacher|admin|physics-group)/.test(p) && p !== '/physics-group/me'); // that one only says "not a member"
got = await tryAll(staffDoors, (await make('student')).token);
leaks = got.filter(([, , s]) => s !== 403 && s !== 404); check(`a student: all ${got.length} pages of teachers and admins are shut`, !leaks.length, leaks);
got = await tryAll(doors.filter(([, p]) => /^\/admin/.test(p)), (await make('teacher')).token);
leaks = got.filter(([, , s]) => s !== 403); check(`a teacher: all ${got.length} admin pages are shut`, !leaks.length, leaks);

console.log('--- guessing');
await clearTries();
const places = [['/account/password', { next: 'garden-stone-9' }, 'current'], ['/auth/confirm', {}, 'password'], ['/account/google', { credential: 'x' }, 'password']];
let codes = [];
for (let i = 0; i < 9; i++) { const [path, body, field] = places[i % 3]; codes.push((await call('POST', path, { ...body, [field]: `guess${i}` }, teacher.token)).status); }
check('a stolen login gets 5 tries at the password, over all pages together', codes.join() === '400,400,400,400,400,429,429,429,429', codes);
r = await call('DELETE', '/account', { password: PASSWORD }, teacher.token); check('and not one more on "Delete account"', r.status === 429, r);
await clearTries();
const pinner = await make('student');
await db.query("UPDATE users SET id_login = true, student_id = $2, name = 'Pin Person', pin_hash = $3 WHERE id = $1", [pinner.id, `DIS${tag}`, await bcrypt.hash('4826', 10)]);
const pinLogin = (pin) => call('POST', '/auth/student', { name: 'Pin Person', student_id: `DIS${tag}`, pin });
r = await pinLogin('4826'); check('an old 4-digit PIN still works', r.status === 200 && r.data.token, r);
// A patient attacker: tries again the moment each pause ends. `now` is moved forward by shifting the record back.
let minutes = 0; let guesses = 0;
while (minutes < 24 * 60 && guesses < 100) {
  r = await pinLogin(String(1000 + guesses));
  if (r.status === 401) { guesses++; continue; }
  const wait = Number(r.headers.get('retry-after')); minutes += wait / 60;
  await db.query("UPDATE login_attempts SET locked_until = locked_until - make_interval(secs => $2), last_at = last_at - make_interval(secs => $2) WHERE key = $1", [`user:${pinner.id}`, wait + 1]);
}
check(`a patient attacker gets few PIN tries in a whole day (${guesses})`, guesses >= 5 && guesses <= 16, guesses);
await clearTries();
const flood = await Promise.all(Array.from({ length: 30 }, (_, i) => pinLogin(String(2000 + i))));
check('30 PINs at the same moment: 5 are tried', flood.filter((x) => x.status === 401).length === 5, flood.map((x) => x.status));
await clearTries();
r = await call('POST', '/account/pin', { current: '4826', next: '482639' }, pinner.token); check('PIN change to 6 digits', r.status === 200, r);
check('  the old token ends, the new one works', (await me(pinner.token)).status === 401 && (await me(r.data.token)).status === 200);
r = await call('DELETE', '/account', { password: '482639' }, r.data.token); check('a student on the school list cannot delete the account', r.status === 400, r);

console.log('--- where a request comes from');
const from = (xff, cf, ip = '10.0.0.2') => clientIp({ ip, get: (h) => ({ 'x-forwarded-for': xff, 'cf-connecting-ip': cf })[h] });
check('through Cloudflare: the visitor', from('172.68.1.1', '203.0.113.7') === '203.0.113.7');
check('Cloudflare over IPv6', from('2606:4700::1', '2001:db8:1:2:3::9') === '2001:db8:1:2');
check('around Cloudflare with a made-up header: the real sender', from('198.51.100.9', '1.2.3.4') === '198.51.100.9');
check('made-up X-Forwarded-For in front: ignored', from('1.2.3.4, 198.51.100.9', '5.6.7.8') === '198.51.100.9');
check('nothing usable: not counted', from(undefined, 'rubbish') === null);

console.log('--- two-step login');
const chief = await make('admin');
r = await call('POST', '/account/two-step', {}, pupil.token); check('not for students', r.status === 403, r);
r = await call('POST', '/account/two-step', {}, chief.token); const { key } = r.data;
check('a key for the app, stored encrypted', /^[A-Z2-7]{32}$/.test(key) && !(await db.query('SELECT totp_pending FROM users WHERE id = $1', [chief.id])).rows[0].totp_pending.includes(key), r);
check('RFC 6238 example', codeAt('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1) === '287082' && codeAt('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 37037036) === '081804');
check('not on before a code has been typed', (await signIn(chief)).data.token);
r = await call('POST', '/account/two-step/on', { code: '000000' }, chief.token); check('wrong code does not turn it on', r.status === 400, r);
r = await call('POST', '/account/two-step/on', { code: codeAt(key, currentStep() - 1) }, chief.token); const backup = r.data.backup_codes;
check('on, with 8 backup codes', r.status === 200 && backup.length === 8, r);
r = await signIn(chief); check('the password alone gives no token', r.status === 200 && r.data.next === 'code' && !r.data.token && !r.data.user, r);
r = await call('POST', '/auth/login', { username: chief.username, password: 'wrong', code: codeAt(key, currentStep()) }); check('the code alone does not help', r.status === 401, r);
const code = codeAt(key, currentStep());
const twice = await Promise.all([signIn(chief, { code }), signIn(chief, { code })]);
check('one code logs in once, even twice at the same moment', twice.filter((x) => x.data.token).length === 1, twice.map((x) => x.status));
r = await signIn(chief, { code }); check('a code seen over the shoulder is already used', r.status === 401, r);
r = await signIn(chief, { code: backup[0].toUpperCase() }); check('backup code works', Boolean(r.data.token), r);
r = await signIn(chief, { code: backup[0] }); check('backup code works only once', r.status === 401, r);
await clearTries(); codes = [];
for (let i = 0; i < 7; i++) codes.push((await signIn(chief, { code: String(100000 + i) })).status);
check('guessing codes is paused, although the password is right each time', codes.join() === '401,401,401,401,401,429,429', codes);
await clearTries();
r = await call('POST', '/account/two-step/off', { code: '123456' }, chief.token); check('cannot be turned off without a code', r.status === 400, r);
check('an admin cannot see it in the list of accounts', !/totp|backup/.test(JSON.stringify((await call('GET', '/admin/users', undefined, admin.token)).data)));
r = await call('POST', `/admin/users/${chief.id}/password`, { password: 'garden-stone-9' }, boss.token);
r = await call('POST', '/auth/login', { username: chief.username, password: 'garden-stone-9' }); check('lost phone: a super admin sets a new password, which turns it off', Boolean(r.data.token), r);
check('  and ends the old logins', (await me(chief.token)).status === 401);

console.log('--- more rights than the account has');
const staffOnly = ['/teacher/students', '/teacher/overview', '/teacher/classes', '/teacher/feedback', '/teacher/assignments', `/teacher/students/${pinner.id}`];
const adminOnly = ['/admin/users', '/admin/overview', '/admin/subjects'];
const superOnly = ['/admin/roster', '/admin/roster/copy', '/admin/requests', '/admin/ai'];
const open = []; const probe = async (who, token, paths, wanted) => { for (const p of paths) { const x = await call('GET', p, undefined, token); if (x.status !== wanted) open.push(`${who} ${p} ${x.status}`); } };
await probe('nobody', undefined, [...staffOnly, ...adminOnly, ...superOnly, '/auth/me', '/account/security', '/papers', '/questions', '/stats', '/leaderboard', '/classes', '/chat/rooms', '/assignments', '/notes', '/cards'], 401);
await probe('student', pupil.token, [...staffOnly, ...adminOnly, ...superOnly], 403);
await probe('teacher', teacher.token, [...adminOnly, ...superOnly], 403);
await probe('admin', admin.token, superOnly, 403);
await probe('teacher (not theirs)', teacher.token, [`/teacher/students/${pinner.id}`], 404);
check('every page for staff refuses everybody else', open.length === 0, open);
r = await call('PATCH', '/account/profile', { name: 'x', role: 'super_admin', status: 'approved', id: boss.id }, pupil.token); check('a student cannot give themselves a role', (await me(pupil.token)).data.user.role === 'student', r);
r = await call('POST', `/admin/users/${pupil.id}/role`, { role: 'super_admin' }, admin.token); check('an admin cannot make a super admin', r.status === 403, r);
r = await call('POST', `/admin/users/${boss.id}/password`, { password: 'garden-stone-9' }, admin.token); check("an admin cannot set a super admin's password", r.status === 403, r);
r = await call('POST', '/admin/users', { role: 'teacher', name: 'Weak', username: `weak.${tag}`, password: 'password1' }, admin.token); check('an admin cannot create an account with an easy password', r.status === 400, r);
await db.query("UPDATE users SET status = 'rejected' WHERE id = $1", [pupil.id]); check('a blocked account is out at once', (await me(pupil.token)).status === 401);
for (const bad of ["' OR 1=1 --", 'x\u0000y', { $gt: '' }, ['a'], '%']) { r = await call('POST', '/auth/login', { username: bad, password: bad }); if (![400, 401].includes(r.status)) check(`odd login ${JSON.stringify(bad)}`, false, r); }
check('odd and hostile login names are just refused', true);

console.log('--- what the server gives away');
r = await call('GET', '/health');
const h = (name) => r.headers.get(name);
check('protective headers', h('x-content-type-options') === 'nosniff' && h('x-frame-options') === 'DENY' && h('cache-control') === 'no-store' && h('strict-transport-security') && h('content-security-policy').includes("default-src 'none'") && !h('x-powered-by'), Object.fromEntries(r.headers));
r = await call('GET', '/health', undefined, undefined, { Origin: 'https://evil.example' }); check('another website may not read answers', !r.headers.get('access-control-allow-origin'), r);
r = await call('GET', '/health', undefined, undefined, { Origin: 'http://localhost:5173', 'cf-connecting-ip': '203.0.113.7' }); check('localhost is not trusted on the live server', !r.headers.get('access-control-allow-origin'), r);
const busy = await make('teacher'); codes = [];
for (let i = 0; i < 13; i++) codes.push(...(await Promise.all(Array.from({ length: 25 }, () => me(busy.token)))).map((x) => x.status));
check('a script copying everything is slowed down', codes.includes(429) && codes.slice(0, 200).every((c) => c === 200), codes.length);

await db.query("DELETE FROM users WHERE username LIKE '%' || $1", [`.${tag}`]);
await db.end();
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
