'use strict';
// Photo-estimate part of the two bots (feature/food-photo). Same personas as bot-a / bot-b, own result files.
const { Results } = require('./lib');
const F = require('./flows'); const { photoSuite, photoReal } = require('./photo');
async function go(ctx, bot, name, file) {
  const R = new Results(bot + '-photo'); R.facts = {}; ctx.R = R;
  const mk = async tag => { const s = await F.signupEmailAny(ctx.photoCtx, R, tag); s.uid = await F.userIdAny(ctx.photoCtx, s); return s; };
  const mkReal = async tag => { const c = { ...ctx.photoCtx, base: ctx.basePhotoReal }; const s = await F.signupEmailAny(c, R, tag); s.uid = await F.userIdAny(c, s); return s; };
  try { await photoSuite(ctx, R, mk, { name }); await photoReal(ctx, R, mkReal, file); }
  catch (e) { R.rec('bot', 'CRASH', 'Το bot διέκοψε (photo)', 'fail', e.stack || e.message, 'high'); }
  R.save(); return R;
}
module.exports = { runA: ctx => go(ctx, 'bot-a', 'anastasia', '01_banana.jpg'), runB: ctx => go(ctx, 'bot-b', 'makis', '05_moussaka_plate.jpg') };
