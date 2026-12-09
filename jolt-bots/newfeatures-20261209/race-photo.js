'use strict';
// Bot B extra for feature 3: double-tap race on the photo estimate route (same one-in-flight idea as the coach).
const L = require('./lib'); const F = require('./flows'); const { fs, path } = L;
(async () => {
  const db = L.pg(L.PG_URL); const mock = L.mockGroq(3499); await mock.listen();
  const srv = new L.AppServer({ name: 'race-photo', dir: process.env.PHOTO_SRC || '/workspace/jolt-nf-work/app-photo', port: 3432, env: { GROQ_API_KEY: 'x', GROQ_URL: 'http://127.0.0.1:3499/v1' } });
  const R = new L.Results('bot-b-race-photo'); R.facts = {}; const ctx = { db, base: 'http://127.0.0.1:3432' };
  const img = 'data:image/jpeg;base64,' + fs.readFileSync('/workspace/jolt-photo-proto/compressed/01_banana.jpg').toString('base64');
  try {
    await srv.start(); mock.set({ mode: 'ok', delay: 600, visionReply: JSON.stringify({ items: [{ name_el: 'Μπανάνα', name_en: 'banana', grams: 118, kcal: 105, protein_g: 1, carbs_g: 27, fat_g: 0.4, confidence: 0.9 }], notes: 'x' }) });
    let dbl = 0, over = 0; const N = 20;
    for (let i = 0; i < N; i++) {
      const s = await F.signupEmailAny(ctx, R, 'pr'); s.uid = await F.userIdAny(ctx, s); mock.reset();
      const r = await Promise.all([s.u.fork().post('/api/food-photo/estimate', { image: img }), s.u.fork().post('/api/food-photo/estimate', { image: img })]);
      const ok = r.filter(x => x.status === 200).length; if (ok > 1) dbl++;
      const rows = +(await db.q1('SELECT count(*)::int n FROM photo_estimates WHERE user_id=$1', [s.uid])).n; if (rows > 1) over++;
    }
    R.check('photo', 'P15c', `Race φωτογραφίας: ${N} διπλά κλικ ταυτόχρονα → ποτέ 2 επιτυχίες/2 κλήσεις στο Groq`, dbl === 0 && over === 0, `διπλά 200: ${dbl}/${N}, εγγραφές >1: ${over}/${N}`, 'medium');
    // hard cap under concurrency: 9 already used today, 6 requests at the same instant
    const worst = []; 
    for (let t = 0; t < 5; t++) {
      const s = await F.signupEmailAny(ctx, R, 'cap'); s.uid = await F.userIdAny(ctx, s); mock.reset();
      for (let i = 0; i < 9; i++) await db.q("INSERT INTO photo_estimates(user_id,day,ts,model,total_tokens) VALUES($1,to_char((now() at time zone 'Europe/Athens')::date,'YYYY-MM-DD'),$2,'seed',100)", [s.uid, Date.now()]);
      await Promise.all([0, 1, 2, 3, 4, 5].map(() => s.u.fork().post('/api/food-photo/estimate', { image: img })));
      worst.push(+(await db.q1('SELECT count(*)::int n FROM photo_estimates WHERE user_id=$1', [s.uid])).n);
    }
    R.check('photo', 'P11e', 'Όριο 10/μέρα υπό ταυτόχρονα αιτήματα: με 9 ήδη χρησιμοποιημένα και 6 ταυτόχρονα το σύνολο δεν ξεπερνά το 10', Math.max(...worst) <= 10, `σύνολο μετά (5 δοκιμές): ${worst.join(',')}`, 'medium');
  } catch (e) { R.rec('bot', 'CRASH', 'race-photo crashed', 'fail', e.stack, 'low'); }
  R.save(); await srv.stop(); mock.close(); await db.end();
})();
