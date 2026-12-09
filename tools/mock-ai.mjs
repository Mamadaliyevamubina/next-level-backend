// A tiny OpenAI-compatible server for testing ai.js without a real key.
// The model name in the request picks the behaviour: ok, fence, junk, rate (429), daily (429 quota), down (500), auth (401), bad400 (400 unless plain).
import http from 'node:http';
const log = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.url === '/log') { res.end(JSON.stringify(log)); return; }
    const j = JSON.parse(body || '{}');
    log.push({ url: req.url, model: j.model, auth: req.headers.authorization, keys: Object.keys(j), json: !!j.response_format, effort: j.reasoning_effort });
    const reply = (content) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] })); };
    const out = JSON.stringify({ points: [1, 2, 99], mark: 5, teacher_feedback: 'Made two points.', student_hint: 'Think about cause and effect.' });
    switch (j.model) {
      case 'ok': return reply(out);
      case 'fence': return reply('Here you go:\n```json\n' + out + '\n```');
      case 'junk': return reply('I cannot do that');
      case 'rate': res.statusCode = 429; res.setHeader('Retry-After', '2'); return res.end('{"error":"rate"}');
      case 'daily': res.statusCode = 429; return res.end('{"error":"Quota exceeded: requests per day"}');
      case 'down': res.statusCode = 500; return res.end('oops');
      case 'auth': res.statusCode = 401; return res.end('bad key');
      case 'bad400': if (j.response_format || j.reasoning_effort) { res.statusCode = 400; return res.end('unsupported parameter'); } return reply(out);
      default: return reply(out);
    }
  });
});
server.listen(Number(process.argv[2]) || 4999, '127.0.0.1', () => console.log('mock ai up'));
