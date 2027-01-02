// The AI services, against the LOCAL test backend and pretend services that this file runs. Nothing is paid.
// Start the server with ANTHROPIC_BASE_URL=http://127.0.0.1:4998 GROQ_BASE_URL=http://127.0.0.1:4998/groq
// OPENROUTER_BASE_URL=http://127.0.0.1:4998/or and without any AI key, then:
// DATABASE_URL=<local db> JWT_SECRET=<same as the server> node test/e2e-ai.mjs
import http from 'node:http';
import pg from 'pg';
import { loginAs } from './login.mjs';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
let fails = 0;
const check = (name, good, r) => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${JSON.stringify(r)?.slice(0, 400)}`}`); };

/* The pretend services */
const KEY = { claude: `sk-ant-api03-${'a'.repeat(30)}`, groq: `gsk_${'b'.repeat(30)}`, openrouter: `sk-or-v1-${'c'.repeat(30)}` };
const seen = { claude: [], groq: [], or: [] };
let claudeSays; let groqSays;
const marked = { points: [1], mark: 99, teacher_feedback: 'Missed point two.', student_good: 'You name the main idea.', student_improve: 'Your second sentence is vague.', student_next: 'Look at the word "both" again.' };
const good = { ok: true, A: 'About option one.', B: 'About option two.', C: 'About option three.', D: 'About option four.' };
const services = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    const reply = (code, body, headers) => { res.writeHead(code, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
    const body = raw ? JSON.parse(raw) : null;
    const name = req.url.startsWith('/groq') ? 'groq' : req.url.startsWith('/or') ? 'or' : 'claude';
    const key = req.headers['x-api-key'] || (req.headers.authorization || '').replace('Bearer ', '');
    if (key !== KEY[name === 'or' ? 'openrouter' : name]) return reply(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid key' } });
    if (!body) return reply(200, { id: 'ok' });
    seen[name].push(body);
    if (name === 'claude') return claudeSays(reply);
    if (name === 'groq') return groqSays(reply);
    return reply(200, { choices: [{ message: { content: `Here it is: ${JSON.stringify(good)}` } }], usage: { prompt_tokens: 5, completion_tokens: 5 } });
  });
});
const claude = (data, stop = 'end_turn') => (reply) => reply(200, { id: 'm', type: 'message', role: 'assistant', model: 'claude-sonnet-5-6', stop_reason: stop, content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: JSON.stringify(data) }], usage: { input_tokens: 100000, output_tokens: 10000 } });
const groq = (data) => (reply) => reply(200, { choices: [{ message: { content: JSON.stringify(data) } }], usage: { prompt_tokens: 5, completion_tokens: 5 } });
claudeSays = claude(marked); groqSays = groq(good);
await new Promise((r) => services.listen(Number(process.env.FAKE_PORT) || 4998, '127.0.0.1', r));

