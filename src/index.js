import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import authRoutes from './routes/auth.js';
import catalogRoutes from './routes/catalog.js';
import accountRoutes from './routes/account.js';
import teacherRoutes from './routes/teacher.js';
import teacherAssignmentRoutes from './routes/teacherAssignments.js';
import assignmentRoutes from './routes/assignments.js';
import adminRoutes from './routes/admin.js';
import rosterRoutes from './routes/roster.js';
import requestRoutes, { approvedRequests } from './routes/requests.js';
import statisticsRoutes from './routes/statistics.js';
import notificationRoutes from './routes/notifications.js';
import aiRoutes from './routes/ai.js';
import practiceRoutes from './routes/practice.js';
import leaderboardRoutes from './routes/leaderboard.js';
import arenaRoutes from './routes/arena.js';
import uploadRoutes, { uploadPictures } from './routes/uploads.js';
import classesRoutes from './routes/classes.js';
import chatRoutes from './routes/chat.js';
import { pool } from './db.js';
import { limitPerAddress } from './security.js';
import { markWaiting } from './attempts.js';
import { cleanUp } from './sessions.js';
import { loadContent } from './content.js';
import { aiStatus } from './ai.js';
import { loadKeys } from './aiKeys.js';
import { runBot } from './telegram.js';
import noteRoutes from './routes/notes.js';
import noteUploadRoutes from './routes/noteUploads.js';
import cardRoutes from './routes/cards.js';
import profileRoutes from './routes/profile.js';
import physicsGroupRoutes from './routes/physicsGroup.js';
import quizRoutes, { teacherQuizzes } from './routes/quiz.js';
import testRoutes, { teacherTests } from './routes/classTests.js';

// Only these browser origins may call the API. The live site is always allowed, and so is the Vite dev server
// while developing;
// CORS_ORIGINS (comma-separated, in .env or on the host) adds more, e.g. a preview address.
// Without this the browser blocks every sign-in and sign-up from the site, which looks like "cannot be reached".
const DEFAULT_ORIGINS = ['https://next-level.uz', 'https://www.next-level.uz'];
const DEV_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173']; // only when the server runs on this computer too
const corsOrigins = [...new Set([
  ...DEFAULT_ORIGINS,
  ...(process.env.CORS_ORIGINS || '').split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean),
])];

// Turns database connection and setup errors into a message that says what to do.
function databaseProblem(err) {
  const codes = [err.code, ...(err.errors || []).map((e) => e.code)];
  if (codes.includes('ECONNREFUSED') || codes.includes('ENOTFOUND') || codes.includes('ETIMEDOUT')) {
    return 'The database is not running. Start PostgreSQL, then try again.';
  }
  if (err.code === '3D000') return 'The database does not exist yet. Run "npm run db:setup" in next-level-backend.';
  if (err.code === '28P01' || err.code === '28000') return 'The database rejected the password. Check DATABASE_URL in next-level-backend/.env.';
  if (err.code === '42P01' || err.code === '42703') return 'The database is out of date. Run "npm run db:setup" in next-level-backend.';
  if (err.code === '57P01' || err.code === '57P03') return 'The database is restarting. Try again in a moment.';
  return null;
}

const app = express();
app.disable('x-powered-by');

// True when the server and the browser are on the same computer: a developer, who may see what is wrong inside.
const isLocal = (req) => ['localhost', '127.0.0.1'].includes(req.hostname) && !req.get('x-forwarded-for') && !req.get('cf-connecting-ip');

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    // Browsers ignore this on plain http, so it does no harm on localhost.
    'Strict-Transport-Security': 'max-age=31536000',
  });
  // Answers hold personal data and marks: never kept by a browser or a proxy, and never shown as a page.
  if (req.path.startsWith('/api')) {
    res.set({ 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" });
  }
  next();
});
app.use(cors((req, done) => done(null, { origin: isLocal(req) ? [...corsOrigins, ...DEV_ORIGINS] : corsOrigins, maxAge: 600 })));
// A whole school shares one address, so this only stops floods.
app.use('/api', limitPerAddress(3000, 1, 'Too many requests from this network. Wait a minute, then try again.'));
app.use(['/api/teacher/uploads', '/api/note-uploads'], express.json({ limit: '1mb' })); // the text of a whole exam paper or notebook
app.use(['/api/questions', '/api/assignments'], express.json({ limit: '400kb' })); // an answer with a drawing
app.use(express.json({ limit: '200kb' }));

// Shows from outside which version is running. Change it with a release the website has to wait for.
const VERSION = '2027-01-02 Physics notes and tour';
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1 FROM users LIMIT 1');
    res.json({ ok: true, version: VERSION, database: 'connected', ai: aiStatus() });
  } catch (err) {
    console.error('Health check:', databaseProblem(err) || err.message);
    res.status(503).json({ ok: false, database: isLocal(req) ? databaseProblem(err) || err.message || err.code : 'not connected' });
  }
});

