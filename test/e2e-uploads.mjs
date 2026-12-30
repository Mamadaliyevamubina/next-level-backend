// A teacher's own file → questions → homework, against the LOCAL test backend and a pretend Claude that this file runs.
// Start the server with ANTHROPIC_BASE_URL=http://127.0.0.1:4998 and ANTHROPIC_API_KEY=sk-ant-api03-<30 times a>, then:
// DATABASE_URL=<local db> node test/e2e-uploads.mjs
import http from 'node:http';
import pg from 'pg';
import { loginAs } from './login.mjs';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
let fails = 0;
const check = (name, good, r) => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${JSON.stringify(r)?.slice(0, 500)}`}`); };

/* The pretend Claude: a streamed answer for a file, a plain one for marking */
const q = (label, more) => ({ label, topic: 'Networks', context: '', prompt: `Prompt of ${label}`, marks: 2, type: 'text', page: 1, needs_picture: false, answer: `SECRET answer ${label}`, points: [`SECRET point ${label}`, 'Second\npoint'], answer_from: 'ai', check: '', ...more });
const paper = { note: '', questions: [
  q('1(a)', { context: 'Read this.', needs_picture: true }), q('1(b)', { page: 9, needs_picture: true, answer_from: 'file' }),
  q('2', { type: 'multiple-choice', prompt: 'Which?\n\nA. One\n\nB. Two', answer: 'B', points: ['B. Two is right'], marks: 1, page: 2 }),
] };
const seen = []; let says; let stop = 'end_turn'; let hold = null;
const claude = http.createServer((req, res) => {
  let raw = ''; req.on('data', (d) => { raw += d; });
  req.on('end', async () => {
    const body = JSON.parse(raw); seen.push(body);
    const usage = { input_tokens: 10, output_tokens: 10 };
    if (!body.stream) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ points: [1], mark: 1, teacher_feedback: 'T', student_good: 'G', student_improve: 'I', student_next: 'N' }) }], usage }));
    }
    if (hold) await hold;
    if (says === 'error') { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'bad' } })); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage } });
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    for (const part of JSON.stringify(says).match(/[\s\S]{1,200}/g)) send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: part } });
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: stop }, usage }); send('message_stop', {});
    return res.end();
  });
});
await new Promise((r) => claude.listen(4998, '127.0.0.1', r));

const base = `${process.env.API || 'http://localhost:4000'}/api`;
const call = async (method, path, body, u) => {
  const pic = Buffer.isBuffer(body);
  const res = await fetch(base + path, { method, headers: { ...(u && { Authorization: `Bearer ${u.token}` }), ...(body && { 'Content-Type': pic ? 'image/jpeg' : 'application/json' }) }, body: body && (pic ? body : JSON.stringify(body)) });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, type, data: type.includes('json') ? await res.json() : (await res.arrayBuffer()).byteLength };
};
const tag = Date.now().toString(36);
const { rows: [s1] } = await db.query("SELECT id FROM subjects WHERE code = '9618'"); const { rows: [s2] } = await db.query("SELECT id FROM subjects WHERE code <> '9618' ORDER BY id LIMIT 1");
const make = async (role, name) => {
  const { rows: [u] } = await db.query("INSERT INTO users (name, username, password_hash, role, status, grade, class_name) VALUES ($1, $2, 'x', $3, 'approved', 11, '11U') RETURNING id", [name, `${name.toLowerCase()}.u${tag}`, role]);
  return { id: u.id, token: await loginAs(db, u.id) };
};
const teacher = await make('teacher', 'Owner'); const other = await make('teacher', 'Other'); const admin = await make('admin', 'Admin');
const pupil = await make('student', 'Pupil'); const outsider = await make('student', 'Outsider');
for (const t of [teacher, other]) await db.query('INSERT INTO teacher_subjects VALUES ($1, $2)', [t.id, s1.id]);
for (const p of [pupil, outsider]) await db.query('INSERT INTO student_subjects (student_id, subject_id, teacher_id) VALUES ($1, $2, $3)', [p.id, s1.id, teacher.id]);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300_000, 7)]);
const U = '/teacher/uploads';
const until = async (id, ...st) => { for (let i = 0; i < 60; i++) { const r = await call('GET', `${U}/${id}`, undefined, teacher); if (st.includes(r.data.status)) return r; await new Promise((ok) => setTimeout(ok, 100)); } return { timeout: true }; };
const begin = async (words = 'The words') => { const { data } = await call('POST', U, { title: 'My paper', subject_id: s1.id }, teacher); for (const n of [1, 2]) await call('PUT', `${U}/${data.id}/pages/q/${n}`, jpeg, teacher); await call('POST', `${U}/${data.id}/read`, { words: { q: words } }, teacher); return data.id; };
let r;

