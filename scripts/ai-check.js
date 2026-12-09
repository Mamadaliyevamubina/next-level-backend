// Checks that AI marking works with the keys in .env (or the host's environment): marks one sample answer.
//
//   npm run ai:check
//
// It prints which providers are set up and what the first working one said. Keys are never printed.
import 'dotenv/config';
import { aiStatus, markAnswer } from '../src/ai.js';

const status = aiStatus();
console.log('Providers set up (in the order they are tried):', status.providers.join(', ') || 'none');
if (!status.enabled) {
  console.log('No key found. Add GEMINI_API_KEY or GROQ_API_KEY to .env (or to the environment on Coolify) and run this again.');
  process.exit(1);
}

const question = {
  id: 'ai-check', marks: 2, answer_type: 'text', label: '1(a)', exam_label: 'Sample', subject_name: 'Business (9609)',
  prompt: 'Define the term fixed cost.', context_note: '', max_note: '', rejects: [], final_answer: '', figures: [], answer_figures: [],
  criteria: [
    { point: 'A cost that does not vary with the level of output (1)' },
    { point: 'Fixed costs stay the same in the short run, e.g. rent (1)' },
  ],
};
const answer = 'A fixed cost is a cost that stays the same however much the business produces, for example rent.';
try {
  const r = await markAnswer(question, answer);
  console.log(`Marked ${r.mark}/${question.marks}; scheme points earned: ${r.ticked.map((i) => i + 1).join(', ') || 'none'}`);
  console.log('Teacher feedback:', r.feedback);
  console.log('Student hint:', r.hint);
  console.log(r.mark >= 1 ? 'AI marking works.' : 'The AI replied, but gave a surprisingly low mark: check the model name.');
} catch (err) {
  console.error('AI marking failed:', err.message);
  process.exit(1);
}
