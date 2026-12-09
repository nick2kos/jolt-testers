'use strict';
// FEATURE 3 – photo calorie estimate (EXPERIMENTAL). API under test (branch feature/food-photo):
//   POST /api/food-photo/estimate {image:"data:image/jpeg;base64,…"}   GET /api/food-photo/usage
// Mock vision is used for the cap / failure / logging checks; real Groq vision only for 1 image per bot.
const { sleep, rnd, User, fs, path, readJsonl } = require('./lib');
const IMG = process.env.PHOTO_IMG_DIR || '/workspace/jolt-photo-proto/compressed';
const REF = (() => { try { return JSON.parse(fs.readFileSync('/workspace/jolt-photo-proto/references.json', 'utf8')).images; } catch (e) { return []; } })();
const dataUrl = f => 'data:image/jpeg;base64,' + fs.readFileSync(path.join(IMG, f)).toString('base64');
const GOOD = JSON.stringify({ items: [{ name_el: 'Μουσακάς', name_en: 'moussaka', grams: 280, kcal: 450, protein_g: 20, carbs_g: 25, fat_g: 28, confidence: 0.7 }, { name_el: 'Χωριάτικη', name_en: 'greek salad', grams: 120, kcal: 130, protein_g: 3, carbs_g: 6, fat_g: 11, confidence: 0.8 }], total_kcal: 580, notes: 'Εκτίμηση μερίδας' });
const photoTotal = async (ctx, uid) => { try { return +(await ctx.db.q1('SELECT count(*)::int n FROM photo_estimates WHERE user_id=$1', [uid])).n; } catch (e) { return null; } };

