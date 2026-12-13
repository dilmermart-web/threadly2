const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

app.set('trust proxy', 1);
app.use(express.json({ limit: '100kb' }));

// ---------- storage ----------
// With DATABASE_URL set (Postgres) data survives restarts. Without it, a local JSON file is used.
fs.mkdirSync(DATA_DIR, { recursive: true });
let pool = null;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 3 });
}

let db = { users: [], communities: [], posts: [], comments: [], sessions: {}, nextId: 1 };

async function loadDb() {
  if (pool) {
    await pool.query('CREATE TABLE IF NOT EXISTS store (id INT PRIMARY KEY, data JSONB NOT NULL)');
    const r = await pool.query('SELECT data FROM store WHERE id = 1');
    if (r.rows.length) db = { ...db, ...r.rows[0].data };
    console.log('Storage: Postgres');
  } else {
    if (fs.existsSync(DB_FILE)) {
      try {
        db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) };
      } catch (e) {
        console.error('Could not read db.json, starting fresh:', e.message);
      }
    }
    console.log('Storage: local file (data resets on Render free tier)');
  }
  if (!db.communities.length) {
    db.communities.push({ name: 'general', description: 'Talk about anything.', created: Date.now(), creator: null });
    save();
  }
}

async function doWrite() {
  const json = JSON.stringify(db);
  if (pool) {
    await pool.query(
      'INSERT INTO store (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data',
      [json]
    );
  } else {
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, json);
    fs.renameSync(tmp, DB_FILE);
  }
}
let chain = Promise.resolve();
const writeDb = () => (chain = chain.then(doWrite).catch((e) => console.error('Save failed:', e.message)));

let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    writeDb();
  }, 300);
}
async function flush() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  await writeDb();
}
process.on('SIGTERM', async () => { await flush(); process.exit(0); });
process.on('SIGINT', async () => { await flush(); process.exit(0); });
const newId = () => db.nextId++;

// ---------- helpers ----------
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}
function checkPassword(password, user) {
  const { hash } = hashPassword(password, user.salt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(user.hash, 'hex'));
}
function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > -1) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function str(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}
function fail(res, code, msg) {
  return res.status(code).json({ error: msg });
}

const hits = new Map();
function limiter(max, windowMs) {
  return (req, res, next) => {
    const key = req.ip + req.path;
    const now = Date.now();
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) return fail(res, 429, 'Too many requests, slow down a bit.');
    arr.push(now);
    hits.set(key, arr);
    next();
  };
}
setInterval(() => hits.clear(), 10 * 60 * 1000).unref();

app.use((req, res, next) => {
  const sid = parseCookies(req).sid;
  const uid = sid && db.sessions[sid];
  req.user = uid ? db.users.find((u) => u.id === uid) || null : null;
  next();
});
const needUser = (req, res, next) => (req.user ? next() : fail(res, 401, 'Please log in first.'));

function setSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[token] = userId;
  save();
  res.setHeader(
    'Set-Cookie',
    `sid=${token}; HttpOnly; Path=/; Max-Age=${60 * 60 * 24 * 30}; SameSite=Lax${req.secure ? '; Secure' : ''}`
  );
}

const score = (item) => Object.values(item.votes || {}).reduce((a, b) => a + b, 0);
const myVote = (item, user) => (user && item.votes && item.votes[user.id]) || 0;

function outPost(p, user) {
  return {
    id: p.id,
    community: p.community,
    title: p.title,
    body: p.body,
    author: p.author,
    created: p.created,
    score: score(p),
    myVote: myVote(p, user),
    commentCount: db.comments.filter((c) => c.postId === p.id && !c.deleted).length,
    mine: !!user && user.username === p.author,
  };
}
function outComment(c, user) {
  return {
    id: c.id,
    parentId: c.parentId,
    author: c.deleted ? null : c.author,
    body: c.deleted ? '' : c.body,
    deleted: !!c.deleted,
    created: c.created,
    score: score(c),
    myVote: myVote(c, user),
    mine: !!user && !c.deleted && user.username === c.author,
  };
}

// ---------- auth ----------
app.post('/api/register', limiter(10, 60000), (req, res) => {
  const username = str(req.body.username, 20);
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) return fail(res, 400, 'Username must be 3-20 letters, numbers or underscores.');
  if (password.length < 6 || password.length > 200) return fail(res, 400, 'Password must be at least 6 characters.');
  if (db.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) return fail(res, 400, 'That username is taken.');
  const { salt, hash } = hashPassword(password);
  const user = { id: newId(), username, salt, hash, created: Date.now() };
  db.users.push(user);
  setSession(req, res, user.id);
  res.json({ username });
});

app.post('/api/login', limiter(10, 60000), (req, res) => {
  const username = str(req.body.username, 20).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const user = db.users.find((u) => u.username.toLowerCase() === username);
  if (!user || !checkPassword(password, user)) return fail(res, 400, 'Wrong username or password.');
  setSession(req, res, user.id);
  res.json({ username: user.username });
});

