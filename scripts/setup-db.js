// Creates the database (if missing), creates the tables, and loads the Computer Science, Chemistry and Biology questions from
// seed/ (the list is in src/papers.js). Business, Economics, notes and flashcards are loaded by src/content.js.
// Run with: npm run db:setup
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import 'dotenv/config';
import { upsertBank } from './lib/bank.js';
import { upsertReports } from './lib/reports.js';
import { run } from './lib/run.js';
import { PAPERS, SUBJECTS } from '../src/papers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const seedDir = path.resolve(here, '../seed');

// Every IGCSE question must come from a Cambridge (CAIE) paper of its own syllabus, e.g. 0620/42 for Chemistry.
function checkCambridgeSource(info, bank) {
  if (!info.examPrefix) return;
  for (const [code, p] of Object.entries(bank.papers)) {
    const fromCaie = p.code.startsWith(`${info.subject}/`)
      && [p.qp, p.ms].every((u) => /\/CAIE\//.test(u) && u.includes(`/${info.subject}_`));
    if (!fromCaie) throw new Error(`${info.source}: ${code} (${p.code}) is not a Cambridge ${info.subject} paper.`);
  }
  const bad = bank.items.find((q) => !q.paper_code.startsWith(`${info.subject}/`) || !bank.papers[`${q.session}-${q.variant}`]);
  if (bad) throw new Error(`${info.source}: question ${bad.id} is not from a Cambridge ${info.subject} paper.`);
}

// Every seed file has the shape { items, papers, skipped, chapters }.
function loadBank(source) {
  const bank = JSON.parse(fs.readFileSync(path.join(seedDir, source), 'utf8'));
  return { bank, chapters: bank.chapters };
}

async function ensureDatabase(url) {
  const target = new URL(url);
  const dbName = decodeURIComponent(target.pathname.slice(1));
  const admin = new URL(url);
  admin.pathname = '/postgres';
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
  if (!rowCount) {
    await client.query(`CREATE DATABASE "${dbName.replace(/"/g, '""')}"`);
    console.log(`Created database ${dbName}`);
  }
  await client.end();
}

// Cambridge examiner reports (seed/examiner-reports.json, built with tools/examiner in Next-Level).
async function loadExaminerReports(client) {
  const file = path.join(seedDir, 'examiner-reports.json');
  if (!fs.existsSync(file)) return;
  const { papers, comments } = await upsertReports(client, JSON.parse(fs.readFileSync(file, 'utf8')));
  console.log(`Examiner reports: ${papers} papers, ${comments} question comments`);
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env first.');

  // Read and check every question bank before touching the database.
  const banks = PAPERS.map((info) => {
    const loaded = loadBank(info.source);
    checkCambridgeSource(info, loaded.bank);
    return loaded;
  });
  console.log('Question banks checked: every IGCSE question is from a Cambridge (CAIE) paper of its syllabus');

  await ensureDatabase(url);
  const client = new pg.Client({ connectionString: url });
  await client.connect();

  await client.query(fs.readFileSync(path.join(here, '../db/schema.sql'), 'utf8'));
  console.log('Tables ready');

  await client.query('BEGIN');
  const subjectIds = {};
  for (const [code, name] of Object.entries(SUBJECTS)) {
    const { rows } = await client.query(
      `INSERT INTO subjects (code, name) VALUES ($1, $2)
       ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
      [code, name],
    );
    subjectIds[code] = rows[0].id;
  }
  let total = 0;
  for (const [i, info] of PAPERS.entries()) {
    const prefix = info.examPrefix || '';
    const { bank, chapters } = banks[i];

    await upsertBank(client, { ...info, prefix, subjectId: subjectIds[info.subject] }, { ...bank, chapters });
    total += bank.items.length;
    console.log(`${info.subject} ${info.label}: ${bank.items.length} questions`);
  }
  await loadExaminerReports(client);
  await client.query('COMMIT');
  await client.end();
  console.log(`Done. ${total} questions loaded.`);
}

run(main);