console.log('--- sending');
says = paper;
r = await call('POST', U, { title: 'x', subject_id: s1.id }, pupil); check('a student cannot send a file', r.status === 403, r);
r = await call('POST', U, { title: 'x', subject_id: s1.id }); check('needs a login', r.status === 401, r);
r = await call('POST', U, { title: 'x', subject_id: s2.id }, teacher); check('only for a subject the teacher teaches', r.status === 400, r);
r = await call('POST', U, { title: 'My paper', subject_id: s1.id }, teacher); const id = r.data.id; check('the file is started', r.status === 201, r);
r = await call('PUT', `${U}/${id}/pages/q/1`, jpeg, teacher); check('a page is saved', r.status === 200, r);
r = await call('PUT', `${U}/${id}/pages/q/2`, jpeg, teacher); await call('PUT', `${U}/${id}/pages/a/1`, jpeg, teacher);
r = await call('PUT', `${U}/${id}/pages/q/3`, Buffer.from('<svg onload=alert(1)>'), teacher); check('something that is not a picture is refused', r.status === 400, r);
r = await call('PUT', `${U}/${id}/pages/q/31`, jpeg, teacher); check('at most 30 pages', r.status === 400, r);
r = await call('PUT', `${U}/${id}/pages/q/3`, Buffer.concat([jpeg, Buffer.alloc(2_500_000)]), teacher); check('a page that is too big is refused', r.status === 413, r);
r = await call('PUT', `${U}/${id}/pages/q/1`, jpeg, other); check('another teacher cannot add pages', r.status === 404, r);
let letGo; hold = new Promise((ok) => { letGo = ok; });
r = await call('POST', `${U}/${id}/read`, { words: { q: 'x'.repeat(250_000), a: 'KEY' } }, teacher); check('a long text is accepted, reading starts', r.status === 202, r);
r = await call('POST', `${U}/${id}/read`, {}, teacher); check('it is not read twice at once', r.status === 409, r);
r = await call('POST', `${U}/${id}/approve`, {}, teacher); check('nothing to approve while reading', r.status === 409, r);
letGo(); hold = null;
r = await until(id, 'review', 'failed'); check('the questions come back', r.data?.status === 'review' && r.data.questions.length === 3, r);
const sent = JSON.stringify(seen[0].messages); check('Claude got the 3 pages and both texts', (sent.match(/"type":"image"/g) || []).length === 3 && /mark_scheme_file/.test(sent) && seen.length === 1, seen.length);
check('a page that does not exist is not used', r.data.questions[1].page === 0 && r.data.questions[1].needs_picture === false, r.data.questions[1]);
const draft = r.data.questions;

