'use strict';
// Reusable flows shared by both bots. Each flow records pass/fail checks through R (Results).
const { sleep, rnd, User, linkToken, readJsonl, bcrypt, redact } = require('./lib');
const PW = () => 'Tt!' + rnd(12);
const GROQ_WORD = /groq/i;

async function signupEmail(ctx, R, who, opts = {}) {
  const u = new User(ctx.base, R, { ip: opts.ip, lang: opts.lang });
  const email = opts.email || `${who}.${rnd(6)}@example.test`;
  const pw = opts.pw || PW();
  const r = await u.post('/api/signup', { email, password: pw });
  return { u, email, pw, r, ok: r.status === 200 };
}
const mailsTo = (ctx, email) => readJsonl(ctx.mailFile).filter(m => String(m.to).toLowerCase() === String(email).toLowerCase());
async function waitMail(ctx, email, n = 1, ms = 3000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = mailsTo(ctx, email); if (m.length >= n) return m[m.length - 1]; await sleep(100); } return null; }
const userId = async (ctx, email) => (await ctx.db.q1('SELECT id FROM users WHERE lower(email)=lower($1)', [email]) || {}).id;
const chatRows = async (ctx, uid) => +(await ctx.db.q1("SELECT count(*)::int n FROM chat WHERE user_id=$1 AND role='user'", [uid])).n;
async function freshChatUser(ctx, R, tag) { const s = await signupEmail(ctx, R, tag); if (!s.ok) throw new Error('signup failed ' + s.r.status + JSON.stringify(s.r.j)); s.uid = await userId(ctx, s.email); return s; }
const clean = (j) => JSON.stringify(j || {});
const leaks = (txt) => GROQ_WORD.test(txt) || /gsk_|api[_ ]?key|stack|at .*\.js:\d+|ECONN|ENOTFOUND|rate limit reached|tokens per minute/i.test(txt);

