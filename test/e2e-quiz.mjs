// The live quiz: fair, hard to cheat, and fast with a full class, against the LOCAL test backend.
// Run: DATABASE_URL=<local db> node test/e2e-quiz.mjs
import fs from 'node:fs';
import pg from 'pg';
import { loginAs } from './login.mjs';
import { gameCopy, readQuiz } from '../src/quiz.js';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
let fails = 0;
const check = (name, good, r) => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${JSON.stringify(r?.data ?? r)?.slice(0, 400)}`}`); };
let asked = 0;
const call = async (method, path, body, who) => {
  asked += 1;
  const res = await fetch(`${process.env.API || 'http://localhost:4000'}/api${path}`, { method, headers: { ...(who && { Authorization: `Bearer ${who.token}` }), ...(body !== undefined && { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const tag = Date.now().toString(36);
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const make = async (role, name, cls = '', grade = null) => {
  const { rows: [u] } = await db.query("INSERT INTO users (name, username, password_hash, role, status, grade, class_name) VALUES ($1, $2, 'x', $3, 'approved', $4, $5) RETURNING id", [name, `${name.toLowerCase().replace(/\W/g, '')}.q${tag}`, role, grade, cls]);
  return { id: u.id, name, token: await loginAs(db, u.id) };
};
const teacher = await make('teacher', 'Quiz Teacher'); const other = await make('teacher', 'Other Teacher'); const boss = await make('super_admin', 'Quiz Boss');
const [ali, lola, umar] = [await make('student', 'Ali', '5Q', 5), await make('student', 'Lola', '5Q', 5), await make('student', 'Umar', '5Q', 5)];
const outsider = await make('student', 'Outsider', '9Q', 9);
await db.query("INSERT INTO classes (name, grade, teacher_id) VALUES ('5Q', 5, $1), ('9Q', 9, $2)", [teacher.id, other.id]);

// --- The questions ---
const starters = JSON.parse(fs.readFileSync(new URL('../seed/starter-quizzes.json', import.meta.url), 'utf8'));
check('every ready quiz is valid', starters.length === 5 && starters.every((s) => !readQuiz(s).error && readQuiz(s).questions.length === 8));
const places = new Set(); let kept = true;
for (let i = 0; i < 60; i++) for (const [k, q] of gameCopy(starters[0].questions, false).entries()) { if (q.options[q.right] !== starters[0].questions[k].options[starters[0].questions[k].right]) kept = false; if (q.options.length === 4) places.add(q.right); }
check('mixing the answers keeps the right one right, and it can stand anywhere', kept && places.size === 4);

const good = { title: 'Test quiz', questions: [
  { text: 'One?', options: ['yes1', 'b', 'c', 'd'], right: 0, seconds: 20, why: 'Because one.' },
  { text: 'Two?', options: ['True', 'False'], right: 1, seconds: 10 },
  { text: 'Three?', options: ['x', 'yes3'], right: 1, seconds: 20 }] };
let r;
const bad = (f) => { const c = structuredClone(good); f(c.questions[0], c); return c; };
for (const [what, body] of [['no name', { ...good, title: ' ' }], ['one answer', bad((q) => { q.options = ['a']; })], ['five answers', bad((q) => { q.options = ['a', 'b', 'c', 'd', 'e']; })], ['two equal answers', bad((q) => { q.options = ['a', 'A']; })],
  ['no right answer', bad((q) => { q.right = 4; })], ['an empty question', bad((q) => { q.text = ''; })], ['a very long question', bad((q) => { q.text = 'x'.repeat(301); })], ['questions that are no list', { title: 'x', questions: 'x' }], ['odd values', { title: 'x', questions: [null] }]]) {
  r = await call('POST', '/teacher/quizzes', body, teacher); check(`a quiz is refused: ${what}`, r.status === 400, r);
}
r = await call('POST', '/teacher/quizzes', good, teacher); const quiz = r.data.id; check('a quiz is saved', r.status === 201 && quiz, r);
check('other teachers cannot see, change, delete or play it', (await Promise.all([call('GET', `/teacher/quizzes/${quiz}`, undefined, other), call('PUT', `/teacher/quizzes/${quiz}`, good, other), call('DELETE', `/teacher/quizzes/${quiz}`, undefined, other), call('POST', '/teacher/quizzes/games', { quiz, class_name: '9Q' }, other)])).every((x) => x.status === 404));
r = await call('POST', '/teacher/quizzes', { starter: 'grade-5' }, teacher); check('a ready quiz can be copied', r.status === 201, r);
r = await call('GET', '/teacher/quizzes', undefined, teacher); check('the list: quizzes, ready ones and only my classes', r.data.quizzes.length === 2 && r.data.starters.length === 5 && r.data.classes.length === 1 && r.data.classes[0].students === 3, r);
r = await call('GET', '/teacher/quizzes', undefined, ali); check('not for students', r.status === 403, r);

// --- A game ---
check('only with my own classes', (await call('POST', '/teacher/quizzes/games', { quiz, class_name: '9Q' }, teacher)).status === 400);
check('no game yet', (await call('GET', '/quiz/now', undefined, ali)).data.game === null);
const game = (await call('POST', '/teacher/quizzes/games', { quiz, class_name: '5Q' }, teacher)).data.id;
const [G, H] = [`/quiz/${game}`, `/teacher/quizzes/games/${game}`];
r = await call('GET', '/quiz/now', undefined, ali); check('the class sees the game at once', r.data.game?.id === game && r.data.game.teacher === 'Quiz Teacher', r);
check('another class does not', (await call('GET', '/quiz/now', undefined, outsider)).data.game === null && (await call('GET', G, undefined, outsider)).status === 404 && (await call('POST', `${G}/join`, {}, outsider)).status === 404 && (await call('POST', `${G}/answer`, { question: 0, choice: 0 }, outsider)).status === 404);
check('another teacher does not, an admin does', (await call('GET', H, undefined, other)).status === 404 && (await call('GET', H, undefined, boss)).status === 200);
check('students cannot move it on or end it', (await call('POST', `${H}/next`, { key: 'lobby.0' }, ali)).status === 403 && (await call('POST', `${H}/end`, {}, ali)).status === 403);
await call('POST', `${G}/join`, {}, ali); await call('POST', `${G}/join`, {}, ali); r = await call('POST', `${G}/join`, {}, lola);
check('joining twice is one place, and the lobby shows no question', r.data.players === 2 && !JSON.stringify(r.data).includes('One?'), r);
check('no answer before the start', (await call('POST', `${G}/answer`, { question: 0, choice: 0 }, ali)).status === 409);

const t0 = Date.now(); const news = call('GET', `${G}?key=lobby.0`, undefined, ali); await wait(700);
const started = Date.now(); const two = await Promise.all([call('POST', `${H}/next`, { key: 'lobby.0' }, teacher), call('POST', `${H}/next`, { key: 'lobby.0' }, teacher)]);
const seen = await news; const took = Date.now() - started;
check(`the students hear it at once (${took} ms), not by asking again and again`, seen.data.state === 'question' && took < 1500 && Date.now() - t0 >= 700, [took, seen.data]);
check('two quick presses are one step', two.every((x) => x.data.state === 'question' && x.data.current === 0), two);
const secret = (d) => /"right":\d|"why"|Because/.test(JSON.stringify({ ...d, me: undefined, players: undefined }));
check('the right answer is not sent before the question closes, not even to the big screen', !secret(seen.data) && !secret(two[0].data), [seen.data, two[0].data]);
check('no answer while everybody reads', (await call('POST', `${G}/answer`, { question: 0, choice: 0 }, ali)).status === 409);
const openNow = (ago = 0) => db.query(`UPDATE quiz_games SET opens_at = now() - interval '${ago} seconds', closes_at = now() - interval '${ago} seconds' + interval '20 seconds' WHERE id = $1`, [game]);
const rightOf = async (i) => (await db.query('SELECT questions FROM quiz_games WHERE id = $1', [game])).rows[0].questions[i].right;
await openNow();
for (const [what, b] of [['a choice that is not there', { question: 0, choice: 9 }], ['a question that is not there', { question: 99, choice: 0 }], ['text', { question: '0', choice: 'a' }], ['nothing', {}]]) check(`an answer is refused: ${what}`, (await call('POST', `${G}/answer`, b, ali)).status === 400);
check('a later question cannot be answered early', (await call('POST', `${G}/answer`, { question: 1, choice: 0 }, ali)).status === 409);
check('not without joining', (await call('POST', `${G}/answer`, { question: 0, choice: 0 }, umar)).status === 409);
const right = await rightOf(0);
const many = await Promise.all([right, (right + 1) % 4, right, (right + 2) % 4].map((choice) => call('POST', `${G}/answer`, { question: 0, choice }, ali)));
check('four answers at the same moment: one counts', many.filter((x) => x.status === 200).length === 1 && (await db.query('SELECT 1 FROM quiz_answers WHERE game_id = $1', [game])).rowCount === 1, many.map((x) => x.status));
r = many.find((x) => x.status === 200); check('nobody is told whether it was right yet', r.data.choice !== null && !secret(r.data) && r.data.me.score === 0, r);
await db.query('UPDATE quiz_answers SET choice = $2, correct = true, points = 980 WHERE game_id = $1', [game, right]);
await openNow(10);
r = await call('POST', `${G}/answer`, { question: 0, choice: right }, lola);
check('the last answer closes the question, and now the answer shows', r.data.state === 'reveal' && r.data.result.correct && r.data.result.right === right && r.data.result.why === 'Because one.', r);
check('a faster right answer gives more, a slow one still counts', r.data.result.points > 700 && r.data.result.points < 760 && r.data.me.place === 2, r.data);
check('the client cannot send its own time or points', (await call('POST', `${G}/answer`, { question: 0, choice: right, points: 99999, ms: 1 }, lola)).status === 409);
r = await call('GET', H, undefined, teacher); check('the big screen shows who chose what', r.data.chose[right] === 2 && r.data.right === right && r.data.players[0].name === 'Ali', r);

await call('POST', `${G}/join`, {}, umar); await call('POST', `${H}/next`, { key: 'reveal.0' }, teacher); await openNow();
r = await call('POST', `${G}/answer`, { question: 1, choice: 0 }, ali); check('a wrong answer gives nothing, and True comes before False', r.status === 200 && r.data.question.options.join() === 'True,False', r);
await db.query("UPDATE quiz_games SET closes_at = now() - interval '2 seconds' WHERE id = $1", [game]);
check('too late is too late', (await call('POST', `${G}/answer`, { question: 1, choice: 1 }, lola)).status === 409);
r = await call('GET', G, undefined, lola); check('the question closes by itself, and no answer is no points', r.data.state === 'reveal' && r.data.result.choice === null && r.data.result.points === 0, r);
await call('POST', `${H}/next`, { key: 'reveal.1' }, teacher); await openNow(); const r3 = await rightOf(2);
await call('POST', `${G}/answer`, { question: 2, choice: r3 }, umar); await call('POST', `${H}/next`, { key: 'question.2' }, teacher);
r = await call('GET', G, undefined, ali); check('the teacher can close a question early', r.data.state === 'reveal', r);
r = await call('POST', `${H}/next`, { key: 'reveal.2' }, teacher); check('after the last question it is over, with every question in the results', r.data.state === 'over' && r.data.questions.length === 3, r);
r = await call('GET', G, undefined, ali); check('a student sees the top three and their own mistakes only', r.data.top.length === 3 && r.data.mistakes.length === 2 && r.data.mistakes[0].right === 'False' && !r.data.top.some((t) => t.id), r.data);
check('over: no joining, no answer, and the class page is empty again', (await call('POST', `${G}/join`, {}, umar)).status === 409 && (await call('POST', `${G}/answer`, { question: 2, choice: r3 }, ali)).status === 409 && (await call('GET', '/quiz/now', undefined, ali)).data.game === null);
await call('DELETE', `/teacher/quizzes/${quiz}`, undefined, teacher);
r = await call('GET', '/teacher/quizzes', undefined, teacher); check('results stay after the quiz is deleted', r.data.quizzes.length === 1 && r.data.games.length === 1 && r.data.games[0].players === 3 && r.data.games[0].percent === 75, r);

// --- Two games, an early end, a forgotten game ---
const q2 = r.data.quizzes[0].id; const start = async (who = teacher, more = {}) => call('POST', '/teacher/quizzes/games', { quiz: q2, class_name: '5Q', ...more }, who);
const a = (await start()).data.id; const b = (await start()).data.id;
check('a new game ends my earlier one with that class', (await call('GET', `/teacher/quizzes/games/${a}`, undefined, teacher)).data.state === 'over' && (await call('GET', '/quiz/now', undefined, ali)).data.game.id === b);
const bq = (await call('POST', '/teacher/quizzes', good, boss)).data.id; check('a game of another teacher is not pushed away', (await start(boss, { quiz: bq })).status === 409);
await call('POST', `/quiz/${b}/join`, {}, ali); await call('POST', `/quiz/${b}/join`, {}, lola); await call('POST', `/teacher/quizzes/games/${b}/next`, { key: 'lobby.0' }, teacher);
await db.query("UPDATE quiz_games SET opens_at = now(), closes_at = now() + interval '20 seconds' WHERE id = $1", [b]); await call('POST', `/quiz/${b}/answer`, { question: 0, choice: 0 }, ali);
r = await call('POST', `/teacher/quizzes/games/${b}/end`, {}, teacher); check('ending in the middle: the open question does not count', r.data.state === 'over' && r.data.questions.length === 0 && r.data.players.every((p) => p.score === 0), r);
const c = (await start()).data.id; await db.query("UPDATE quiz_games SET created_at = now() - interval '4 hours' WHERE id = $1", [c]);
check('a forgotten game ends by itself', (await call('GET', `/quiz/${c}`, undefined, ali)).data.state === 'over');

// --- A full class, each waiting for news as the website does ---
const crowd = []; for (let i = 0; i < 30; i++) crowd.push(await make('student', `Crowd ${i}`, '5Q', 5));
const big = (await start(teacher, { speed: false })).data.id; asked = 0; const late = [];
let begun = 0; const stopAt = Date.now() + 25000;
const play = async (s) => {
  let v = (await call('POST', `/quiz/${big}/join`, {}, s)).data;
  while (v && v.state !== 'over' && Date.now() < stopAt) {
    if (v.state === 'question' && v.choice === null) {
      if (begun) late.push(Date.now() - begun);
      await wait(Math.max(0, v.opens_in) + 30 + Math.random() * 400);
      const x = await call('POST', `/quiz/${big}/answer`, { question: v.current, choice: 0 }, s); if (x.status !== 200) { check('a crowd answer', false, x); return; }
      v = x.data;
    } else v = (await call('GET', `/quiz/${big}?key=${v.key}`, undefined, s)).data;
  }
};
const all = Promise.all(crowd.map(play)); await wait(1200);
for (let q = 0; q < 2; q++) {
  let h = (await call('GET', `/teacher/quizzes/games/${big}`, undefined, teacher)).data; begun = Date.now();
  h = (await call('POST', `/teacher/quizzes/games/${big}/next`, { key: h.key }, teacher)).data;
  while (h.state === 'question' && Date.now() < stopAt) h = (await call('GET', `/teacher/quizzes/games/${big}?key=${h.key}`, undefined, teacher)).data;
  if (q === 0) check('30 students: every answer counts, and the question closes when the last one is in', h.state === 'reveal' && h.chose.reduce((x, y) => x + y, 0) === 30, h.chose);
  begun = 0;
}
r = await call('POST', `/teacher/quizzes/games/${big}/end`, {}, teacher); await all;
check('without speed points everybody gets 1000 or 0', r.data.players.length === 30 && r.data.players.every((p) => p.score % 1000 === 0), r.data.players.map((p) => p.score));
late.sort((x, y) => x - y); check(`the whole class sees a question within a second (slowest ${late.at(-1)} ms)`, late.length >= 30 && late.at(-1) < 1000, late);
check(`few requests: ${asked} for 30 students and two questions`, asked < 30 * 9 + 120, asked);

await db.end();
console.log(fails ? `${fails} FAILED` : 'All quiz checks passed');
process.exit(fails ? 1 : 0);
