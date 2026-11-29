// Tests for notices.js: the bell inbox, personalised admin messages, tournament notices and the Terms version.
const { test } = require('node:test'), assert = require('node:assert');
let DB; try { DB = require('better-sqlite3'); } catch { const { DatabaseSync } = require('node:sqlite'); DB = class { constructor(f) { this.d = new DatabaseSync(f); } exec(s) { return this.d.exec(s); } prepare(s) { const st = this.d.prepare(s); return { run: (...a) => { const r = st.run(...a); return { changes: r.changes, lastInsertRowid: r.lastInsertRowid }; }, get: (...a) => st.get(...a), all: (...a) => st.all(...a) }; } }; }
const make = () => {
  const db = new DB(':memory:');
  db.exec("create table users(id integer primary key, phone text, name text, email text, is_bot integer default 0, excluded_until text); create table plays(id integer primary key, uid integer)");
  const add = (name, email, bot = 0) => db.prepare('insert into users(phone,name,email,is_bot) values(?,?,?,?)').run('2547' + Math.floor(Math.random() * 1e8), name, email, bot).lastInsertRowid;
  const sent = [], emits = [], online = new Map(), mail = { emailConfigured: () => true, notify: async (to, subject, text) => { sent.push({ to, subject, text }); } };
  const N = require('./notices')({ db, mail, online, log: { error() {} } });
  return { db, add, sent, emits, online, N };
};
test('messages greet each person by their own name, to everyone', async () => {
  process.env.MAIL_GAP_MS = '0'; const { add, sent, N, db } = make();
  const a = add('brian kamau', 'b@x.com'), b = add('WANJIKU', 'w@x.com'); add('Botty', 'bot@x.com', 1); add('NoMail', null);
  const r = await N.send(a, { audience: { type: 'all' }, subject: 'Hello {name}', body: 'A new cup starts tonight.', app: true, email: true });
  assert.equal(r.people, 3, 'bots are left out'); assert.equal(r.app, 3); assert.equal(r.email, 2);
  await new Promise(r => setTimeout(r, 100));
  assert.equal(sent.length, 2); const m = sent.find(s => s.to === 'b@x.com');
  assert.ok(m.text.startsWith('Hi Brian,'), 'greeting uses the first name'); assert.equal(m.subject, 'Hello Brian');
  assert.ok(sent.find(s => s.to === 'w@x.com').text.startsWith('Hi Wanjiku,'));
  assert.equal(N.list(b).rows[0].text.startsWith('Hi Wanjiku,'), true); assert.equal(N.unread(b), 1);
  assert.equal(db.prepare('select status from broadcasts').get().status, 'done');
});
test('one person only, and {name} placement is respected', async () => {
  const { add, sent, N } = make(); const a = add('Ann', 'a@x.com'), b = add('Zed', 'z@x.com');
  const r = await N.send(a, { audience: { type: 'one', uid: b }, subject: 'Just you', body: 'Dear {name}, thanks.', app: true, email: false });
  assert.equal(r.people, 1); assert.equal(N.list(a).rows.length, 0); assert.equal(N.list(b).rows[0].text, 'Dear Zed, thanks.'); assert.equal(sent.length, 0);
  assert.ok((await N.send(a, { audience: { type: 'one', uid: 999 }, subject: 'x y z', body: 'hello there', app: true })).error, 'unknown person');
  assert.ok((await N.send(a, { audience: { type: 'all' }, subject: 'x y z', body: 'hello there' })).error, 'needs a channel');
});
test('inbox: unread count, mark read, online pop-up, many at once', () => {
  const { add, online, N } = make(); const a = add('A', 'a@x.com'), b = add('B', 'b@x.com'), got = []; online.set(b, { emit: (e, d) => got.push([e, d]) });
  N.pushMany([{ id: a }, { id: b }], 'New tournament: Cup', 'text', 'tournament');
  assert.equal(N.unread(a), 1); assert.equal(got[0][0], 'notes'); assert.equal(got[0][1].n, 1);
  assert.equal(N.markSeen(a), 1); assert.equal(N.unread(a), 0); assert.equal(N.list(a).rows[0].seen, 1);
  for (let i = 0; i < 70; i++) N.push(a, 't' + i, 'x'); assert.ok(N.list(a).rows.length <= 40); assert.ok(N.unread(a) <= 60);
});
test('terms version: everyone must agree once', () => {
  const { add, N, db } = make(); const a = add('A', 'a@x.com');
  assert.equal(N.termsOk(a), false); N.agree(a); assert.equal(N.termsOk(a), true);
  db.prepare("update users set terms_v='2020-01-01' where id=?").run(a); assert.equal(N.termsOk(a), false, 'an old version must be accepted again');
});
test('admin person search', () => { const { add, N } = make(); add('Brian', 'b@x.com'); add('Mary', 'm@x.com'); assert.equal(N.find('bri').length, 1); assert.equal(N.find('b').length, 0); });
