'use strict';
// Runs the draughts bot in its own thread so a thinking bot never slows down the rest of the site.
const { parentPort } = require('node:worker_threads'), D = require('./draughts');
parentPort.on('message', ({ id, b, side, v, must, dead, ms }) => {
  let mv = null; try { mv = D.bot(b, side, v, must, dead, ms); } catch (e) { console.error('Draughts bot error:', e.message); }
  parentPort.postMessage({ id, mv });
});
