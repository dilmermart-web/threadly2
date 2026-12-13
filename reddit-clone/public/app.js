const appEl = document.getElementById('app');
const sideEl = document.getElementById('side');
const userbox = document.getElementById('userbox');

let me = null;
let sort = 'hot';

// ---------- helpers ----------
function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return e;
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  let data = {};
  try { data = await res.json(); } catch (e) { /* no body */ }
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

function timeAgo(ts) {
  const s = Math.max(1, Math.floor((Date.now() - ts) / 1000));
  const units = [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60]];
  for (const [name, secs] of units) {
    if (s >= secs) {
      const n = Math.floor(s / secs);
      return `${n} ${name}${n > 1 ? 's' : ''} ago`;
    }
  }
  return 'just now';
}

function voteBox(type, item) {
  const scoreEl = el('div', { class: 'score' }, item.score);
  const up = el('button', { class: 'vbtn up' + (item.myVote === 1 ? ' on' : ''), title: 'Upvote', 'aria-label': 'Upvote' }, '▲');
  const down = el('button', { class: 'vbtn down' + (item.myVote === -1 ? ' on' : ''), title: 'Downvote', 'aria-label': 'Downvote' }, '▼');
  async function vote(v) {
    if (!me) { location.hash = '#/login'; return; }
    try {
      const r = await api('/api/vote', { method: 'POST', body: { type, id: item.id, value: item.myVote === v ? 0 : v } });
      item.score = r.score;
      item.myVote = r.myVote;
      scoreEl.textContent = r.score;
      up.classList.toggle('on', r.myVote === 1);
      down.classList.toggle('on', r.myVote === -1);
    } catch (e) { alert(e.message); }
  }
  up.addEventListener('click', () => vote(1));
  down.addEventListener('click', () => vote(-1));
  return el('div', { class: 'votes' }, up, scoreEl, down);
}

