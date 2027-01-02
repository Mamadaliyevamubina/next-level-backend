import { query } from './db.js';
import { shuffled, isYesNo, tell, untilNews } from './quiz.js';

// The official test of a class. Fair: everybody has the same questions and the same time, each student in their own order.
// The clock is the database's, and the right answers stay here until the teacher shares the results.
// waiting → running → over. One student can get more time, also after the end (they were ill, or the internet went away).
const GRACE = "interval '3 seconds'"; // an answer sent in the last moment, over a slow connection
const WAIT_MS = 20000;
const WAITING_HOURS = 3; // a test the teacher opened but never started
export const MINUTES = [5, 10, 15, 20, 25, 30, 40, 45, 60, 80, 90];
const room = (id) => `test-${id}`;
export const tellTest = (id, who) => tell(room(id), who);

// The order one student sees: { q: [question…], o: [[answer…]…] }, both as numbers of the teacher's own list.
export function newLayout(questions) {
  const q = shuffled(questions.map((_, i) => i));
  return { q, o: q.map((i) => { const all = questions[i].options.map((_, k) => k); return isYesNo(questions[i].options) ? all : shuffled(all); }) };
}

const MY_END = "(t.ends_at + make_interval(secs => p.extra))";
const TEST_SQL = `SELECT t.*, u.name AS teacher, (extract(epoch FROM t.ends_at - now()) * 1000)::bigint::float8 AS ends_in
  FROM class_tests t JOIN users u ON u.id = t.teacher_id WHERE t.id = $1`;

export async function findTest(id) {
  const { rowCount } = await query(
    `UPDATE class_tests t SET state = 'over' WHERE id = $1 AND state = 'running' AND t.ends_at + ${GRACE} < now()
        AND NOT EXISTS (SELECT 1 FROM class_test_papers p WHERE p.test_id = t.id AND p.submitted_at IS NULL AND ${MY_END} + ${GRACE} >= now())`, [id]);
  if (rowCount) { forgetTests(); tellTest(id); }
  return (await query(TEST_SQL, [id])).rows[0] || null;
}

const paperOf = async (testId, studentId) => (await query(
  `SELECT p.*, p.submitted_at IS NULL AND t.state = 'running' AND now() <= ${MY_END} + ${GRACE} AS open, (extract(epoch FROM ${MY_END} - now()) * 1000)::bigint::float8 AS ends_in
     FROM class_test_papers p JOIN class_tests t ON t.id = p.test_id WHERE p.test_id = $1 AND p.student_id = $2`, [testId, studentId])).rows[0];

const counted = (t) => t.questions.map((_, i) => i).filter((i) => !t.cancelled.includes(i));
const scoreOf = (t, answers) => { const list = counted(t); return { right: list.filter((i) => answers.get(i) === t.questions[i].right).length, total: list.length }; };

// What one student may know.
async function studentView(t, studentId, device) {
  const view = { id: t.id, title: t.title, class_name: t.class_name, teacher: t.teacher, minutes: t.minutes, total: t.questions.length };
  const p = await paperOf(t.id, studentId);
  if (!p) return { ...view, state: t.state === 'over' || (t.state === 'running' && t.ends_in <= 0) ? 'missed' : t.state, joined: false, key: `new.${t.state}` };
  const { rows } = await query('SELECT question, choice FROM class_test_answers WHERE test_id = $1 AND student_id = $2', [t.id, studentId]);
  const answers = new Map(rows.map((r) => [r.question, r.choice]));
  const state = t.shared_at ? 'shared' : t.state === 'waiting' ? 'waiting' : p.open ? 'running' : 'done';
  Object.assign(view, { state, joined: true });
  if (state === 'running') {
    if (p.device !== device) return { ...view, taken: true, key: `taken.${p.device}` };
    view.ends_in = p.ends_in;
    view.questions = p.layout.q.map((i, n) => ({ text: t.questions[i].text, options: p.layout.o[n].map((k) => t.questions[i].options[k]) }));
    view.answers = p.layout.q.map((i, n) => (answers.has(i) ? p.layout.o[n].indexOf(answers.get(i)) : null));
  }
  if (state === 'done') view.answered = answers.size;
  if (state === 'shared') {
    Object.assign(view, scoreOf(t, answers));
    view.questions = p.layout.q.map((i) => { const q = t.questions[i]; return { text: q.text, chose: answers.has(i) ? q.options[answers.get(i)] : null, right: q.options[q.right], correct: answers.get(i) === q.right, why: q.why, cancelled: t.cancelled.includes(i) }; });
    if (!p.seen_at) await query('UPDATE class_test_papers SET seen_at = now() WHERE test_id = $1 AND student_id = $2', [t.id, studentId]);
  }
  // The time is in the key, so that extra minutes arrive at once. The device's own answers are not.
  return { ...view, key: `${state}.${+new Date(t.ends_at || 0)}.${p.extra}.${t.cancelled.length}` };
}

