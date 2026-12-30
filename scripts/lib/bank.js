// Adds one paper's question bank to the database, or refreshes it: the paper, its chapters, its exam sittings and
// its questions. Students' answers are never touched.
// info: { number, title, description, label, subjectId, prefix }; prefix goes before exam codes shared by two subjects.
export async function upsertBank(client, info, bank) {
  await client.query(
    `INSERT INTO papers (number, title, description, subject_id, label) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (number) DO UPDATE SET title = EXCLUDED.title, description = EXCLUDED.description,
       subject_id = EXCLUDED.subject_id, label = EXCLUDED.label`,
    [info.number, info.title, info.description, info.subjectId, info.label],
  );
  for (const [ch, name] of Object.entries(bank.chapters)) {
    await client.query(
      `INSERT INTO chapters (paper, number, name) VALUES ($1, $2, $3)
       ON CONFLICT (paper, number) DO UPDATE SET name = EXCLUDED.name`,
      [info.number, Number(ch), name],
    );
  }
  for (const [code, p] of Object.entries(bank.papers)) {
    await client.query(
      `INSERT INTO exam_papers (code, paper, label, qp_url, ms_url) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, qp_url = EXCLUDED.qp_url, ms_url = EXCLUDED.ms_url`,
      [info.prefix + code, info.number, p.code, p.qp?.startsWith('http') ? p.qp : '', p.ms?.startsWith('http') ? p.ms : ''],
    );
  }
  for (const q of bank.items) {
    const examCode = `${q.session}-${q.variant}`;
    await client.query(
      `INSERT INTO questions (id, paper, exam_code, session, variant, label, marks, chapter, subtopic, prompt,
                              context_note, answer_type, criteria, max_note, rejects, final_answer, confidence,
                              figures, answer_figures, context_text, answer_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
       ON CONFLICT (id) DO UPDATE SET
         paper = EXCLUDED.paper, exam_code = EXCLUDED.exam_code, session = EXCLUDED.session,
         variant = EXCLUDED.variant, label = EXCLUDED.label, marks = EXCLUDED.marks,
         chapter = EXCLUDED.chapter, subtopic = EXCLUDED.subtopic, prompt = EXCLUDED.prompt,
         context_note = EXCLUDED.context_note, answer_type = EXCLUDED.answer_type,
         criteria = EXCLUDED.criteria, max_note = EXCLUDED.max_note, rejects = EXCLUDED.rejects,
         final_answer = EXCLUDED.final_answer, confidence = EXCLUDED.confidence,
         figures = EXCLUDED.figures, answer_figures = EXCLUDED.answer_figures, context_text = EXCLUDED.context_text,
         answer_key = EXCLUDED.answer_key`,
      [
        q.id, info.number, bank.papers[examCode] ? info.prefix + examCode : null, q.session, q.variant, q.q, q.marks,
        q.chapter, q.subtopic || '', q.prompt, q.context_note || '', q.answer_type || 'text',
        JSON.stringify(q.criteria || []), q.max_note || '', JSON.stringify(q.rejects || []),
        q.final_answer || '', q.confidence || '',
        JSON.stringify(q.figures || []), JSON.stringify(q.answer_figures || []), q.context_text || '',
        q.answer_key ? JSON.stringify(q.answer_key) : null,
      ],
    );
  }
}