// ================== FEATURE 1: coach / Groq rate-limit fix (mock Groq) ==================
async function groqMockSuite(ctx, R, P = {}) {
  const F = 'groq', m = ctx.mock;
  // happy path
  m.set({ mode: 'ok', delay: 0 }); m.reset();
  const a = await freshChatUser(ctx, R, P.name || 'coach');
  let r = await a.u.post('/api/chat', { message: P.greeting || 'Γεια! Τι να φάω πριν την προπόνηση;' });
  R.check(F, 'G1', 'Κανονικό μήνυμα στον coach → 200 με απάντηση', r.status === 200 && /mock coach/.test(r.j.reply || ''), `status=${r.status}`, 'high');
  R.check(F, 'G1b', 'Το επιτυχημένο μήνυμα μετράει ακριβώς 1 στο όριο', (await chatRows(ctx, a.uid)) === 1);
  // retried 429s then success
  await sleep(3200); m.set({ mode: 'flaky', flakyN: 4 }); m.reset(); const t0 = Date.now();
  r = await a.u.post('/api/chat', { message: 'Και μετά την προπόνηση;' });
  R.check(F, 'G2', 'Mock 429 ×4 → ο coach ξαναδοκιμάζει και απαντά 200', r.status === 200, `status=${r.status} hits=${m.st.hits} ${Date.now() - t0}ms`, 'high');
  R.check(F, 'G2b', 'Retry: >4 αιτήματα στο Groq και μετρήθηκε 1 φορά (όχι ανά retry)', m.st.hits > 4 && (await chatRows(ctx, a.uid)) === 2, `hits=${m.st.hits} rows=${await chatRows(ctx, a.uid)}`);
  // total failure
  await sleep(3200); m.set({ mode: 'fail' }); m.reset(); const before = await chatRows(ctx, a.uid); const t1 = Date.now();
  r = await a.u.post('/api/chat', { message: 'Αυτό θα αποτύχει' });
  R.check(F, 'G3', 'Πλήρης αποτυχία → 503 + Retry-After: 10', r.status === 503 && r.ra === '10', `status=${r.status} ra=${r.ra} ${Date.now() - t1}ms`, 'high');
  R.check(F, 'G3b', 'Φιλικό ελληνικό μήνυμα χωρίς «Groq»/τεχνικές λεπτομέρειες', !leaks(clean(r.j)) && /[Α-Ωα-ω]/.test(r.j.error || ''), r.j.error, 'high');
  R.check(F, 'G3c', 'Η αποτυχία μένει μέσα σε ~12s (budget)', Date.now() - t1 < 14000, `${Date.now() - t1}ms`);
  R.check(F, 'G4', 'Αποτυχημένο μήνυμα ΔΕΝ μετράει στο όριο 40/24ω ούτε αποθηκεύεται', (await chatRows(ctx, a.uid)) === before, `rows ${before}→${await chatRows(ctx, a.uid)}`, 'high');
  const en = new User(ctx.base, R, { ip: a.u.ip, lang: 'en' }); en.cookie = a.u.cookie;
  r = await en.post('/api/chat', { message: 'again please' });
  R.check(F, 'G3d', 'Αγγλικό UI (X-Lang: en) → αγγλικό μήνυμα, χωρίς «Groq»', r.status === 503 && /busy|try again/i.test(r.j.error || '') && !leaks(clean(r.j)), r.j.error);
  r = await a.u.post('/api/chat', { message: 'αμέσως ξανά' });
  R.info(F, 'G3e', 'Άμεσο νέο μήνυμα μετά από αποτυχία', `status=${r.status} (το 3s cooldown ${r.status === 429 ? 'ισχύει' : 'ΔΕΝ ισχύει'} μετά από αποτυχία)`);
  // recover
  await sleep(3200); m.set({ mode: 'ok' }); r = await a.u.post('/api/chat', { message: 'ξανά;' });
  R.check(F, 'G5', 'Μετά την αποτυχία ο coach ανακάμπτει (200)', r.status === 200, `status=${r.status}`, 'high');
  // 500s upstream
  await sleep(3200); m.set({ mode: 'f500' }); r = await a.u.post('/api/chat', { message: 'upstream 500' });
  R.check(F, 'G6', 'Groq 500 → 503 φιλικό (όχι 500/stacktrace)', r.status === 503 && !leaks(clean(r.j)), `status=${r.status} ${r.j.error || ''}`);
  // model fallback
  await sleep(3200); m.set({ mode: 'ok', badModels: ['openai/gpt-oss-120b'] }); m.reset();
  r = await a.u.post('/api/chat', { message: 'fallback test' });
  const models = [...new Set(m.st.log.map(x => x.model))];
  R.check(F, 'G7', 'Το πρώτο μοντέλο 429 → fallback σε άλλο μοντέλο, 200', r.status === 200 && models.length >= 1 && !(models.length === 1 && models[0] === 'openai/gpt-oss-120b'), `models tried=${models.join(',')}`, 'high');
  m.set({ badModels: [] });
  return a;
}

async function cap40(ctx, R) {
  const F = 'groq', m = ctx.mock; m.set({ mode: 'ok', delay: 0 });
  const a = await freshChatUser(ctx, R, 'cap');
  const now = Date.now();
  for (let i = 0; i < 38; i++) await ctx.db.q("INSERT INTO chat(user_id,role,content,ts) VALUES($1,'user','seed',$2)", [a.uid, now - 5000 + i]);
  let r = await a.u.post('/api/chat', { message: 'μήνυμα 39' });
  R.check(F, 'G10a', 'Όριο 40/24ω: το 39ο μήνυμα περνά', r.status === 200, `status=${r.status}`);
  await sleep(3200); r = await a.u.post('/api/chat', { message: 'μήνυμα 40' });
  R.check(F, 'G10b', 'Όριο 40/24ω: το 40ό μήνυμα περνά', r.status === 200, `status=${r.status}`);
  await sleep(3200); r = await a.u.post('/api/chat', { message: 'μήνυμα 41' });
  R.check(F, 'G10c', 'Όριο 40/24ω: το 41ο → 429 με ελληνικό μήνυμα', r.status === 429 && /40/.test(r.j.error || ''), `${r.status} ${r.j.error}`);
  // failures don't eat the quota at the boundary
  m.set({ mode: 'fail' });
  await ctx.db.q("DELETE FROM chat WHERE user_id=$1 AND content='seed' AND ts<$2", [a.uid, now - 4990]);
  await sleep(3200); const rows = await chatRows(ctx, a.uid); r = await a.u.post('/api/chat', { message: 'fail near cap' });
  R.check(F, 'G10d', 'Στο όριο, αποτυχία Groq → 503 (όχι 429) και ο μετρητής δεν αυξάνεται', r.status === 503 && (await chatRows(ctx, a.uid)) === rows, `${r.status} rows ${rows}→${await chatRows(ctx, a.uid)}`);
  m.set({ mode: 'ok' });
}