console.log('--- checking');
for (const [who, u] of [['another teacher', other], ['a student', pupil]]) { r = await call('GET', `${U}/${id}`, undefined, u); check(`${who} cannot see it`, [403, 404].includes(r.status), r); }
r = await call('GET', `/uploads/${id}/pages/1`, undefined, teacher); check('the teacher sees a page', r.status === 200 && r.type === 'image/jpeg' && r.data === jpeg.length, r);
r = await call('GET', `/uploads/${id}/pages/1`, undefined, pupil); check('students do not, before it is set', r.status === 404, r);
r = await db.query("SELECT 1 FROM questions WHERE exam_code = $1", [`up-${id}`]); check('nothing is a real question before approval', r.rowCount === 0, r.rowCount);
r = await call('PUT', `${U}/${id}`, { title: 'New title', questions: draft.map((x, i) => (i ? x : { ...x, prompt: 'Corrected prompt' })) }, teacher); check('corrections are saved', r.status === 200, r);
r = await call('GET', `${U}/${id}`, undefined, teacher); check('and come back', r.data.title === 'New title' && r.data.questions[0].prompt === 'Corrected prompt', r); const fixed = r.data.questions;
for (const [name, bad] of [['no mark scheme', { points: [] }], ['no marks', { marks: 0 }], ['no text', { prompt: ' ' }], ['the same number twice', { label: '2' }]]) { r = await call('POST', `${U}/${id}/approve`, { questions: fixed.map((x, i) => (i ? x : { ...x, ...bad })) }, teacher); check(`not approved with ${name}`, r.status === 400, r); }
r = await call('POST', `${U}/${id}/approve`, { questions: fixed.map((x) => (x.label === '2' ? { ...x, answer: '' } : x)) }, teacher); check('not approved without the right letter', r.status === 400, r);
r = await call('POST', `${U}/${id}/approve`, { questions: fixed }, other); check('another teacher cannot approve', r.status === 404, r);
r = await call('POST', `${U}/${id}/approve`, { title: 'Own paper', questions: fixed }, teacher); check('approved', r.status === 200 && r.data.questions.length === 3, r); const ids = r.data.questions.map((x) => x.id);
r = await db.query("SELECT part, number FROM upload_pages WHERE upload_id = $1 ORDER BY 1, 2", [id]); check('the mark scheme pages are deleted', r.rows.map((x) => x.part + x.number).join() === 'q1,q2', r.rows);

console.log('--- stays private');
const number = 9000 + s1.id;
for (const [who, u] of [['student', pupil], ['teacher', teacher], ['other teacher', other], ['admin', admin]]) {
  r = await call('GET', '/papers', undefined, u); check(`${who}: not in the question bank`, r.data.papers.length > 0 && !r.data.papers.some((p) => p.number === number), r);
  r = await call('GET', `/questions/${ids[0]}`, undefined, u); check(`${who}: cannot be opened by its address`, r.status === 404, r);
}
r = await call('GET', `/papers/${number}/questions`, undefined, pupil); check('its paper cannot be listed', r.status === 404, r);
r = await call('GET', '/catalog'); check('not on the public page', !JSON.stringify(r.data).includes('Own questions'), r);
r = await call('POST', '/teacher/assignments', { title: 'Stolen', question_ids: ids, student_ids: [] }, other); check('another teacher cannot set them', r.status === 400, r);

console.log('--- as homework with a timer');
r = await call('POST', '/teacher/assignments', { title: 'Own homework', question_ids: ids, student_ids: [pupil.id], time_limit_min: 30 }, teacher); check('set', r.status === 201, r); const hw = r.data.id;
r = await call('GET', `/uploads/${id}/pages/1`, undefined, pupil); check('the page is closed before Start', r.status === 404, r);
await call('POST', `/assignments/${hw}/start`, undefined, pupil);
r = await call('GET', `/uploads/${id}/pages/1`, undefined, pupil); check('and open after Start', r.status === 200 && r.type === 'image/jpeg', r);
r = await call('GET', `/uploads/${id}/pages/2`, undefined, pupil); check('a page no question shows stays closed', r.status === 404, r);
r = await call('GET', `/uploads/${id}/pages/1`, undefined, outsider); check('a student without the homework gets no page', r.status === 404, r);
r = await call('GET', `/assignments/${hw}`, undefined, pupil); check('the student gets the questions in order, without answers', r.data.questions.map((x) => x.label).join() === '1(a),1(b),2' && !JSON.stringify(r.data).includes('SECRET'), r);
check('multiple choice has buttons', r.data.questions[2].choice === true, r.data.questions[2]);
const before = seen.length;
r = await call('POST', `/assignments/${hw}/questions/${ids[0]}/check`, { answer: 'my answer' }, pupil); check('the AI marks an answer', r.status === 201 && r.data.attempt.awarded === 1, r);
check('and gets the page and the mark scheme', JSON.stringify(seen[before]?.messages).includes('"type":"image"') && JSON.stringify(seen[before].messages).includes('SECRET point 1(a)'), seen.length);
r = await call('POST', `/assignments/${hw}/questions/${ids[2]}/check`, { answer: 'B' }, pupil); check('the letter is marked', r.data.attempt?.awarded === 1, r);
r = await call('GET', `/leaderboard?period=all&subject=${s1.id}`, undefined, pupil); check('it does not count in the competition', r.data.me.tried === 0, r.data.me);
r = await call('GET', `/teacher/assignments/${hw}`, undefined, teacher); check('the teacher sees the results', r.data.students[0].answered === 2 && r.data.questions[0].own === true, r);
r = await call('GET', `/teacher/assignments/${hw}/students/${pupil.id}/check`, undefined, teacher); check('and can check them with the mark scheme', r.data.questions[0].criteria.length === 2, r);

