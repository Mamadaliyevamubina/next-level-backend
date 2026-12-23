// Loads revision notes into the notes table. Adds new notes and refreshes untouched ones; a note that a
// teacher has edited on the site (updated_by is set) is left alone.
export async function upsertNotes(client, subjectCode, notes) {
  const found = await client.query('SELECT id FROM subjects WHERE code = $1', [subjectCode]);
  if (!found.rowCount) throw new Error(`Subject ${subjectCode} does not exist yet. Load its questions first.`);
  const subjectId = found.rows[0].id;
  let written = 0;
  for (const n of notes) {
    if (!n.title || typeof n.chapter !== 'number') throw new Error(`A note has no title or chapter: ${JSON.stringify(n).slice(0, 80)}`);
    const r = await client.query(
      `INSERT INTO notes (subject_id, chapter, code, title, summary, body) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (subject_id, chapter) DO UPDATE
         SET code = EXCLUDED.code, title = EXCLUDED.title, summary = EXCLUDED.summary, body = EXCLUDED.body, updated_at = now()
       WHERE notes.updated_by IS NULL`,
      [subjectId, n.chapter, n.code || '', n.title, n.summary || '', n.body || ''],
    );
    written += r.rowCount;
  }
  return { total: notes.length, written };
}

// Flashcards: new cards are added; existing ones (same subject, topic and front) get their back refreshed.
export async function upsertCards(client, subjectCode, cards) {
  const found = await client.query('SELECT id FROM subjects WHERE code = $1', [subjectCode]);
  if (!found.rowCount) throw new Error(`Subject ${subjectCode} does not exist yet. Load its questions first.`);
  for (const c of cards) {
    if (!c.front || !c.back || typeof c.chapter !== 'number') throw new Error(`A card is incomplete: ${JSON.stringify(c).slice(0, 80)}`);
    await client.query(
      `INSERT INTO cards (subject_id, chapter, front, back) VALUES ($1,$2,$3,$4)
       ON CONFLICT (subject_id, chapter, front) DO UPDATE SET back = EXCLUDED.back`,
      [found.rows[0].id, c.chapter, c.front, c.back],
    );
  }
  return cards.length;
}
