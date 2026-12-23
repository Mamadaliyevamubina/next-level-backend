// Loads the revision notes in seed/*-notes.json into the database. Safe to run again, and safe on the live
// database: it only adds or refreshes notes, and never touches a note a teacher edited on the site.
//
//   npm run seed:notes
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import 'dotenv/config';
import { upsertCards, upsertNotes } from './notes-lib.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const seedDir = path.resolve(here, '../seed');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set.');

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query(fs.readFileSync(path.join(here, '../db/schema.sql'), 'utf8'));
  for (const file of fs.readdirSync(seedDir).filter((f) => f.endsWith('-notes.json'))) {
    const data = JSON.parse(fs.readFileSync(path.join(seedDir, file), 'utf8'));
    const { total, written } = await upsertNotes(client, data.subject_code, data.notes);
    console.log(`${file}: ${total} notes (${written} added or refreshed, ${total - written} edited by a teacher and kept)`);
  }
  for (const file of fs.readdirSync(seedDir).filter((f) => f.endsWith('-cards.json'))) {
    const data = JSON.parse(fs.readFileSync(path.join(seedDir, file), 'utf8'));
    console.log(`${file}: ${await upsertCards(client, data.subject_code, data.cards)} flashcards`);
  }
} finally {
  await client.end();
}
