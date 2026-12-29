// Loads the Business and Economics questions and all notes and flashcards (see src/content.js). The server does this
// itself at every start; use this to do it by hand:  npm run seed:content
import fs from 'node:fs';
import 'dotenv/config';
import { run } from './lib/run.js';

run(async () => {
  const { pool } = await import('../src/db.js');
  const { loadContent } = await import('../src/content.js');
  await pool.query(fs.readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  const loaded = await loadContent(pool);
  console.log(loaded.length ? `Loaded: ${loaded.join(', ')}` : 'Everything was already up to date.');
  await pool.end();
});