const tag = Date.now().toString(36);
const login = async (role, name = role) => {
  const { rows: [u] } = await db.query("INSERT INTO users (name, username, password_hash, role, status, grade) VALUES ('Secret Name', $2, 'x', $1, 'approved', 10) RETURNING id", [role, `${name}.${tag}`.replace('_', '.')]);
  return loginAs(db, u.id);
};
const boss = await login('super_admin'); const admin = await login('admin'); const pupil = await login('student');
const call = async (method, path, body, token = pupil) => {
  const res = await fetch(`${process.env.API || 'http://localhost:4000'}/api${path}`, { method, headers: { ...(token && { Authorization: `Bearer ${token}` }), 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};
await db.query('TRUNCATE ai_keys, ai_usage, choice_explanations');
for (const n of Object.keys(KEY)) await call('DELETE', `/admin/ai/${n}`, undefined, boss); // the server remembers keys too
const { rows: [w] } = await db.query("SELECT id, marks FROM questions WHERE answer_type = 'text' AND marks >= 3 AND figures = '[]' AND jsonb_array_length(criteria) >= 3 ORDER BY id LIMIT 1");
const { rows: mc } = await db.query("SELECT id, trim(final_answer) AS key FROM questions WHERE answer_type = 'multiple-choice' AND trim(final_answer) = 'B' AND prompt || context_note !~* '\\||diagram|graph|table|chart|map|picture|photo|structure|apparatus|circuit|curve|show|row' ORDER BY id LIMIT 6");
const service = async (name) => (await call('GET', '/admin/ai', undefined, boss)).data.services.find((s) => s.name === name);

let r = await call('GET', '/admin/ai', undefined, null); check('settings: need a login', r.status === 401, r);
r = await call('GET', '/admin/ai', undefined, admin); check('settings: super admin only', r.status === 403, r);
r = await call('PUT', '/admin/ai/claude', { key: KEY.claude }, admin); check('settings: only a super admin saves a key', r.status === 403, r);
r = await call('GET', `/questions/${w.id}`); check('no key: students mark themselves', r.data.ai_marking === false && r.data.question.criteria.length > 0, r);
r = await call('GET', `/questions/${mc[0].id}/explain?letter=A`); check('no key: no explanation, no error', r.status === 200 && r.data.why === null, r);
r = await call('PUT', '/admin/ai/claude', { key: 'hello' }, boss); check('key: refuses something else', r.status === 400, r);
r = await call('PUT', '/admin/ai/claude', { key: KEY.groq }, boss); check('key: refuses a key of another service', r.status === 400, r);
r = await call('PUT', '/admin/ai/claude', { key: `sk-ant-api03-${'z'.repeat(30)}` }, boss); check('key: refuses a key the service does not know', r.status === 400 && !JSON.stringify(r).includes('zzzz'), r);
r = await call('PUT', '/admin/ai/gemini', { key: 'x' }, boss); check('key: no other services', r.status === 404, r);
for (const n of Object.keys(KEY)) { r = await call('PUT', `/admin/ai/${n}`, { key: KEY[n] }, boss); check(`key: saves ${n}`, r.status === 200, r); }
r = await call('GET', '/admin/ai', undefined, boss); check('key: never sent back', r.data.services.every((s) => s.connected) && !/aaaa|bbbb|cccc/.test(JSON.stringify(r.data)), r);
r = await db.query('SELECT key_enc FROM ai_keys'); check('key: encrypted in the database', r.rowCount === 3 && !/sk-|gsk_/.test(JSON.stringify(r.rows)), r.rows);

r = await call('GET', `/questions/${w.id}`); check('written: the scheme is hidden while the AI marks', r.data.ai_marking && r.data.question.criteria.length === 0, r);
r = await call('POST', `/questions/${w.id}/attempts`, { answer: 'x', awarded: w.marks }); check('written: students cannot mark themselves while the AI marks', r.status === 403, r);
r = await call('POST', `/questions/${w.id}/check`, { answer: 'My own words about it' });
check('written: marked, never above the maximum', r.status === 201 && r.data.attempt.awarded === w.marks, r);
check('written: the student gets the notes, not the teacher feedback', r.data.attempt.ai_hint === `Good: ${marked.student_good}\nImprove: ${marked.student_improve}\nNext step: ${marked.student_next}` && !JSON.stringify(r.data).includes('Missed point two'), r);
const sent = seen.claude[0];
check('written: asks Claude Sonnet 5.6 with the answer and the scheme', sent.model === 'claude-sonnet-5-6' && /My own words/.test(JSON.stringify(sent.messages)) && /mark_scheme/.test(JSON.stringify(sent.messages)), sent);
check("written: does not send the student's name", !JSON.stringify(sent).includes('Secret Name'));
await call('POST', `/questions/${w.id}/check`, { answer: 'my own  words about it' }); check('written: the same answer is not paid twice', seen.claude.length === 1, seen.claude.length);
let s = await service('claude'); check('use: counted, with the cost', s.calls === 1 && s.cost === 0.3, s);
// What is the same for everybody comes first and is kept by Claude, so it is paid once.
const kept = (b) => [b.system.every((x) => x.cache_control), ...b.messages[0].content.map((x) => Boolean(x.cache_control))].join();
check('tokens: the rules are kept, one answer alone does not keep the question', /^true(,false)+$/.test(kept(sent)) && !/My own words/.test(JSON.stringify(sent.messages[0].content.slice(0, -1))), kept(sent));
claudeSays = (reply) => claude(marked)((c, b) => reply(c, { ...b, usage: { input_tokens: 1000, cache_creation_input_tokens: 40000, cache_read_input_tokens: 980000, output_tokens: 0 } }));
await call('POST', `/questions/${w.id}/check`, { answer: 'A classmate writes this' }); const second = seen.claude.at(-1);
check('tokens: the next answer to the same question keeps it too, without the answer', seen.claude.length === 2 && /true,false$/.test(kept(second)) && JSON.stringify(second.messages[0].content.slice(0, -1)).replace(/,"cache_control":\{[^}]*\}/g, '') === JSON.stringify(sent.messages[0].content.slice(0, -1)), kept(second));
s = await service('claude'); check('tokens: kept and reused parts are counted at their own price', s.calls === 2 && s.cost === 0.5, s);
for (const words of ["I don’t know.", 'idk', 'Bilmayman']) { r = await call('POST', `/questions/${w.id}/check`, { answer: words }); check(`tokens: "${words}" is 0 marks without the AI`, r.data.attempt?.awarded === 0 && r.data.attempt.marked_by === 'auto' && seen.claude.length === 2, r); }
claudeSays = claude(marked, 'refusal'); r = await call('POST', `/questions/${w.id}/check`, { answer: 'Another answer' }); check('written: a refusal is an error, not a mark', r.status === 502, r);
claudeSays = (reply) => reply(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }, { 'retry-after-ms': '1' });
r = await call('POST', `/questions/${w.id}/check`, { answer: 'Another answer' }); check('written: busy', r.status === 429 && /busy/.test(r.data.error), r);
claudeSays = (reply) => reply(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } });
r = await call('POST', `/questions/${w.id}/check`, { answer: 'Another answer' }); check('no credit: says so to the student in plain words', r.status === 503 && !/credit/.test(r.data.error), r);
s = await service('claude'); check('no credit: the settings page says what to do', /credit/.test(s.problem), s);
r = await call('GET', `/questions/${w.id}`); check('no credit: students mark themselves again', r.data.ai_marking === false && r.data.question.criteria.length > 0, r);
claudeSays = claude(marked); await call('PUT', '/admin/ai/claude', { key: KEY.claude }, boss);
r = await call('GET', `/questions/${w.id}`); check('no credit: saving the key again turns it on', r.data.ai_marking, r);