app.post('/api/logout', (req, res) => {
  const sid = parseCookies(req).sid;
  if (sid) {
    delete db.sessions[sid];
    save();
  }
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax');
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => res.json({ user: req.user ? { username: req.user.username } : null }));

// ---------- communities ----------
app.get('/api/communities', (req, res) => {
  const list = db.communities.map((c) => ({
    name: c.name,
    description: c.description,
    posts: db.posts.filter((p) => p.community === c.name).length,
  }));
  list.sort((a, b) => b.posts - a.posts || a.name.localeCompare(b.name));
  res.json(list);
});

app.get('/api/communities/:name', (req, res) => {
  const c = db.communities.find((x) => x.name === req.params.name.toLowerCase());
  if (!c) return fail(res, 404, 'Community not found.');
  res.json({ name: c.name, description: c.description });
});

app.post('/api/communities', needUser, limiter(10, 60000), (req, res) => {
  const name = str(req.body.name, 21).toLowerCase();
  const description = str(req.body.description, 200);
  if (!/^[a-z0-9_]{3,21}$/.test(name)) return fail(res, 400, 'Community name must be 3-21 letters, numbers or underscores.');
  if (db.communities.some((c) => c.name === name)) return fail(res, 400, 'That community already exists.');
  db.communities.push({ name, description, created: Date.now(), creator: req.user.username });
  save();
  res.json({ name });
});

// ---------- posts ----------
app.get('/api/posts', (req, res) => {
  const community = str(req.query.community, 21).toLowerCase();
  const sort = ['hot', 'new', 'top'].includes(req.query.sort) ? req.query.sort : 'hot';
  let posts = db.posts.filter((p) => !community || p.community === community);
  const now = Date.now();
  const hot = (p) => score(p) / Math.pow((now - p.created) / 3600000 + 2, 1.5);
  if (sort === 'new') posts.sort((a, b) => b.created - a.created);
  else if (sort === 'top') posts.sort((a, b) => score(b) - score(a) || b.created - a.created);
  else posts.sort((a, b) => hot(b) - hot(a));
  res.json(posts.slice(0, 100).map((p) => outPost(p, req.user)));
});

app.get('/api/posts/:id', (req, res) => {
  const p = db.posts.find((x) => x.id === Number(req.params.id));
  if (!p) return fail(res, 404, 'Post not found.');
  const comments = db.comments.filter((c) => c.postId === p.id).map((c) => outComment(c, req.user));
  res.json({ post: outPost(p, req.user), comments });
});

app.post('/api/posts', needUser, limiter(15, 60000), (req, res) => {
  const community = str(req.body.community, 21).toLowerCase();
  const title = str(req.body.title, 300);
  const body = str(req.body.body, 10000);
  if (!db.communities.some((c) => c.name === community)) return fail(res, 400, 'Pick a community.');
  if (!title) return fail(res, 400, 'Your post needs a title.');
  const post = { id: newId(), community, title, body, author: req.user.username, created: Date.now(), votes: { [req.user.id]: 1 } };
  db.posts.push(post);
  save();
  res.json({ id: post.id });
});

app.delete('/api/posts/:id', needUser, (req, res) => {
  const id = Number(req.params.id);
  const p = db.posts.find((x) => x.id === id);
  if (!p) return fail(res, 404, 'Post not found.');
  if (p.author !== req.user.username) return fail(res, 403, 'You can only delete your own posts.');
  db.posts = db.posts.filter((x) => x.id !== id);
  db.comments = db.comments.filter((c) => c.postId !== id);
  save();
  res.json({ ok: true });
});

// ---------- comments ----------
app.post('/api/posts/:id/comments', needUser, limiter(30, 60000), (req, res) => {
  const p = db.posts.find((x) => x.id === Number(req.params.id));
  if (!p) return fail(res, 404, 'Post not found.');
  const body = str(req.body.body, 5000);
  if (!body) return fail(res, 400, 'Write something first.');
  let parentId = null;
  if (req.body.parentId != null) {
    const parent = db.comments.find((c) => c.id === Number(req.body.parentId) && c.postId === p.id);
    if (!parent) return fail(res, 400, 'The comment you replied to no longer exists.');
    parentId = parent.id;
  }
  const c = { id: newId(), postId: p.id, parentId, body, author: req.user.username, created: Date.now(), votes: { [req.user.id]: 1 } };
  db.comments.push(c);
  save();
  res.json({ id: c.id });
});

app.delete('/api/comments/:id', needUser, (req, res) => {
  const c = db.comments.find((x) => x.id === Number(req.params.id));
  if (!c) return fail(res, 404, 'Comment not found.');
  if (c.author !== req.user.username) return fail(res, 403, 'You can only delete your own comments.');
  c.deleted = true;
  c.body = '';
  save();
  res.json({ ok: true });
});

// ---------- voting ----------
app.post('/api/vote', needUser, limiter(120, 60000), (req, res) => {
  const { type, id } = req.body;
  const value = Number(req.body.value);
  if (![-1, 0, 1].includes(value)) return fail(res, 400, 'Bad vote.');
  const list = type === 'post' ? db.posts : type === 'comment' ? db.comments : null;
  if (!list) return fail(res, 400, 'Bad vote.');
  const item = list.find((x) => x.id === Number(id));
  if (!item || item.deleted) return fail(res, 404, 'Not found.');
  item.votes = item.votes || {};
  if (value === 0) delete item.votes[req.user.id];
  else item.votes[req.user.id] = value;
  save();
  res.json({ score: score(item), myVote: value });
});

// ---------- frontend ----------
app.use(express.static(path.join(__dirname, 'public')));
app.use('/api', (req, res) => fail(res, 404, 'Not found.'));
app.use((req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

loadDb()
  .then(() => app.listen(PORT, () => console.log(`Server running on port ${PORT}`)))
  .catch((e) => { console.error('Startup failed:', e); process.exit(1); });
