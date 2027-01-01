import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { upsertBank } from '../scripts/lib/bank.js';
import { upsertCards, upsertNotes } from '../scripts/lib/notes.js';
import { upsertReports } from '../scripts/lib/reports.js';
import { gradeTenToALevel } from './gradeTen.js';
import { PAPERS as SETUP_PAPERS } from './papers.js';

// Business, Economics, Physics, IGCSE Mathematics, and every subject's notes and flashcards. The server loads them itself when it starts, but
// only the files that changed since the last start (content_files remembers each file's fingerprint), so publishing
// new questions or notes needs no command on the server. "npm run seed:content" does the same by hand.
// It only adds or refreshes rows: it never deletes, never touches students' work, and leaves notes that a teacher
// edited on the site as they are. The other subjects' questions (src/papers.js) are first loaded by scripts/setup-db.js;
// once a subject is there, changes to its files are loaded here too.
const seedDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../seed');

// allGrades: this AS Level subject is also taught in grade 9.
// Mathematics (9709) has no questions yet: teachers can use it for classes and for their own questions.
const SUBJECTS = {
  9609: { name: 'Business (9609)', allGrades: true },
  9708: { name: 'Economics (9708)', allGrades: true },
  '0610': { name: 'Biology IGCSE (0610)', allGrades: false },
  '0625': { name: 'Physics IGCSE (0625)', allGrades: false },
  '0580': { name: 'Mathematics IGCSE (0580)', allGrades: false },
  9702: { name: 'Physics (9702)', allGrades: false },
  9709: { name: 'Mathematics (9709)', allGrades: false },
};
const PAPERS = [
  { number: 61, subject: '9609', prefix: 'bu-', label: 'Business Paper 1', title: 'Business Concepts 1', description: 'AS Level Business: short answers and essays from Cambridge papers, 2021 to 2026.', source: 'business-paper1.json' },
  { number: 62, subject: '9609', prefix: 'bu-', label: 'Business Paper 2', title: 'Business Concepts 2', description: 'AS Level Business: data response questions, each with its case study.', source: 'business-paper2.json' },
  { number: 63, subject: '9609', prefix: 'bu-', label: 'Business Topic practice', title: 'Topic practice', description: 'Quick school-made questions on each topic: multiple choice and calculations.', source: 'business-practice.json' },
  { number: 71, subject: '9708', prefix: 'ec-', label: 'Economics Paper 1', title: 'Multiple Choice', description: 'AS Level Economics: 30 multiple-choice questions per paper, marked at once.', source: 'economics-paper1.json' },
  { number: 72, subject: '9708', prefix: 'ec-', label: 'Economics Paper 2', title: 'Data Response and Essays', description: 'AS Level Economics: data response questions and essays from Cambridge papers.', source: 'economics-paper2.json' },
  { number: 56, subject: '0610', prefix: 'bi-', label: 'Biology Paper 2', title: 'Multiple Choice (Extended)', description: 'IGCSE Biology: 40 multiple-choice questions per paper across the whole syllabus.', source: 'biology-paper2.json' },
  { number: 57, subject: '0610', prefix: 'bi-', label: 'Biology Paper 4', title: 'Theory (Extended)', description: 'IGCSE Biology structured questions: explanations, diagrams, data and genetics.', source: 'biology-paper4.json' },
  { number: 32, subject: '0625', prefix: 'ph-', label: 'Physics Paper 2', title: 'Multiple Choice (Extended)', description: 'IGCSE Physics: 40 multiple-choice questions per paper across the whole syllabus.', source: 'physics-paper2.json' },
  { number: 34, subject: '0625', prefix: 'ph-', label: 'Physics Paper 4', title: 'Theory (Extended)', description: 'IGCSE Physics structured questions: explanations and calculations with working, number and unit.', source: 'physics-paper4.json' },
  { number: 35, subject: '9702', prefix: 'ap-', label: 'A Level Physics Paper 1', title: 'Multiple Choice (AS)', description: 'AS Level Physics: 40 multiple-choice questions per paper, marked at once.', source: 'physics-alevel-paper1.json' },
  { number: 36, subject: '9702', prefix: 'ap-', label: 'A Level Physics Paper 2', title: 'AS Level Structured Questions', description: 'AS Level Physics: explanations and calculations with working, number and unit.', source: 'physics-alevel-paper2.json' },
  { number: 37, subject: '9702', prefix: 'ap-', label: 'A Level Physics Paper 4', title: 'A Level Structured Questions', description: 'A Level Physics, second year: explanations and calculations with working, number and unit.', source: 'physics-alevel-paper4.json' },
  { number: 82, subject: '0580', prefix: 'ma-', label: 'Mathematics Paper 2', title: 'Short questions (Extended)', description: 'IGCSE Mathematics: short questions across the whole Extended syllabus, 2023 to 2025.', source: 'maths-paper2.json' },
  { number: 84, subject: '0580', prefix: 'ma-', label: 'Mathematics Paper 4', title: 'Structured questions (Extended)', description: 'IGCSE Mathematics: longer questions in parts, with a box for the working and the final answer, 2023 to 2025.', source: 'maths-paper4.json' },
];
// Examiner reports for Business and Economics.
const REPORTS = 'as-examiner-reports.json';
// Change this when the loading itself changes, so that every file is loaded once more.
const VERSION = 1;