// What the teacher sees: who is writing, and after the end the results. No scores while somebody writes: the screen may be on the wall.
async function teacherView(t) {
  const [{ rows: people }, { rows: given }] = await Promise.all([
    query(
      `SELECT u.id, u.name, p.student_id IS NOT NULL AS joined, p.submitted_at, p.submitted_at IS NULL AND now() <= ${MY_END} AS open, (extract(epoch FROM ${MY_END} - now()) * 1000)::bigint::float8 AS ends_in, coalesce(p.extra, 0) AS extra
         FROM class_tests t JOIN users u ON u.role = 'student' AND u.status = 'approved' LEFT JOIN class_test_papers p ON p.test_id = t.id AND p.student_id = u.id
        WHERE t.id = $1 AND (p.student_id IS NOT NULL OR lower(u.class_name) = lower(t.class_name)) ORDER BY u.name`, [t.id]),
    query('SELECT student_id, question, choice FROM class_test_answers WHERE test_id = $1', [t.id]),
  ]);
  const by = new Map();
  for (const a of given) { if (!by.has(a.student_id)) by.set(a.student_id, new Map()); by.get(a.student_id).set(a.question, a.choice); }
  const over = t.state === 'over';
  const students = people.map(({ submitted_at: sent, open, ends_in: left, ...s }) => {
    const mine = by.get(s.id) || new Map();
    const status = !s.joined ? 'absent' : t.state === 'waiting' ? 'ready' : sent ? 'sent' : open && !over ? 'writing' : 'time';
    return { id: s.id, name: s.name, extra: s.extra, status, answered: mine.size, ...(status === 'writing' && { ends_in: left }), ...(over && s.joined && scoreOf(t, mine)) };
  });
  const view = { id: t.id, title: t.title, class_name: t.class_name, minutes: t.minutes, total: t.questions.length, state: t.state, ends_in: t.ends_in, starts_at: t.starts_at, shared: Boolean(t.shared_at), students };
  if (over) {
    view.questions = t.questions.map((q, i) => ({ text: q.text, options: q.options, right: q.right, why: q.why, cancelled: t.cancelled.includes(i), chose: q.options.map((_, k) => given.filter((a) => a.question === i && a.choice === k).length) }));
    view.papers = students.filter((s) => s.status !== 'absent').length;
  }
  view.key = [t.state, +new Date(t.ends_at || 0), given.length, t.cancelled.join('-'), view.shared, students.map((s) => `${s.status[0]}${s.extra}`).join('')].join('.');
  return view;
}

// Answers now, or as soon as the view differs from the key the device already has.
export async function watchTest(req, id, role, fresh = false) {
  const text = (v) => (typeof v === 'string' ? v : '');
  const asked = fresh ? '' : text(req.query.key);
  const view = async () => { const t = await findTest(id); return t && (role === 'host' ? teacherView(t) : studentView(t, req.userId, text(req.query.device) || text(req.body?.device))); };
  let now = await view();
  const end = Date.now() + WAIT_MS;
  while (asked && now && now.key === asked && Date.now() < end && !req.res.destroyed) {
    const soon = role === 'host' ? Math.min(...[now.ends_in, ...now.students.map((s) => s.ends_in)].filter((x) => x > 0)) : now.state === 'running' && now.ends_in > 0 ? now.ends_in : Infinity;
    await untilNews(req, room(id), role, Math.min(soon + 3100, end - Date.now()));
    now = await view();
  }
  return now;
}

// A paper for a student of the class. False: too late. `take`: go on here, and close it on the device where it was open.
export async function join(t, studentId, device, take) {
  const { rowCount } = await query(
    `INSERT INTO class_test_papers (test_id, student_id, layout, device) SELECT id, $2, $3, $4 FROM class_tests WHERE id = $1 AND (state = 'waiting' OR (state = 'running' AND now() < ends_at))
     ON CONFLICT (test_id, student_id) DO UPDATE SET device = EXCLUDED.device WHERE $5::boolean OR class_test_papers.device = ''`, [t.id, studentId, JSON.stringify(newLayout(t.questions)), device, take]);
  // Written later than the class: the paper is there already, made when the teacher gave the time.
  if (!rowCount) await query("UPDATE class_test_papers SET device = $3 WHERE test_id = $1 AND student_id = $2 AND ($4::boolean OR device = '')", [t.id, studentId, device, Boolean(take)]);
  if (rowCount || take) tellTest(t.id);
}