// ================== FEATURE 2: email accounts, reset, limits ==================
async function emailBasics(ctx, R, P = {}) {
  const F = 'email';
  const anon = new User(ctx.base, R);
  let r = await anon.get('/api/auth-config');
  R.check(F, 'E1', '/api/auth-config → email:true, pwMin:8', r.j.email === true && r.j.pwMin === 8, clean(r.j), 'high');
  // validation
  const bad = ['', 'plainaddress', 'a@b', 'a b@c.com', 'x@@y.com', '<script>@x.com', 'a..b@x.com'];
  let okRej = true; for (const e of bad) { const x = await new User(ctx.base, R).post('/api/signup', { email: e, password: PW() }); if (x.status !== 400) { okRej = false; R.info(F, 'E2x', 'email δεκτό ενώ δεν έπρεπε', `${JSON.stringify(e)} → ${x.status}`); } }
  R.check(F, 'E2', 'Άκυρα email απορρίπτονται (400)', okRej);
  r = await new User(ctx.base, R).post('/api/signup', { email: `s7.${rnd(5)}@example.test`, password: 'abc1234' });
  R.check(F, 'E3', 'Κωδικός 7 χαρακτήρων → 400 με ελληνικό μήνυμα', r.status === 400 && /8/.test(r.j.error || ''), `${r.status} ${r.j.error}`, 'high');
  const email = `${P.name || 'user'}.${rnd(6)}@Example.Test`;
  const pw = PW() + 'ΑΒ';
  const u = new User(ctx.base, R); r = await u.post('/api/signup', { email, password: pw.slice(0, 8) === pw ? pw : pw });
  R.check(F, 'E4', 'Εγγραφή με email → 200, username από το email, session cookie', r.status === 200 && r.j.ok && !!r.j.username && !!u.cookie, `${r.status} username=${r.j.username}`, 'high');
  const sc = u.setCookies.join(';');
  R.check(F, 'E4b', 'Cookie sid: HttpOnly + SameSite=Lax', /HttpOnly/i.test(sc) && /SameSite=Lax/i.test(sc), sc.replace(/sid=[^;]+/, 'sid=…'));
  const sec = await new User(ctx.base, R, { ip: u.ip }).req('POST', '/api/login', { email, password: pw }, { 'X-Forwarded-Proto': 'https' }); 
  R.check(F, 'E4c', 'Πίσω από HTTPS proxy το cookie είναι Secure', /;\s*Secure/i.test(sec.headers.get('set-cookie') || ''), (sec.headers.get('set-cookie') || '').replace(/sid=[^;]+/, 'sid=…'));
  r = await u.get('/api/me'); R.check(F, 'E5', 'Μετά την εγγραφή το /api/me δουλεύει και δείχνει email σε μικρά', r.status === 200 && (r.j.email || '').toLowerCase() === email.toLowerCase(), `${r.status} email=${r.j.email}`);
  // duplicates
  for (const [lbl, e] of [['ίδιο email', email], ['κεφαλαία/μικρά', email.toUpperCase()], ['με κενά γύρω', '  ' + email + ' ']]) {
    const x = await new User(ctx.base, R).post('/api/signup', { email: e, password: PW() });
    R.check(F, 'E6', `Διπλό email (${lbl}) → 409`, x.status === 409, `${x.status} ${x.j.error || ''}`, 'high');
  }
  // login
  const l1 = new User(ctx.base, R); r = await l1.post('/api/login', { email: email.toUpperCase(), password: pw });
  R.check(F, 'E7', 'Login με email (case-insensitive) → 200', r.status === 200 && r.j.ok, `${r.status}`, 'high');
  const l2 = new User(ctx.base, R); r = await l2.post('/api/login', { login: r.j.username, password: pw });
  R.check(F, 'E7b', 'Login και με το username που βγήκε από το email', r.status === 200, `${r.status}`);
  const wrongKnown = await new User(ctx.base, R).post('/api/login', { email, password: 'wrong-pass-1' });
  const wrongUnknown = await new User(ctx.base, R).post('/api/login', { email: `nobody.${rnd(6)}@example.test`, password: 'wrong-pass-1' });
  R.check(F, 'E8', 'Λάθος κωδικός vs άγνωστο email: ίδια απάντηση (όχι user enumeration στο login)', wrongKnown.status === 401 && wrongUnknown.status === 401 && wrongKnown.j.error === wrongUnknown.j.error, `${wrongKnown.status}/${wrongUnknown.status} «${wrongKnown.j.error}»`, 'medium');
  const tk = [], tu = []; for (let i = 0; i < 4; i++) { tk.push((await new User(ctx.base, R).post('/api/login', { email, password: 'wrongwrong' + i })).ms); tu.push((await new User(ctx.base, R).post('/api/login', { email: `nx${i}.${rnd(4)}@example.test`, password: 'wrongwrong' })).ms); }
  const med = a => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
  R.check(F, 'E8b', 'Χρόνος απάντησης γνωστού/άγνωστου email παρόμοιος (±150ms)', Math.abs(med(tk) - med(tu)) < 150, `known≈${med(tk)}ms unknown≈${med(tu)}ms`, 'low');
  // legacy client (username-only signup) against email mode
  r = await new User(ctx.base, R).post('/api/signup', { username: 'legacy_' + rnd(5), password: PW() });
  R.check(F, 'E9', 'Παλιό πρόγραμμα (signup μόνο με username) → καθαρό 400, όχι 500', r.status === 400, `${r.status} ${r.j.error || ''}`);
  r = await new User(ctx.base, R).req('POST', '/api/login', '{"email":', { }); 
  R.check(F, 'E10', 'Σπασμένο JSON στο login → 400 (όχι 500/stack)', r.status === 400 && !/at .*js:\d+/.test(r.txt), `${r.status}`, 'low');
  return { u, email, pw };
}

