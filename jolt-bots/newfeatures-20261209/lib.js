'use strict';
// Shared helpers for the two "new features" test bots (Groq limit fix, email login, photo estimate).
// Everything runs against LOCAL servers + a LOCAL Postgres; secrets are redacted before anything is logged.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), http = require('http');
const { spawn } = require('child_process');
const DIR = __dirname;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rnd = n => crypto.randomBytes(n).toString('hex').slice(0, n);
let pgmod; try { pgmod = require('pg'); } catch (e) { pgmod = require(path.join(process.env.APP_DIR || '/workspace/jolt-nf-work/app-email', 'node_modules/pg')); }
let bcrypt; try { bcrypt = require('bcryptjs'); } catch (e) { bcrypt = require(path.join(process.env.APP_DIR || '/workspace/jolt-nf-work/app-email', 'node_modules/bcryptjs')); }

const RED = [[/gsk_[A-Za-z0-9]{10,}/g, '[REDACTED:groq-key]'], [/postgres(?:ql)?:\/\/[^\s"'`)]+/gi, '[REDACTED:db-url]'],
  [/token=[A-Za-z0-9_-]{20,}/g, 'token=[REDACTED:reset-token]'], [/\b[A-Za-z0-9+\/=_-]{43,}\b/g, '[REDACTED:long-token?]']];
const redact = s => RED.reduce((t, [re, to]) => t.replace(re, to), String(s));

// ---------- result recording ----------
class Results {
  constructor(bot) { this.bot = bot; this.rows = []; this.notes = []; this.logf = path.join(DIR, `log-${bot}.jsonl`); fs.writeFileSync(this.logf, ''); }
  log(o) { fs.appendFileSync(this.logf, redact(JSON.stringify({ t: new Date().toISOString(), bot: this.bot, ...o })) + '\n'); }
  // status: pass | fail | info | pending ; sev only for failures (high|medium|low)
  rec(feature, id, title, status, detail = '', sev = '') {
    const row = { bot: this.bot, feature, id, title, status, detail: redact(String(detail)).slice(0, 400), sev };
    this.rows.push(row); this.log({ ev: 'check', ...row });
    console.log(`[${this.bot}] ${status.toUpperCase().padEnd(7)} ${id} ${title}${detail ? ' :: ' + redact(String(detail)).slice(0, 160) : ''}`);
  }
  // check(feature,id,title,cond,detail,sev) – passes when cond is truthy
  check(feature, id, title, cond, detail = '', sev = 'medium') { this.rec(feature, id, title, cond ? 'pass' : 'fail', detail, cond ? '' : sev); return !!cond; }
  info(feature, id, title, detail) { this.rec(feature, id, title, 'info', detail); }
  pending(feature, id, title, detail) { this.rec(feature, id, title, 'pending', detail); }
  save() { fs.writeFileSync(path.join(DIR, `results-${this.bot}.json`), JSON.stringify({ bot: this.bot, rows: this.rows, facts: this.facts || {} }, null, 1)); }
}

// ---------- a simulated user (cookie jar + fake client IP via X-Forwarded-For) ----------
class User {
  constructor(base, R, { ip, lang } = {}) { this.base = base; this.R = R; this.ip = ip || ('10.' + [1, 2, 3].map(() => crypto.randomInt(1, 250)).join('.')); this.cookie = ''; this.lang = lang; this.setCookies = []; }
  async req(method, p, body, headers = {}) {
    const t0 = Date.now();
    const h = { 'Content-Type': 'application/json', 'X-Forwarded-For': this.ip, ...(this.cookie ? { Cookie: this.cookie } : {}), ...(this.lang ? { 'X-Lang': this.lang } : {}), ...headers };
    const r = await fetch(this.base + p, { method, headers: h, body: body === undefined ? undefined : (typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)), redirect: 'manual' });
    const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    if (sc.length) { this.setCookies = sc; const m = sc.map(c => c.split(';')[0]).filter(c => c.startsWith('sid=')); if (m.length) { const v = m[m.length - 1]; this.cookie = v === 'sid=' ? '' : v; } }
    const txt = await r.text(); let j; try { j = JSON.parse(txt); } catch (e) { j = { _raw: txt.slice(0, 300) }; }
    const out = { status: r.status, j, ra: r.headers.get('retry-after'), headers: r.headers, ms: Date.now() - t0, txt };
    this.R.log({ ev: 'http', method, path: p, status: out.status, ms: out.ms, body: p.includes('password') || p.includes('signup') || p.includes('login') ? undefined : body, resp: JSON.stringify(j).slice(0, 300) });
    return out;
  }
  get(p) { return this.req('GET', p); } post(p, b) { return this.req('POST', p, b === undefined ? {} : b); }
  fork() { const u = new User(this.base, this.R, { ip: this.ip, lang: this.lang }); u.cookie = this.cookie; return u; } // a second "device"
}

// ---------- local Postgres (superuser, bypasses RLS) ----------
function pg(url) { const pool = new pgmod.Pool({ connectionString: url, ssl: false, max: 3 }); const q = async (s, a) => (await pool.query(s, a)).rows; return { q, q1: async (s, a) => (await q(s, a))[0], end: () => pool.end() }; }
const PG_URL = process.env.JOLT_PG || 'postgres://postgres:postgres@localhost:55440/jolt';
const APP_PG_URL = process.env.JOLT_APP_PG || 'postgres://fitapp_app:test@localhost:55440/jolt';

// ---------- mock Groq (OpenAI-compatible) with a control surface ----------
// behaviours: ok | flaky (first N calls 429) | fail (always 429) | f500 (always 500) | slow (delay) | model429 (named models 429) | vision.
function mockGroq(port) {
  const st = { mode: 'ok', flakyN: 0, hits: 0, delay: 0, badModels: [], log: [], inflight: 0, maxInflight: 0, usageTokens: 50, reply: 'Γεια σου! (mock coach)', visionReply: null };
  const srv = http.createServer((req, res) => {
    const chunks = []; req.on('data', c => chunks.push(c));
    req.on('end', async () => {
      let b = {}; try { b = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch (e) { }
      if (req.url.startsWith('/__ctl')) { const o = JSON.parse(Buffer.concat(chunks).toString() || '{}'); if (o.reset) { st.hits = 0; st.log = []; st.maxInflight = 0; } Object.assign(st, o.set || {}); res.end(JSON.stringify({ ok: true, hits: st.hits })); return; }
      st.hits++; st.inflight++; st.maxInflight = Math.max(st.maxInflight, st.inflight);
      const hasImg = JSON.stringify(b.messages || '').includes('image_url');
      st.log.push({ t: Date.now(), model: b.model, vision: hasImg });
      if (st.delay) await sleep(st.delay);
      st.inflight--;
      const rl = { 'x-ratelimit-remaining-tokens': '7000', 'x-ratelimit-reset-tokens': '1s' };
      const tooMany = () => { res.writeHead(429, { 'retry-after': '1', 'content-type': 'application/json' }); res.end('{"error":{"message":"Rate limit reached for model on tokens per minute (TPM)"}}'); };
      if (st.mode === 'fail' || (st.mode === 'flaky' && st.hits <= st.flakyN) || (st.badModels.includes(b.model))) return tooMany();
      if (st.mode === 'f500') { res.writeHead(500, { 'content-type': 'application/json' }); return res.end('{"error":{"message":"internal"}}'); }
      res.writeHead(200, { 'content-type': 'application/json', ...rl });
      const content = hasImg && st.visionReply ? st.visionReply : st.reply;
      res.end(JSON.stringify({ model: b.model, choices: [{ message: { content } }], usage: { prompt_tokens: hasImg ? 2500 : 30, completion_tokens: 20, total_tokens: st.usageTokens + (hasImg ? 2500 : 0) } }));
    });
  });
  const ctl = async (set, reset) => fetch(`http://127.0.0.1:${port}/__ctl`, { method: 'POST', body: JSON.stringify({ set, reset }) }).then(r => r.json());
  return { st, listen: () => new Promise(r => srv.listen(port, '127.0.0.1', r)), close: () => srv.close(), set: s => { Object.assign(st, s); }, reset: () => { st.hits = 0; st.log = []; st.maxInflight = 0; st.inflight = 0; }, ctl };
}

// ---------- app server process ----------
class AppServer {
  constructor({ dir, port, env = {}, name }) { this.dir = dir; this.port = port; this.env = env; this.name = name || 'app'; this.logf = path.join(DIR, `server-${this.name}.log`); }
  async start() {
    this.out = fs.openSync(this.logf, 'a');
    this.p = spawn('node', ['server.js'], { cwd: this.dir, stdio: ['ignore', this.out, this.out], env: { ...process.env, PORT: String(this.port), PGSSL: 'disable', DATABASE_URL: APP_PG_URL, APP_URL: `http://localhost:${this.port}`, ...this.env } });
    for (let i = 0; i < 60; i++) { try { const r = await fetch(`http://127.0.0.1:${this.port}/`); if (r.ok) return; } catch (e) { } await sleep(250); }
    throw new Error('server did not start: ' + this.name);
  }
  async stop() { if (this.p) { this.p.kill(); await sleep(400); } }
  async restart() { await this.stop(); await this.start(); }
  logText() { try { return fs.readFileSync(this.logf, 'utf8'); } catch (e) { return ''; } }
}
const readJsonl = f => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { return []; } };
const linkToken = text => { const m = /\/reset#token=([A-Za-z0-9_-]+)/.exec(text || ''); return m ? m[1] : null; };

module.exports = { DIR, sleep, rnd, redact, Results, User, pg, PG_URL, APP_PG_URL, mockGroq, AppServer, readJsonl, linkToken, bcrypt, crypto, fs, path };