function tone(name) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 55% 42%)`;
}
function chip(name) {
  return el('a', { class: 'chip', href: '#/c/' + encodeURIComponent(name), style: '--tone:' + tone(name) }, '# ' + name);
}

function show(...nodes) {
  appEl.replaceChildren(...nodes);
}

// ---------- header + sidebar ----------
function renderUserbox() {
  if (me) {
    userbox.replaceChildren(
      el('span', {}, '@' + me.username),
      el('button', { class: 'btn ghost small', onclick: async () => { await api('/api/logout', { method: 'POST' }); me = null; renderUserbox(); renderSidebar(); route(); } }, 'Log out')
    );
  } else {
    userbox.replaceChildren(
      el('a', { class: 'btn ghost small', href: '#/login' }, 'Log in'),
      el('a', { class: 'btn small', href: '#/register' }, 'Sign up')
    );
  }
}

async function renderSidebar() {
  let communities = [];
  try { communities = await api('/api/communities'); } catch (e) { /* ignore */ }

  const list = el('ul', { class: 'clist' },
    communities.map((c) => el('li', {}, el('a', { href: '#/c/' + encodeURIComponent(c.name) }, '#' + c.name), el('span', { class: 'n' }, c.posts + (c.posts === 1 ? ' thread' : ' threads'))))
  );

  const box = el('div', { class: 'card' },
    el('h3', { class: 'side-title' }, 'Boards'),
    list,
    el('a', { class: 'btn small', href: '#/submit' }, 'New thread')
  );

  const create = el('div', { class: 'card' });
  if (me) {
    const name = el('input', { type: 'text', placeholder: 'board_name', maxlength: 21 });
    const desc = el('input', { type: 'text', placeholder: 'Short description (optional)', maxlength: 200 });
    const err = el('div', { class: 'error' });
    create.append(
      el('h3', { class: 'side-title' }, 'Start a board'),
      name, desc, err,
      el('button', {
        class: 'btn small',
        onclick: async () => {
          err.textContent = '';
          try {
            const r = await api('/api/communities', { method: 'POST', body: { name: name.value, description: desc.value } });
            await renderSidebar();
            location.hash = '#/c/' + encodeURIComponent(r.name);
          } catch (e) { err.textContent = e.message; }
        },
      }, 'Create')
    );
  } else {
    create.append(
      el('h3', { class: 'side-title' }, 'Join in'),
      el('p', { class: 'meta' }, 'Log in to post, comment, vote and start your own boards.'),
      el('a', { class: 'btn small', href: '#/register' }, 'Sign up')
    );
  }
  sideEl.replaceChildren(box, create);
}

// ---------- post card ----------
function postCard(p) {
  return el('article', { class: 'card post', style: '--tone:' + tone(p.community) },
    el('div', { class: 'meta' }, chip(p.community), ' @' + p.author + ' · ' + timeAgo(p.created)),
    el('h3', { class: 'title' }, el('a', { href: '#/post/' + p.id }, p.title)),
    p.body ? el('div', { class: 'preview' }, p.body) : null,
    el('div', { class: 'row' }, voteBox('post', p), el('a', { class: 'replies', href: '#/post/' + p.id }, `${p.commentCount} repl${p.commentCount === 1 ? 'y' : 'ies'}`))
  );
}

// ---------- pages ----------
async function pageFeed(community) {
  const q = new URLSearchParams({ sort });
  if (community) q.set('community', community);
  const [posts, info] = await Promise.all([
    api('/api/posts?' + q),
    community ? api('/api/communities/' + encodeURIComponent(community)) : null,
  ]);

  const nodes = [];
  if (info) {
    nodes.push(el('div', { class: 'card cheader' },
      el('h1', {}, '#' + info.name),
      info.description ? el('p', {}, info.description) : null,
      el('a', { class: 'btn small', href: '#/submit/' + encodeURIComponent(info.name) }, 'New thread')
    ));
  }
  nodes.push(el('div', { class: 'tabs' },
    ['hot', 'new', 'top'].map((s) => el('button', { class: 'tab' + (s === sort ? ' on' : ''), onclick: () => { sort = s; route(); } }, s[0].toUpperCase() + s.slice(1)))
  ));
  if (!posts.length) nodes.push(el('div', { class: 'empty' }, 'Nothing here yet. Start the first thread!'));
  posts.forEach((p) => nodes.push(postCard(p)));
  show(...nodes);
}

async function pageSubmit(pre) {
  if (!me) { location.hash = '#/login'; return; }
  const communities = await api('/api/communities');
  const select = el('select', {}, communities.map((c) => el('option', { value: c.name }, '#' + c.name)));
  if (pre && communities.some((c) => c.name === pre.toLowerCase())) select.value = pre.toLowerCase();
  const title = el('input', { type: 'text', placeholder: 'Title', maxlength: 300 });
  const body = el('textarea', { placeholder: 'Text (optional)', maxlength: 10000 });
  const err = el('div', { class: 'error' });
  const btn = el('button', { class: 'btn' }, 'Post thread');
  btn.addEventListener('click', async () => {
    err.textContent = '';
    btn.disabled = true;
    try {
      const r = await api('/api/posts', { method: 'POST', body: { community: select.value, title: title.value, body: body.value } });
      location.hash = '#/post/' + r.id;
    } catch (e) { err.textContent = e.message; btn.disabled = false; }
  });
  show(el('div', { class: 'card' },
    el('h2', { style: 'margin-top:0' }, 'Start a thread'),
    el('label', {}, 'Board'), select,
    el('label', {}, 'Title'), title,
    el('label', {}, 'Text'), body,
    err, btn
  ));
}

function pageAuth(mode) {
  if (me) { location.hash = '#/'; return; }
  const isLogin = mode === 'login';
  const username = el('input', { type: 'text', placeholder: 'Username', autocomplete: 'username', maxlength: 20 });
  const password = el('input', { type: 'password', placeholder: 'Password', autocomplete: isLogin ? 'current-password' : 'new-password' });
  const err = el('div', { class: 'error' });
  async function submit() {
    err.textContent = '';
    try {
      const r = await api(isLogin ? '/api/login' : '/api/register', { method: 'POST', body: { username: username.value, password: password.value } });
      me = { username: r.username };
      renderUserbox();
      renderSidebar();
      location.hash = '#/';
    } catch (e) { err.textContent = e.message; }
  }
  password.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  show(el('div', { class: 'card', style: 'max-width:380px;margin:20px auto' },
    el('h2', { style: 'margin-top:0' }, isLogin ? 'Log in' : 'Create your account'),
    username, password, err,
    el('button', { class: 'btn', onclick: submit }, isLogin ? 'Log in' : 'Sign up'),
    el('p', { class: 'meta' }, isLogin ? 'New here? ' : 'Already have an account? ',
      el('a', { href: isLogin ? '#/register' : '#/login' }, isLogin ? 'Sign up' : 'Log in'))
  ));
}

function commentNode(c, byParent, depth) {
  const kids = byParent[c.id] || [];
  const replyHolder = el('div');
  const actions = el('div', { class: 'actions' });
  if (!c.deleted) actions.append(voteBox('comment', c));

  if (!c.deleted) {
    actions.append(el('button', {
      class: 'link-btn',
      onclick: () => {
        if (!me) { location.hash = '#/login'; return; }
        if (replyHolder.firstChild) { replyHolder.replaceChildren(); return; }
        const ta = el('textarea', { placeholder: 'Write a reply...', maxlength: 5000 });
        const err = el('div', { class: 'error' });
        replyHolder.replaceChildren(el('div', { class: 'replybox' }, ta, err,
          el('button', {
            class: 'btn small',
            onclick: async () => {
              try {
                await api(`/api/posts/${currentPostId}/comments`, { method: 'POST', body: { body: ta.value, parentId: c.id } });
                route();
              } catch (e) { err.textContent = e.message; }
            },
          }, 'Reply')));
        ta.focus();
      },
    }, 'Reply'));
  }
  if (c.mine) {
    actions.append(el('button', {
      class: 'link-btn',
      onclick: async () => {
        if (!confirm('Delete this reply?')) return;
        try { await api('/api/comments/' + c.id, { method: 'DELETE' }); route(); } catch (e) { alert(e.message); }
      },
    }, 'Delete'));
  }

  return el('div', { class: 'comment' },
    el('div', { class: 'cmain' },
      el('div', { class: 'meta' }, c.deleted ? '[deleted]' : '@' + c.author + ' · ' + timeAgo(c.created)),
      el('div', { class: 'cbody' + (c.deleted ? ' deleted' : '') }, c.deleted ? '[deleted]' : c.body),
      actions,
      replyHolder,
      kids.length ? el('div', { class: 'children' + (depth >= 6 ? ' deep' : '') }, kids.map((k) => commentNode(k, byParent, depth + 1))) : null
    )
  );
}

let currentPostId = null;
async function pagePost(id) {
  const { post, comments } = await api('/api/posts/' + encodeURIComponent(id));
  currentPostId = post.id;

  const byParent = {};
  comments.forEach((c) => { (byParent[c.parentId || 0] = byParent[c.parentId || 0] || []).push(c); });
  // sort each level: best first, then oldest
  Object.values(byParent).forEach((arr) => arr.sort((a, b) => b.score - a.score || a.created - b.created));
  // top-level comments are stored under key 0 (parentId null)
  const top = byParent[0] || [];
  // children are stored under their parent id
  const treeParents = {};
  comments.forEach((c) => { if (c.parentId) (treeParents[c.parentId] = treeParents[c.parentId] || []).push(c); });
  Object.values(treeParents).forEach((arr) => arr.sort((a, b) => b.score - a.score || a.created - b.created));

  const postBox = el('article', { class: 'card post full', style: '--tone:' + tone(post.community) },
    el('div', { class: 'meta' }, chip(post.community), ' @' + post.author + ' · ' + timeAgo(post.created)),
    el('h1', { class: 'title' }, post.title),
    post.body ? el('div', { class: 'fullbody' }, post.body) : null,
    el('div', { class: 'row' },
      voteBox('post', post),
      el('span', { class: 'replies' }, `${post.commentCount} repl${post.commentCount === 1 ? 'y' : 'ies'}`),
      post.mine ? el('button', {
        class: 'link-btn',
        onclick: async () => {
          if (!confirm('Delete this thread?')) return;
          try { await api('/api/posts/' + post.id, { method: 'DELETE' }); renderSidebar(); location.hash = '#/c/' + encodeURIComponent(post.community); } catch (e) { alert(e.message); }
        },
      }, 'Delete') : null
    )
  );

  let form;
  if (me) {
    const ta = el('textarea', { placeholder: 'Add to the conversation...', maxlength: 5000 });
    const err = el('div', { class: 'error' });
    form = el('div', { class: 'card' }, ta, err,
      el('button', {
        class: 'btn small',
        onclick: async () => {
          try { await api(`/api/posts/${post.id}/comments`, { method: 'POST', body: { body: ta.value } }); route(); } catch (e) { err.textContent = e.message; }
        },
      }, 'Reply'));
  } else {
    form = el('div', { class: 'card meta' }, el('a', { href: '#/login' }, 'Log in'), ' or ', el('a', { href: '#/register' }, 'sign up'), ' to reply.');
  }

  const tree = el('div', { class: 'card' },
    top.length ? top.map((c) => commentNode(c, treeParents, 0)) : el('div', { class: 'empty' }, 'No replies yet.')
  );
  show(postBox, form, tree);
}

// ---------- router ----------
async function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  window.scrollTo(0, 0);
  try {
    if (!parts.length) await pageFeed(null);
    else if (parts[0] === 'c' && parts[1]) await pageFeed(parts[1]);
    else if (parts[0] === 'post' && parts[1]) await pagePost(parts[1]);
    else if (parts[0] === 'submit') await pageSubmit(parts[1]);
    else if (parts[0] === 'login') pageAuth('login');
    else if (parts[0] === 'register') pageAuth('register');
    else show(el('div', { class: 'empty' }, 'Page not found.'));
  } catch (e) {
    show(el('div', { class: 'empty' }, e.message));
  }
}

window.addEventListener('hashchange', route);

(async function init() {
  try { me = (await api('/api/me')).user; } catch (e) { me = null; }
  renderUserbox();
  renderSidebar();
  route();
})();