// Simple questions go to the free AI, and to Claude when it cannot mark them
const { rows: [simple] } = await db.query("SELECT id, marks FROM questions WHERE answer_type = 'text' AND marks = 2 AND figures = '[]' AND answer_figures = '[]' AND jsonb_array_length(criteria) >= 2 ORDER BY id LIMIT 1");
const { rows: [picture] } = await db.query("SELECT id FROM questions WHERE answer_type = 'text' AND marks = 1 AND figures <> '[]' AND jsonb_array_length(criteria) >= 1 ORDER BY id LIMIT 1");
const free = { ...marked, mark: 1, sure: true };
const paid = () => [seen.groq.length, seen.claude.length].join();
const answerIt = (answer, id = simple.id) => call('POST', `/questions/${id}/check`, { answer });
seen.groq.length = 0; seen.claude.length = 0;
groqSays = groq(free); r = await answerIt('Simple words'); check('simple: the free AI marks it', r.data.attempt?.awarded === 1 && r.data.attempt.marked_by === 'ai' && /^Good: /.test(r.data.attempt.ai_hint) && paid() === '1,0', [r, paid()]);
check("simple: sends the answer and the scheme, not the student's name", /Simple words/.test(JSON.stringify(seen.groq[0])) && /mark_scheme/.test(JSON.stringify(seen.groq[0])) && seen.groq[0].response_format.json_schema.strict && !JSON.stringify(seen.groq[0]).includes('Secret Name'), seen.groq[0]);
await answerIt('simple  words'); check('simple: the same answer is not sent twice', paid() === '1,0', paid());
groqSays = groq({ ...free, mark: 50 }); r = await answerIt('Fifty'); check('simple: never above the maximum', r.data.attempt?.awarded === 2, r);
claudeSays = claude({ ...marked, mark: 2 }); groqSays = groq({ ...free, mark: 0, sure: false }); r = await answerIt('Not clear'); check('simple: when the free AI is not sure, Claude decides', r.data.attempt?.awarded === 2 && paid() === '3,1', [r, paid()]);
groqSays = (reply) => reply(200, { choices: [{ message: { content: 'no json' } }] }); r = await answerIt('Broken'); check('simple: a broken reply goes to Claude', r.status === 201 && paid() === '4,2', [r, paid()]);
groqSays = (reply) => reply(500, {}); r = await answerIt('Down'); check('simple: when the free AI is down, Claude marks', r.status === 201 && paid() === '5,3', [r, paid()]);
groqSays = groq(free); r = await answerIt('Picture', picture.id); check('picture: goes to Claude', r.status === 201 && paid() === '5,4', [r, paid()]);
r = await answerIt('Long question', w.id); check('deep: 3 marks or more go to Claude', r.status === 201 && paid() === '5,5', [r, paid()]);
groqSays = (reply) => reply(429, { error: 'limit' }, { 'retry-after': '1' }); r = await answerIt('Limit'); const s1 = r.status; await answerIt('Limit two');
check('simple: at the free limit it rests and Claude marks', s1 === 201 && paid() === '6,7', [r, paid()]);
await new Promise((done) => setTimeout(done, 1100)); groqSays = groq(free); await answerIt('Back again'); check('simple: after the rest the free AI marks again', paid() === '7,7', paid());
check('simple: answers never go to OpenRouter', seen.or.length === 0, seen.or.length);
seen.groq.length = 0; groqSays = groq(good); claudeSays = claude(marked);

// The first try is the score
const scored = await login('student', 'second'); const as = (t) => (m, p, b) => call(m, p, b, t); const S = as(scored);
const { rows: [w2] } = await db.query("SELECT id, paper, chapter, marks FROM questions WHERE answer_type = 'text' AND marks >= 3 AND figures = '[]' AND jsonb_array_length(criteria) >= 3 AND id <> $1 ORDER BY id LIMIT 1", [w.id]);
const pageOf = async () => (await S('GET', `/questions/${w2.id}`)).data;
const totals = async () => (await S('GET', '/stats')).data.totals;
claudeSays = claude({ ...marked, mark: 1 }); r = await S('POST', `/questions/${w2.id}/check`, { answer: 'First words' });
check('score: the first try is the score', r.data.try_no === 1 && r.data.first.awarded === 1, r);
let page = await pageOf(); check('answer: shown after the first try, with the points made', page.question.criteria.length > 0 && page.attempts[0].ticked[0] === 0 && page.attempts[0].ai_hint, page);
claudeSays = claude({ ...marked, mark: 3 }); r = await S('POST', `/questions/${w2.id}/check`, { answer: 'Second words' });
check('score: a second try is saved but does not change it', r.data.try_no === 2 && r.data.attempt.awarded === 3 && r.data.first.awarded === 1, r);
page = await pageOf(); r = await totals(); check('score: progress and the question list keep the first try', page.strip.find((s) => s.id === w2.id).awarded === 1 && r.earned === 1 && r.answered === 1 && page.attempts.length === 2, r);
r = await S('GET', '/leaderboard?period=all&subject=all'); const sub = (await S('GET', '/auth/me')).data.user.id; check('score: the competition counts the first try', Object.values(r.data).flat().find((x) => x?.id === sub && 'earned' in x)?.earned === 1, r);
r = await S('DELETE', '/progress'); check('score: a student cannot delete it', r.status === 403 && (await totals()).earned === 1, r);
const bossList = (await call('GET', '/teacher/feedback', undefined, boss)).data.feedback.filter((f) => f.question_id === w2.id);
check('score: staff see both tries and which one counts', bossList.map((f) => `${f.try_no}:${f.awarded}`).join() === '2:3,1:1', bossList);

