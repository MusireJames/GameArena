'use strict';
// Pool Checkers and Brazilian Draughts (8x8, flying kings, men capture backwards). Pure rules + a computer opponent. No database, no sockets.
// Board = 64 cells, 'w'/'W' = side 0 (starts at the bottom, moves up), 'b'/'B' = side 1. Capital letter = king.
//   brazilian  you MUST take the sequence that captures the most pieces. A man that reaches the king row during a capture and can keep capturing, keeps going as a man; it is crowned only if the move ends there.
//   pool       you must capture, but any capture sequence is allowed (no "most pieces" rule). A man that reaches the king row mid-capture is crowned at once and carries on as a king.
// In both: captured pieces stay on the board until your whole move ends and cannot be jumped twice (`dead`); kings fly any distance; a draw is declared by the server (3x repetition, 20 moves of kings only).
const side = p => p.toLowerCase() === 'w' ? 0 : 1;
const DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const inb = (r, c) => r >= 0 && r < 8 && c >= 0 && c < 8;
const crown = (p, to) => (p === 'w' && (to >> 3) === 0) || (p === 'b' && (to >> 3) === 7);
const init = () => Array.from({ length: 64 }, (_, i) => ((i >> 3) + (i & 7)) & 1 ? ((i >> 3) < 3 ? 'b' : (i >> 3) > 4 ? 'w' : 0) : 0);

/** Captures available to the piece on square i. */
function hops(b, i, dead) {
  const p = b[i], king = p < 'a', sd = side(p), out = [];
  for (const [dr, dc] of DIRS) {
    let r = (i >> 3) + dr, c = (i & 7) + dc;
    if (!king) {
      if (!inb(r, c)) continue;
      const j = r * 8 + c, q = b[j];
      if (q && side(q) !== sd && !dead.includes(j)) { const r2 = r + dr, c2 = c + dc; if (inb(r2, c2) && !b[r2 * 8 + c2]) out.push({ from: i, to: r2 * 8 + c2, cap: j }); }
    } else {
      while (inb(r, c) && !b[r * 8 + c]) { r += dr; c += dc; }
      if (!inb(r, c)) continue;
      const j = r * 8 + c, q = b[j]; if (side(q) === sd || dead.includes(j)) continue;
      let r2 = r + dr, c2 = c + dc;
      while (inb(r2, c2) && !b[r2 * 8 + c2]) { out.push({ from: i, to: r2 * 8 + c2, cap: j }); r2 += dr; c2 += dc; }
    }
  }
  return out;
}
function steps(b, i) {
  const p = b[i], king = p < 'a', out = [];
  for (const [dr, dc] of DIRS) {
    if (!king && dr !== (p === 'w' ? -1 : 1)) continue;
    let r = (i >> 3) + dr, c = (i & 7) + dc;
    while (inb(r, c) && !b[r * 8 + c]) { out.push({ from: i, to: r * 8 + c }); if (!king) break; r += dr; c += dc; }
  }
  return out;
}
function after(b, mv, v) {   // the board in the middle of a capture (the jumped piece is NOT removed yet)
  const nb = b.slice(); let p = nb[mv.from]; nb[mv.from] = 0;
  if (v === 'pool' && p === p.toLowerCase() && crown(p, mv.to)) p = p.toUpperCase();
  nb[mv.to] = p; return nb;
}
/** The most further captures the piece on i can still make. */
function most(b, i, dead, v) {
  let m = 0;
  for (const h of hops(b, i, dead)) { const n = 1 + most(after(b, h, v), h.to, dead.concat(h.cap), v); if (n > m) m = n; }
  return m;
}
/** Every legal single hop or step now. must = square of the piece that has to keep capturing (or null at the start of a turn). */
function moves(b, sd, v, must = null, dead = []) {
  if (must != null) {
    const hs = hops(b, must, dead); if (v !== 'brazilian' || hs.length < 2) return hs;
    const sc = hs.map(h => 1 + most(after(b, h, v), h.to, dead.concat(h.cap), v)), M = Math.max(...sc);
    return hs.filter((h, k) => sc[k] === M);
  }
  const caps = [], quiet = [];
  for (let i = 0; i < 64; i++) { if (!b[i] || side(b[i]) !== sd) continue; for (const h of hops(b, i, [])) caps.push(h); if (!caps.length) for (const s of steps(b, i)) quiet.push(s); }
  if (!caps.length) return quiet;
  if (v !== 'brazilian') return caps;
  const sc = caps.map(h => 1 + most(after(b, h, v), h.to, [h.cap], v)), M = Math.max(...sc);
  return caps.filter((h, k) => sc[k] === M);
}
/** Plays one hop/step on a copy. Returns { b, dead, mustFrom, side (next to move), winner: null | side }. */
function apply(b, sd, v, mv, dead = []) {
  const man = b[mv.from] === b[mv.from].toLowerCase(), orig = b[mv.from];
  const nb = after(b, mv, v);
  if (mv.cap != null) {
    const d2 = dead.concat(mv.cap);
    if (hops(nb, mv.to, d2).length) return { b: nb, dead: d2, mustFrom: mv.to, side: sd, winner: null };
    d2.forEach(d => { nb[d] = 0; });
  }
  if (man && crown(orig, mv.to)) nb[mv.to] = nb[mv.to].toUpperCase();   // the move ended on the far row: crowned
  const o = 1 - sd, lost = !nb.some(x => x && side(x) === o) || !moves(nb, o, v, null, []).length;
  return { b: nb, dead: [], mustFrom: null, side: o, winner: lost ? sd : null };
}

