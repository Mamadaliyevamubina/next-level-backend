// SQL for queries with assignment_students as `ast` and assignments as `a`.
// True for the teacher who set the work and for the student's own teacher of its subject. No admin rights are needed.
export const IS_THEIR_TEACHER = (user) => `(a.teacher_id = ${user} OR EXISTS (
  SELECT 1 FROM student_subjects ss
   WHERE ss.student_id = ast.student_id AND ss.teacher_id = ${user} AND ss.subject_id IN (
     SELECT p.subject_id FROM assignment_questions aq JOIN questions q ON q.id = aq.question_id JOIN papers p ON p.number = q.paper
      WHERE aq.assignment_id = a.id)))`;