console.log('--- afterwards');
r = await call('POST', `${U}/${id}/approve`, { questions: fixed.slice(1) }, teacher); check('an approved question cannot be taken out', r.status === 409, r);
r = await call('POST', `${U}/${id}/approve`, { questions: fixed.map((x, i) => (i ? x : { ...x, points: ['Better point'] })) }, teacher); check('but it can be corrected', r.status === 200, r);
r = await db.query('SELECT count(*)::int AS n FROM attempts WHERE question_id = $1', [ids[0]]); check('and the student\'s answer stays', r.rows[0].n === 1, r.rows);
r = await call('DELETE', `${U}/${id}`, undefined, teacher); check('used questions cannot be deleted', r.status === 409, r);
r = await call('POST', '/teacher/assignments', { title: 'Own mock', kind: 'mock', time_limit_min: 30, question_ids: ids, student_ids: [pupil.id] }, teacher); const mock = r.data.id; await call('POST', `/assignments/${mock}/start`, undefined, pupil);
r = await call('GET', `/assignments/${mock}`, undefined, pupil); check('as a mock exam: no answers', r.data.questions.length === 3 && !JSON.stringify(r.data).includes('SECRET') && !JSON.stringify(r.data).includes('Better point'), r);

console.log('--- when it goes wrong');
says = 'error'; let bad = await begin(); r = await until(bad, 'failed'); check('an AI error is told in plain words', /could not read/.test(r.data?.error), r);
says = paper; await call('POST', `${U}/${bad}/read`, {}, teacher); r = await until(bad, 'review'); check('try again works', r.data?.questions?.length === 3, r);
r = await call('DELETE', `${U}/${bad}`, undefined, teacher); check('an unused file is deleted', r.status === 200, r);
stop = 'max_tokens'; bad = await begin(); r = await until(bad, 'failed'); check('too long: says to split it', /Split/.test(r.data?.error), r);
stop = 'schema_enforcement_failed'; const n = seen.length; bad = await begin(); r = await until(bad, 'failed'); check('a broken answer is asked for twice, then fails', seen.length === n + 2 && r.data?.status === 'failed', seen.length - n);
stop = 'end_turn'; says = { note: 'This is a photo of a cat.', questions: [] }; bad = await begin(); r = await until(bad, 'failed'); check('no questions: says so', /No questions.*cat/.test(r.data?.error), r);
await db.query("UPDATE uploads SET status = 'reading', reading_at = now() - interval '1 hour' WHERE id = $1", [bad]);
r = await call('GET', `${U}/${bad}`, undefined, teacher); check('a reading that was interrupted can be tried again', r.data.status === 'failed', r);
await db.query("INSERT INTO uploads (teacher_id, subject_id, title) SELECT $1, $2, 'x' FROM generate_series(1, 20)", [teacher.id, s1.id]);
r = await call('POST', U, { title: 'x', subject_id: s1.id }, teacher); check('at most 20 files a day', r.status === 429, r);

await db.query("DELETE FROM uploads WHERE title = 'x' AND teacher_id = $1", [teacher.id]);
await db.end(); claude.close();
console.log(fails ? `${fails} FAILED` : 'All upload checks passed');
process.exit(fails ? 1 : 0);
