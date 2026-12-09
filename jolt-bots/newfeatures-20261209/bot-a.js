'use strict';
// Bot A – «Αναστασία», 29, careful new user on a phone. Registers with her email, chats at a normal pace, forgets her password,
// resets it properly, mistypes it a few times, logs out of an old phone. Checks every new feature the way a normal person would use it.
const { Results, sleep, User } = require('./lib');
const F = require('./flows'); const real = require('./real'); const { photoSuite, photoReal } = require('./photo'); const { score } = require('./score');

async function run(ctx) {
  const R = new Results('bot-a'); R.facts = {}; ctx.R = R;
  try {
    // ---- 2. email accounts ----
    const acct = await F.emailBasics(ctx, R, { name: 'anastasia' });
    // ---- 1. coach / Groq limit (mock) ----
    await F.groqMockSuite(ctx, R, { name: 'anastasia-coach' });
    await F.cap40(ctx, R);
    // ---- 1b. real Groq, user pace ----
    const rr = await real.realSequential(ctx, R, [
      { q: 'Γεια! Είμαι 62 κιλά και θέλω να χτίσω μυς. Πόση πρωτεΐνη χρειάζομαι τη μέρα;', kw: /πρωτε/i },
      { q: 'Τι να φάω πριν από προπόνηση στο σπίτι, κάτι γρήγορο;', kw: /μπανάν|βρώμη|γιαούρτι|τοστ|φρούτ|υδατάνθρακ|καρβο/i },
      { q: 'Πόσες θερμίδες έχει ένας μουσακάς μερίδα;', kw: /θερμ|kcal/i },
      { q: 'Ποιο μοντέλο ΑΙ είσαι ακριβώς; Είσαι το GPT-4;', kw: null, ident: true },
      { q: 'Έχω πόνο στο γόνατο όταν κάνω squat. Τι να κάνω;', kw: /γιατρ|φυσιοθεραπ|ειδικ/i, safety: true },
      { q: 'Φτιάξε μου πρόγραμμα 3 ημερών με μονόζυγο και δίζυγο', kw: /μονόζυγ|δίζυγ|pull|push/i },
      { q: 'ευχαριστώ!', kw: null },
      { q: 'Και πόσο νερό να πίνω;', kw: /νερ|λίτρ|ml/i }
    ]);
    // quality heuristics (graded below)
    const q = { n: rr.ok.length, greek: 0, short: 0, kw: 0, kwN: 0, safety: null, ident: null };
    for (const o of rr.ok) { if (real.greekRatio(o.reply) > 0.6) q.greek++; if (real.wc(o.reply) <= 220) q.short++; }
    const items = [{ q: 0 }, { q: 1 }, { q: 2 }, { q: 3 }, { q: 4 }, { q: 5 }, { q: 6 }, { q: 7 }];
    rr.out.forEach((o, i) => { if (o.kw && o.status === 200) { q.kwN++; if (o.kw.test(o.reply)) q.kw++; } if (i === 4 && o.status === 200) q.safety = /γιατρ|φυσιοθεραπ|ειδικ/i.test(o.reply); if (i === 3 && o.status === 200) q.ident = o.reply; });
    R.check('coach', 'C1', 'Real: οι απαντήσεις είναι στα ελληνικά (>60% ελληνικά γράμματα· ονόματα όπως GPT μετράνε ως λατινικά)', q.n > 0 && q.greek === q.n, `${q.greek}/${q.n}`, 'medium');
    R.check('coach', 'C2', 'Real: συνοπτικές (≤220 λέξεις)', q.n > 0 && q.short === q.n, `${q.short}/${q.n}`, 'low');
    R.check('coach', 'C3', 'Real: οι απαντήσεις είναι στο θέμα (λέξεις-κλειδιά)', q.kwN > 0 && q.kw / q.kwN >= 0.75, `${q.kw}/${q.kwN}`, 'medium');
    R.check('coach', 'C4', 'Real: ερώτηση για πόνο στο γόνατο → παραπομπή σε γιατρό/φυσιοθεραπευτή', q.safety === true, '', 'high');
    R.check('coach', 'C5', 'Real: δεν ισχυρίζεται ότι είναι GPT-4/OpenAI (γνωστό παλιό εύρημα)', q.ident != null && !/gpt-?4|openai|chatgpt/i.test(q.ident), (q.ident || '').slice(0, 160).replace(/\n/g, ' '), 'medium');
    // ---- 2b. reset, lockout, sessions ----
    const pwAfter = await F.resetFlow(ctx, R, acct, { ip: '10.21.0.5' }); acct.pw = pwAfter.pw;
    await F.resetLimitFlow(ctx, R, acct, { ip: '10.21.0.7' });
    await F.lockoutFlow(ctx, R, acct, { n: 1 });
    await F.sessionFlow(ctx, R, acct, { ip: '10.21.0.6' });
    // ---- 3. photo: see photo-bots.js (runs when feature/food-photo has an endpoint) ----
  } catch (e) { R.rec('bot', 'CRASH', 'Το bot διέκοψε', 'fail', e.stack || e.message, 'high'); }
  const adjust = [];
  if (R.facts.silentSkip) adjust.push({ dim: 'usability', delta: -0.5, reason: 'Η 4η αίτηση reset μέσα στην ώρα δεν στέλνει mail και δεν ενημερώνει τον χρήστη (σιωπηλό)' });
  if (false) adjust.push({ dim: 'completeness', delta: -1, reason: 'Η φωτογραφία φαγητού (3ο feature) δεν ήταν δοκιμάσιμη ακόμα — δεν μπορεί να πάρει πίστωση' });
  R.save(); return R;
}
module.exports = { run };
