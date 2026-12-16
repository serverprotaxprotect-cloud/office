// Effort-based points for the Claude Desk contest (Gupta, 16 Dec 2026).
// A completed task earns points by how much work it is, not 3 for everything:
//   1 = 5-15 min (nil returns, challan, SRN, DSC sign, visits, CTC, KYC)
//   2 = simple forms (GSTR-3B with data, INC-20A, ADT-1, DSC/PAN/TAN apply, reviews, UDIN)
//   4 = data / drafting (GSTR-1 with data, TDS return, ITR-1/2/4, registrations, MGT-14, TM application)
//   6 = heavy (MGT-7/AOC-4 attachments + excel filling, ITR-3/5/6, GSTR-9, notice replies, TM objections)
//  10 = heaviest (balance sheet / financial statements, audits, GSTR-9C, valuation, SPICe+ Part B)
// A job that has stages earns nothing itself: its stages carry the points.
// Anything not matched earns DEFAULT; the manager can set a task's points by hand (override).
// First matching rule wins, so the order matters.
const DEFAULT = 2;

const RULES = [
  // Stages of the work flows (AOC-4, MGT-7, incorporation, LLP)
  [/spice\+?\s*part\s*b|moa\s*\/\s*aoa/, 10],
  [/fillip form|attachments?\s*prep/, 6],
  [/form filling|excel fill|form fill/, 6],
  [/name application|run-?llp|spice\+?\s*part\s*a|name reservation/, 4],
  [/attachments? review|form review|fillip review|spice\+?\s*review|\breview\b/, 2],
  [/dsc sign|sign\s*&\s*(upload|filing)/, 1],
  [/payment|challan/, 1],
  [/srn update|certificate\s*\/\s*(cin|llpin)|\bsrn\b/, 1],
  [/^dsc\s*-\s*(director|partner)/, 2],

  // 10: heaviest
  [/balance\s*sheet|financial\s*statement|prepr?ation of financ|final accounts?/, 10],
  [/tax\s*audit|statutory\s*audit|internal\s*audit|stock\s*audit|secretarial\s*audit|cost\s*audit/, 10],
  [/gstr-?\s*9c|valuation|project\s*report|cma\s*(data|report)|due\s*diligence/, 10],

  // 6: heavy
  [/gstr-?\s*9(?!c)\b|annual\s*return/, 6],
  [/itr-?\s*[3567]\b|company\s*itr/, 6],
  [/notice|scrutiny|objection|examination\s*report|hearing|opposition|appeal|reply/, 6],
  [/attach?ments?|attchments?/, 6],
  [/strike-?\s*off|winding|merger|amalgamation|book\s*-?keeping|accounting|refund/, 6],

  // 1: quick (before the generic 2 / 4 rules)
  [/\bctc\b|visit|dir-?\s*3\s*kyc|\bkyc\b|\blut\b/, 1],

  // 2: simple forms (specific easy ones before "registration")
  [/gstr-?\s*3b|gstr3b/, 2],
  [/\btan\b|\bpan\b|\bdsc\b|udyam|udin/, 2],
  [/inc-?\s*20\s*a|inc20a|adt-?\s*1\b|adt\s*1|dir-?\s*12|dpt-?\s*3|msme-?\s*1/, 2],
  [/amendment|cancell?ation|renewal|affidavit|surrender|revocation/, 2],
  [/\bpf\b|esic|epf\s*return|professional\s*tax/, 2],

  // 4: data / drafting
  [/gstr-?\s*1\b|gstr1|gstr-?\s*4\b|gstr-?\s*7\b|gstr-?\s*8\b|tds\s*return|tcs\s*return|\b2[46]q\b|\b27e?q\b/, 4],
  [/itr-?\s*[124]\b|income\s*tax\s*return/, 4],
  [/registration|incorporation|mgt-?\s*14|inc-?\s*22|pas-?\s*3|sh-?\s*7|alteration|trademark|\btm\b|iec|deed|agreement|drafting|minutes|resolution|transfer/, 4],
];

const NIL = /\bnil\b/;
const NIL_ABLE = /gstr|return|tds|tcs|esic|\bpf\b|3b/;

function basePoints(workName, remark) {
  const name = String(workName || '').toLowerCase();
  const text = name + ' ' + String(remark || '').toLowerCase();
  if (NIL.test(text) && NIL_ABLE.test(name)) return { points: 1, rule: 'nil return' };
  for (const [re, pts] of RULES) {
    if (re.test(name)) return { points: pts, rule: re.source };
  }
  return { points: DEFAULT, rule: 'default' };
}

// t: { work_name, completion_remark, is_job, override, override_kind, on_time_bonus }
function taskPoints(t) {
  if (t.override_kind === 'duplicate') return { points: 0, base: 0, rule: 'duplicate work' };
  if (t.override !== null && t.override !== undefined) {
    return { points: Number(t.override) + (t.on_time_bonus ? 1 : 0), base: Number(t.override), rule: 'set by manager' };
  }
  if (t.is_job) return { points: 0, base: 0, rule: 'job with stages: stages carry the points' };
  const b = basePoints(t.work_name, t.completion_remark);
  return { points: b.points + (t.on_time_bonus ? 1 : 0), base: b.points, rule: b.rule };
}

module.exports = { basePoints, taskPoints, DEFAULT };
