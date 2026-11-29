'use strict';
// Async front door to the draughts bot (worker thread). Falls back to a short search on the main thread if the worker cannot start.
const path = require('path'), D = require('./draughts');
const MS = +process.env.DRAUGHTS_MS || 1200;
let w, seq = 0; const waiting = new Map();
function start() {
  try {
    const { Worker } = require('node:worker_threads'); w = new Worker(path.join(__dirname, 'draughts-worker.js'));
    w.on('message', ({ id, mv }) => { const f = waiting.get(id); if (f) { waiting.delete(id); f(mv); } });
    w.on('error', e => { console.error('Draughts worker error:', e.message); w = null; for (const f of waiting.values()) f(null); waiting.clear(); });
    w.on('exit', () => { w = null; });
    w.unref();
  } catch (e) { console.error('Draughts worker could not start:', e.message); w = null; }
}
exports.best = (b, side, v, must, dead) => new Promise(res => {
  if (!w) start();
  if (!w) return res(D.bot(b, side, v, must, dead, 150));
  const id = ++seq; waiting.set(id, res);
  setTimeout(() => { if (waiting.delete(id)) res(null); }, MS + 4000);   // a stuck worker never freezes a game (the caller plays a fallback move)
  w.postMessage({ id, b, side, v, must, dead, ms: MS });
});
exports.available = () => true;
