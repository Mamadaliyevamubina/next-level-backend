// Notes from students and teachers → topics → approval, and corrected question marks, against the LOCAL test backend and a
// pretend Claude that this file runs. DATABASE_URL=<local db> FAKE_PORT=4998 node test/e2e-notes.mjs
import http from 'node:http';
import fs from 'node:fs';
import pg from 'pg';
import { loginAs } from './login.mjs';
import { upsertBank } from '../scripts/lib/bank.js';
import { PAPERS } from '../src/papers.js';

const host = new URL(process.env.DATABASE_URL || 'postgres://none').hostname;
if (!['localhost', '127.0.0.1'].includes(host)) { console.log('Skipped: set DATABASE_URL to a local test database.'); process.exit(0); }
const db = new pg.Client(process.env.DATABASE_URL);
await db.connect();
let fails = 0;
const check = (name, good, r) => { if (!good) fails++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${good ? '' : `  -> ${JSON.stringify(r)?.slice(0, 500)}`}`); };

const seen = []; let says; let hold = null;
const claude = http.createServer((req, res) => {
  let raw = ''; req.on('data', (d) => { raw += d; });
  req.on('end', async () => {
    if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); } // checking the key
    const body = JSON.parse(raw); seen.push(body);
    if (hold) await hold;
    const usage = { input_tokens: 10, output_tokens: 10 };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage } });
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: JSON.stringify(says) } });
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: 'end_turn' }, usage }); send('message_stop', {});
    return res.end();
  });
});
await new Promise((r) => claude.listen(Number(process.env.FAKE_PORT || 4998), '127.0.0.1', r));

const base = `${process.env.API || 'http://localhost:4000'}/api`;
const call = async (method, path, body, u) => {
  const pic = Buffer.isBuffer(body);
  const res = await fetch(base + path, { method, headers: { ...(u && { Authorization: `Bearer ${u.token}` }), ...(body && { 'Content-Type': pic ? 'image/jpeg' : 'application/json' }) }, body: body && (pic ? body : JSON.stringify(body)) });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, type, data: type.includes('json') ? await res.json() : (await res.arrayBuffer()).byteLength };
};
// The server loads changed question files just after it starts.
for (let i = 0; i < 100 && !(await db.query("SELECT 1 FROM content_files WHERE name = 'igcse-paper1.json' AND loaded_at > now() - interval '5 minutes'")).rowCount; i++) await new Promise((ok) => setTimeout(ok, 300));
const tag = Date.now().toString(36);
const subject = async (code) => (await db.query('SELECT id FROM subjects WHERE code = $1', [code])).rows[0].id;
const phys = await subject('9702'); const biz = await subject('9609');
const make = async (role, name, subjects = []) => {
  const { rows: [u] } = await db.query("INSERT INTO users (name, username, password_hash, role, status, grade, class_name) VALUES ($1, $2, 'x', $3, 'approved', 11, '11U') RETURNING id", [name, `${name.toLowerCase()}.n${tag}`, role]);
  for (const s of subjects) await db.query(role === 'teacher' ? 'INSERT INTO teacher_subjects VALUES ($1, $2)' : 'INSERT INTO student_subjects (student_id, subject_id) VALUES ($1, $2)', [u.id, s]);
  return { id: u.id, token: await loginAs(db, u.id) };
};
const pupil = await make('student', 'Writer', [phys]); const mate = await make('student', 'Mate', [phys]); const outsider = await make('student', 'Outsider', [biz]);
const teacher = await make('teacher', 'Physics', [phys]); const other = await make('teacher', 'Business', [biz]); const admin = await make('admin', 'Admin');
const boss = await make('super_admin', 'Boss');
await call('PUT', '/admin/ai/claude', { key: `sk-ant-api03-${'a'.repeat(30)}` }, boss);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(50_000, 7)]);
const U = '/note-uploads';
const until = async (id, u, ...st) => { for (let i = 0; i < 60; i++) { const r = await call('GET', `${U}/${id}`, undefined, u); if (st.includes(r.data.status)) return r; await new Promise((ok) => setTimeout(ok, 100)); } return { timeout: true }; };
const drawing = { page: 1, caption: 'A spring', left: 100, top: 200, right: 600, bottom: 700 };
const part = (chapter, more) => ({ chapter, title: `Part ${chapter}`, body: `## Words\n- Zebrafact ${chapter}\n\n[drawing 1]`, pages: [1], drawings: [drawing], check: '', ...more });
const begin = async (u, pages = 2, s = phys) => { const { data } = await call('POST', U, { title: 'My notes', subject_id: s }, u); for (let n = 1; n <= pages; n++) await call('PUT', `${U}/${data.id}/pages/${n}`, jpeg, u); await call('POST', `${U}/${data.id}/read`, { words: '' }, u); return data.id; };
const bell = async (u) => (await call('GET', '/notifications', undefined, u)).data.items.filter((n) => n.kind.startsWith('notes_')).map((n) => n.kind);
let r;

console.log('--- sending');
says = { note: '', parts: [part(1), part(2, { pages: [2, 9], drawings: [drawing, { ...drawing, page: 9 }], check: 'Look' }), part(777)] };
r = await call('GET', U); check('needs a login', r.status === 401, r);
r = await call('GET', U, undefined, pupil); check('a student gets only their own subjects', r.data.subjects.length === 1 && r.data.subjects[0].id === phys && r.data.max_pages === 12, r);
r = await call('POST', U, { subject_id: biz }, pupil); check('not for somebody else’s subject', r.status === 400, r);
r = await call('POST', U, { title: 'My notes', subject_id: phys }, pupil); let id = r.data.id; check('started', r.status === 201, r);
r = await call('POST', `${U}/${id}/read`, {}, pupil); check('nothing to read without pages', r.status === 400, r);
r = await call('PUT', `${U}/${id}/pages/1`, jpeg, pupil); check('a page is saved', r.status === 200, r);
r = await call('PUT', `${U}/${id}/pages/2`, Buffer.from('<svg onload=alert(1)>'), pupil); check('something that is not a picture is refused', r.status === 400, r);
r = await call('PUT', `${U}/${id}/pages/13`, jpeg, pupil); check('at most 12 pages for a student', r.status === 400, r);
r = await call('PUT', `${U}/${id}/pages/2`, Buffer.concat([jpeg, Buffer.alloc(2_500_000)]), pupil); check('a page that is too big is refused', r.status === 413, r);
r = await call('PUT', `${U}/${id}/pages/2`, jpeg, mate); check('nobody else can add pages', r.status === 404, r);
await call('PUT', `${U}/${id}/pages/2`, jpeg, pupil);
let letGo; hold = new Promise((ok) => { letGo = ok; });
r = await call('POST', `${U}/${id}/read`, { words: 'w'.repeat(150_000) }, pupil); check('a long text is accepted, reading starts', r.status === 202, r);
r = await call('POST', `${U}/${id}/read`, {}, pupil); check('it is not read twice at once', r.status === 409, r);
letGo(); hold = null;
r = await until(id, pupil, 'review', 'failed'); check('three parts come back', r.data?.status === 'review' && r.data.parts.length === 3, r);
const [p1, p2, p3] = r.data.parts;
const sent = JSON.stringify(seen[0].messages); check('the AI got both pages, the text and the topic list', (sent.match(/"type":"image"/g) || []).length === 2 && /text_of_the_notes/.test(sent) && /Topics:\\n1: /.test(sent), sent.slice(-400));
check('the AI is not told who wrote it', !/Writer/.test(JSON.stringify(seen[0])), 0);
check('pages and drawings that do not exist are left out', p2.pages.join() === '2' && p2.drawings.length === 1, p2);
check('an unknown topic must be chosen by a person', p3.chapter === -1, p3);

console.log('--- before it is approved');
r = await call('GET', `${U}/${id}`, undefined, teacher); check('the teacher does not see unsent notes', r.status === 404, r);
r = await call('GET', `${U}/${id}/pages/1`, undefined, teacher); check('nor their pages', r.status === 404, r);
r = await call('POST', `${U}/${id}/approve`, {}, pupil); check('a student cannot approve', r.status === 403, r);
r = await call('POST', `${U}/${id}/send`, {}, pupil); check('not sent while a part has no topic', r.status === 400, r);
r = await call('PUT', `${U}/${id}`, { title: 'Springs', parts: [{ ...p1, title: 'Hooke' }, p2] }, pupil); check('corrections are saved', r.status === 200, r);
r = await call('POST', `${U}/${id}/send`, {}, pupil); check('sent to the teacher', r.data.status === 'waiting', r);
r = await call('PUT', `${U}/${id}`, { parts: [p1] }, pupil); check('not changed while the teacher has it', r.status === 409, r);
r = await call('GET', `/notes/${phys}/1`, undefined, mate); check('classmates do not see it yet', !(r.data.shared?.length), r);
r = await call('GET', `${U}/${id}/pages/1`, undefined, mate); check('nor the pictures', r.status === 404, r);
r = await call('GET', '/notes/search?q=zebrafact', undefined, mate); check('nor in the search', !JSON.stringify(r.data).includes('Hooke'), r);

console.log('--- the teacher');
check('the teacher gets a notification', (await bell(teacher)).join() === 'notes_in', await bell(teacher));
check('a teacher of another subject does not', (await bell(other)).length === 0, 0);
r = await call('GET', U, undefined, teacher); check('it waits in the teacher’s list', r.data.waiting.some((w) => w.id === id && w.writer === 'Writer'), r);
r = await call('GET', U, undefined, other); check('not in the other teacher’s list', !r.data.waiting.some((w) => w.id === id), r);
for (const [what, method, path, body] of [['open', 'GET', '', undefined], ['approve', 'POST', '/approve', {}], ['send back', 'POST', '/return', { comment: 'x' }], ['delete', 'DELETE', '', undefined], ['see a page of', 'GET', '/pages/1', undefined]]) {
  r = await call(method, `${U}/${id}${path}`, body, other); check(`a teacher of another subject cannot ${what} it`, r.status === 404, r);
  r = await call(method, `${U}/${id}${path}`, body, mate); check(`a classmate cannot ${what} it`, r.status === 404, r);
}
r = await call('POST', `${U}/${id}/return`, { comment: ' ' }, teacher); check('sending back needs words', r.status === 400, r);
r = await call('POST', `${U}/${id}/return`, { comment: 'Add units' }, teacher); check('sent back', r.data.status === 'review', r);
check('the student is told', (await bell(pupil)).join() === 'notes_back', await bell(pupil));
r = await call('GET', `${U}/${id}`, undefined, pupil); check('with the teacher’s words', r.data.comment === 'Add units' && r.data.can_edit, r);
await call('POST', `${U}/${id}/send`, {}, pupil);
r = await call('POST', `${U}/${id}/approve`, { parts: [{ ...p1, title: 'Hooke', body: 'Zebrafact fixed <script>alert(1)</script>' }, p2] }, teacher); check('approved with a correction', r.data.status === 'ready' && r.data.topics.length === 2, r);
check('the student is told that too', (await bell(pupil)).join() === 'notes_ok', await bell(pupil));

console.log('--- on the topic pages');
r = await call('GET', '/notes', undefined, mate); const s = r.data.subjects?.find((x) => x.id === phys); check('the topics appear, also without an official note', s?.notes.find((n) => n.chapter === 1)?.shared === 1 && s.notes.find((n) => n.chapter === 2)?.shared === 1, r);
r = await call('GET', `/notes/${phys}/1`, undefined, mate); const n = r.data.shared?.[0]; check('a classmate reads it on its topic', n?.title === 'Hooke' && n.writer === 'Writer' && n.by_teacher === false && n.drawings.length === 1, r);
r = await call('GET', `/notes/${phys}/2`, undefined, mate); check('each part is on its own topic', r.data.shared?.length === 1 && r.data.shared[0].title === 'Part 2', r);
r = await call('GET', '/notes/search?q=zebrafact', undefined, mate); check('the search finds it', JSON.stringify(r.data).includes('Hooke'), r);
r = await call('GET', `${U}/${id}/pages/1`, undefined, mate); check('classmates can open the page', r.status === 200 && r.type.startsWith('image/jpeg') && r.data === jpeg.length, r);
r = await call('GET', `${U}/${id}/pages/1`, undefined, outsider); check('students of other subjects cannot', r.status === 404, r);
r = await call('GET', `/notes/${phys}/1`, undefined, outsider); check('nor read the note', r.status === 404, r);
r = await call('GET', `${U}/${id}/pages/1`); check('nor visitors', r.status === 401, r);
r = await call('GET', `${U}/${id}`, undefined, mate); check('a classmate cannot open the editing page', r.status === 404, r);
r = await call('PUT', `/notes/${phys}/1`, { title: 'x', body: 'y' }, mate); check('a student cannot edit an official note', r.status === 403, r);

console.log('--- a teacher’s own notes, deleting, limits');
says = { note: '', parts: [part(1, { title: 'From the teacher' })] };
const own = await begin(teacher, 1); await until(own, teacher, 'review');
r = await call('POST', `${U}/${own}/approve`, {}, teacher); check('a teacher publishes their own notes directly', r.data.status === 'ready', r);
r = await call('GET', `/notes/${phys}/1`, undefined, mate); check('the teacher’s note comes first', r.data.shared?.[0].title === 'From the teacher' && r.data.shared[0].by_teacher === true, r);
r = await call('DELETE', `${U}/${own}`, undefined, pupil); check('a student cannot delete it', r.status === 404, r);
r = await call('DELETE', `${U}/${id}`, undefined, pupil); check('the writer can delete their notes', r.data.deleted, r);
r = await call('GET', `/notes/${phys}/1`, undefined, mate); check('they go from the topic page', r.data.shared?.length === 1, r);
r = await call('GET', `${U}/${id}/pages/1`, undefined, mate); check('and their pictures', r.status === 404, r);
says = { note: 'These are photos of a cat.', parts: [] };
const cat = await begin(pupil, 1); r = await until(cat, pupil, 'failed', 'review'); check('a file without notes says so', r.data.status === 'failed' && /cat/.test(r.data.error), r);
says = { note: '', parts: [part(1)] };
await call('POST', `${U}/${cat}/read`, {}, pupil); r = await until(cat, pupil, 'review', 'failed'); check('it can be tried again', r.data.status === 'review', r);
r = await call('DELETE', `${U}/${cat}`, undefined, teacher); check('a teacher cannot delete unsent notes', r.status === 404, r);
let last; for (let i = 0; i < 6; i++) last = await call('POST', U, { subject_id: phys }, mate);
check('a student can send a few times a day', last.status === 429, last);
r = await call('GET', U, undefined, admin); check('an admin sees every subject', r.status === 200 && r.data.subjects.length > 2, r);

console.log('--- corrected marks');
const seeds = [1, 2].map((number) => JSON.parse(fs.readFileSync(new URL(`../seed/igcse-paper${number}.json`, import.meta.url), 'utf8')));
const totals = {};
for (const q of seeds.flatMap((x) => x.items)) { const sitting = `${q.session}-${q.variant}`; totals[sitting] = (totals[sitting] || 0) + q.marks; }
check('no IGCSE paper is worth more than its official 75 marks', Object.values(totals).every((t) => t <= 75), totals);
const qid = 'ig-s26-12-6cii';
const question = seeds[0].items.find((q) => q.id === qid);
check('the reported question is out of 2', question?.marks === 2, question);
// As it was before: out of 6, with one point more, in front.
await db.query('UPDATE questions SET marks = 6, criteria = $2 WHERE id = $1', [qid, JSON.stringify([{ point: 'Wrong' }, ...question.criteria])]);
const { rows: [{ id: work }] } = await db.query("INSERT INTO assignments (teacher_id, title, kind) VALUES ($1, 'Mock', 'mock') RETURNING id", [admin.id]);
await db.query(`INSERT INTO attempts (user_id, question_id, ticked, awarded, marks, first_mark) VALUES ($1, $2, '{0,1}', 1, 6, 1), ($3, $2, '{}', 5, 6, NULL)`, [pupil.id, qid, mate.id]);
await db.query('INSERT INTO mock_answers (assignment_id, student_id, question_id, mark, ai_mark) VALUES ($1, $2, $4, NULL, NULL), ($1, $3, $4, 5, 4)', [work, pupil.id, mate.id, qid]);
const info = PAPERS.find((p) => p.source === 'igcse-paper1.json');
const { rows: [{ subject_id: igcse }] } = await db.query('SELECT subject_id FROM papers WHERE number = $1', [info.number]);
await upsertBank(db, { ...info, prefix: info.examPrefix || '', subjectId: igcse }, { ...seeds[0], items: [question] });
r = (await db.query('SELECT marks, awarded, first_mark, ticked FROM attempts WHERE question_id = $1 AND user_id = ANY($2) ORDER BY user_id', [qid, [pupil.id, mate.id]])).rows;
check('1 of 6 becomes 1 of 2', r[0].marks === 2 && r[0].awarded === 1 && r[0].first_mark === 1, r);
check('a tick stays with its point', r[0].ticked.join() === '0', r);
check('a mark above the new maximum becomes the maximum', r[1].marks === 2 && r[1].awarded === 2 && r[1].first_mark === null, r);
r = (await db.query('SELECT mark, ai_mark FROM mock_answers WHERE assignment_id = $1 ORDER BY student_id', [work])).rows;
check('an answer nobody marked stays without a mark', r[0].mark === null && r[0].ai_mark === null, r);
check('mock exam marks are corrected too', r[1].mark === 2 && r[1].ai_mark === 2, r);
await db.query('DELETE FROM assignments WHERE id = $1', [work]);

await call('DELETE', '/admin/ai/claude', undefined, boss);
await db.query('DELETE FROM users WHERE id = ANY($1)', [[pupil, mate, outsider, teacher, other, admin, boss].map((u) => u.id)]);
await db.end(); claude.close();
console.log(fails ? `\n${fails} failed` : '\nAll good');
process.exit(fails ? 1 : 0);
