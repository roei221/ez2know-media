/**
 * Viral Intelligence — זיהוי דפוסים: אילו מאפיינים הולכים יחד עם הצלחה, ואילו עם כישלון.
 *
 * לכל מאפיין (סוג פתיח, אורך, פורמט…) ולכל ערך שלו משווים את חציון המדד של הרילים עם הערך
 * מול כל השאר, ובודקים במבחן תמורות (permutation) כמה סביר שהפער הזה מקרי.
 *
 * מה שהמודול הזה *לא* טוען:
 *   • סיבתיות. "רילים עם פתיח שאלה הצליחו יותר" הוא מתאם. ייתכן שהם פשוט עסקו בנושאים טובים
 *     יותר או פורסמו בתקופה טובה יותר. מה שהופך מתאם לסיבה הוא ניסוי (experiments.mjs).
 *   • ודאות ממדגם קטן. קבוצה של פחות מ-MIN_GROUP רילים לא מייצרת תובנה בכלל.
 *   • שכל התובנות אמיתיות. כשבודקים עשרות השוואות, חלק יוצאות "מובהקות" במקרה —
 *     הדוח מציין כמה השוואות נבדקו וכמה כאלה צפויות.
 *
 * טהור ודטרמיניסטי (מחולל אקראי עם זרע קבוע), כדי ששתי ריצות על אותם נתונים יתנו אותה תשובה.
 */
import { median } from './score.mjs';

export const MIN_GROUP = 5;           // פחות מזה — לא תובנה
const PERMS = 2000;

