'use strict';
// Bot B extra: "double tap" race on the coach's one-in-flight guard. 25 fresh users each send 2 chat requests at the same instant
// (also 3 at once for 10 users). Counts how often MORE than one request reaches Groq / is stored.
const L = require('./lib'); const F = require('./flows');
(async () => {
  const db = L.pg(L.PG_URL); const mock = L.mockGroq(3499); await mock.listen();
  const srv = new L.AppServer({ name: 'race', dir: process.env.APP_DIR || '/workspace/jolt-nf-work/app-live', port: 3431, env: { GROQ_API_KEY: 'x', GROQ_URL: 'http://127.0.0.1:3499/v1', MAIL_PROVIDER: 'file', MAIL_SINK_FILE: L.DIR + '/mail-sink-race.jsonl' } });
  const R = new L.Results('bot-b-race'); R.facts = {}; const ctx = { db, mock, base: 'http://127.0.0.1:3431', mailFile: L.DIR + '/mail-sink-race.jsonl', srv };
  try {
    await srv.start(); mock.set({ mode: 'ok', delay: 600 });
    let dbl = 0, trip = 0; const N = 25, M = 10;
    for (let i = 0; i < N; i++) { const u = await F.freshChatUser(ctx, R, 'race'); mock.reset(); const r = await Promise.all([u.u.fork().post('/api/chat', { message: 'a' }), u.u.fork().post('/api/chat', { message: 'b' })]); if (r.filter(x => x.status === 200).length > 1) dbl++; }
    for (let i = 0; i < M; i++) { const u = await F.freshChatUser(ctx, R, 'race3'); mock.reset(); const r = await Promise.all([1, 2, 3].map(k => u.u.fork().post('/api/chat', { message: 'm' + k }))); if (r.filter(x => x.status === 200).length > 1) trip++; }
    R.check('groq', 'G11c', `Race «ένα μήνυμα τη φορά»: ${N} διπλά κλικ και ${M} τριπλά ταυτόχρονα → ποτέ >1 κλήση στο Groq`, dbl === 0 && trip === 0, `διπλό κλικ με 2 επιτυχίες: ${dbl}/${N}, τριπλό: ${trip}/${M}`, 'medium');
    R.facts.raceDbl = dbl; R.facts.raceTrip = trip;
  } catch (e) { R.rec('bot', 'CRASH', 'race crashed', 'fail', e.stack, 'low'); }
  R.save(); await srv.stop(); mock.close(); await db.end();
})();