// An assignment and a mock exam that the student still has to do keep the answer hidden in free practice
const { rows: [me] } = await db.query("SELECT max(id) AS id FROM users WHERE role = 'student'"); const { rows: [t] } = await db.query("SELECT id FROM users WHERE role = 'super_admin' ORDER BY id DESC LIMIT 1");
const { rows: w3 } = await db.query("SELECT id FROM questions WHERE answer_type = 'text' AND marks >= 3 AND figures = '[]' AND jsonb_array_length(criteria) >= 3 AND id <> ALL($1) ORDER BY id LIMIT 2", [[w.id, w2.id]]);
const give = async (kind, id) => {
  const { rows: [a] } = await db.query("INSERT INTO assignments (teacher_id, title, kind, time_limit_min) VALUES ($1, 'T', $2, $3) RETURNING id", [t.id, kind, kind === 'mock' ? 30 : null]);
  await db.query('INSERT INTO assignment_questions (assignment_id, question_id) VALUES ($1, $2)', [a.id, id]);
  await db.query('INSERT INTO assignment_students (assignment_id, student_id) VALUES ($1, $2)', [a.id, me.id]);
  return a.id;
};
const homework = await give('practice', w3[0].id); const mock = await give('mock', w3[1].id);
claudeSays = claude({ ...marked, mark: 2 });
for (const q of w3) {
  r = await S('POST', `/questions/${q.id}/check`, { answer: 'Peeking' }); page = (await S('GET', `/questions/${q.id}`)).data;
  check(`${q === w3[0] ? 'assignment' : 'mock exam'}: practice does not show the answer before it is done`, r.data.attempt.ai_hint === null && page.question.answer_locked && !page.question.criteria.length && !page.examiner && page.attempts[0].ai_hint === null, page.question);
}
r = await S('GET', `/assignments/${homework}`); check('assignment: the answer is hidden before the first try', r.data.questions[0].scheme_hidden && !r.data.questions[0].criteria.length, r);
claudeSays = claude({ ...marked, mark: 1 }); r = await S('POST', `/assignments/${homework}/questions/${w3[0].id}/check`, { answer: 'Homework one' }); check('assignment: its own first try is its score', r.data.try_no === 1 && r.data.first.awarded === 1 && r.data.attempt.ai_hint, r);
claudeSays = claude({ ...marked, mark: 3 }); r = await S('POST', `/assignments/${homework}/questions/${w3[0].id}/check`, { answer: 'Homework two' }); check('assignment: a second try does not change it', r.data.try_no === 2 && r.data.first.awarded === 1, r);
r = await S('GET', `/assignments/${homework}`); check('assignment: shows the first try and the answer', r.data.questions[0].my_attempt.awarded === 1 && r.data.questions[0].criteria.length > 0, r);
r = await call('GET', `/teacher/assignments/${homework}`, undefined, boss); check('assignment: the teacher sees the first try', r.data.students?.[0].earned === 1, r);
page = (await S('GET', `/questions/${w3[0].id}`)).data; check('assignment: after it, practice shows the answer', page.question.criteria.length > 0, page.question);
await db.query('DELETE FROM assignments WHERE id = ANY($1)', [[homework, mock]]);
claudeSays = claude(marked);

