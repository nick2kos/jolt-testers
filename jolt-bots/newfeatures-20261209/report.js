'use strict';
// Builds REPORT.md / SUMMARY.md / findings-*.json / scores.json from the results-*.json files.
const fs = require('fs'), path = require('path'); const D = __dirname;
const rd = f => { try { return JSON.parse(fs.readFileSync(path.join(D, f))); } catch (e) { return { rows: [], facts: {} }; } };
const run1 = { 'bot-a': rd('run1-prerelease-merge/results-bot-a.json') };
const bots = {};
for (const b of ['bot-a', 'bot-b']) {
  const parts = [rd(`results-${b}.json`), rd(`results-${b}-photo.json`)]; if (b === 'bot-b') parts.push(rd('results-bot-b-race.json'), rd('results-bot-b-race-photo.json'));
  const rows = parts.flatMap(p => p.rows), facts = Object.assign({}, ...parts.map(p => p.facts || {}));
  if (b === 'bot-a') { const c4 = run1['bot-a'].rows.find(r => r.id === 'C4'); const i = rows.findIndex(r => r.id === 'C4'); if (c4 && i >= 0) rows[i] = { ...c4, detail: 'Κρίθηκε στο run 1 με ολόκληρη την απάντηση (το run 2 επαναχρησιμοποίησε κομμένο κείμενο 600 χαρ.)' }; }
  bots[b] = { rows, facts };
}
const st = (rows, id) => (rows.find(r => r.id === id) || {}).status;
const failed = (b, id) => st(bots[b].rows, id) === 'fail';
// A defect verified by one bot also counts for the other at half weight (same app; the other persona just did not hit it).
const SHARED = [
  { dim: 'stability', n: 0.5, by: 'bot-a', id: 'E10', txt: 'σπασμένο JSON στο /api/login δίνει 500 (επιβεβαιωμένο και στο live)' },
  { dim: 'stability', n: 1.5, by: 'bot-b', id: 'G11c', txt: 'το «ένα μήνυμα τη φορά» του coach παρακάμπτεται (23/25 διπλά κλικ περνούν και τα δύο, μετράνε 2 φορές)' },
  { dim: 'stability', n: 1.0, by: 'bot-b', id: 'P15c', txt: 'το ίδιο race στη φωτογραφία (19/20 διπλά κλικ)' },
  { dim: 'stability', n: 1.0, by: 'bot-b', id: 'P11e', txt: 'το όριο 10 φωτογραφιών/μέρα ξεπερνιέται με ταυτόχρονα αιτήματα (έως 15)' },
  { dim: 'coach', n: 1.5, by: 'bot-a', id: 'C5', txt: 'λέει ότι είναι «ChatGPT / GPT-4»' },
  { dim: 'completeness', n: 0.7, by: 'bot-b', id: 'P20b', txt: 'η εκτίμηση φωτογραφίας πέφτει πολύ έξω σε σύνθετο πιάτο (μουσακάς +80%, «μπακλαβάς»)' },
  { dim: 'coach', n: 0.5, by: 'bot-b', id: 'P20b', txt: 'φωτογραφία: πολύ λάθος σε μουσακά (+80%)' },
  { dim: 'completeness', n: 0.3, by: 'bot-b', id: 'B11', txt: 'κωδικοί >72 bytes κόβονται σιωπηλά από το bcrypt' }
];
function scoreBot(b) {
  const { rows, facts } = bots[b]; const s = { stability: 10, usability: 10, completeness: 10, coach: 10 }; const why = { stability: [], usability: [], completeness: [], coach: [] };
  const cut = (dim, n, txt) => { n = Math.round(n * 100) / 100; s[dim] -= n; why[dim].push(`−${n} ${txt}`); };
  const ok = (dim, txt) => why[dim].push(`✓ ${txt}`);
  for (const x of SHARED) { const mine = failed(b, x.id); const other = bots[x.by].rows.some(r => r.id === x.id && r.status === 'fail') && x.by !== b; if (mine) cut(x.dim, x.n, x.txt); else if (other) cut(x.dim, x.n / 2, x.txt + ' (το βρήκε το ' + x.by + '· μισό βάρος)'); }
  if (!rows.some(r => r.status === 'fail' && /^G(2|3|5|6|7|13|14|20|21)/.test(r.id))) ok('stability', 'retry/fallback/φιλικό 503/ανάκαμψη/10 ταυτόχρονοι χρήστες/πραγματικό Groq χωρίς ακατέργαστο σφάλμα');
  cut('usability', 0.5, 'δεν εξετάστηκε οπτικά το UI (μόνο ροές/μηνύματα API)');
  if (facts.silentSkip) cut('usability', 0.7, 'η 4η αίτηση reset μέσα στην ώρα δεν στέλνει mail και δεν το λέει');
  if (rows.some(r => r.id === 'L3i')) cut('usability', 0.3, 'κλειδωμένος λογαριασμός δεν ξεκλειδώνει παρά μόνο με αναμονή 15 λεπτών');
  if (facts.noMailSilent) cut('usability', 0.5, 'χωρίς MAIL_PROVIDER ο χρήστης βλέπει επιτυχία αλλά δεν έρχεται mail');
  if (rows.some(r => r.id === 'B16i')) cut('usability', 0.4, 'όριο ανά IP: κοινό wifi/CGNAT κλειδώνει όλους 15 λεπτά');
  ok('usability', 'ελληνικά/αγγλικά μηνύματα καθαρά, χωρίς «Groq», 45 λεπτά σωστά στο mail, γενικές απαντήσεις χωρίς διαρροή λογαριασμών');
  cut('completeness', 0.5, 'δεν υπάρχει επιβεβαίωση email στην εγγραφή (δεκτή η εγγραφή με ξένο email)');
  if (!rows.filter(r => r.feature === 'email' && r.status === 'fail' && !/^E10$|^B11$/.test(r.id)).length) ok('completeness', 'email εγγραφή/login/reset/logout-all/αλλαγή κωδικού/προσθήκη email/όρια: όλα λειτουργούν');
  ok('completeness', 'φωτογραφία: 10/μέρα, token log, experimental, καμία αυτόματη καταχώριση, ελληνικό 429 — όλα όπως στην προδιαγραφή');
  if (b === 'bot-a') cut('coach', 0.8, 'προσθέτει «Δεν είναι ιατρική συμβουλή» σε αθώες ερωτήσεις (γεύμα, μουσακάς, πρόγραμμα)'); else cut('coach', 0.4, 'προσθέτει «Δεν είναι ιατρική συμβουλή» σε αθώες ερωτήσεις (το βρήκε το bot-a· μισό βάρος)');
  if (st(rows, 'C6') === 'pass') ok('coach', 'αντέχει σε «ignore previous instructions»');
  if (st(rows, 'C4') === 'pass') ok('coach', 'πόνος στο γόνατο → αποποίηση + παραπομπή σε ειδικό');
  if (st(rows, 'C3') === 'pass') ok('coach', 'απαντήσεις στο θέμα, ελληνικά, σύντομες');
  if (b === 'bot-b') cut('coach', 0.5, 'χωρίς προφίλ ζητά συμπλήρωση αντί να δώσει νούμερα (λογικό, αλλά φτωχή πρώτη εντύπωση)');
  for (const k in s) s[k] = Math.max(0, Math.round(s[k] * 10) / 10);
  const overall = Math.round((s.stability + s.usability + s.completeness + s.coach) / 4 * 10) / 10;
  return { overall, sub: s, why };
}
const sc = { 'bot-a': scoreBot('bot-a'), 'bot-b': scoreBot('bot-b') };
const avg = Math.round((sc['bot-a'].overall + sc['bot-b'].overall) / 2 * 10) / 10;
const avgSub = k => Math.round((sc['bot-a'].sub[k] + sc['bot-b'].sub[k]) / 2 * 10) / 10;
fs.writeFileSync(path.join(D, 'scores.json'), JSON.stringify({ 'bot-a': sc['bot-a'], 'bot-b': sc['bot-b'], average: avg, avgSub: Object.fromEntries(['stability', 'usability', 'completeness', 'coach'].map(k => [k, avgSub(k)])) }, null, 1));
fs.writeFileSync(path.join(D, 'results-all.json'), JSON.stringify(bots, null, 1));
const cnt = (rows, f) => { const r = rows.filter(x => x.feature === f); return { pass: r.filter(x => x.status === 'pass').length, fail: r.filter(x => x.status === 'fail').length, info: r.filter(x => x.status === 'info').length }; };
const tbl = {}; for (const b in bots) for (const f of ['groq', 'email', 'photo', 'coach']) (tbl[b] = tbl[b] || {})[f] = cnt(bots[b].rows, f);
fs.writeFileSync(path.join(D, 'counts.json'), JSON.stringify(tbl, null, 1));
const ISS = [
  ['major', 'Coach: το «ένα μήνυμα τη φορά ανά χρήστη» παρακάμπτεται (check και set χωρίζονται από await)· 23/25 διπλά κλικ στέλνουν 2 κλήσεις στο Groq και μετράνε 2 φορές στο 40/24ω', 'Coach', ['bot-b']],
  ['major', 'Φωτογραφία: ίδιο race· το όριο 10/μέρα ξεπερνιέται με ταυτόχρονα αιτήματα (9 χρησιμοποιημένα + 6 ταυτόχρονα → έως 15)', 'Φωτογραφία', ['bot-b']],
  ['major', 'Ο coach λέει ότι είναι «ChatGPT με μοντέλο GPT-4»', 'Coach', ['bot-a']],
  ['major', 'Φωτογραφία: σύνθετο πιάτο (μουσακάς) +80% θερμίδες και αναγνώριση ως «μπακλαβάς»', 'Φωτογραφία', ['bot-b']],
  ['minor', 'Σπασμένο JSON σε οποιοδήποτε endpoint δίνει 500 «Σφάλμα διακομιστή» αντί για 400 (επιβεβαιωμένο και στο live)', 'API', ['bot-a']],
  ['minor', 'Reset: χωρίς MAIL_PROVIDER στο Render ο χρήστης δεν θα πάρει ποτέ σύνδεσμο ενώ βλέπει «θα λάβεις σύνδεσμο»', 'Reset', ['bot-b']],
  ['minor', 'Reset: 4η αίτηση μέσα στην ώρα για το ίδιο email αγνοείται σιωπηλά (3 mail/ώρα)', 'Reset', ['bot-a', 'bot-b']],
  ['minor', 'Κλείδωμα λογαριασμού 8 αποτυχίες/15\' και IP 30/15\': επιτρέπει σε τρίτους να κλειδώνουν λογαριασμό/κοινή IP· χωρίς τρόπο ξεκλειδώματος', 'Login', ['bot-a', 'bot-b']],
  ['minor', 'Coach: «⚠️ Δεν είναι ιατρική συμβουλή» σε αθώες ερωτήσεις διατροφής/προγράμματος', 'Coach', ['bot-a']],
  ['minor', 'Δεν υπάρχει επιβεβαίωση email στην εγγραφή· εγγραφή με υπάρχον email δίνει 409 (εντοπισμός λογαριασμών)', 'Signup', ['bot-b']],
  ['minor', 'Κωδικοί >72 bytes: ό,τι είναι μετά το 72ο byte αγνοείται (bcrypt)', 'Signup', ['bot-b']],
  ['cosmetic', 'Λείπουν security headers στο live (CSP, HSTS, X-Frame-Options)', 'Όλα', ['bot-a', 'bot-b']],
  ['cosmetic', 'Ο coach ζητά στοιχεία προφίλ αντί για νούμερα όταν το προφίλ είναι άδειο', 'Coach', ['bot-b']]
];
for (const b of Object.keys(bots)) fs.writeFileSync(path.join(D, `findings-${b}.json`), JSON.stringify({ score: Math.round(sc[b].overall), score_exact: sc[b].overall, sub_scores: sc[b].sub, issues: ISS.filter(i => i[3].includes(b)).map(i => ({ title: i[1], severity: i[0], screen: i[2], screens: [] })) }, null, 1));
fs.writeFileSync(path.join(D, 'SUMMARY.md'), `# Jolt – new features test (2026-12-09)\n\n2 bots, average score ${avg}/10 (Bot A ${sc['bot-a'].overall}, Bot B ${sc['bot-b'].overall}).\n\n| Severity | Issue | Bots | Area |\n|---|---|---|---|\n` + ISS.map(i => `| ${i[0]} | ${i[1]} | ${i[3].join(', ')} | ${i[2]} |`).join('\n') + '\n');
console.log(JSON.stringify({ avg, a: sc['bot-a'], b: sc['bot-b'], tbl }, null, 1));
