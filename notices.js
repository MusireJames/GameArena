'use strict';
// GameArena notices: the in-app inbox (the bell), admin messages to everyone or one person, and the Terms version.
// Every message is addressed to the person by their own first name, even when it goes to everybody.
// The module takes the database and a few helpers, so it can be tested on its own.
const TERMS_V = '2026-11-29';   // change this date when the Terms change: everybody is asked to agree again

const first = n => { const w = String(n || '').trim().split(/\s+/)[0] || 'there'; return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(); };
const fill = (s, u) => String(s).replace(/\{(first|name|fullname)\}/gi, (_, k) => /full/i.test(k) ? String(u.name || 'there') : first(u.name));
// the greeting is added automatically unless the admin already used {name}
const personal = (body, u) => /\{(first|name|fullname)\}/i.test(body) ? fill(body, u) : 'Hi ' + first(u.name) + ',\n\n' + fill(body, u);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function init({ db, mail, online, log = console }) {
  db.exec(`create table if not exists notes(id integer primary key, uid integer, title text, text text, kind text default 'info', seen integer default 0, created text default current_timestamp);
create index if not exists ix_notes_uid on notes(uid, id);
create table if not exists broadcasts(id integer primary key, by_uid integer, subject text, body text, audience text, total integer default 0, n_app integer default 0, n_email integer default 0, n_fail integer default 0, status text default 'sending', err text, created text default current_timestamp)`);
  for (const c of ['terms_v text', 'terms_at text']) try { db.exec('alter table users add column ' + c); } catch {}

  const unread = uid => db.prepare('select count(*) c from notes where uid=? and seen=0').get(uid).c;
  const tell = (uid, title, text) => { const s = online.get(uid); if (s) { s.emit('notes', { n: unread(uid), title, text }); } };
  // one notification for one person; also pops up for them if they are online right now
  function push(uid, title, text, kind = 'info') {
    db.prepare('insert into notes(uid,title,text,kind) values(?,?,?,?)').run(uid, String(title).slice(0, 120), String(text).slice(0, 1500), kind);
    db.prepare('delete from notes where uid=? and id not in (select id from notes where uid=? order by id desc limit 60)').run(uid, uid);
    tell(uid, title, text);
  }
  // one notification for many people at once (a new tournament, for example)
  function pushMany(rows, title, text, kind) {
    const ins = db.prepare('insert into notes(uid,title,text,kind) values(?,?,?,?)');
    db.exec('begin'); try { for (const u of rows) ins.run(u.id, String(title).slice(0, 120), String(text).slice(0, 1500), kind || 'info'); db.exec('commit'); } catch (e) { db.exec('rollback'); throw e; }
    for (const u of rows) tell(u.id, title, text);
    return rows.length;
  }
  const list = uid => ({ unread: unread(uid), rows: db.prepare('select id,title,text,kind,seen,created from notes where uid=? order by id desc limit 40').all(uid) });
  const markSeen = uid => db.prepare('update notes set seen=1 where uid=? and seen=0').run(uid).changes;

  // ---- Terms ----
  const termsOk = uid => db.prepare('select terms_v v from users where id=?').get(uid)?.v === TERMS_V;
  const agree = uid => db.prepare('update users set terms_v=?, terms_at=? where id=?').run(TERMS_V, new Date().toISOString(), uid);

  // ---- Admin messages ----
  const BASE = "select id, name, email, phone from users where is_bot=0";
  function audience(a) {
    if (a && a.type === 'one') { const u = db.prepare(BASE + ' and id=?').get(+a.uid); return u ? [u] : []; }
    if (a && a.type === 'played') return db.prepare(BASE + ' and id in (select distinct uid from plays)').all();
    if (a && a.type === 'alerts') return db.prepare(BASE + ' and alerts=1').all();
    if (a && a.type === 'new') return db.prepare(BASE + ' and id not in (select distinct uid from plays)').all();
    return db.prepare(BASE).all();
  }
  const LABEL = { alerts: 'People with email alerts on', all: 'Everyone', played: 'Players who have played', new: 'Players who have not played yet', one: 'One person' };
  const emailable = u => u.email && String(u.email).includes('@');
  const count = a => { const r = audience(a); return { people: r.length, withEmail: r.filter(emailable).length }; };
  const find = q => { q = String(q || '').trim(); if (q.length < 2) return []; const l = '%' + q.replace(/[%_]/g, '') + '%';
    return db.prepare("select id, name, phone, email from users where is_bot=0 and (name like ? or phone like ? or email like ?) order by id desc limit 8").all(l, l, l); };
  const history = () => db.prepare('select * from broadcasts order by id desc limit 20').all();

  async function send(by, o) {
    const subject = String(o.subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120), body = String(o.body || '').trim().slice(0, 1500);
    if (subject.length < 3) return { error: 'Add a subject (at least 3 letters).' };
    if (body.length < 5) return { error: 'Write the message.' };
    if (!o.app && !o.email) return { error: 'Choose at least one way to send: notification or email.' };
    const who = audience(o.audience); if (!who.length) return { error: 'No one matches that audience.' };
    if (o.email && !mail.emailConfigured()) return { error: 'Email is not set up on the server yet. Turn email off, or set up your email first.' };
    const label = o.audience && o.audience.type === 'one' ? 'One person: ' + who[0].name : LABEL[(o.audience || {}).type] || 'Everyone';
    const id = Number(db.prepare('insert into broadcasts(by_uid,subject,body,audience,total) values(?,?,?,?,?)').run(by, subject, body, label, who.length).lastInsertRowid);
    let nApp = 0;
    if (o.app) for (const u of who) { try { push(u.id, fill(subject, u), personal(body, u), 'admin'); nApp++; } catch (e) { log.error('note', e.message); } }
    db.prepare('update broadcasts set n_app=? where id=?').run(nApp, id);
    if (!o.email) { db.prepare("update broadcasts set status='done' where id=?").run(id); return { ok: true, id, people: who.length, app: nApp, email: 0 }; }
    const todo = who.filter(emailable); let sent = 0, fail = 0, streak = 0, lastErr = '';
    const gap = process.env.MAIL_GAP_MS !== undefined && process.env.MAIL_GAP_MS !== '' && +process.env.MAIL_GAP_MS >= 0 ? +process.env.MAIL_GAP_MS : 300;
    (async () => {   // emails go out one by one in the background, so the admin page does not have to wait
      for (const u of todo) {
        try { await mail.notify(u.email, fill(subject, u), personal(body, u) + '\n\n— The GameArena team\n\n18+ only. Play responsibly. You are getting this because you have a GameArena account.'); sent++; streak = 0; }
        catch (e) { fail++; streak++; lastErr = String(e.message).slice(0, 200); if (streak >= 5) break; }
        if ((sent + fail) % 5 === 0) db.prepare('update broadcasts set n_email=?, n_fail=? where id=?').run(sent, fail, id);
        await sleep(gap);
      }
      db.prepare('update broadcasts set n_email=?, n_fail=?, status=?, err=? where id=?').run(sent, fail + (streak >= 5 ? todo.length - sent - fail : 0), streak >= 5 ? 'stopped' : 'done', lastErr || null, id);
    })().catch(e => log.error('broadcast', e));
    return { ok: true, id, people: who.length, app: nApp, email: todo.length };
  }
  return { TERMS_V, push, pushMany, list, markSeen, unread, termsOk, agree, send, count, find, history, audience };
}
module.exports = init; module.exports.first = first; module.exports.personal = personal; module.exports.fill = fill; module.exports.TERMS_V = TERMS_V;
