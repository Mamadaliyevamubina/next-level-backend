// Has a student finished an assignment? Only when it is handed in, every question has an answer, and they were not
// disqualified. SQL for queries that have assignment_students as `ast` and assignments as `a`.

// How many of the assignment's questions the student has answered. Mock exams keep their answers in mock_answers.
export const COMPLETED = `(SELECT count(*)::int FROM assignment_questions aq
   WHERE aq.assignment_id = a.id AND CASE WHEN a.kind = 'mock'
     THEN EXISTS (SELECT 1 FROM mock_answers m WHERE m.assignment_id = a.id AND m.student_id = ast.student_id AND m.question_id = aq.question_id AND btrim(m.answer) <> '')
     ELSE EXISTS (SELECT 1 FROM attempts t WHERE t.assignment_id = a.id AND t.user_id = ast.student_id AND t.question_id = aq.question_id) END)`;

export const FINISHED = `(ast.submitted_at IS NOT NULL AND ast.disqualified_at IS NULL
   AND ${COMPLETED} >= (SELECT count(*) FROM assignment_questions WHERE assignment_id = a.id))`;