const before = seen.claude.length;
r = await call('GET', `/questions/${mc[0].id}`); check('choice: the right letter is hidden before the first try', r.data.question.final_answer === '', r);
r = await call('POST', `/questions/${mc[0].id}/check`, { answer: 'A' }); check('choice: marked with the official key, without AI', r.data.correct === false && r.data.attempt.marked_by === 'auto' && seen.claude.length === before && !seen.groq.length, r);
const both = await Promise.all(['A', 'C', 'B'].map((l) => call('GET', `/questions/${mc[0].id}/explain?letter=${l}`)));
check('choice: explains each option', both[0].data.why === good.A && both[1].data.why === good.C && both[2].data.why === good.B, both);
check('choice: a class asking together is one request', seen.groq.length === 1, seen.groq.length);
await call('GET', `/questions/${mc[0].id}/explain?letter=D`); check('choice: kept for everybody', seen.groq.length === 1, seen.groq.length);
r = await call('GET', `/questions/${mc[0].id}/explain?letter=E`); check('choice: only A to D', r.status === 400, r);
r = await call('GET', `/questions/${w.id}/explain?letter=A`); check('choice: not for written questions', r.status === 404, r);
groqSays = groq({ ...good, A: 'Wrong, because the correct answer is B.' });
r = await call('GET', `/questions/${mc[1].id}/explain?letter=A`); check('choice: a note that gives the answer away is not used, the next service is asked', r.data.why === good.A && seen.or.length === 1, r);
groqSays = groq({ ok: false }); r = await call('GET', `/questions/${mc[2].id}/explain?letter=A`); await call('GET', `/questions/${mc[2].id}/explain?letter=B`);
check('choice: a question it cannot explain is not asked again', r.data.why === null && seen.groq.length === 3 && seen.or.length === 1, seen.groq.length);
groqSays = (reply) => reply(429, { error: 'limit' }, { 'retry-after': '600' });
r = await call('GET', `/questions/${mc[3].id}/explain?letter=A`); await call('GET', `/questions/${mc[4].id}/explain?letter=A`);
check('choice: at its limit, Groq rests and OpenRouter answers', r.data.why === good.A && seen.groq.length === 4 && seen.or.length === 3, [seen.groq.length, seen.or.length]);
check('choice: nothing about the student is sent', !JSON.stringify([seen.groq, seen.or]).includes('Secret Name'));
// The reasons with pictures come from Claude, and the teacher sees right and wrong answers
{
  const { rows: pic } = await db.query("SELECT id, btrim(final_answer) AS key FROM questions WHERE answer_type = 'multiple-choice' AND final_answer ~ '^[A-D]$' AND prompt LIKE '%|%' AND figures <> '[]' AND paper IN (SELECT paper FROM questions WHERE id = $1) ORDER BY id LIMIT 3", [mc[0].id]);
  const n = [seen.claude.length, seen.groq.length, seen.or.length]; claudeSays = claude(good);
  const two = await Promise.all(['A', 'B'].map((l) => call('GET', `/questions/${pic[0].id}/explain?letter=${l}`)));
  check('choice: a table goes to Claude with its picture, once', two[0].data.why === good.A && two[1].data.why === good.B && seen.claude.length === n[0] + 1 && seen.groq.length === n[1] && seen.or.length === n[2] && JSON.stringify(seen.claude.at(-1)).includes('base64'), two);
  claudeSays = claude({ ...good, ok: false }); r = await call('GET', `/questions/${pic[1].id}/explain?letter=A`); await call('GET', `/questions/${pic[1].id}/explain?letter=A`);
  check('choice: Claude does not guess, and is not asked again', r.data.why === null && seen.claude.length === n[0] + 2, r);
  claudeSays = claude(good); r = await call('GET', `/questions/${mc[2].id}/explain?letter=A`);
  check('choice: what the free AI could not explain is settled', r.status === 200, r);
  claudeSays = claude({ ...good, [pic[2].key === 'A' ? 'B' : 'A']: `The answer is ${pic[2].key}.` }); const n2 = seen.claude.length; r = await call('GET', `/questions/${pic[2].id}/explain?letter=A`); await call('GET', `/questions/${pic[2].id}/explain?letter=A`);
  check('choice: a reply that gives the answer away is dropped, and not paid for twice', r.data.why === null && seen.claude.length === n2 + 1, seen.claude.length - n2);
  const pupil = await login('student', 'fair'); const P = as(pupil);
  await P('POST', `/questions/${pic[2].id}/check`, { answer: pic[2].key }); await P('POST', `/questions/${pic[0].id}/check`, { answer: 'ABCD'.replace(pic[0].key, '')[0] });
  r = await call('GET', '/teacher/feedback', undefined, boss); const rows = [pic[2], pic[0]].map((q) => r.data.feedback.find((f) => f.question_id === q.id && f.awarded === (q === pic[2] ? 1 : 0)));
  check('feedback: lists right and wrong multiple choice', rows[0]?.right_letter === pic[2].key && rows[1]?.right_letter === pic[0].key && r.data.choice.answered >= 2 && r.data.choice.correct >= 1, rows);
  r = await call('GET', '/teacher/feedback?unseen=1', undefined, boss); check('feedback: a right letter is not something to read', r.data.feedback.every((f) => f.ai_feedback), r.data.feedback.length);
  // "Ask why": only after an answer, about this question, short and limited
  const words = (text, stop = 'end_turn') => (reply) => reply(200, { id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: stop, content: text ? [{ type: 'text', text }] : [], usage: { input_tokens: 1000, output_tokens: 100 } });
  const c0 = seen.claude.length; claudeSays = words('Think about the charge.');
  r = await P('POST', `/questions/${pic[1].id}/ask`, { text: 'What is the answer?' }); check('ask why: not before answering', r.status === 403 && seen.claude.length === c0, r);
  r = await P('POST', `/questions/${pic[0].id}/ask`, { text: ' ' }); check('ask why: needs a question', r.status === 400, r);
  r = await P('POST', `/questions/${pic[0].id}/ask`, { text: 'Why is my answer wrong?' }); const sent = seen.claude.at(-1);
  check('ask why: explains after the answer', r.data.reply === 'Think about the charge.' && r.data.left === 5, r);
  check('ask why: the small model, a short reply, nobody is named', sent.model === 'claude-haiku-5-5' && sent.max_tokens <= 1500 && !JSON.stringify(sent).includes('Secret Name') && JSON.stringify(sent).includes('official_answer'), sent.model);
  claudeSays = (reply) => reply(400, { type: 'error', error: { type: 'invalid_request_error', message: 'no' } }); r = await P('POST', `/questions/${pic[0].id}/ask`, { text: 'And now?' }); check('ask why: a failed question does not count', r.status >= 429, r);
  claudeSays = words('', 'refusal'); r = await P('POST', `/questions/${pic[0].id}/ask`, { text: 'Write my essay' }); check('ask why: a refusal is a kind sentence', r.status === 200 && /this question/.test(r.data.reply) && r.data.left === 4, r);
  claudeSays = words('Yes.'); const many = await Promise.all(Array.from({ length: 6 }, () => P('POST', `/questions/${pic[0].id}/ask`, { text: 'x'.repeat(900) })));
  check('ask why: at most 6 for a question, also all at once', many.filter((m) => m.status === 200).length === 4 && many.filter((m) => m.status === 429).length === 2, many.map((m) => m.status));
  check('ask why: long messages are cut', !JSON.stringify(seen.claude.at(-1)).includes('x'.repeat(301)), 0);
  const { rows: [open] } = await db.query("INSERT INTO assignments (title, teacher_id) SELECT 'Open', id FROM users WHERE role = 'super_admin' LIMIT 1 RETURNING id"); await db.query('INSERT INTO assignment_questions VALUES ($1, $2, 0)', [open.id, pic[2].id]); const { rows: [me] } = await db.query('SELECT user_id FROM attempts WHERE question_id = $1 ORDER BY id DESC LIMIT 1', [pic[2].id]);
  await db.query('INSERT INTO assignment_students (assignment_id, student_id) VALUES ($1, $2)', [open.id, me.user_id]);
  r = await P('POST', `/questions/${pic[2].id}/ask`, { text: 'Why?' }); check('ask why: closed while the question is homework still to do', r.status === 403, r); await db.query('DELETE FROM assignments WHERE id = $1', [open.id]);
  claudeSays = claude(marked);
}
// Calculations: number and unit are checked without AI, the AI reads the working only when they are not right
const sum = 'ph-s24-42-1a'; const calc = await login('student', 'calc'); const C = as(calc);
const asks = () => seen.claude.length + seen.groq.length;
const boxed = (working, value, unit) => `Working:\n${working}\n\nFinal answer:\nmass = ${value}\u2002${unit}`;
const tryIt = (text, id = sum) => C('POST', `/questions/${id}/check`, { answer: text });
r = await C('GET', `/questions/${sum}`);
check('calculation: the student gets the boxes but not the accepted answers', r.data.question?.answer_boxes?.[0].name === 'mass' && !/0\.077|accept|answer_key/.test(JSON.stringify(r.data)), r);
let calls = asks(); r = await tryIt(boxed('m = W / g', '76.5', 'g'));
check('calculation: right in another unit, full marks, no AI', r.data.attempt?.awarded === 2 && r.data.attempt.marked_by === 'auto' && asks() === calls, r);
r = await tryIt(boxed('', '0.077', '')); check('calculation: no unit and no working loses one mark, no AI', r.data.attempt?.awarded === 1 && /unit is missing/.test(r.data.attempt.ai_hint) && asks() === calls, r);
r = await tryIt(boxed('', '5', 'kg')); check('calculation: wrong and no working is 0, no AI', r.data.attempt?.awarded === 0 && asks() === calls, r);
claudeSays = claude({ ...marked, mark: 2 }); groqSays = groq({ ...marked, mark: 2, sure: true });
r = await tryIt(boxed('m = W / g = 0.75 / 9.8', '0.77', 'kg'));
check('calculation: wrong with working goes to the AI, never full marks', r.data.attempt?.awarded === 1 && r.data.attempt.marked_by === 'ai' && asks() === calls + 1, r);
r = await tryIt(boxed('m = W / g = 0.75 / 9.8', '0.077', 'N')); check('calculation: the wrong unit never gets full marks, whatever the AI says', r.data.attempt?.awarded === 1 && r.data.attempt.marked_by === 'ai', r);
check('calculation: the AI is told what the program found', /power of 10/.test(JSON.stringify([...seen.claude, ...seen.groq].filter((b) => /checked_by_program/.test(JSON.stringify(b))))), asks());
calls = asks(); r = await tryIt('It is 0.077 kg because m = W / g'); check('calculation: ordinary text is marked by the AI as before', r.data.attempt?.marked_by === 'ai' && asks() === calls + 1, r);
r = await C('GET', `/questions/${sum}`); check('calculation: the key stays hidden after the answer too', r.data.question?.criteria.length && !/answer_key|accept"/.test(JSON.stringify(r.data)), r);

// Mathematics: equal forms of an answer are right, and answers drawn on paper are marked by people
const half = 'ma-s23-43-7bii'; // x = 1/2 or -1/2
const maths = (working, value) => `Working:\n${working}\n\nFinal answer:\nx = ${value}`;
r = await C('GET', `/questions/${half}`);
check('maths: the student gets the box but not the accepted answers', r.data.question?.answer_boxes?.[0].maths && r.data.question.answer_boxes[0].many === true && !/roots|accept|answer_key/.test(JSON.stringify(r.data)), r);
calls = asks(); r = await tryIt(maths('(2x - 1)(2x + 1) = 0', '-0.5 or 1/2'), half);
check('maths: an equal form in another order gets full marks, no AI', r.data.attempt?.awarded === r.data.attempt?.marks && r.data.attempt.marked_by === 'auto' && asks() === calls, r);
r = await tryIt(maths('x^2 = 1/4', '1/2'), half); check('maths: one of two values with working goes to the AI, never full marks', r.data.attempt?.marked_by === 'ai' && r.data.attempt.awarded < r.data.attempt.marks && asks() === calls + 1, r);
check('maths: the AI knows the Mathematics mark codes', /special case/.test(JSON.stringify([...seen.claude, ...seen.groq].at(-1))) || /special case/.test(JSON.stringify(seen.claude.at(-1))));

const { rows: paper } = await db.query("SELECT id, marks FROM questions WHERE answer_type = 'drawing' ORDER BY id LIMIT 3");
const calcId = (await C('GET', '/auth/me')).data.user.id;
const earnedNow = async () => Object.values((await C('GET', '/leaderboard?period=all&subject=all')).data).flat().find((x) => x?.id === calcId && 'earned' in x)?.earned;
r = await C('GET', `/questions/${paper[0].id}`); check('drawing: the student marks it, also while the AI is on', r.data.self_marking && r.data.question.criteria.length > 0, r);
calls = asks(); r = await tryIt('Drawn on paper.', paper[0].id); check('drawing: never sent to the AI', r.status === 400 && asks() === calls, r);
let points = await earnedNow(); r = await C('POST', `/questions/${paper[0].id}/attempts`, { answer: 'Drawn on paper.', awarded: 99 });
check('drawing: saved, never above the maximum, and not in the competition', r.status === 201 && r.data.attempt.awarded === paper[0].marks && await earnedNow() === points, r);
const giveCalc = async (kind, id) => {
  const { rows: [a] } = await db.query("INSERT INTO assignments (teacher_id, title, kind, time_limit_min) VALUES ($1, 'T', $2, $3) RETURNING id", [t.id, kind, kind === 'mock' ? 30 : null]);
  await db.query('INSERT INTO assignment_questions (assignment_id, question_id) VALUES ($1, $2)', [a.id, id]);
  await db.query('INSERT INTO assignment_students (assignment_id, student_id) VALUES ($1, $2)', [a.id, calcId]);
  return a.id;
};
const drawHome = await giveCalc('practice', paper[1].id); const drawMock = await giveCalc('mock', paper[2].id);
r = await C('GET', `/questions/${paper[1].id}`); check('drawing: practice does not show the answer before the homework is done', r.data.question.answer_locked && !r.data.self_marking && !r.data.question.criteria.length && !r.data.question.answer_figures.length, r);
r = await C('POST', `/questions/${paper[1].id}/attempts`, { answer: 'x', awarded: 1 }); check('drawing: and cannot be marked there', r.status === 409, r);
r = await C('POST', `/assignments/${drawHome}/questions/${paper[1].id}/attempts`, { answer: 'Drawn on paper.', awarded: 1 }); check('drawing: in homework the student cannot mark it, it waits for the teacher', r.status === 201 && r.data.waiting && r.data.attempt.marked_by === 'waiting' && r.data.attempt.awarded === null, r);
r = await C('GET', `/assignments/${drawHome}`); check('drawing: no mark yet, and the answer is shown', r.data.questions[0].on_paper && !r.data.questions[0].self_marking && r.data.questions[0].my_attempt.awarded === null && !r.data.questions[0].scheme_hidden, r.data.questions[0].my_attempt);
r = await C('POST', `/assignments/${drawHome}/questions/${paper[1].id}/check`, {}); check('drawing: only once', r.status === 409, r);
r = await call('POST', `/teacher/assignments/${drawHome}/students/${calcId}/check-all`, undefined, boss); check('drawing: "agree with all" does not give it a mark', r.data.checked === 0 && (await C('GET', `/assignments/${drawHome}`)).data.questions[0].my_attempt.marked_by === 'waiting', r);
r = await call('PUT', `/teacher/assignments/${drawHome}/students/${calcId}/check/${paper[1].id}`, { mark: 0, comment: 'I saw your paper' }, boss); const seenBy = (await C('GET', `/assignments/${drawHome}`)).data.questions[0].my_attempt;
check('drawing: the teacher can change it', r.status === 200 && seenBy.awarded === 0 && seenBy.marked_by === 'teacher', seenBy);
await C('POST', `/assignments/${drawMock}/start`); r = await C('GET', `/assignments/${drawMock}`); check('drawing: a mock exam shows no answer', !r.data.questions[0].criteria && !r.data.questions[0].answer_figures, r);
await C('PUT', `/assignments/${drawMock}/answers/${paper[2].id}`, { answer: 'Drawn on paper.' }); calls = asks(); await C('POST', `/assignments/${drawMock}/submit`); await new Promise((done) => setTimeout(done, 300));
r = await call('GET', `/teacher/assignments/${drawMock}/students/${calcId}/mock`, undefined, boss); check('drawing: in a mock exam the teacher is asked to mark the paper, not the AI', r.data.questions[0].ai_mark === null && /paper/.test(r.data.questions[0].ai_error) && asks() === calls, r);
await db.query('DELETE FROM assignments WHERE id = ANY($1)', [[drawHome, drawMock]]);

// A drawing from the drawing board: Claude gets its picture, never the free AI
{
  const lines = '[drawing]{"p":"grid","h":660,"s":[["l",0,2.5,10,10,90,90]]}'; const art = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(900, 7)]).toString('base64');
  const shapes = (m) => m.messages[0].content; const kept = async () => (await db.query('SELECT key FROM drawing_pictures')).rows.map((k) => k.key);
  const draw = (path, body, who = C) => who('POST', path, body); const q = `/questions/${w.id}/check`; await db.query('DELETE FROM attempts WHERE user_id = $1', [calcId]);
  let n = seen.claude.length; let free = seen.groq.length;
  r = await draw(q, { answer: `My graph\n\n${lines}` }); check('board: without its picture a drawing is not saved', r.status === 400 && /did not arrive/.test(r.data.error) && seen.claude.length === n && !(await db.query('SELECT 1 FROM attempts WHERE user_id = $1', [calcId])).rowCount, r);
  for (const [name, bad] of [['a page', Buffer.from('<script>alert(1)</script>').toString('base64')], ['too big', Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.alloc(181_000)]).toString('base64')], ['not text', { a: 1 }]]) { r = await draw(q, { answer: lines, picture: bad }); check(`board: refused picture (${name})`, r.status === 400 && seen.claude.length === n, r.status); }
  const large = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(165_000, 5)]).toString('base64'); r = await draw(q, { answer: lines, picture: large }); check('board: a detailed picture arrives', r.status === 201 && r.data.attempt.marked_by === 'ai', r); n = seen.claude.length;
  r = await draw(q, { answer: `My graph\n\n${lines}`, picture: art }); const asked = seen.claude.at(-1); const last = shapes(asked).filter((c) => c.type === 'image').at(-1);
  check('board: Claude marks the picture of the drawing', r.status === 201 && r.data.attempt.marked_by === 'ai' && seen.claude.length === n + 1 && seen.groq.length === free && last?.source.data === art && last.source.media_type === 'image/jpeg', r);
  const words = JSON.stringify(asked); check('board: it gets the words and how to mark a drawing, not the lines', words.includes('My graph') && words.includes('blue, red or green ink') && !words.includes('[drawing]'), words.slice(-900));
  r = await C('GET', `/questions/${w.id}`); check('board: the drawing is kept in the try', r.data.attempts[0].answer === `My graph\n\n${lines}`, r.data.attempts?.[0]); check('board: the picture is not kept after marking', !(await kept()).length, await kept());
  n = seen.claude.length; r = await draw(q, { answer: 'idk\n\n' + lines, picture: art }); check('board: "idk" beside a drawing is still marked', seen.claude.length === n + 1 && r.data.attempt.marked_by === 'ai', r);
  r = await draw(q, { answer: 'My long words [drawing]{"p":"grid","s":[[', picture: art }); check('board: a damaged drawing is left out', r.status === 201 && r.data.attempt.answer === 'My long words ', r.data.attempt);

  const busy = (reply) => reply(529, { type: 'error', error: { type: 'overloaded_error', message: 'busy' } }, { 'x-should-retry': 'false' });
  const home = await giveCalc('practice', w.id); claudeSays = busy; r = await draw(`/assignments/${home}/questions/${w.id}/check`, { answer: lines, picture: art });
  check('board: homework waits with its picture while the AI is busy', r.status === 201 && r.data.waiting && (await kept())[0] === `attempt ${r.data.attempt.id}`, [r, await kept()]);
  claudeSays = claude({ ...marked, mark: 2 }); await C('POST', `/assignments/${home}/submit`); const mine = async () => (await C('GET', `/assignments/${home}`)).data.questions[0].my_attempt;
  for (let i = 0; i < 40 && (await mine()).marked_by === 'waiting'; i += 1) await new Promise((d) => setTimeout(d, 100));
  check('board: then it is marked from that picture, which goes away', (await mine()).marked_by === 'ai' && shapes(seen.claude.at(-1)).filter((c) => c.type === 'image').at(-1)?.source.data === art && !(await kept()).length, [await mine(), await kept()]);

  const mock = await giveCalc('mock', w.id); await C('POST', `/assignments/${mock}/start`); const save = `/assignments/${mock}/answers/${w.id}`;
  r = await C('PUT', save, { answer: `Mock ${lines}`, picture: art }); check('board: a mock exam saves the drawing', r.status < 300 && (await kept()).length === 1, r);
  await C('PUT', save, { answer: 'words only' }); check('board: without the drawing its picture goes too', !(await kept()).length); await C('PUT', save, { answer: `Mock ${lines}`, picture: art });
  n = seen.claude.length; await C('POST', `/assignments/${mock}/submit`); let m; for (let i = 0; i < 40; i += 1) { m = (await call('GET', `/teacher/assignments/${mock}/students/${calcId}/mock`, undefined, boss)).data.questions[0]; if (m.ai_mark !== null) break; await new Promise((d) => setTimeout(d, 100)); }
  check('board: the AI suggests a mark for it to the teacher', m.ai_mark === 2 && m.answer === `Mock ${lines}` && seen.claude.length === n + 1 && !(await kept()).length, [m.ai_mark, m.ai_error, m.answer]);
  claudeSays = claude(marked); await db.query('DELETE FROM attempts WHERE user_id = $1', [calcId]); await db.query('DELETE FROM assignments WHERE id = ANY($1)', [[home, mock]]);
}