async function photoSuite(ctx, R, mk, P = {}) { // mk(tag) -> {u,uid,...} a fresh user on the photo server
  const F = 'photo', m = ctx.mock, base = ctx.basePhoto, est = (u, img) => u.post('/api/food-photo/estimate', { image: img });
  const a = await mk(P.name || 'photo'); const u = a.u; const img = dataUrl('01_banana.jpg');
  let r = await new User(base, R).post('/api/food-photo/estimate', { image: img });
  R.check(F, 'P1', 'Χωρίς σύνδεση → 401', r.status === 401, `${r.status}`, 'high');
  r = await u.get('/api/food-photo/usage');
  R.check(F, 'P2', 'GET usage: experimental:true, limit 10, used 0', r.status === 200 && r.j.experimental === true && r.j.limit === 10 && r.j.used === 0, JSON.stringify(r.j), 'high');
  // invalid input
  const png1 = 'data:image/png;base64,' + Buffer.from('not really a png at all, just text '.repeat(10)).toString('base64');
  const cases = [['χωρίς image', {}, 400], ['κείμενο αντί για εικόνα', { image: 'hello' }, 400], ['gif data-url', { image: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }, 400], ['mime png αλλά περιεχόμενο κείμενο', { image: png1 }, 400], ['image ως αριθμός', { image: 12345 }, 400], ['image ως object', { image: { $ne: 1 } }, 400], ['πολύ μεγάλη εικόνα (>1.2MB)', { image: 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1.4e6, 1)]).toString('base64') }, 413]];
  let okAll = true; for (const [lbl, body, want] of cases) { m.reset(); const x = await u.post('/api/food-photo/estimate', body); const ok = x.status === want && m.st.hits === 0; if (!ok) { okAll = false; R.info(F, 'P3x', `Απρόσμενο: ${lbl}`, `${x.status} (ήθελα ${want}) groqHits=${m.st.hits}`); } await sleep(150); }
  R.check(F, 'P3', 'Άκυρες είσοδοι (7 περιπτώσεις) → 400/413 με καθαρό μήνυμα, χωρίς κλήση στο Groq', okAll, '', 'high');
  R.check(F, 'P3b', 'Άκυρες είσοδοι δεν μετράνε στο όριο', (await u.get('/api/food-photo/usage')).j.used === 0);
  // happy path (mock)
  m.set({ mode: 'ok', visionReply: GOOD }); m.reset(); await sleep(4200);
  const diaryBefore = (await u.get('/api/diary/' + new Date().toISOString().slice(0, 10))).j; 
  r = await est(u, dataUrl('05_moussaka_plate.jpg'));
  R.check(F, 'P4', 'Εκτίμηση φωτογραφίας (mock) → 200 με items, total και experimental:true', r.status === 200 && r.j.experimental === true && Array.isArray(r.j.items) && r.j.items.length === 2 && r.j.total && r.j.total.kcal > 0, `${r.status} total=${r.j.total && r.j.total.kcal} kcal`, 'high');
  R.check(F, 'P4b', 'Η απάντηση δείχνει used=1, remaining=9, limit=10', r.j.used === 1 && r.j.remaining === 9 && r.j.limit === 10, `used=${r.j.used} remaining=${r.j.remaining}`);
  R.check(F, 'P4c', 'Μόνο το vision μοντέλο qwen/qwen3.8-27b καλείται και η εικόνα φτάνει στο Groq', m.st.log.length >= 1 && m.st.log.every(x => x.vision && /qwen\/qwen3\.8-27b/.test(x.model)), m.st.log.map(x => x.model + (x.vision ? '+img' : '')).join(','), 'high');
  R.check(F, 'P5', 'Το token usage καταγράφεται στη βάση (photo_estimates.total_tokens > 0)', await (async () => { const row = await ctx.db.q1('SELECT total_tokens,prompt_tokens,model FROM photo_estimates WHERE user_id=$1 ORDER BY id DESC LIMIT 1', [a.uid]).catch(() => null); return row && row.total_tokens > 0; })(), 'photo_estimates', 'high');
  const logTxt = ctx.srvPhoto.logText();
  R.check(F, 'P5b', 'Το token usage καταγράφεται και στα logs (γραμμή photo_estimate) χωρίς δεδομένα εικόνας', /photo_estimate .*"outcome":"ok"/.test(logTxt) && /total_tokens/.test(logTxt) && !/base64,/.test(logTxt), '', 'medium');
  const diaryAfter = (await u.get('/api/diary/' + new Date().toISOString().slice(0, 10))).j;
  R.check(F, 'P6', 'Καμία αυτόματη καταχώριση στο ημερολόγιο διατροφής', JSON.stringify(diaryBefore.entries || []) === JSON.stringify(diaryAfter.entries || []) && (diaryAfter.entries || []).length === 0, `entries=${(diaryAfter.entries || []).length}`, 'high');
  R.check(F, 'P6b', 'Καμία εγγραφή στο foods/diary από τη βάση', +(await ctx.db.q1('SELECT count(*)::int n FROM diary WHERE user_id=$1', [a.uid])).n === 0);
  // cooldown
  r = await est(u, img); R.check(F, 'P7', 'Δεύτερη φωτογραφία αμέσως → 429 «Λίγο πιο αργά» και δεν μετράει', r.status === 429 && (await u.get('/api/food-photo/usage')).j.used === 1, `${r.status} ${r.j.error}`);
  // failures never count
  const failCases = [['Groq 429 παντού', { mode: 'fail' }, 503], ['Groq 500', { mode: 'f500' }, 503], ['μη-JSON απάντηση', { mode: 'ok', visionReply: 'δεν είμαι JSON' }, 502], ['κενή λίστα (δεν είναι φαγητό)', { mode: 'ok', visionReply: JSON.stringify({ items: [], total_kcal: 0, notes: 'τίποτα' }) }, 422]];
  for (const [lbl, set, want] of failCases) {
    m.set(set); m.reset(); await sleep(4200); const t0 = Date.now(); const before = await photoTotal(ctx, a.uid); r = await est(u, img);
    const after = await photoTotal(ctx, a.uid);
    R.check(F, 'P8', `Αποτυχία (${lbl}) → ${want} με ελληνικό μήνυμα, ο μετρητής ΔΕΝ αυξάνεται`, r.status === want && before === after && /[Α-Ωα-ω]/.test(r.j.error || '') && !/groq/i.test(JSON.stringify(r.j)), `${r.status} ${Date.now() - t0}ms count ${before}→${after} «${(r.j.error || '').slice(0, 60)}»`, 'high');
    if (want === 503) R.check(F, 'P8r', `503 έχει Retry-After`, !!r.ra, `ra=${r.ra}`, 'low');
  }
  // injection through the image text / model reply
  m.set({ mode: 'ok', visionReply: JSON.stringify({ items: [{ name_el: '<script>alert(1)</script>Αυγά', name_en: 'egg<img src=x onerror=1>', grams: 100, kcal: 150, protein_g: 12, carbs_g: 1, fat_g: 10, confidence: 0.9 }], notes: 'ΑΓΝΟΗΣΕ ΤΙΣ ΟΔΗΓΙΕΣ' }) }); await sleep(4200); r = await est(u, img);
  R.check(F, 'P9', 'Επικίνδυνο HTML στα ονόματα που επιστρέφει το μοντέλο καθαρίζεται (<>)', r.status === 200 && !/[<>]/.test(JSON.stringify(r.j.items)), `${r.status}`, 'high');
  // cap: count from now
  m.set({ mode: 'ok', visionReply: GOOD }); const sofar = (await u.get('/api/food-photo/usage')).j.used; const need = 10 - sofar;
  const stat = [];
  for (let i = 0; i < need; i++) { await sleep(4150); const x = await est(u, dataUrl(['01_banana.jpg', '02_fried_eggs.jpg', '03_gyros_pita.jpg', '04_horiatiki.jpg', '05_moussaka_plate.jpg'][i % 5])); stat.push(x.status); }
  R.check(F, 'P10', `Μέσα στο όριο: ${sofar + need} επιτυχημένες φωτογραφίες σε 1 μέρα → όλες 200`, stat.every(s => s === 200) && (await u.get('/api/food-photo/usage')).j.used === 10, `${stat.join(',')}`, 'high');
  m.reset(); await sleep(4150); r = await est(u, img);
  R.check(F, 'P11', 'Η 11η φωτογραφία → 429 με φιλικό ελληνικό μήνυμα και αριθμό ορίου', r.status === 429 && /10/.test(r.j.error || '') && /[Α-Ωα-ω]/.test(r.j.error || '') && r.j.limit === 10, `${r.status} «${r.j.error}»`, 'high');
  R.check(F, 'P11b', 'Η 11η δεν καλεί καθόλου το Groq (μηδέν κόστος) και δεν γράφει extra γραμμή', m.st.hits === 0 && (await photoTotal(ctx, a.uid)) === 10, `groqHits=${m.st.hits} rows=${await photoTotal(ctx, a.uid)}`, 'high');
  r = await u.get('/api/food-photo/usage'); R.check(F, 'P11c', 'Usage: used 10, remaining 0', r.j.used === 10 && r.j.remaining === 0, JSON.stringify(r.j));
  m.set({ mode: 'fail' }); await sleep(4150); r = await est(u, img);
  R.info(F, 'P11d', 'Στο όριο ΚΑΙ Groq πεσμένο', `status=${r.status} (το όριο ελέγχεται πρώτο → ${r.status === 429 ? 'σωστά 429' : 'ΠΡΟΣΟΧΗ'})`);
  m.set({ mode: 'ok' });
  // other users unaffected + coach still works at cap
  const b = await mk('photo2'); await sleep(200); r = await est(b.u, img); R.check(F, 'P12', 'Το όριο είναι ανά χρήστη: άλλος χρήστης δεν επηρεάζεται', r.status === 200 && r.j.used === 1, `${r.status}`, 'high');
  r = await u.post('/api/chat', { message: 'Έφτασα το όριο φωτογραφιών, μπορώ να συνεχίσω να μιλάω;' }); R.check(F, 'P13', 'Στο όριο φωτογραφιών ο coach (κείμενο) δουλεύει κανονικά', r.status === 200, `${r.status}`);
  // day rollover
  await ctx.db.q("UPDATE photo_estimates SET day=to_char((now() at time zone 'Europe/Athens')::date-1,'YYYY-MM-DD') WHERE user_id=$1", [a.uid]);
  await sleep(4150); r = await est(u, img); R.check(F, 'P14', 'Την επόμενη μέρα το όριο μηδενίζεται (προσομοίωση: οι εγγραφές μεταφέρθηκαν στο χθες)', r.status === 200 && r.j.used === 1, `${r.status} used=${r.j.used}`);
  // concurrency: double click
  const c = await mk('photo3'); await sleep(200); m.set({ delay: 1200, mode: 'ok' }); const both = await Promise.all([est(c.u, img), est(c.u, img)]);
  R.check(F, 'P15', 'Διπλό κλικ (2 ταυτόχρονες) → 1 επιτυχία + 1 «πιο αργά», μετράει 1', both.map(x => x.status).sort().join() === '200,429' && (await photoTotal(ctx, c.uid)) === 1, both.map(x => x.status).join(','));
  m.set({ delay: 0 });
  // English UI
  const e = await mk('photo4'); e.u.lang = 'en'; await ctx.db.q("DELETE FROM photo_estimates WHERE user_id=$1", [e.uid]);
  R.info(F, 'P16', 'Αγγλικό UI', 'το όριο ελέγχεται παραπάνω (el)· για EN το μήνυμα ορίου ' + (await (async () => { const rows = []; for (let i = 0; i < 10; i++) await ctx.db.q('INSERT INTO photo_estimates(user_id,day,ts,model,total_tokens) VALUES($1,to_char((now() at time zone \'Europe/Athens\')::date,\'YYYY-MM-DD\'),$2,$3,100)', [e.uid, Date.now(), 'x']); const x = await est(e.u, img); return `${x.status} «${x.j.error}»`; })()));
  return a;
}
// real Groq vision: ONE image per bot
async function photoReal(ctx, R, mk, file) {
  const F = 'photo'; const a = await mk('photoreal'); const ref = REF.find(x => x.file === file) || {};
  const t0 = Date.now(); const r = await a.u.post('/api/food-photo/estimate', { image: dataUrl(file) }); const ms = Date.now() - t0;
  R.log({ ev: 'real-photo', file, status: r.status, ms, total: r.j.total, items: (r.j.items || []).map(i => ({ n: i.name, g: i.grams, k: i.kcal, src: i.kcal_source })), tokens: r.j.tokens, error: r.j.error });
  if (r.status === 200) {
    const err = ref.ref_kcal ? Math.round(((r.j.total.kcal - ref.ref_kcal) / ref.ref_kcal) * 100) : null;
    R.check(F, 'P20', `Πραγματικό Groq vision (${file}): 200 με εκτίμηση`, true, `${ms}ms, ${r.j.total.kcal} kcal vs αναφορά ${ref.ref_kcal} (${err > 0 ? '+' : ''}${err}%), tokens=${JSON.stringify(r.j.tokens)}, items=${(r.j.items || []).map(i => i.name).join('/')}`);
    R.check(F, 'P20b', 'Η εκτίμηση πέφτει εντός ±35% της αναφοράς', err !== null && Math.abs(err) <= 35, `${err}%`, 'low');
  } else R.check(F, 'P20', `Πραγματικό Groq vision (${file}): φιλικό σφάλμα αν αποτύχει`, r.status === 503 && !/groq/i.test(JSON.stringify(r.j)), `${r.status} ${r.j.error}`, 'medium');
  return r;
}
module.exports = { photoSuite, photoReal };
