// Grade 10 used to take IGCSE and now takes A Level. Once, this moves the existing grade 10 classes and students to the
// A Level subject of the same name, with the same teacher. Classes keep their students, chat and places, and homework,
// answers and scores stay as they are. Teachers keep their IGCSE subject too, for grade 9.
const NAME = 'grade-10-a-level';
const PAIRS = [['0478', '9618'], ['0620', '9701'], ['0610', '9700'], ['0625', '9702'], ['0580', '9709']];

// Runs inside the caller's transaction. Returns what it did in words, or null when there was nothing to do.
export async function gradeTenToALevel(client) {
  if ((await client.query('SELECT 1 FROM content_files WHERE name = $1', [NAME])).rowCount) return null;
  const { rows } = await client.query('SELECT id, code FROM subjects WHERE code = ANY($1)', [PAIRS.flat()]);
  const idOf = Object.fromEntries(rows.map((s) => [s.code, s.id]));
  if (PAIRS.some(([, to]) => !idOf[to])) return null; // a new database that has no A Level subjects yet: try at the next start
  let classes = 0;
  let places = 0;
  for (const [from, to] of PAIRS) {
    if (!idOf[from]) continue;
    const ids = [idOf[from], idOf[to]];
    await client.query(
      `INSERT INTO teacher_subjects (teacher_id, subject_id)
       SELECT teacher_id, $2::int FROM classes WHERE grade = 10 AND subject_id = $1 AND teacher_id IS NOT NULL
        UNION SELECT ss.teacher_id, $2::int FROM student_subjects ss JOIN users u ON u.id = ss.student_id
               WHERE u.grade = 10 AND ss.subject_id = $1 AND ss.teacher_id IS NOT NULL
       ON CONFLICT DO NOTHING`, ids);
    // A class or student that already has the A Level subject is left alone.
    classes += (await client.query(
      `UPDATE classes c SET subject_id = $2 WHERE grade = 10 AND subject_id = $1
          AND NOT EXISTS (SELECT 1 FROM classes x WHERE lower(x.name) = lower(c.name) AND x.subject_id = $2)`, ids)).rowCount;
    places += (await client.query(
      `UPDATE student_subjects ss SET subject_id = $2 FROM users u WHERE u.id = ss.student_id AND u.grade = 10 AND ss.subject_id = $1
          AND NOT EXISTS (SELECT 1 FROM student_subjects x WHERE x.student_id = ss.student_id AND x.subject_id = $2)`, ids)).rowCount;
    await client.query("UPDATE users SET subject_id = $2 WHERE role = 'student' AND grade = 10 AND subject_id = $1", ids);
  }
  await client.query("INSERT INTO content_files (name, hash) VALUES ($1, 'done')", [NAME]);
  return `grade 10 to A Level (${classes} classes, ${places} student subjects)`;
}