// Homework while the AI does not answer: the first try is kept and marked later, never by the student
{
  const home = await giveCalc('practice', w.id); const path = `/assignments/${home}/questions/${w.id}/check`; const { rows: [own] } = await db.query("SELECT count(*)::int AS n FROM first_attempts WHERE user_id = $1", [calcId]);
  const mine = async () => (await C('GET', `/assignments/${home}`)).data.questions[0];
  const busy = (reply) => reply(529, { type: 'error', error: { type: 'overloaded_error', message: 'busy' } }, { 'x-should-retry': 'false' });
  claudeSays = busy; r = await C('POST', path, { answer: 'My long answer about it.', awarded: 99 });
  check('AI busy: homework is saved without a mark', r.status === 201 && r.data.waiting && r.data.attempt.awarded === null && r.data.try_no === 1, r);
  r = await C('GET', '/leaderboard?period=all&subject=all'); const { rows: [now] } = await db.query("SELECT count(*)::int AS n FROM first_attempts WHERE user_id = $1", [calcId]); check('AI busy: no score anywhere counts it as 0', now.n === own.n, now);
  r = await C('POST', path, { answer: 'Another one.' }); check('AI busy: a second try is not saved', r.status === 429 && (await mine()).my_attempt.answer === 'My long answer about it.', r);
  claudeSays = claude({ ...marked, mark: 2 }); await C('POST', `/assignments/${home}/submit`);
  for (let i = 0; i < 40 && (await mine()).my_attempt.marked_by === 'waiting'; i += 1) await new Promise((d) => setTimeout(d, 100));
  const got = (await mine()).my_attempt; check('AI back: it marks the first try by itself', got.marked_by === 'ai' && got.awarded === 2 && got.answer === 'My long answer about it.' && got.ai_hint, got);
  const { rows: [fb] } = await db.query('SELECT ai_feedback FROM attempts WHERE assignment_id = $1', [home]); check('AI back: with the feedback for the teacher', fb.ai_feedback === marked.teacher_feedback, fb);
  claudeSays = claude(marked); await db.query('DELETE FROM attempts WHERE assignment_id = $1', [home]); await db.query('DELETE FROM assignments WHERE id = $1', [home]);
}