async function resetFlow(ctx, R, acct, P = {}) {
  const F = 'email', anon = new User(ctx.base, R, { ip: P.ip });
  const { email, pw } = acct;
  const dev1 = new User(ctx.base, R, { ip: anon.ip }); await dev1.post('/api/login', { email, password: pw }); // an existing session that should die
  let r = await anon.post('/api/password/request-reset', { email });
  const mail = await waitMail(ctx, email, 1);
  R.check(F, 'R1', 'Αίτηση reset → generic 200 και φτάνει mail στη διεύθυνση', r.status === 200 && r.j.ok && !!mail, `${r.status}`, 'high');
  const tok = linkToken(mail && mail.text);
  R.check(F, 'R2', 'Το mail έχει σύνδεσμο /reset#token=… (token στο fragment)', !!tok && /http:\/\/localhost:\d+\/reset#token=/.test(mail.text), '');
  const row = tok && await ctx.db.q1('SELECT created, expires, token_hash FROM password_reset_tokens WHERE user_id=$1 ORDER BY id DESC LIMIT 1', [await userId(ctx, email)]);
  const mins = row ? (row.expires - row.created) / 60000 : null;
  R.check(F, 'R3', 'Ισχύς συνδέσμου = 45 λεπτά (όπως είπε ο Νικόλας)', Math.round(mins) === 45, `DB: ${mins} λεπτά`, 'medium');
  R.check(F, 'R3b', 'Το κείμενο του mail λέει «45 λεπτά» και το EN «45 minutes»', /45 λεπτά/.test(mail.text) || /45 minutes/.test(mail.text), (mail.text || '').split('\n').filter(l => /λεπτά|minutes/.test(l))[0]);
  R.check(F, 'R4', 'Στη βάση αποθηκεύεται μόνο το SHA-256 (όχι το raw token)', row && row.token_hash !== tok && row.token_hash.length === 64, '', 'high');
  R.check(F, 'R4b', 'Το mail δεν γράφεται στα logs του server (token/σύνδεσμος)', tok && !ctx.srv.logText().includes(tok), '', 'high');
  const pg = await new User(ctx.base, R).get('/reset');
  R.check(F, 'R5', 'GET /reset σερβίρει την εφαρμογή (200 HTML)', pg.status === 200 && /<html/i.test(pg.txt), `${pg.status}`);
  // weak new password must not burn the token
  r = await anon.post('/api/password/reset', { token: tok, password: 'short' });
  R.check(F, 'R6', 'Reset με κωδικό <8 → 400 και ο σύνδεσμος ΔΕΝ καταναλώνεται', r.status === 400, `${r.status} ${r.j.error}`);
  const np = PW() + 'Ω';
  r = await anon.post('/api/password/reset', { token: tok, password: np });
  R.check(F, 'R7', 'Reset με έγκυρο σύνδεσμο → 200', r.status === 200 && r.j.ok, `${r.status} ${r.j.error || ''}`, 'high');
  r = await dev1.get('/api/me'); R.check(F, 'R8', 'Μετά το reset οι παλιές συνεδρίες τερματίζονται (401)', r.status === 401, `${r.status}`, 'high');
  r = await new User(ctx.base, R, { ip: anon.ip }).post('/api/login', { email, password: pw }); R.check(F, 'R9', 'Ο παλιός κωδικός δεν δουλεύει πια', r.status === 401, `${r.status}`, 'high');
  r = await new User(ctx.base, R, { ip: anon.ip }).post('/api/login', { email, password: np }); R.check(F, 'R10', 'Ο νέος κωδικός δουλεύει', r.status === 200, `${r.status}`, 'high');
  r = await anon.post('/api/password/reset', { token: tok, password: PW() }); R.check(F, 'R11', 'Επαναχρησιμοποίηση του ίδιου συνδέσμου → 400 (μία χρήση)', r.status === 400, `${r.status} ${r.j.error || ''}`, 'high');
  R.check(F, 'R11b', 'Το μήνυμα λάθους είναι στα ελληνικά και λέει «έληξε ή έχει ήδη χρησιμοποιηθεί»', /έληξε|χρησιμοποιηθεί/.test(r.j.error || ''), r.j.error);
  // expired
  await ctx.db.q("DELETE FROM login_attempts WHERE kind='reset'"); // the 3-mails-per-hour per-account limit is tested separately
  await anon.post('/api/password/request-reset', { email }); const m2 = await waitMail(ctx, email, 2); const t2 = linkToken(m2.text);
  const uid = await userId(ctx, email);
  await ctx.db.q('UPDATE password_reset_tokens SET expires=$1 WHERE user_id=$2 AND used_at IS NULL', [Date.now() - 1000, uid]);
  r = await anon.post('/api/password/reset', { token: t2, password: PW() }); R.check(F, 'R12', 'Ληγμένος σύνδεσμος (μετά τα 45\') → 400', r.status === 400, `${r.status}`, 'high');
  // 44 min still valid / 46 min expired (boundary), by shifting created+expires
  await anon.post('/api/password/request-reset', { email }); const m3 = await waitMail(ctx, email, 3); const t3 = linkToken(m3.text);
  await ctx.db.q('UPDATE password_reset_tokens SET created=created-$1, expires=expires-$1 WHERE user_id=$2 AND used_at IS NULL', [44 * 60e3, uid]);
  r = await anon.post('/api/password/reset', { token: t3, password: np }); R.check(F, 'R13', 'Σύνδεσμος 44 λεπτών ακόμη ισχύει → 200', r.status === 200, `${r.status}`);
  // newer link kills older
  await ctx.db.q("DELETE FROM login_attempts WHERE kind='reset'");
  await anon.post('/api/password/request-reset', { email }); const ma = await waitMail(ctx, email, 4); const ta = linkToken(ma.text);
  await sleep(1100); await anon.post('/api/password/request-reset', { email }); const mb = await waitMail(ctx, email, 5); const tb = linkToken(mb.text);
  r = await anon.post('/api/password/reset', { token: ta, password: PW() });
  R.check(F, 'R14', 'Νέα αίτηση ακυρώνει τον προηγούμενο σύνδεσμο', r.status === 400 && ta !== tb, `old→${r.status}`);
  // garbage tokens
  const junk = [null, '', 'abc', 'x'.repeat(43), tb.slice(0, -1) + (tb.endsWith('A') ? 'B' : 'A'), "' OR 1=1 --", 'A'.repeat(500), { $ne: 1 }, [tb]];
  let allBad = true; for (const j of junk) { const x = await anon.post('/api/password/reset', { token: j, password: PW() }); if (x.status !== 400) { allBad = false; R.info(F, 'R15x', 'junk token δεν έδωσε 400', `${JSON.stringify(j).slice(0, 40)} → ${x.status}`); } }
  R.check(F, 'R15', 'Άκυρα/παραποιημένα tokens (SQLi, object, array, 500 χαρ.) → 400', allBad, '', 'high');
  const pf = PW() + 'Ζ'; r = await anon.post('/api/password/reset', { token: tb, password: pf }); R.check(F, 'R16', 'Το σωστό (νεότερο) token ισχύει ακόμα μετά από όλα τα λάθη', r.status === 200, `${r.status}`);
  return { pw: pf };
}


// ---- per-account login lockout (8 failed / 15 min), persistence across a server restart, other accounts unaffected ----
async function lockoutFlow(ctx, R, acct, P = {}) {
  const F = 'email', ip = P.ip || '10.77.' + (P.n || 1) + '.1';
  const other = await signupEmail(ctx, R, 'bystander', { ip: '10.88.' + (P.n || 1) + '.2' });
  const attacker = () => new User(ctx.base, R, { ip });
  await ctx.db.q("DELETE FROM login_attempts WHERE kind='login'"); // earlier wrong-password checks of this bot already counted against the same account
  let last, statuses = [];
  for (let i = 1; i <= 8; i++) { last = await attacker().post('/api/login', { email: acct.email, password: 'wrong-' + i + rnd(3) }); statuses.push(last.status); }
  R.check(F, 'L1', '8 λάθος κωδικοί → όλοι 401 (ακόμη όχι κλείδωμα)', statuses.every(s => s === 401), statuses.join(','));
  let r = await attacker().post('/api/login', { email: acct.email, password: 'wrong-9' });
  R.check(F, 'L2', 'Η 9η προσπάθεια → 429 «Πολλές προσπάθειες» (όριο ανά λογαριασμό)', r.status === 429, `${r.status} ${r.j.error}`, 'high');
  r = await new User(ctx.base, R, { ip: '10.99.' + (P.n || 1) + '.9' }).post('/api/login', { email: acct.email, password: acct.pw });
  R.check(F, 'L3', 'Κλειδωμένος λογαριασμός: ακόμη και ο ΣΩΣΤΟΣ κωδικός από άλλη IP → 429 (κλείδωμα ανά λογαριασμό)', r.status === 429, `${r.status}`, 'low');
  R.info(F, 'L3i', 'Σχεδιαστικό trade-off', 'Όποιος ξέρει το email κάποιου μπορεί να τον κλειδώσει για 15 λεπτά με 8 λάθος προσπάθειες (account lockout DoS). Αποδεκτό για εφαρμογή αυτού του μεγέθους, αλλά ο χρήστης δεν έχει τρόπο να το ξεκλειδώσει εκτός από αναμονή.');
  r = await new User(ctx.base, R, { ip: other.u.ip }).post('/api/login', { email: other.email, password: other.pw });
  R.check(F, 'L4', 'Άλλος λογαριασμός δεν επηρεάζεται από το κλείδωμα', r.status === 200, `${r.status}`, 'high');
  await ctx.srv.restart();
  r = await new User(ctx.base, R, { ip: '10.99.' + (P.n || 1) + '.10' }).post('/api/login', { email: acct.email, password: acct.pw });
  R.check(F, 'L5', 'Το κλείδωμα επιβιώνει επανεκκίνηση server (persistent στη βάση)', r.status === 429, `${r.status}`, 'high');
  await ctx.db.q("UPDATE login_attempts SET created=created-$1 WHERE kind='login'", [16 * 60e3]);
  r = await new User(ctx.base, R, { ip: '10.99.' + (P.n || 1) + '.11' }).post('/api/login', { email: acct.email, password: acct.pw });
  R.check(F, 'L6', 'Μετά από 15 λεπτά (προσομοίωση) το κλείδωμα λήγει και ο σωστός κωδικός μπαίνει', r.status === 200, `${r.status}`, 'high');
  // a successful login should not reset... check that fails are counted per window not per streak
  for (let i = 0; i < 7; i++) await attacker().post('/api/login', { email: acct.email, password: 'bad' + i });
  r = await new User(ctx.base, R, { ip: '10.99.' + (P.n || 1) + '.12' }).post('/api/login', { email: acct.email, password: acct.pw });
  R.check(F, 'L7', '7 αποτυχίες < όριο: ο σωστός κωδικός ακόμη μπαίνει', r.status === 200, `${r.status}`);
  const after = await new User(ctx.base, R, { ip: '10.99.' + (P.n || 1) + '.13' }).post('/api/login', { email: acct.email, password: 'bad8' });
  const again = await new User(ctx.base, R, { ip: '10.99.' + (P.n || 1) + '.14' }).post('/api/login', { email: acct.email, password: acct.pw });
  R.info(F, 'L7b', 'Επιτυχής σύνδεση ΔΕΝ μηδενίζει τον μετρητή αποτυχιών', `μετά 7 αποτυχίες + 1 επιτυχία + 1 αποτυχία → σωστός κωδικός δίνει ${again.status} (ο μετρητής μετράει αποτυχίες στο παράθυρο, όχι διαδοχικές)`);
  await ctx.db.q("DELETE FROM login_attempts WHERE kind='login'");
}

// ---- sessions: logout, logout everywhere, change password ----
async function sessionFlow(ctx, R, acct, P = {}) {
  const F = 'email', ip = P.ip || '10.66.1.1';
  const d1 = new User(ctx.base, R, { ip }), d2 = new User(ctx.base, R, { ip }), d3 = new User(ctx.base, R, { ip });
  for (const d of [d1, d2, d3]) await d.post('/api/login', { email: acct.email, password: acct.pw });
  let r = await d1.post('/api/logout'); const a = await d1.get('/api/me'), b = await d2.get('/api/me');
  R.check(F, 'S1', 'Logout μιας συσκευής: αυτή βγαίνει (401), οι άλλες μένουν', a.status === 401 && b.status === 200, `d1=${a.status} d2=${b.status}`, 'high');
  r = await d2.post('/api/logout-all'); const c = await d2.get('/api/me'), e = await d3.get('/api/me');
  R.check(F, 'S2', 'Logout από όλες τις συσκευές: όλες οι συνεδρίες τερματίζονται', r.status === 200 && c.status === 401 && e.status === 401, `ended=${r.j.ended} d2=${c.status} d3=${e.status}`, 'high');
  r = await new User(ctx.base, R, { ip }).post('/api/logout-all'); R.check(F, 'S3', 'logout-all χωρίς σύνδεση → 401', r.status === 401, `${r.status}`);
  const s1 = new User(ctx.base, R, { ip }), s2 = new User(ctx.base, R, { ip }); await s1.post('/api/login', { email: acct.email, password: acct.pw }); await s2.post('/api/login', { email: acct.email, password: acct.pw });
  const np = PW() + 'Ξ';
  r = await s1.post('/api/password/change', { current: 'nope-nope-1', password: np }); R.check(F, 'S4', 'Αλλαγή κωδικού με λάθος τωρινό → 400', r.status === 400, `${r.status} ${r.j.error}`);
  r = await s1.post('/api/password/change', { current: acct.pw, password: 'short' }); R.check(F, 'S5', 'Αλλαγή κωδικού σε <8 χαρακτήρες → 400', r.status === 400, `${r.status}`);
  r = await s1.post('/api/password/change', { current: acct.pw, password: np }); const o = await s2.get('/api/me'), me = await s1.get('/api/me');
  R.check(F, 'S6', 'Αλλαγή κωδικού: η τρέχουσα συνεδρία μένει, οι άλλες τερματίζονται', r.status === 200 && o.status === 401 && me.status === 200, `change=${r.status} other=${o.status} current=${me.status}`, 'high');
  acct.pw = np;
}

// signup that works with either build (email build → email signup, username build → username signup)
async function signupEmailAny(c, R, tag) {
  const cfg = await new User(c.base, R).get('/api/auth-config');
  if (cfg.j && cfg.j.email === true) return signupEmail(c, R, tag);
  const u = new User(c.base, R); const name = (tag + '_' + rnd(6)).slice(0, 30); const pw = PW();
  const r = await u.post('/api/signup', { username: name, password: pw });
  return { u, email: null, name, pw, r, ok: r.status === 200 };
}
async function userIdAny(c, s) { const row = s.email ? await c.db.q1('SELECT id FROM users WHERE lower(email)=lower($1)', [s.email]) : await c.db.q1('SELECT id FROM users WHERE username=$1', [s.name]); return row && row.id; }

// 3 reset mails per hour per address; the 4th request is skipped silently (same generic answer)
async function resetLimitFlow(ctx, R, acct, P = {}) {
  const F = 'email', ip = P.ip || '10.55.0.5', an = new User(ctx.base, R, { ip });
  await ctx.db.q("DELETE FROM login_attempts WHERE kind='reset'");
  const n0 = mailsTo(ctx, acct.email).length, resp = [];
  for (let i = 0; i < 5; i++) { resp.push(await an.post('/api/password/request-reset', { email: acct.email })); await sleep(150); }
  await sleep(600); const sent = mailsTo(ctx, acct.email).length - n0;
  R.check(F, 'R20', 'Όριο reset: το πολύ 3 mail/ώρα ανά διεύθυνση (5 αιτήσεις → 3 mail)', sent === 3, `mails=${sent}, statuses=${resp.map(r => r.status).join(',')}`, 'medium');
  R.check(F, 'R20b', 'Όλες οι αιτήσεις δίνουν την ίδια γενική απάντηση (όχι διαρροή ότι υπάρχει λογαριασμός)', resp.every(r => r.status === 200 && r.j.message === resp[0].j.message), resp.map(r => r.status).join(','), 'high');
  R.facts.silentSkip = sent < 5 && resp.every(r => r.status === 200 && r.j.message === resp[0].j.message);
  const unknown = await an.post('/api/password/request-reset', { email: `ghost.${rnd(5)}@example.test` });
  R.check(F, 'R21', 'Άγνωστο email → ίδια απάντηση με γνωστό (καμία user enumeration στο reset)', unknown.status === 200 && unknown.j.message === resp[0].j.message, `${unknown.status}`, 'high');
  await ctx.db.q("DELETE FROM login_attempts WHERE kind='reset'");
}
module.exports = { resetLimitFlow, signupEmailAny, userIdAny, lockoutFlow, sessionFlow, PW, signupEmail, mailsTo, waitMail, userId, chatRows, freshChatUser, groqMockSuite, cap40, emailBasics, resetFlow, leaks, clean };
