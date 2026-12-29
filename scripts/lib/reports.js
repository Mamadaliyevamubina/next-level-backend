// Examiner reports: replaces the reports of the exam papers in this file, and only those that exist in the database.
export async function upsertReports(client, reports) {
  const { rows } = await client.query('SELECT code FROM exam_papers');
  const known = new Set(rows.map((r) => r.code));
  const list = Object.entries(reports).filter(([code]) => known.has(code));
  const col = (fn) => list.map(fn);
  const codes = col(([c]) => c);
  await client.query('DELETE FROM examiner_reports WHERE exam_code = ANY($1)', [codes]);
  await client.query(
    `INSERT INTO examiner_reports (exam_code, title, key_messages, general, url)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])`,
    [codes, col(([, r]) => r.title || ''), col(([, r]) => r.key_messages || ''), col(([, r]) => r.general || ''), col(([, r]) => r.url || '')],
  );
  const comments = list.flatMap(([code, r]) => Object.entries(r.questions || {}).map(([label, text]) => [code, label, text]));
  await client.query(
    `INSERT INTO examiner_comments (exam_code, label, comment)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[])`,
    [comments.map((c) => c[0]), comments.map((c) => c[1]), comments.map((c) => c[2])],
  );
  return { papers: list.length, comments: comments.length };
}