r = await call('DELETE', '/admin/ai/claude', undefined, boss); r = await call('GET', '/health'); check('remove: AI marking is off again', r.data.ai.enabled === false && r.data.ai.explain === true, r);

// Without the AI, calculations are still checked
{
  let t = await tryIt(boxed('', '0.077', 'kg')); check('no AI: a right calculation is marked', t.status === 201 && t.data.attempt.awarded === 2, t);
  t = await tryIt(boxed('m = W / g', '5', 'kg')); check('no AI: a wrong one with working is left to the student', t.status === 503 && /mark it yourself/.test(t.data.error), t);
  t = await tryIt('words'); check('no AI: ordinary text says that marking is off', t.status === 503, t);
}

if (process.env.KEEP) { // stay open to look at the pages: the pretend services keep answering
  await call('PUT', '/admin/ai/claude', { key: KEY.claude }, boss);
  groqSays = groq(good);
  console.log(JSON.stringify({ boss, pupil, written: w.id, choice: mc[5].id }));
  await new Promise((done) => process.once('SIGTERM', done));
}
for (const n of Object.keys(KEY)) await call('DELETE', `/admin/ai/${n}`, undefined, boss);
await db.query('TRUNCATE ai_usage, choice_explanations');
await db.query("DELETE FROM users WHERE username LIKE '%' || $1", [tag]);
await db.end();
services.closeAllConnections(); services.close();
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