// { place: choice } as this student sees them. Only while their own time runs, and only from the device they write on.
export async function save(t, studentId, device, list) {
  const p = await paperOf(t.id, studentId);
  if (!p?.open) return 'The time is over, or your test is handed in.';
  if (p.device !== device) return 'You are writing this test on another device now.';
  const rows = [];
  for (const [n, c] of Object.entries(list)) {
    const order = /^\d{1,2}$/.test(n) && p.layout.o[Number(n)];
    if (!order || !Number.isInteger(c) || order[c] === undefined) return 'Choose one of the answers.';
    rows.push([p.layout.q[Number(n)], order[c]]);
  }
  const { rowCount } = await query(
    `INSERT INTO class_test_answers (test_id, student_id, question, choice)
     SELECT $1, $2, x.q, x.c FROM unnest($3::int[], $4::int[]) AS x(q, c) JOIN class_test_papers p ON p.test_id = $1 AND p.student_id = $2 JOIN class_tests t ON t.id = p.test_id
      WHERE p.submitted_at IS NULL AND t.state = 'running' AND now() <= ${MY_END} + ${GRACE}
     ON CONFLICT (test_id, student_id, question) DO UPDATE SET choice = EXCLUDED.choice`, [t.id, studentId, rows.map((r) => r[0]), rows.map((r) => r[1])]);
  if (rows.length && !rowCount) return 'The time is over.';
  tellTest(t.id, 'host');
  return null;
}

// More minutes for one student. Somebody whose time is over, who handed in, or who was not there can write (again) from now on.
export async function giveTime(t, studentId, minutes) {
  await query(
    `INSERT INTO class_test_papers (test_id, student_id, layout, device) SELECT $1, u.id, $3, '' FROM users u WHERE u.id = $2 AND u.role = 'student' AND u.status = 'approved' AND lower(u.class_name) = lower($4)
     ON CONFLICT DO NOTHING`, [t.id, studentId, JSON.stringify(newLayout(t.questions)), t.class_name]);
  const { rowCount } = await query(
    `UPDATE class_test_papers p SET submitted_at = NULL,
            extra = $3 * 60 + CASE WHEN t.ends_at > now() OR (p.submitted_at IS NULL AND ${MY_END} > now()) THEN p.extra ELSE ceil(extract(epoch FROM now() - t.ends_at))::int END
       FROM class_tests t WHERE t.id = p.test_id AND p.test_id = $1 AND p.student_id = $2`, [t.id, studentId, minutes]);
  if (rowCount) await query("UPDATE class_tests SET state = 'running' WHERE id = $1 AND state = 'over'", [t.id]);
  forgetTests();
  tellTest(t.id);
  return rowCount > 0;
}

// Tests that are open now, read at most every two seconds however many students ask.
let open = { at: 0, tests: null };
export const forgetTests = () => { open = { at: 0, tests: null }; };
export function openTests() {
  if (Date.now() - open.at > 2000) {
    open = { at: Date.now(), tests: query(
      `SELECT t.id, t.title, lower(t.class_name) AS class_name, t.teacher_id, u.name AS teacher, t.state, t.ends_at FROM class_tests t JOIN users u ON u.id = t.teacher_id
        WHERE t.state = 'running' OR (t.state = 'waiting' AND t.created_at > now() - interval '${WAITING_HOURS} hours') ORDER BY t.id DESC`).then((r) => r.rows) };
    open.tests.catch(forgetTests);
  }
  return open.tests;
}
const forAll = (t) => t.state === 'waiting' || new Date(t.ends_at) > new Date(); // not only one student who writes it later
export const testOfClass = async (name) => (await openTests()).find((t) => t.class_name === String(name || '').toLowerCase() && forAll(t));

// For the line on top of a student's pages: a test to write now, or a result they have not seen.
export async function testNow(studentId, className) {
  for (const t of (await openTests()).filter((x) => x.class_name === className)) {
    const p = await paperOf(t.id, studentId);
    if (p ? t.state === 'waiting' || p.open : forAll(t)) return { id: t.id, title: t.title, teacher: t.teacher, result: false };
  }
  const { rows } = await query(
    `SELECT t.id, t.title, u.name AS teacher, true AS result FROM class_test_papers p JOIN class_tests t ON t.id = p.test_id JOIN users u ON u.id = t.teacher_id
      WHERE p.student_id = $1 AND p.seen_at IS NULL AND t.shared_at > now() - interval '30 days' ORDER BY t.shared_at DESC LIMIT 1`, [studentId]);
  return rows[0] || null;
}

// While a class writes, its students cannot send messages: answers would be easy to pass on.
export async function chatClosed(userId) {
  if (!(await openTests()).some((t) => t.state === 'running')) return false;
  const { rows: [u] } = await query("SELECT lower(class_name) AS name FROM users WHERE id = $1 AND role = 'student'", [userId]);
  if (!u) return false;
  return (await openTests()).some((t) => t.state === 'running' && t.class_name === u.name && forAll(t)) || (await testNow(userId, u.name))?.result === false;
}