function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const hash = s => { let h = 2166136261; for (const c of s) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

/** p דו-צדדי להפרש החציונים בין קבוצה לשאר, במבחן תמורות. */
export function permutationP(group, rest, seed = 1) {
  const obs = Math.abs(median(group) - median(rest));
  const all = [...group, ...rest], n = group.length, rand = rng(seed);
  let hits = 0;
  for (let i = 0; i < PERMS; i++) {
    for (let j = all.length - 1; j > 0; j--) { const k = Math.floor(rand() * (j + 1)); [all[j], all[k]] = [all[k], all[j]]; }
    if (Math.abs(median(all.slice(0, n)) - median(all.slice(n))) >= obs - 1e-12) hits++;
  }
  return (hits + 1) / (PERMS + 1);
}

/** רמת ביטחון — גודל מדגם, גודל אפקט ומובהקות יחד. שלושתם נדרשים כדי להגיע ל"גבוה". */
export function confidence(n, nRest, diff, p) {
  const d = Math.abs(diff);
  if (n >= 12 && nRest >= 12 && d >= 0.5 && p < 0.05) return 'high';
  if (n >= 8 && nRest >= 8 && d >= 0.4 && p < 0.15) return 'medium';
  return 'low';
}

/**
 * rows: [{ slug, index, tier, f: { dim: value|[values] } }] — רק רילים בוגרים עם ציון.
 * dims: שמות המאפיינים לבדוק. ערך null/undefined = "לא ידוע" ואינו נכנס לאף קבוצה.
 * מחזיר { insights, tests } — insights ממוינות לפי ביטחון וגודל האפקט.
 */
export function findPatterns(rows, dims, stage = null) {
  // stage: בדיקה מול שלב אחד במשפך במקום הציון הכולל — { id, label, get(r) → ערך יחסי לשכנים (גבוה = טוב), raw(r) → הערך הגולמי, unit }.
  // גודל האפקט נמדד אז ביחידות של פיזור (סטיית תקן חסינה), כי אחוזי דילוג ואחוזי צפייה אינם ביחידות log2 של הציון.
  const insights = []; let tests = 0;
  const val = stage ? stage.get : r => r.index;
  if (stage) rows = rows.filter(r => Number.isFinite(val(r)));
  const mAll = median(rows.map(val)), sd = stage ? 1.4826 * median(rows.map(r => Math.abs(val(r) - mAll))) || 1 : 1;
  const overallHit = rows.filter(r => r.tier === 'hit').length / (rows.length || 1);
  for (const dim of dims) {
    const known = rows.filter(r => r.f?.[dim] != null && !(Array.isArray(r.f[dim]) && !r.f[dim].length));
    const values = [...new Set(known.flatMap(r => [].concat(r.f[dim])))];
    for (const value of values) {
      const has = r => [].concat(r.f[dim]).includes(value);
      const g = known.filter(has), rest = known.filter(r => !has(r));
      if (g.length < MIN_GROUP || rest.length < MIN_GROUP) continue;
      tests++;
      const mg = median(g.map(val)), mr = median(rest.map(val)), diff = (mg - mr) / sd;
      const p = permutationP(g.map(val), rest.map(val), hash(`${dim}=${value}${stage ? '@' + stage.id : ''}`));
      const sorted = [...g].sort((a, b) => val(b) - val(a));
      insights.push({
        id: `${dim}=${value}${stage ? '@' + stage.id : ''}`, dim, value: String(value),
        ...(stage ? { stage: stage.id, stageLabel: stage.label, unit: stage.unit, raw: Math.round(median(g.map(stage.raw)) * 10) / 10, rawRest: Math.round(median(rest.map(stage.raw)) * 10) / 10 } : {}),
        n: g.length, nRest: rest.length,
        median: Math.round(mg * 100) / 100, restMedian: Math.round(mr * 100) / 100,
        diff: Math.round(diff * 100) / 100, lift: stage ? null : Math.round(2 ** diff * 100) / 100,
        p: Math.round(p * 1000) / 1000, confidence: confidence(g.length, rest.length, diff, p),
        direction: diff > 0 ? 'up' : 'down',
        hitRate: Math.round(g.filter(r => r.tier === 'hit').length / g.length * 100) / 100,
        weakRate: Math.round(g.filter(r => r.tier === 'weak').length / g.length * 100) / 100,
        overallHitRate: Math.round(overallHit * 100) / 100,
        best: sorted.slice(0, 3).map(r => r.slug), worst: sorted.slice(-3).reverse().map(r => r.slug),
        kind: 'correlation',
      });
    }
  }
  const rank = { high: 0, medium: 1, low: 2 };
  insights.sort((a, b) => rank[a.confidence] - rank[b.confidence] || Math.abs(b.diff) - Math.abs(a.diff));
  return { insights, tests, expectedFalse: Math.round(tests * 0.05 * 10) / 10 };
}

/**
 * מיזוג עם מאגר הידע הקודם: שומר היסטוריה לכל תובנה ומסמן מה קרה לה מאז —
 * new · stable · strengthened · weakened · reversed · gone (אין כבר מספיק נתונים).
 * כך מסקנה ישנה נחלשת או מתהפכת כשנתונים חדשים סותרים אותה, במקום להישאר כאמת קבועה.
 */
export function mergeInsights(prev = [], next, date) {
  const rank = { high: 2, medium: 1, low: 0 }, old = Object.fromEntries(prev.map(i => [i.id, i]));
  const out = next.map(i => {
    const o = old[i.id], snap = { date, n: i.n, diff: i.diff, p: i.p, confidence: i.confidence };
    let status = 'new', history = [snap], firstSeen = date;
    if (o) {
      firstSeen = o.firstSeen || date;
      const last = o.history?.at(-1);
      const same = last && last.n === i.n && last.diff === i.diff && last.confidence === i.confidence;
      history = same ? o.history : [...(o.history || []), snap].slice(-40);
      status = o.direction !== i.direction ? 'reversed'
        : rank[i.confidence] > rank[o.confidence] ? 'strengthened'
        : rank[i.confidence] < rank[o.confidence] ? 'weakened' : 'stable';
    }
    return { ...i, status, firstSeen, updated: date, history };
  });
  for (const o of prev) if (!next.some(i => i.id === o.id) && o.status !== 'gone') out.push({ ...o, status: 'gone', confidence: 'low', updated: date });
  return out;
}