function checkBank(info, bank) {
  const ids = new Set();
  for (const q of bank.items) {
    if (ids.has(q.id)) throw new Error(`${info.source}: ${q.id} is there twice`);
    ids.add(q.id);
    if (!bank.chapters[q.chapter]) throw new Error(`${info.source}: ${q.id} has unknown chapter ${q.chapter}`);
    if (!q.prompt || !q.criteria?.length) throw new Error(`${info.source}: ${q.id} has no question or mark scheme`);
  }
}

// Loads what changed, all or nothing. Returns the names of the files it loaded.
export async function loadContent(pool) {
  const files = [
    ...PAPERS.map((p) => p.source),
    ...SETUP_PAPERS.map((p) => p.source),
    REPORTS, // after the papers they are about
    ...fs.readdirSync(seedDir).filter((f) => /-(notes|cards)\.json$/.test(f)).sort((a, b) => b.localeCompare(a)), // notes first
  ];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('next-level-content'))"); // two servers starting together take turns
    const known = new Map((await client.query('SELECT name, hash FROM content_files')).rows.map((r) => [r.name, r.hash]));
    const subjectIds = {};
    for (const [code, s] of Object.entries(SUBJECTS)) {
      const { rows } = await client.query(
        `INSERT INTO subjects (code, name, all_grades) VALUES ($1, $2, $3)
         ON CONFLICT (code) DO UPDATE SET all_grades = subjects.all_grades OR EXCLUDED.all_grades RETURNING id`, [code, s.name, s.allGrades]);
      subjectIds[code] = rows[0].id;
    }
    const loaded = [];
    for (const name of files) {
      const text = fs.readFileSync(path.join(seedDir, name), 'utf8');
      const hash = crypto.createHash('sha256').update(`${VERSION}\n${text}`).digest('hex');
      if (known.get(name) === hash) continue;
      const data = JSON.parse(text);
      const info = PAPERS.find((p) => p.source === name);
      const setup = SETUP_PAPERS.find((p) => p.source === name);
      if (info) {
        checkBank(info, data);
        await upsertBank(client, { ...info, subjectId: subjectIds[info.subject] }, data);
      } else if (setup) {
        // The subject and its papers come from setup-db.js: without them this is a new database that still needs it.
        const { rows: [paper] } = await client.query('SELECT p.subject_id FROM papers p JOIN subjects s ON s.id = p.subject_id WHERE p.number = $1 AND s.code = $2', [setup.number, setup.subject]);
        if (!paper) continue;
        checkBank(setup, data);
        await upsertBank(client, { ...setup, prefix: setup.examPrefix || '', subjectId: paper.subject_id }, data);
      } else if (name === REPORTS) {
        await upsertReports(client, data);
      } else {
        // Chemistry cards wait until the Chemistry questions have been loaded.
        if (!(await client.query('SELECT 1 FROM subjects WHERE code = $1', [data.subject_code])).rowCount) continue;
        if (data.notes) await upsertNotes(client, data.subject_code, data.notes);
        else await upsertCards(client, data.subject_code, data.cards);
      }
      await client.query(
        `INSERT INTO content_files (name, hash) VALUES ($1, $2)
         ON CONFLICT (name) DO UPDATE SET hash = EXCLUDED.hash, loaded_at = now()`, [name, hash]);
      loaded.push(name);
    }
    const moved = await gradeTenToALevel(client);
    if (moved) loaded.push(moved);
    await client.query('COMMIT');
    return loaded;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
