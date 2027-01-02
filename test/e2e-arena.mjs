// The competition: fair ratings, weekly leagues, awards and duels, against the LOCAL test backend.
// DATABASE_URL=<local db> node test/e2e-arena.mjs
import pg from 'pg';
import { loginAs } from './login.mjs';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const { DAY_CAP, UP_NEEDS, expected, mondayOf, replay, weekOf, zones } = await import('../src/arena.js');
const { pool } = await import('../src/db.js');
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
let fails = 0;
const check = (name, good, r) => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${JSON.stringify(r)?.slice(0, 600)}`}`); };
const base = `${process.env.API || 'http://localhost:4000'}/api`;
const call = async (method, path, body, u) => {
  const res = await fetch(base + path, { method, headers: { ...(u && { Authorization: `Bearer ${u.token}` }), ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};

// --- The rules, without the server ---
{
  const day0 = Date.parse('2026-12-28T05:00:00Z');
  let n = 0;
  const t = (user, q, awarded, day, more = {}) => ({ user_id: user, id: ++n, question_id: q, awarded, marks: 1, marked_by: 'auto', ms: day0 + day * 86400000 + n * 60000, day: new Date(day0 + day * 86400000).toISOString().slice(0, 10), paper: 1, chapter: 1, answer_type: 'multiple-choice', subject_id: 1, hidden: false, ...more });
  const people = (k) => Array.from({ length: k }, (_, i) => ({ id: i + 1, name: `P${String(i + 1).padStart(2, '0')}`, class_name: i % 2 ? '9B' : '9A' }));
  const run = (tries, more = {}) => replay({ students: people(4), tries, duels: [], today: '2026-12-30', ...more });
  const rating = (s, id) => s.players.get(id).rating;

  check('everybody starts at 1000', rating(run([]), 1) === 1000);
  check('right goes up, wrong goes down', rating(run([t(1, 'a', 1, 0)]), 1) > 1000 && rating(run([t(1, 'a', 0, 0)]), 1) < 1000);
  const others = (share) => Array.from({ length: 20 }, (_, i) => t(2 + (i % 3), 'x', i < share * 20 ? 1 : 0, 0)).filter((x, i, l) => l.findIndex((y) => y.user_id === x.user_id) === i);
  const hard = rating(run([t(2, 'h', 0, 0), t(3, 'h', 0, 0), t(4, 'h', 0, 0), t(1, 'h', 1, 0)]), 1);
  const easy = rating(run([t(2, 'h', 1, 0), t(3, 'h', 1, 0), t(4, 'h', 1, 0), t(1, 'h', 1, 0)]), 1);
  check('a hard question gives more than an easy one', hard > easy, { hard, easy, others: others(1).length });
  check('the second try changes nothing', rating(run([t(1, 'a', 0, 0), t(1, 'a', 1, 0)]), 1) === rating(run([t(1, 'a', 0, 0)]), 1));
  const lost = 1000 - rating(run([t(1, 'a', 0, 0)]), 1);
  const back = rating(run([t(1, 'a', 0, 0), t(1, 'a', 1, 1)]), 1) - rating(run([t(1, 'a', 0, 0)]), 1);
  check('a mistake put right on another day gives half back', back === Math.ceil(lost / 2), { lost, back });
  check('marks students gave themselves are not rated', rating(run([t(1, 'a', 1, 0, { marked_by: 'self' })]), 1) === 1000);
  const fast = (awarded) => { const first = t(1, 'a', 1, 0); return rating(run([first, { ...t(1, 'b', awarded, 0), ms: first.ms + 1000 }]), 1) - rating(run([first]), 1); };
  check('a lucky fast guess gives nothing, a wrong one costs', fast(1) === 0 && fast(0) < 0, [fast(1), fast(0)]);
  check('a guess is worth a quarter', Math.abs(expected(1000, 0.25, true) - 0.25) < 0.06);
  const guess = run(Array.from({ length: 80 }, (_, i) => t(1, `g${i}`, i % 4 === 0 ? 1 : 0, 0)));
  check('guessing everything loses rating and gives no title', rating(guess, 1) < 850 && guess.players.get(1).title === null, rating(guess, 1));
  const corrected = [t(1, 'a', 0, 0)];
  const before = rating(run(corrected), 1); corrected[0].awarded = 1;
  check('a corrected mark corrects the rating', before < 1000 && rating(run(corrected), 1) > 1000);

  const list = Array.from({ length: 12 }, (_, i) => ({ points: i < 9 ? 90 - i * 5 : 0 }));
  const z = zones(list, 2);
  check('the top quarter goes up, the last quarter and the absent go down', z.slice(0, 3).every((x) => x === 'up') && z[3] === 'stay' && z[6] === 'stay' && z.slice(7).every((x) => x === 'down'), z);
  check('nobody leaves the first league downwards, or the last one upwards', !zones(list, 0).includes('down') && !zones(list, 5).includes('up'));
  check('too few points do not take you up', zones([{ points: UP_NEEDS - 1 }], 0)[0] === 'stay');
  const tie = zones([50, 50, 40, 40, 40, 12, 12, 12].map((points) => ({ points })), 2);
  check('equal points always go the same way, up and down', tie.slice(0, 5).every((x) => x === 'up') && tie.slice(5).every((x) => x === 'stay'), tie);
  const order = (names) => zones(names.map(() => ({ points: 30 })), 1); check('five equal students: the alphabet decides nothing', new Set(order(['A', 'B', 'C', 'D', 'E'])).size === 1);
  check('a holiday takes nobody down', !zones(list, 2, true).includes('down'));

  const mc = { answer_type: 'multiple-choice' };
  const points = (tries, more) => { const s = run(tries, more); return s.leagues.flat().find((x) => x.id === 1).points; };
  const mix = (right, wrong, more = mc) => Array.from({ length: right + wrong }, (_, i) => t(1, `w${i}`, i < right ? 1 : 0, 0, more));
  check('guessing gives no league points: one right of four', points(mix(20, 60)) === 0, points(mix(20, 60)));
  check('three wrong choices take one point, two take none', points(mix(10, 3)) === 9 && points(mix(10, 2)) === 10);
  check('wrong written answers take nothing', points(mix(10, 9, { answer_type: 'text' })) === 10);
  check('wrong choices never take the points of written answers', points([...mix(0, 30), t(1, 'text', 1, 0, { answer_type: 'text' })]) === 1);
  check('the order of the answers changes nothing', points(mix(10, 9)) === points(mix(10, 9).reverse().map((x, i) => ({ ...x, ms: day0 + i * 60000 }))));
  check('the limit of a day counts after that', points(mix(120, 30)) === DAY_CAP);
  check('the points of a day are the sum of its parts', (() => { const s = run([...mix(7, 7), t(1, 'text', 1, 0, { answer_type: 'text' })], { duels: [{ id: 1, subject_id: 1, challenger_id: 1, opponent_id: 2, result: 'challenger', ms: day0, day: '2026-12-28' }] }); const d = s.players.get(1).days.get('2026-12-28'); return d.choice === 7 && d.wrong === 7 && d.written === 1 && d.duels === 1 && s.leagues.flat().find((x) => x.id === 1).points === 7 - 2 + 1 + 10; })());

  const many = (user, count, day) => Array.from({ length: count }, (_, i) => t(user, `m${user}-${day}-${i}`, 1, day));
  const weeks = run([...many(1, 40, 0), ...many(2, 5, 1), ...many(1, 120, 8)], { today: '2027-01-06' });
  check('the week ends on Sunday: up with 40 points, not with 5', weeks.players.get(1).league === 1 && weeks.players.get(2).league === 0);
  check('a day counts at most its limit', weeks.leagues[1][0].points === DAY_CAP, weeks.leagues[1]);
  check('the best of the week gets the award', weeks.players.get(1).awards.some((a) => a.key === 'points' && a.value === 40) && weeks.past[0].awards.class?.name === '9A', weeks.past);
  check('weeks begin on Monday', mondayOf(weekOf('2027-01-03')) === '2026-12-28' && mondayOf(weekOf('2027-01-04')) === '2027-01-04');
  const duel = (result) => run([], { duels: [{ id: 1, subject_id: 1, challenger_id: 1, opponent_id: 2, result, ms: day0, day: '2026-12-28' }] });
  check('a duel moves as much up as down', rating(duel('challenger'), 1) === 1012 && rating(duel('challenger'), 2) === 988 && rating(duel('draw'), 1) === 1000);
  const again = (n, days = 1) => Array.from({ length: n }, (_, i) => ({ id: i + 1, subject_id: 1, challenger_id: 1 + (i % 2), opponent_id: 2 - (i % 2), result: i % 2 ? 'opponent' : 'challenger', ms: day0 + i * 1000, day: i < n / days ? '2026-12-28' : '2026-12-29' }));
  const [two, six, next] = [run([], { duels: again(2) }), run([], { duels: again(6) }), run([], { duels: again(4, 2) })];
  check('only two duels of the same two count in a day', six.players.get(1).duels.won === 2 && rating(six, 1) === rating(two, 1) && rating(six, 2) === rating(two, 2) && six.players.get(1).friendly.size === 4 && six.players.get(2).friendly.size === 4, six.players.get(1).duels);
  check('the next day they count again', next.players.get(1).duels.won === 4 && next.players.get(1).friendly.size === 0);
}

// --- The server ---
for (let i = 0; i < 100 && !(await db.query("SELECT 1 FROM content_files WHERE name = 'biology-paper4.json'")).rowCount; i++) await new Promise((ok) => setTimeout(ok, 300));
const tag = Date.now().toString(36);
const bio = (await db.query("SELECT id FROM subjects WHERE code = '0610'")).rows[0].id;
const phy = (await db.query("SELECT id FROM subjects WHERE code = '0625'")).rows[0].id;
const make = async (role, name, { status = 'approved', subject = bio } = {}) => {
  const { rows: [u] } = await db.query("INSERT INTO users (name, username, password_hash, role, status, grade, class_name) VALUES ($1, $2, 'x', $3, $4, 9, '9U') RETURNING id", [name, `${name.toLowerCase()}.r${tag}`, role, status]);
  if (role === 'student') await db.query('INSERT INTO student_subjects (student_id, subject_id) VALUES ($1, $2)', [u.id, subject]);
  return { id: u.id, name, token: await loginAs(db, u.id) };
};
const me = await make('student', 'Anna'); const mate = await make('student', 'Bek'); const third = await make('student', 'Dina');
const other = await make('student', 'Chess', { subject: phy }); const teacher = await make('teacher', 'Teach'); const waiting = await make('student', 'Waiting', { status: 'pending' });
const qs = (await db.query('SELECT id, final_answer FROM questions WHERE paper = 56 ORDER BY id LIMIT 40')).rows;
const key = async (id) => (await db.query('SELECT final_answer FROM questions WHERE id = $1', [id])).rows[0].final_answer.trim();
const answer = async (u, id, right) => { const k = await key(id); return call('POST', `/questions/${id}/check`, { answer: right ? k : k === 'A' ? 'B' : 'A' }, u); };
const age = (u) => db.query("UPDATE attempts SET created_at = created_at - interval '1 minute' WHERE user_id = $1", [u.id]);

for (const path of ['/arena/me', '/arena/league', '/arena/league/class', '/arena/boards/rating', '/arena/awards', '/arena/names', `/arena/players/${me.id}`, '/arena/duels']) {
  const [a, b] = [await call('GET', path), await call('GET', path, undefined, waiting)];
  check(`${path} needs an approved login`, a.status === 401 && b.status === 403, [a.status, b.status]);
}
let r = await call('GET', '/arena/me', undefined, me);
check('a new student: 1000, Bronze, not ranked yet', r.status === 200 && r.data.rating === 1000 && r.data.new && r.data.league_name === 'Bronze' && r.data.rank === null, r);

r = await answer(me, qs[0].id, true);
let g = await call('GET', `/profiles/gain/${r.data.attempt.id}`, undefined, me);
check('the change shows under the answer', g.data.arena.change > 0 && g.data.arena.rating === 1000 + g.data.arena.change && g.data.arena.needs === 9 && g.data.gained === 1, g);
for (const q of qs.slice(1, 12)) { await age(me); r = await answer(me, q.id, true); }
await age(mate); await answer(mate, qs[20].id, true);
for (const q of qs.slice(21, 24)) { await age(mate); r = await answer(mate, q.id, true); }
r = await call('GET', '/arena/me', undefined, me);
check('after ten answers: a rank', !r.data.new && r.data.rank === 1 && r.data.points === 12 && r.data.place === 1 && r.data.rating > 1050, r.data);
await age(me); r = await answer(me, qs[12].id, false);
g = await call('GET', `/profiles/gain/${r.data.attempt.id}`, undefined, me);
check('a wrong answer costs rating', g.data.arena.change < 0, g.data.arena);
for (const q of qs.slice(24, 33)) { await age(mate); r = await answer(mate, q.id, true); }
g = await call('GET', `/profiles/gain/${r.data.attempt.id}`, undefined, mate);
check('passing somebody in the league is told', g.data.arena.place === 1 && g.data.arena.passed.includes('Anna'), g.data.arena);

r = await call('GET', '/arena/league', undefined, teacher);
const why = (id, u) => call('GET', `/arena/why/${id}`, undefined, u);
{
  const mine = await why('me', me); const row = (await call('GET', '/arena/league', undefined, me)).data.players.find((p) => p.me);
  check('why I have my place: the days add up to my points', mine.status === 200 && mine.data.points === row.points && mine.data.place === row.place && mine.data.days.reduce((n, d) => n + d.points, 0) === row.points, mine);
  check('and the last rating changes say why', mine.data.log.length > 0 && mine.data.log.every((x) => x.change !== undefined && (x.kind !== 'answer' || (x.subject && x.usual >= 0 && x.usual <= 100))), mine.data.log);
  check('only for myself and for teachers', (await why(me.id, mate)).status === 403 && (await why(me.id, teacher)).data?.name === 'Anna' && (await why('me', null)).status === 401 && (await why(999999999, teacher)).status === 404);
  check('the rules can be read by teachers too', (await call('GET', '/arena/rules', undefined, teacher)).data.day === DAY_CAP);
  const solved = async () => (await call('GET', '/leaderboard?subject=all&period=week', undefined, me)).data.me.solved;
  const n = await solved(); const { rows: [a] } = await db.query("SELECT id, marked_by, created_at FROM first_attempts WHERE user_id = $1 AND awarded = marks ORDER BY created_at DESC LIMIT 1", [me.id]);
  await db.query("UPDATE attempts SET marked_by = 'self' WHERE id = $1", [a.id]); check('the solved table does not count marks students gave themselves', (await solved()) === n - 1);
  await db.query('UPDATE attempts SET marked_by = $2 WHERE id = $1', [a.id, a.marked_by]);
}
r = await call('GET', '/arena/league', undefined, teacher);
check('teachers see the league, without a place of their own', r.status === 200 && r.data.mine === null && r.data.players.length === 4 && r.data.players[0].name === 'Bek', r);
check('teachers have no own rating', (await call('GET', '/arena/me', undefined, teacher)).status === 403 && !r.data.players.some((p) => p.id === teacher.id));
check('somebody waiting for approval is not in it', !r.data.players.some((p) => p.id === waiting.id));
for (const b of ['rating', 'climb', 'streak', 'fixer', 'duels', 'awards']) { r = await call('GET', `/arena/boards/${b}`, undefined, me); check(`the table ${b}`, r.status === 200 && Array.isArray(r.data.players), r); }
r = await call('GET', '/arena/league/class', undefined, me);
check('the league of my class: places by points, all leagues together', r.status === 200 && r.data.class === '9U' && r.data.mine === '9U' && r.data.players.length === 4 && r.data.players[0].name === 'Bek' && r.data.players.find((p) => p.me).place === 2 && r.data.players.filter((p) => p.points === 0).every((p) => p.place === 3), r);
check('class against class: points for each student', r.data.classes.length === 1 && r.data.classes[0].students === 4 && r.data.classes[0].active === 2 && r.data.classes[0].average === Math.round(r.data.players.reduce((n, p) => n + p.points, 0) / 4 * 10) / 10, r.data.classes);
await db.query("UPDATE users SET class_name = '9V' WHERE id = $1", [other.id]); await new Promise((ok) => setTimeout(ok, 50));
for (let i = 0; i < 40; i++) { r = await call('GET', '/arena/league/class?class=9V', undefined, me); if (r.data.class === '9V') break; await new Promise((ok) => setTimeout(ok, 300)); }
check('another class can be opened', r.data.class === '9V' && r.data.players.length === 1 && r.data.players[0].name === 'Chess' && !r.data.players.some((p) => p.me), r.data);
r = await call('GET', '/arena/league/class?class=__proto__', undefined, teacher); check('an unknown class: the first one, for a teacher', r.status === 200 && r.data.mine === null && r.data.class === '9U', r.data);
r = await call('GET', '/arena/boards/climb?class=9V', undefined, me); check('the other tables for one class', r.status === 200 && r.data.players.every((p) => p.class_name === '9V') && r.data.me === null, r.data);
await db.query("UPDATE users SET class_name = '9U' WHERE id = $1", [other.id]);
check('no other table', (await call('GET', '/arena/boards/constructor', undefined, me)).status === 404);
r = await call('GET', `/arena/boards/rating?subject=${bio}`, undefined, me);
check('the rating of one subject', r.data.subject === bio && r.data.players.length === 2, r.data);
r = await call('GET', `/arena/players/${me.id}`, undefined, mate);
check('a profile shows the rating and its history', r.data.history.length === 1 && r.data.subjects[0].name.includes('Biology') && r.data.peak >= r.data.rating, r);
check('and never an answer or a mark', !/"(answer|awarded|question_id|marks|username|email)"/.test(JSON.stringify(r.data)), r.data);
r = await call('GET', '/arena/names', undefined, me);
check('the ratings next to the names', r.data.names[me.id]?.[0] > 1000 && !r.data.names[other.id] && !r.data.names[teacher.id], r.data);

// A teacher corrects a mark: the rating follows.
const was = (await call('GET', '/arena/me', undefined, me)).data.rating;
await db.query('UPDATE attempts SET awarded = 1 WHERE user_id = $1 AND question_id = $2', [me.id, qs[12].id]);
check('a corrected mark corrects the rating at once', (await call('GET', '/arena/me', undefined, me)).data.rating > was);

// --- Duels ---
r = await call('GET', '/arena/duels', undefined, me);
check('I can ask students of my subject only', r.data.opponents.some((o) => o.id === mate.id) && !r.data.opponents.some((o) => [other.id, me.id, teacher.id, waiting.id].includes(o.id)), r.data.opponents);
const ask = (from, to, subject = bio) => call('POST', '/arena/duels', { opponent: to.id, subject }, from);
check('not myself, not another subject, not a teacher', (await ask(me, me)).status === 400 && (await ask(me, other)).status === 400 && (await ask(me, mate, phy)).status === 400 && (await ask(me, teacher)).status === 400 && (await ask(teacher, me)).status === 403);
await db.query(`UPDATE users SET settings = coalesce(settings, '{}') || '{"duels": false}' WHERE id = $1`, [third.id]);
check('a student can switch duels off', (await ask(me, third)).status === 400 && !(await call('GET', '/arena/duels', undefined, me)).data.opponents.some((o) => o.id === third.id));
r = await ask(me, mate);
check('asking for a duel', r.status === 201, r);
const id = r.data.id;
check('only one open duel for two students', (await ask(mate, me)).status === 409);
check('the questions stay hidden before Start', (await call('GET', `/arena/duels/${id}/set`, undefined, mate)).status === 404 && !JSON.stringify((await call('GET', '/arena/duels', undefined, me)).data).includes('"questions":['));
check('nobody else can open it', (await call('POST', `/arena/duels/${id}/start`, undefined, third)).status === 404 && (await call('GET', `/arena/duels/${id}/set`, undefined, third)).status === 404);
r = await call('GET', '/notifications', undefined, mate);
check('the bell of the other rings', r.data.items.some((n) => n.kind === 'duel_in' && n.title === 'Anna'), r.data.items);
check('and it is counted in the menu', (await call('GET', '/arena/me', undefined, mate)).data.duels_waiting === 1);
// What teachers see. Students are refused, and nothing they get speaks of it.
await db.query('UPDATE student_subjects SET teacher_id = $1 WHERE student_id = $2 AND subject_id = $3', [teacher.id, me.id, bio]);
const stranger = await make('teacher', 'Stranger');
const watch = async (who = teacher) => call('GET', '/teacher/duels', undefined, who);
r = await watch(); let w = r.data.duels?.[0];
check('a teacher sees who asked whom, and in what', r.status === 200 && r.data.duels.length === 1 && w.challenger.name === 'Anna' && w.opponent.name === 'Bek' && w.subject.includes('Biology') && w.state === 'asked' && !w.opponent.started, r);
check('another teacher does not', (await watch(stranger)).data.duels.length === 0);
check('students are refused, and strangers', (await watch(me)).status === 403 && (await watch(null)).status === 401);
check('no questions or answers in it', !/"(questions|answer|username|email)"/.test(JSON.stringify(r.data)), r.data);
await call('POST', `/arena/duels/${id}/start`, undefined, me); await call('POST', `/arena/duels/${id}/start`, undefined, mate);
const set = (await call('GET', `/arena/duels/${id}/set`, undefined, me)).data;
const set2 = (await call('GET', `/arena/duels/${id}/set`, undefined, mate)).data;
check('five new questions, the same for both', set.questions.length === 5 && JSON.stringify(set.questions.map((q) => q.id)) === JSON.stringify(set2.questions.map((q) => q.id)) && set.questions.every((q) => q.awarded === null) && !JSON.stringify(set).includes('final_answer'), set);
check('with ten minutes', Math.abs(new Date(set.ends) - Date.now() - 600000) < 20000);
for (const q of set.questions) await answer(me, q.id, true);
r = await call('GET', '/arena/duels', undefined, mate);
check('the score of the other stays hidden until both have played', r.data.duels[0].state === 'playing' && !('other_score' in r.data.duels[0]), r.data.duels[0]);
const [mine, theirs] = [(await call('GET', '/arena/me', undefined, me)).data.rating, 0];
for (const [i, q] of set.questions.entries()) await answer(mate, q.id, i < 2);
r = await call('GET', '/arena/duels', undefined, me);
check('the higher score wins', r.data.duels[0].result === 'won' && r.data.duels[0].score === 5 && r.data.duels[0].other_score === 2 && r.data.duels[0].change > 0 && r.data.record.won === 1, [r.data.duels[0], r.data.record, mine, theirs]);
w = (await watch()).data.duels[0];
check('the teacher sees how it ended', w.state === 'over' && w.result === 'challenger' && w.challenger.score === 5 && w.opponent.score === 2 && w.challenger.done && w.marks === 5, w);
r = await call('GET', '/notifications', undefined, mate);
check('the bell says how it ended', r.data.items.some((n) => n.kind === 'duel_lost' && n.title === 'Anna'), r.data.items);
r = await ask(mate, me);
check('a second duel, and saying no costs nothing', r.status === 201 && (await call('POST', `/arena/duels/${r.data.id}/decline`, undefined, mate)).status === 409 && (await call('POST', `/arena/duels/${r.data.id}/decline`, undefined, me)).status === 200 && (await call('GET', '/arena/duels', undefined, me)).data.record.lost === 0);
const no = async (who, d) => call('POST', `/arena/duels/${d.data.id}/decline`, undefined, who);
r = await ask(me, mate);
check('a third duel with the same student', r.status === 201 && r.data.friendly === false, r);
await no(mate, r); await no(mate, await ask(me, mate));
check('who said no twice is not asked again today', (await ask(me, mate)).status === 429);
const won = async () => (await db.query(`INSERT INTO duels (subject_id, challenger_id, opponent_id, questions, settled_at, result, challenger_score, opponent_score) VALUES ($1, $2, $3, '{a,b}', now(), 'challenger', 5, 1) RETURNING id`, [bio, me.id, mate.id])).rows[0].id;
await won(); const before = (await call('GET', '/arena/me', undefined, me)).data;
const extra = await won(); r = await call('GET', '/arena/duels', undefined, me);
const last = r.data.duels.find((x) => x.id === extra);
check('the third finished duel of a day is friendly: no rating, no points', last.friendly && last.result === 'won' && last.change === null && r.data.record.won === 2 && JSON.stringify([before.rating, before.points]) === JSON.stringify(await call('GET', '/arena/me', undefined, me).then((x) => [x.data.rating, x.data.points])), [last, r.data.record]);
r = await ask(mate, me);
check('and a new one says so before it starts', r.status === 201 && r.data.friendly === true && (await call('GET', '/arena/duels', undefined, me)).data.duels.find((x) => x.id === r.data.id).friendly, r);
await no(me, r);
for (let i = 0; i < 3; i += 1) await won();
check('ten duels a day for the same two', (await ask(mate, me)).status === 429);

// Nobody came: after two days nobody wins. The one who came against an absent challenger does.
await db.query("UPDATE duels SET created_at = created_at - interval '3 days'");
const late = async (c, o) => (await db.query(`INSERT INTO duels (subject_id, challenger_id, opponent_id, questions, created_at, challenger_started, opponent_started) VALUES ($1, $2, $3, '{a,b}', now() - interval '49 hours', ${c ? "now() - interval '40 hours'" : 'NULL'}, ${o ? "now() - interval '40 hours'" : 'NULL'}) RETURNING id`, [bio, me.id, mate.id])).rows[0].id;
const [a, b, c] = [await late(true, false), await late(false, true), await late(true, true)];
await call('GET', '/arena/me', undefined, me);
const ended = Object.fromEntries((await db.query('SELECT id, result FROM duels WHERE id = ANY($1)', [[a, b, c]])).rows.map((x) => [x.id, x.result]));
check('duels that nobody finished end by themselves', ended[a] === 'void' && ended[b] === 'opponent' && ended[c] === 'draw', ended);
// The tour of the website: everybody gets it once.
const tourOf = async (who) => (await call('GET', '/auth/me', undefined, who)).data.user.tour;
const fresh = await make('student', 'Fresh');
check('somebody new is offered the tour', (await tourOf(fresh)) === 'new');
await db.query("INSERT INTO security_events (user_id, kind) VALUES ($1, 'login'), ($1, 'login'), ($1, 'login')", [fresh.id]);
check('somebody who was here before gets it too', (await tourOf(fresh)) === 'all');
check('also somebody who works here every day', (await tourOf(me)) === 'all');
await call('PATCH', '/account/settings', { settings: { tour: true } }, fresh);
check('and somebody who said no to the first tour', (await tourOf(fresh)) === 'all');
r = await call('PATCH', '/account/settings', { settings: { toured: true } }, fresh);
check('after the tour it is not offered again', r.data.user.tour === null && (await tourOf(fresh)) === null, r);
r = await call('PATCH', '/account/settings', { settings: { showRating: false, duels: false } }, me);
check('the two switches in Settings', r.data.user.settings.showRating === false && r.data.user.settings.duels === false, r);

await db.end(); await pool.end();
console.log(fails ? `${fails} checks failed` : 'All competition checks passed');
process.exit(fails ? 1 : 0);
