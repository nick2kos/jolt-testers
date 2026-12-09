'use strict';
// Scores the app the same way the earlier tester runs did (overall X/10 + issue list with severity), plus 4 sub-scores.
// Sub-scores start at 10 and lose points for failed checks (high -1.5, medium -0.7, low -0.3) mapped to a dimension,
// plus explicit judgement adjustments that each carry a written reason.
const DIM = { stability: 'Σταθερότητα', usability: 'Ευχρηστία', completeness: 'Πληρότητα λειτουργιών', coach: 'Ποιότητα AI coach' };
const W = { high: 1.5, medium: 0.7, low: 0.3 };
// which dimension a failed check hurts (by id prefix)
function dimOf(id) {
  if (/^G(2|3|4|5|6|7|10|11|12|20|21)/.test(id)) return 'stability';
  if (/^(L|S|R4|R8|R1[1-6]|E6|E7|E8)/.test(id)) return 'completeness';
  if (/^(E2|E3|E9|E10|R6|R11b|G3b|G3d)/.test(id)) return 'usability';
  if (/^G30|^C/.test(id)) return 'coach';
  return 'completeness';
}
function score(rows, adjust = []) {
  const s = { stability: 10, usability: 10, completeness: 10, coach: 10 }; const why = { stability: [], usability: [], completeness: [], coach: [] };
  for (const r of rows) if (r.status === 'fail') { const d = dimOf(r.id); const w = W[r.sev] || 0.7; s[d] -= w; why[d].push(`${r.id} ${r.sev} −${w}`); }
  for (const a of adjust) { s[a.dim] += a.delta; why[a.dim].push(`${a.reason} ${a.delta > 0 ? '+' : ''}${a.delta}`); }
  for (const k of Object.keys(s)) s[k] = Math.max(0, Math.min(10, Math.round(s[k] * 10) / 10));
  const overall = Math.round(((s.stability + s.usability + s.completeness + s.coach) / 4) * 10) / 10;
  return { overall, sub: s, why, labels: DIM };
}
module.exports = { score, DIM };