// ------------------------------------------------------------------ computer opponent
function evaluate(b, me) {
  let s = 0;
  for (let i = 0; i < 64; i++) {
    const x = b[i]; if (!x) continue;
    const king = x < 'a', row = i >> 3, col = i & 7, adv = x.toLowerCase() === 'w' ? 7 - row : row, centre = 3.5 - Math.abs(3.5 - col) - Math.abs(3.5 - row) / 2;
    let v;
    if (king) { v = 330 + centre * 3; if (row + col === 7) v += 14; }   // kings like the long diagonal
    else { v = 100 + adv * 6 + centre * 2; if (adv === 0) v += 9; if (col === 0 || col === 7) v -= 3; }
    s += side(x) === me ? v : -v;
  }
  return s;
}
function search(st, depth, alpha, beta, me, ctx) {
  if ((++ctx.n & 1023) === 0 && Date.now() > ctx.end) ctx.stop = true;
  if (ctx.stop) return 0;
  const ms = moves(st.b, st.side, ctx.v, st.must, st.dead);
  if (!ms.length) return st.side === me ? -20000 - depth : 20000 + depth;
  if (depth <= 0 && st.must == null && (ms[0].cap == null || depth < -5)) return evaluate(st.b, me);   // keep looking while captures are on the board
  const max = st.side === me; let v = max ? -Infinity : Infinity;
  for (const mv of ms) {
    const r = apply(st.b, st.side, ctx.v, mv, st.dead); let s;
    if (r.winner != null) s = r.winner === me ? 20000 + depth : -20000 - depth;
    else s = search({ b: r.b, side: r.side, must: r.mustFrom, dead: r.dead }, r.side === st.side ? depth : depth - 1, alpha, beta, me, ctx);
    if (ctx.stop) return 0;
    if (max) { if (s > v) v = s; if (v > alpha) alpha = v; } else { if (s < v) v = s; if (v < beta) beta = v; }
    if (alpha >= beta) break;
  }
  return v;
}
/** Best move for the side to move, thinking for about `ms` milliseconds (deeper and deeper until the time is used). */
function bot(b, sd, v, must = null, dead = [], ms = 900) {
  const list = moves(b, sd, v, must, dead); if (!list.length) return null;
  if (list.length === 1) return { from: list[0].from, to: list[0].to };
  const ctx = { v, n: 0, stop: false, end: Date.now() + ms };
  let order = list.slice(), bestMv = list[0], bestScore = -Infinity;
  for (let depth = 2; depth <= 18; depth++) {
    const scored = []; ctx.stop = false; let alpha = -Infinity;
    for (const mv of order) {
      const r = apply(b, sd, v, mv, dead);
      const s = r.winner != null ? 30000 : search({ b: r.b, side: r.side, must: r.mustFrom, dead: r.dead }, r.side === sd ? depth : depth - 1, alpha, Infinity, sd, ctx);
      if (ctx.stop) break;
      scored.push({ mv, s }); if (s > alpha) alpha = s;   // later moves only need to beat the best so far
    }
    if (ctx.stop || scored.length < order.length) break;   // out of time: keep the last COMPLETE depth
    scored.sort((x, y) => y.s - x.s); order = scored.map(x => x.mv);
    bestMv = scored[0].mv; bestScore = scored[0].s;
    if (Math.abs(bestScore) > 19000) break;   // a forced win or loss is already in sight
    if (Date.now() > ctx.end) break;
  }
  return { from: bestMv.from, to: bestMv.to };
}
module.exports = { side, init, moves, apply, hops, evaluate, bot };
