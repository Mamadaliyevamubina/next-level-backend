// Adds Business 9609 (AS Level) to an existing database: the subject, its papers, chapters and questions.
// Safe to run again and safe on the live database: it only inserts or updates Business rows (subject 9609,
// papers 61 and 63, their chapters and questions). It never deletes anything and never touches users,
// attempts, assignments or any other subject.
//
//   npm run seed:business
//
// Needs DATABASE_URL (from .env, or the environment on Coolify). The data comes from seed/business-*.json,
// built by tools/build_business_seed.py.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import 'dotenv/config';
import { upsertBank } from './lib/bank.js';
import { upsertCards, upsertNotes } from './lib/notes.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const seedDir = path.resolve(here, '../seed');

const SUBJECT = { code: '9609', name: 'Business (9609)' };
// Paper 2 (number 62) is left out on purpose: its questions need the case study text, which is not in the bank yet.
const PAPERS = [
  { number: 61, label: 'Business Paper 1', title: 'Business Concepts 1', description: 'AS Level Business: short-answer questions and essays on all five units, from Cambridge past papers 2023–2026.', source: 'business-paper1.json' },
  { number: 63, label: 'Business Topic practice', title: 'Topic practice', description: 'Quick school-made questions on each topic: multiple choice and calculations.', source: 'business-practice.json' },
];

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set.');

// Check every bank before touching the database.
const banks = PAPERS.map((info) => {
  const bank = JSON.parse(fs.readFileSync(path.join(seedDir, info.source), 'utf8'));
  const ids = new Set();
  for (const q of bank.items) {
    if (ids.has(q.id)) throw new Error(`${info.source}: duplicate question id ${q.id}`);
    ids.add(q.id);
    if (!bank.chapters[String(q.chapter)]) throw new Error(`${info.source}: ${q.id} has unknown chapter ${q.chapter}`);
    if (!q.prompt || !q.criteria?.length) throw new Error(`${info.source}: ${q.id} has no prompt or mark scheme`);
    if (info.number === 61 && !q.paper_code.startsWith('9609/')) throw new Error(`${info.source}: ${q.id} is not from a 9609 paper`);
  }
  return bank;
});

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query(fs.readFileSync(path.join(here, '../db/schema.sql'), 'utf8')); // safe: only creates what is missing
  await client.query('BEGIN');
  const { rows } = await client.query(
    `INSERT INTO subjects (code, name) VALUES ($1, $2)
     ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
    [SUBJECT.code, SUBJECT.name],
  );
  const subjectId = rows[0].id;
  for (const [i, info] of PAPERS.entries()) {
    const bank = banks[i];
    await upsertBank(client, { ...info, subjectId, prefix: 'bu-' }, bank);
    console.log(`${info.label}: ${bank.items.length} questions`);
  }
  const notesFile = path.join(seedDir, 'business-notes.json');
  if (fs.existsSync(notesFile)) {
    const data = JSON.parse(fs.readFileSync(notesFile, 'utf8'));
    const { total, written } = await upsertNotes(client, data.subject_code, data.notes);
    console.log(`Revision notes: ${total} (${written} added or refreshed)`);
  }
  const cardsFile = path.join(seedDir, 'business-cards.json');
  if (fs.existsSync(cardsFile)) {
    const data = JSON.parse(fs.readFileSync(cardsFile, 'utf8'));
    console.log(`Flashcards: ${await upsertCards(client, data.subject_code, data.cards)}`);
  }
  await client.query('COMMIT');
  console.log('Business 9609 is loaded. Nothing else in the database was changed.');
} catch (err) {
  await client.query('ROLLBACK').catch(() => {});
  throw err;
} finally {
  await client.end();
}
