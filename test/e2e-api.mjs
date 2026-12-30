// End-to-end API checks against the LOCAL test backend (never the live site).
const B = `${process.env.API || 'http://localhost:4000'}/api`;
let fails = 0;
async function call(method, path, { body, token, origin } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (origin) headers.Origin = origin;
  const res = await fetch(B + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch {}
  return { status: res.status, data, headers: res.headers };
}
function check(name, cond, extra = '') {
  if (!cond) fails++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? '  -> ' + extra : ''}`);
}
const show = (r) => `${r.status} ${JSON.stringify(r.data)?.slice(0, 140)}`;

// --- first run: setup
let r = await call('GET', '/auth/setup');
check('GET /auth/setup', r.status === 200, show(r));
r = await call('POST', '/auth/setup', { body: { name: 'Owner', username: 'owner', password: 'short' } });
check('setup: short password rejected (400)', r.status === 400, show(r));
r = await call('POST', '/auth/setup', { body: { name: 'Owner', username: 'owner', password: 'OwnerPass12' } });
check('setup: super admin created (201)', r.status === 201 && r.data.token, show(r));
const adminTok = r.data?.token;
r = await call('POST', '/auth/setup', { body: { name: 'X', username: 'owner2', password: 'OwnerPass12' } });
check('setup: second setup refused (403)', r.status === 403, show(r));

// --- sign-up
r = await call('GET', '/auth/options');
check('GET /auth/options', r.status === 200 && r.data.subjects.length, `${r.data?.subjects?.length} subjects, ${r.data?.teachers?.length} teachers`);
const teacher = r.data.teachers.find((t) => t.name === 'Test Teacher');
const cs = r.data.subjects.find((s) => s.code === '9618');
const igcse = r.data.subjects.find((s) => s.code === '0478');
const ok = { name: 'Aziza Student', username: 'Aziza.S', email: 'aziza@example.com', password: 'StudentPass1', grade: 11, class_name: '11A', subjects: [{ subject_id: cs.id, teacher_id: teacher.id }] };

r = await call('POST', '/auth/register', { body: { ...ok, password: '1234567' } });
check('register: 7-char password rejected', r.status === 400, show(r));
r = await call('POST', '/auth/register', { body: { ...ok, username: 'a b' } });
check('register: bad username rejected', r.status === 400, show(r));
r = await call('POST', '/auth/register', { body: { ...ok, email: 'not-an-email' } });
check('register: bad email rejected', r.status === 400, show(r));
r = await call('POST', '/auth/register', { body: { ...ok, grade: 9 } });
check('register: A-level subject for grade 9 rejected', r.status === 400, show(r));
r = await call('POST', '/auth/register', { body: { ...ok, subjects: [] } });
check('register: no subject rejected', r.status === 400, show(r));
r = await call('POST', '/auth/register', { body: { ...ok, subjects: [{ subject_id: cs.id, teacher_id: 9999 }] } });
check('register: unknown teacher rejected', r.status === 400, show(r));
r = await call('POST', '/auth/register', { body: { ...ok, class_name: '' } });
check('register: empty class rejected', r.status === 400, show(r));
r = await call('POST', '/auth/register', { body: { ...ok, subject_id: undefined, subjects: 'x' } });
check('register: subjects as a string does not crash', r.status === 400, show(r));
r = await call('POST', '/auth/register', {});
check('register: empty body does not crash', r.status === 400, show(r));
r = await call('POST', '/auth/register', { body: ok });
check('register: valid student created (201)', r.status === 201 && r.data.token, show(r));
const studTok = r.data?.token;
const studId = r.data?.user?.id;
r = await call('POST', '/auth/register', { body: ok });
check('register: duplicate username refused (409)', r.status === 409, show(r));
r = await call('POST', '/auth/register', { body: { ...ok, username: 'aziza.other' } });
check('register: duplicate email refused (409)', r.status === 409, show(r));
r = await call('POST', '/auth/register', { body: { ...ok, username: 'AZIZA.s', email: 'x@example.com' } });
check('register: username differing only by case refused', r.status === 409, show(r));

// --- sign-in
r = await call('POST', '/auth/login', { body: { username: 'aziza.s', password: 'StudentPass1' } });
check('login: username (lowercase)', r.status === 200, show(r));
r = await call('POST', '/auth/login', { body: { username: 'AZIZA.S ', password: 'StudentPass1' } });
check('login: username uppercase with trailing space', r.status === 200, show(r));
r = await call('POST', '/auth/login', { body: { username: 'aziza@example.com', password: 'StudentPass1' } });
check('login: by email', r.status === 200, show(r));
r = await call('POST', '/auth/login', { body: { username: 'aziza.s', password: 'wrong' } });
check('login: wrong password (401)', r.status === 401, show(r));
r = await call('POST', '/auth/login', { body: { username: 'nobody', password: 'x' } });
check('login: unknown user (401)', r.status === 401, show(r));
r = await call('POST', '/auth/login', {});
check('login: empty body does not crash', r.status === 401, show(r));
r = await call('POST', '/auth/login', { body: { username: { a: 1 }, password: ['x'] } });
check('login: object/array values do not crash', r.status === 401, show(r));
r = await call('GET', '/auth/me', { token: studTok });
check('me: pending student profile', r.status === 200 && r.data.user.status === 'pending', show(r));
r = await call('GET', '/auth/me', { token: 'garbage' });
check('me: bad token (401)', r.status === 401, show(r));

// --- pending student cannot practise
r = await call('GET', '/papers', { token: studTok });
check('pending student: /papers refused with code pending (403)', r.status === 403 && r.data.code === 'pending', show(r));

// --- teacher approves
r = await call('POST', '/auth/login', { body: { username: 't.test', password: 'TeacherPass1' } });
check('teacher login', r.status === 200, show(r));
const tTok = r.data?.token;
r = await call('GET', '/teacher/students', { token: tTok });
check('teacher: sees pending student', r.status === 200, show(r));
r = await call('POST', `/teacher/students/${studId}/status`, { token: tTok, body: { status: 'approved' } });
check('teacher: approve student', r.status === 200, show(r));
r = await call('POST', '/auth/login', { body: { username: 'aziza.s', password: 'StudentPass1' } });
check('login after approval', r.status === 200 && r.data.user.status === 'approved' && r.data.user.student_id, `student_id=${r.data?.user?.student_id}`);
const sid = r.data?.user?.student_id;
r = await call('POST', '/auth/login', { body: { username: sid, password: 'StudentPass1' } });
check('login: by student ID', r.status === 200, show(r));

// --- practice
r = await call('GET', '/papers', { token: studTok });
check('papers list', r.status === 200 && r.data.papers.length === 4, `${r.data?.papers?.map((p) => p.number)}`);
const pp = (await call('GET', '/papers', { token: studTok })).data.papers.find((p) => p.number === 2);
const ch = pp.chapters.find((c) => c.questions > 0);
console.log('paper 2 chapters with questions:', pp.chapters.filter((c) => c.questions > 0).map((c) => c.number).join(','), '| empty:', pp.chapters.filter((c) => !c.questions).map((c) => c.number).join(','));
r = await call('GET', `/papers/2/questions?chapter=${ch.number}`, { token: studTok });
check('questions list (paper 2, chapter ' + ch.number + ')', r.status === 200 && r.data.questions.length > 0, `${r.data?.questions?.length} questions`);
const q = r.data?.questions?.[0];
r = await call('GET', '/papers/2/questions?chapter=abc', { token: studTok });
check('questions list: chapter=abc is handled, not a 500', r.status < 500, show(r));
r = await call('GET', '/papers/11/questions', { token: studTok });
check('questions list: paper outside the student\'s subjects (404)', r.status === 404, show(r));
r = await call('GET', '/papers/abc/questions', { token: studTok });
check('questions list: paper=abc is handled', r.status === 404, show(r));
r = await call('GET', `/questions/${q.id}`, { token: studTok });
check('question detail', r.status === 200 && r.data.question, `${r.data?.question?.criteria?.length} mark points, ai_marking=${r.data?.ai_marking}`);
const full = r.data?.question;
r = await call('GET', '/questions/abc', { token: studTok });
check('question detail: id=abc is a 404 not a 500', r.status === 404, show(r));
r = await call('GET', '/questions/99999999', { token: studTok });
check('question detail: missing id (404)', r.status === 404, show(r));
r = await call('GET', '/papers/2/next', { token: studTok });
check('next question', r.status === 200 && r.data.id, show(r));
r = await call('POST', `/questions/${q.id}/attempts`, { token: studTok, body: { answer: 'my answer', ticked: [0], awarded: 1 } });
check('self-mark attempt saved (AI off)', r.status === 201, show(r));
r = await call('POST', `/questions/${q.id}/attempts`, { token: studTok, body: { answer: 'x', awarded: 999 } });
check('self-mark: awarded above max is capped', r.status === 201 && r.data.attempt.awarded <= r.data.attempt.marks, show(r));
r = await call('POST', `/questions/${q.id}/attempts`, { token: studTok, body: { answer: 'x', awarded: -5 } });
check('self-mark: negative awarded is floored at 0', r.status === 201 && r.data.attempt.awarded === 0, show(r));
r = await call('POST', `/questions/${q.id}/check`, { token: studTok, body: { answer: 'my answer' } });
check('Check my answer with no AI key gives a clear message (503)', r.status === 503, show(r));
r = await call('POST', `/questions/${q.id}/check`, { token: studTok, body: { answer: '   ' } });
check('Check my answer with empty answer (400)', r.status === 400, show(r));
r = await call('PUT', `/questions/${q.id}/bookmark`, { token: studTok });
check('bookmark', r.status === 200, show(r));
r = await call('GET', '/bookmarks', { token: studTok });
check('bookmarks list', r.status === 200 && r.data.bookmarks.length === 1, show(r));
r = await call('DELETE', `/questions/${q.id}/bookmark`, { token: studTok });
check('unbookmark', r.status === 200, show(r));
r = await call('GET', '/stats', { token: studTok });
check('stats', r.status === 200, show(r));
r = await call('GET', '/papers/2/questions?status=review', { token: studTok });
check('questions list: status=review filter', r.status === 200, show(r));
r = await call('GET', '/papers/2/questions?search=%25', { token: studTok });
check('questions list: search with % does not crash', r.status === 200, show(r));
r = await call('GET', '/leaderboard', { token: studTok });
check('leaderboard', r.status === 200, show(r));

// --- account
r = await call('PATCH', '/account/settings', { token: studTok, body: { settings: { theme: 'dark', dailyGoal: 15 } } });
check('account: settings saved', r.status === 200 && r.data.user.settings.theme === 'dark' && r.data.user.settings.dailyGoal === 15, show(r));
r = await call('POST', '/account/password', { token: studTok, body: { current: 'StudentPass1', next: 'NewPass1234' } });
check('account: change password, with a new token', r.status === 200 && r.data.token, r.status);
r = await call('POST', '/auth/login', { body: { username: 'aziza.s', password: 'NewPass1234' } });
check('account: login with new password', r.status === 200, show(r));

// --- sign-in protection
r = await call('GET', '/auth/me', { token: studTok });
check('old login stops working after a password change (401)', r.status === 401, show(r));
for (const [password, why] of [['20100512', 'only numbers'], ['aaaaaaaa1', 'repeated'], ['Password123', 'common'], ['Botir2010!', 'own name']]) {
  r = await call('POST', '/auth/register', { body: { ...ok, name: 'Botir Aliyev', username: 'botir.a', email: '', password } });
  check(`register: weak password refused (${why})`, r.status === 400 && r.data.field === 'password', show(r));
}
r = await call('POST', '/auth/register', { body: { ...ok, name: 'Botir Aliyev', username: 'botir.a', email: '', password: 'green7lamp' } });
check('register: without email', r.status === 201, show(r));
const botirId = r.data?.user?.id;
// 20 guesses at the same moment: only 5 may reach the password check.
const guesses = await Promise.all(Array.from({ length: 20 }, (_, i) => call('POST', '/auth/login', { body: { username: 'botir.a', password: `guess${i}` } })));
check('login: 20 guesses at once, 5 tried and 15 paused', guesses.filter((g) => g.status === 401).length === 5 && guesses.filter((g) => g.status === 429).length === 15, guesses.map((g) => g.status).join());
r = await call('POST', '/auth/login', { body: { username: 'botir.a', password: 'green7lamp' } });
check('login: right password also waits during the pause (429)', r.status === 429 && r.headers.get('retry-after'), show(r));
for (let i = 0; i < 6; i++) r = await call('POST', '/auth/login', { body: { username: 'no.such.person', password: 'x' } });
check('login: unknown names pause the same way', r.status === 429, show(r));
r = await call('POST', '/auth/login', { body: { username: 'aziza.s', password: 'NewPass1234' } });
check('login: other students are not affected', r.status === 200, show(r));
const studTok2 = r.data?.token;
r = await call('POST', `/teacher/students/${botirId}/password`, { token: tTok, body: { password: 'blue8window' } });
check('teacher: sets a new password', r.status === 200, show(r));
r = await call('POST', '/auth/login', { body: { username: 'botir.a', password: 'blue8window' } });
check('login: works at once after the teacher reset it', r.status === 200, show(r));

// --- classes: a teacher makes one for their subject, with a number of places
r = await call('POST', '/classes', { token: tTok, body: { name: '11A', grade: 11, subject_id: cs.id } });
check('class: number of students is required', r.status === 400, show(r));
r = await call('POST', '/classes', { token: tTok, body: { name: '11A', grade: 11, subject_id: r.data && (await call('GET', '/auth/options')).data.subjects.find((s) => s.code === '9701').id, capacity: 2 } });
check('class: subject the teacher does not teach is refused', r.status === 400, show(r));
r = await call('POST', '/classes', { token: studTok2, body: { name: '11Z', subject_id: cs.id, capacity: 2 } });
check('class: a student cannot make one', r.status === 403, show(r));
r = await call('POST', '/classes', { token: tTok, body: { name: '11A', grade: 11, subject_id: cs.id, capacity: 2 } });
check('class: teacher creates 11A with 2 places', r.status === 201, show(r));
const classId = r.data?.id;
const join = (n) => call('POST', '/auth/register', { body: { name: `Joiner ${n}`, username: `joiner${n}`, password: 'green7lamp', grade: 11, subjects: [{ subject_id: cs.id, class_id: classId }] } });
const joins = await Promise.all([1, 2, 3, 4, 5].map(join));
check('class: 5 sign up at once, only 2 get in', joins.filter((j) => j.status === 201).length === 2 && joins.filter((j) => j.status === 409).length === 3, joins.map((j) => j.status).join());
const one = joins.find((j) => j.status === 201).data.user;
check('class: the class sets teacher and class name', one.class_name === '11A' && one.subjects[0].class_id === classId && one.subjects[0].teacher_id === teacher.id, JSON.stringify(one.subjects));
r = await call('GET', '/auth/options');
check('class: options show places taken', r.data.classes.find((c) => c.id === classId)?.taken === 2, JSON.stringify(r.data.classes));
r = await call('PATCH', `/classes/${classId}`, { token: tTok, body: { capacity: 1 } });
check('class: cannot shrink below the students in it', r.status === 409, show(r));
r = await call('DELETE', `/classes/${classId}`, { token: tTok });
check('class: with students cannot be removed', r.status === 409, show(r));
r = await call('PATCH', `/teacher/students/${one.id}`, { token: tTok, body: { name: 'Joiner Renamed', subjects: [cs.id] } });
check('class: editing a student keeps their class', r.status === 200 && r.data.student.subjects[0].class_id === classId, show(r));
r = await call('GET', '/teacher/classes', { token: tTok });
check('class: listed on the teacher home', r.data.classes.some((c) => c.class_name === '11A' && c.pending >= 2), show(r));

// --- student or teacher at sign-in
r = await call('POST', '/auth/login', { body: { username: 't.test', password: 'TeacherPass1', as: 'student' } });
check('login: teacher on the student side is told', r.status === 403, show(r));
r = await call('POST', '/auth/login', { body: { username: 't.test', password: 'TeacherPass1', as: 'teacher' } });
check('login: teacher side', r.status === 200, show(r));
r = await call('POST', '/auth/login', { body: { username: 'joiner1', password: 'nope', as: 'teacher' } });
check('login: wrong password does not reveal the account type', r.status !== 403, show(r));

// --- CORS (the usual cause of "cannot sign in" on a live site)
for (const origin of ['http://localhost:5173', 'https://next-level.uz', 'https://www.next-level.uz']) {
  r = await call('POST', '/auth/login', { body: { username: 'x', password: 'y' }, origin });
  check(`CORS allows ${origin}`, r.headers.get('access-control-allow-origin') === origin, `header=${r.headers.get('access-control-allow-origin')}`);
}

// --- teacher / admin pages
r = await call('GET', '/teacher/overview', { token: tTok });
check('teacher overview', r.status === 200, show(r));
r = await call('GET', '/teacher/classes', { token: tTok });
check('teacher classes', r.status === 200, show(r));
r = await call('GET', '/admin/overview', { token: adminTok });
check('admin overview', r.status === 200, show(r));
r = await call('GET', '/admin/users', { token: adminTok });
check('admin users', r.status === 200, show(r));
r = await call('GET', '/admin/overview', { token: studTok2 });
check('student cannot open admin (403)', r.status === 403, show(r));
r = await call('GET', '/catalog');
check('public catalog', r.status === 200, show(r));
r = await call('GET', '/nothing-here');
check('unknown API path (404 JSON)', r.status === 404 && r.data?.error, show(r));

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