// Public: course list for the home page (no login needed).
app.use('/api/catalog', catalogRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/account', accountRoutes);
app.use('/api/teacher/assignments', teacherAssignmentRoutes);
app.use('/api/teacher/uploads', uploadRoutes);
app.use('/api/teacher/statistics', statisticsRoutes);
app.use('/api/uploads', uploadPictures);
app.use('/api/teacher/quizzes', teacherQuizzes);
app.use('/api/quiz', quizRoutes);
app.use('/api/teacher/tests', teacherTests);
app.use('/api/tests', testRoutes);
app.use('/api/teacher', teacherRoutes);
app.use('/api/assignments', assignmentRoutes);
app.use('/api/admin/roster', rosterRoutes);
app.use('/api/admin/requests', requestRoutes);
app.use('/api/approved-requests', approvedRequests);
app.use('/api/notifications', notificationRoutes);
app.use('/api/admin/ai', aiRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/leaderboard', leaderboardRoutes);
app.use('/api/arena', arenaRoutes);
app.use('/api/classes', classesRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/notes', noteRoutes);
app.use('/api/note-uploads', noteUploadRoutes);
app.use('/api/cards', cardRoutes);
app.use('/api/profiles', profileRoutes);
app.use('/api/physics-group', physicsGroupRoutes);
// Practice routes need an approved account. Only their own paths reach them, so a mistyped
// address gets "Not found." below instead of "Please log in.".
const PRACTICE_PATH = /^\/(papers|questions|bookmarks|stats|next-steps|progress)(\/|$)/;
app.use('/api', (req, res, next) => (PRACTICE_PATH.test(req.path) ? practiceRoutes(req, res, next) : next()));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

// The website itself: when the React app has been built (npm run build in 9618-practice/client), this server
// serves it too, so the site and the API share one address and need no CORS or VITE_API_URL.
// Every other address gets index.html, so refreshing a page such as /paper/1 still works.
// Set CLIENT_DIST if the build is somewhere else on the server.
const here = path.dirname(fileURLToPath(import.meta.url));
const clientDist = path.resolve(process.env.CLIENT_DIST || path.join(here, '../../9618-practice/client/dist'));
const clientIndex = path.join(clientDist, 'index.html');
if (fs.existsSync(clientIndex)) {
  app.use(express.static(clientDist, { index: false, maxAge: '1h' }));
  app.get(/^\/(?!api(\/|$)).*/, (req, res, next) => {
    // Missing images and files are a 404, not the app.
    if (path.extname(req.path) && !req.path.endsWith('.html')) return next();
    res.sendFile(clientIndex);
  });
  console.log(`Serving the website from ${clientDist}`);
} else {
  app.get('/', (req, res) => res.type('text').send(`API is running. The website is not built yet: run "npm run build" in 9618-practice/client, or set CLIENT_DIST (looked in ${clientDist}).`));
}

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.status === 409) return res.status(409).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'The request was not valid JSON.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That is too much text to send at once.' });
  const dbProblem = databaseProblem(err);
  if (dbProblem) {
    console.error(`Database problem: ${dbProblem} (${err.code || err.message})`);
    return res.status(503).json({ error: isLocal(req) ? dbProblem : 'Next Level is having a problem. Try again in a few minutes.', code: 'database' });
  }
  // 23505 = a value that must be unique already exists (two people registering the same name at once).
  if (err.code === '23505') return res.status(409).json({ error: 'That already exists. Choose a different one and try again.' });
  // 22P02 / 22003 / 22007 / 22008 = a number, id or date the database cannot read;
  // 22021 / 22P05 = text with a character the database cannot store (such as a NUL byte).
  if (['22P02', '22003', '22007', '22008', '22021', '22P05'].includes(err.code)) return res.status(400).json({ error: 'That request was not valid.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
});

// Bring the database up to date on every start (db/schema.sql is safe to run again), so a redeploy is enough
// after the schema changes. Set AUTO_MIGRATE=false to skip it and run "npm run db:migrate" yourself.
async function migrate() {
  if (process.env.AUTO_MIGRATE === 'false') return;
  try {
    await pool.query(fs.readFileSync(path.join(here, '../db/schema.sql'), 'utf8'));
    console.log('Database schema is up to date');
  } catch (err) {
    console.error(`Could not update the database schema: ${databaseProblem(err) || err.message}`);
  }
}

// New or changed questions, notes and flashcards. This runs after the server has started, so a slow load never keeps
// the site offline. Set AUTO_CONTENT=false to skip it.
async function addContent() {
  if (process.env.AUTO_MIGRATE === 'false' || process.env.AUTO_CONTENT === 'false') return;
  try {
    const loaded = await loadContent(pool);
    console.log(loaded.length ? `Loaded ${loaded.join(', ')}` : 'Questions and notes are up to date');
  } catch (err) {
    console.error(`Could not load the new questions and notes: ${databaseProblem(err) || err.message}`);
  }
}

if ((process.env.JWT_SECRET || '').length < 32) console.warn('JWT_SECRET is missing or short. Use 32 or more random characters: it protects the saved AI keys and the bot token.');

const port = Number(process.env.PORT) || 4000;
migrate().then(loadKeys).catch((err) => console.error('AI keys not loaded:', err.message)).finally(() => app.listen(port, () => {
  console.log(`API running on http://localhost:${port}`);
  addContent();
  const tidy = () => cleanUp().catch((err) => console.error('Clean-up:', err.message));
  tidy();
  setInterval(tidy, 6 * 3600 * 1000).unref();
  setInterval(markWaiting, (Number(process.env.WAITING_SECONDS) || 180) * 1000).unref();
  if (process.env.TELEGRAM_BOT !== 'false') runBot(); // website requests; does nothing until a bot is connected
}));
