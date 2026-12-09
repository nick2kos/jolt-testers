'use strict';
// Orchestrator. Usage:  node run.js            → features 1+2 (+ real Groq bursts)
//                       PHOTO_ONLY=1 node run.js → only feature 3 (needs PHOTO_SRC dir with the photo build)
// Everything is local: scratch builds under /workspace/jolt-nf-work, local Postgres :55440, mock Groq :3499.
const L = require('./lib'); const { sleep, AppServer, mockGroq, pg, PG_URL, fs, path, DIR } = L;
const A = require('./bot-a'), B = require('./bot-b'), PB = require('./photo-bots');
const W = '/workspace/jolt-nf-work', APP = process.env.APP_DIR || W + '/app-live';
(async () => {
  const photoOnly = !!process.env.PHOTO_ONLY;
  const db = pg(PG_URL); const mock = mockGroq(3499); await mock.listen();
  const mailFile = path.join(DIR, 'mail-sink.jsonl'), mailNo = path.join(DIR, 'mail-sink-nomail.jsonl'); for (const f of [mailFile, mailNo]) if (!photoOnly) fs.writeFileSync(f, '');
  const ctx = { db, mock, mailFile, mailFileNoMail: mailNo };
  if (process.env.NOREAL) { // reuse the real-Groq results of run 1 (same coach code), so the shared free-tier key is not spent twice
    ctx.replay = {}; for (const b of ['bot-a', 'bot-b']) { const ev = L.readJsonl(path.join(DIR, 'run1-prerelease-merge', `log-${b}.jsonl`)); const res = JSON.parse(fs.readFileSync(path.join(DIR, 'run1-prerelease-merge', `results-${b}.json`))); ctx.replay[b] = { seq: ev.filter(e => e.ev === 'real-chat'), rows: res.rows.filter(r => /^G21/.test(r.id)) }; }
  }
  const servers = [];
  const mk = (o) => { const s = new AppServer(o); servers.push(s); return s; };
  const mockEnv = { GROQ_API_KEY: 'test-key-not-real', GROQ_URL: 'http://127.0.0.1:3499/v1', GROQ_BUDGET_MS: '9000', MAIL_PROVIDER: 'file', MAIL_SINK_FILE: mailFile };
  try {
    if (!photoOnly) {
      ctx.srv = mk({ name: 'email-mock', dir: APP, port: 3411, env: mockEnv }); ctx.base = 'http://127.0.0.1:3411';
      ctx.srvReal = mk({ name: 'email-real', dir: APP, port: 3412, env: { GROQ_API_KEY: process.env.GROQ_API_KEY, MAIL_PROVIDER: 'file', MAIL_SINK_FILE: mailFile } }); ctx.baseReal = 'http://127.0.0.1:3412';
      ctx.srvNoMail = mk({ name: 'email-nomail', dir: APP, port: 3413, env: { ...mockEnv, MAIL_PROVIDER: 'none', MAIL_SINK_FILE: mailNo } }); ctx.baseNoMail = 'http://127.0.0.1:3413';
      for (const s of servers) await s.start();
      console.log('--- bot A ---'); await A.run(ctx);
      console.log('--- bot B ---'); await B.run(ctx);
    } else {
      const dir = process.env.PHOTO_SRC; if (!dir) throw new Error('PHOTO_SRC missing');
      ctx.srvPhoto = mk({ name: 'photo', dir, port: 3421, env: { ...mockEnv, MAIL_PROVIDER: 'file' } }); ctx.basePhoto = 'http://127.0.0.1:3421'; await ctx.srvPhoto.start();
      ctx.photo = true; ctx.photoCtx = { base: ctx.basePhoto, db };
      // the photo build runs with the REAL key only for the single real image per bot → separate server
      ctx.srvPhotoReal = mk({ name: 'photo-real', dir, port: 3422, env: { GROQ_API_KEY: process.env.GROQ_API_KEY } }); ctx.basePhotoReal = 'http://127.0.0.1:3422'; await ctx.srvPhotoReal.start();
      const realCtx = { ...ctx };
      console.log('--- bot A photo ---'); await PB.runA(ctx);
      console.log('--- bot B photo ---'); await PB.runB(ctx);
    }
  } finally { for (const s of servers) await s.stop(); mock.close(); await db.end(); }
})().catch(e => { console.error(e); process.exit(1); });
