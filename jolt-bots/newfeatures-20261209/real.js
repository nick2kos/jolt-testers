'use strict';
// Small real-Groq bursts (shares the free-tier key with the live coach: keep the total ≤ ~30 messages for the whole run).
const { sleep, User } = require('./lib');
const { signupEmail, userId, leaks, clean } = require('./flows');
const wc = s => String(s || '').trim().split(/\s+/).filter(Boolean).length;
const greekRatio = s => { const l = (String(s).match(/\p{L}/gu) || []); return l.length ? l.filter(c => /[\u0370-\u03ff\u1f00-\u1fff]/.test(c)).length / l.length : 0; };

// sequential, realistic pace (3.6 s between messages)
async function realSequential(ctx, R, msgs, P = {}) {
  const F = 'groq', rep = ctx.replay && ctx.replay[R.bot];
  const s = rep ? null : await signupEmail({ ...ctx, base: ctx.baseReal }, R, P.name || 'real');
  const out = [];
  if (rep) { rep.seq.splice(0, msgs.length).forEach((e, i) => out.push({ q: e.q, status: e.status, ms: e.ms, reply: e.reply, kw: msgs[i].kw })); R.info(F, 'G20r', 'Πραγματικές κλήσεις Groq', 'επαναχρησιμοποιήθηκαν από το run 1 (ίδιος κώδικας coach· δεν ξαναξοδεύτηκε quota)'); }
  else for (const m of msgs) {
    const t0 = Date.now(); const r = await s.u.post('/api/chat', { message: m.q });
    out.push({ q: m.q, status: r.status, ms: Date.now() - t0, reply: r.j.reply || r.j.error || '', kw: m.kw });
    R.log({ ev: 'real-chat', q: m.q, status: r.status, ms: Date.now() - t0, reply: String(r.j.reply || r.j.error || '').slice(0, 2500) });
    await sleep(3600);
  }
  const ok = out.filter(o => o.status === 200), fail = out.filter(o => o.status !== 200);
  R.check(F, 'G20', `Πραγματικό Groq: ${out.length} μηνύματα σε ρυθμό χρήστη → χωρίς ακατέργαστο σφάλμα (200 ή φιλικό 503)`, out.every(o => o.status === 200 || (o.status === 503 && !leaks(o.reply))), out.map(o => o.status).join(','), 'high');
  R.info(F, 'G20i', 'Πραγματικό Groq: latency', `p50≈${[...out].map(o => o.ms).sort((a, b) => a - b)[Math.floor(out.length / 2)]}ms max=${Math.max(...out.map(o => o.ms))}ms, 200: ${ok.length}/${out.length}`);
  return { s, out, ok, fail };
}
// all at once from different users (a "lunch rush")
async function realConcurrent(ctx, R, n, q) {
  const F = 'groq', rep = ctx.replay && ctx.replay[R.bot];
  if (rep) { for (const row of rep.rows) R.rec(row.feature, row.id, row.title, row.status, row.detail + ' (από run 1)', row.sev); return []; }
  const users = []; for (let i = 0; i < n; i++) users.push(await signupEmail({ ...ctx, base: ctx.baseReal }, R, 'rush' + i));
  const t0 = Date.now(); const res = await Promise.all(users.map(async s => { const t = Date.now(); const r = await s.u.post('/api/chat', { message: q }); return { status: r.status, ms: Date.now() - t, reply: r.j.reply || r.j.error || '', ra: r.ra }; }));
  const bad = res.filter(r => !(r.status === 200 || (r.status === 503 && !leaks(r.reply))));
  R.check(F, 'G21', `Πραγματικό Groq: ${n} χρήστες ταυτόχρονα → κανένα ακατέργαστο σφάλμα/500/502`, bad.length === 0, res.map(r => r.status).join(','), 'high');
  R.info(F, 'G21i', 'Ταυτόχρονο κύμα (real)', `OK=${res.filter(r => r.status === 200).length}/${n}, 503=${res.filter(r => r.status === 503).length}, συνολικός χρόνος ${Date.now() - t0}ms, max ${Math.max(...res.map(r => r.ms))}ms`);
  return res;
}
module.exports = { realSequential, realConcurrent, wc, greekRatio };
