/**
 * Viral Intelligence — Viral Score: כמה סרטון הצליח ביחס לעמוד עצמו, באותה תקופה.
 *
 * לא משווים למספר מוחלט. עמוד של 400 עוקבים ועמוד של 4,000 הם עולמות שונים, והעמוד גדל.
 * לכן כל ריל נמדד מול החציון של השכנים שלו בזמן (הרילים שפורסמו סמוך אליו, לפניו ואחריו)
 * — כך שינוי בגודל הקהל מתקזז.
 *
 * גיל: משווים רק מספרים בני-השוואה. ריל צעיר מ-7 ימים עוד צובר צפיות, ולכן:
 *   • אם יש לו ולשכניו מדידה באותו גיל קבוע (checkpoints) — משווים אותה.
 *   • אחרת הציון מסומן provisional והריל לא נכנס לזיהוי דפוסים.
 *
 * המדד: log2 של היחס לחציון (0 = כמו העמוד, +1 = פי 2, −1 = חצי).
 *   index = 0.6·צפיות + 0.2·שיתופים-לחשיפה + 0.1·זמן צפייה יחסי + 0.1·שמירות-לחשיפה
 * המשקלים הם שיקול דעת (צפיות הן המטרה; שיתופים הם האות החזק ביותר להפצה), לא תוצאה סטטיסטית.
 * רכיב חסר לא מומצא — המשקל שלו מתחלק בין הקיימים.
 *
 * טהור: בלי קבצים ובלי רשת.
 */
import { postKey } from './checkpoints.mjs';

export const MATURE_H = 168;          // 7 ימים: מכאן המספר "בוגר" מספיק להשוואה
export const NEIGHBORS = 20;          // כמה שכנים בזמן מרכיבים את קו הבסיס
export const MIN_NEIGHBORS = 8;
export const WEIGHTS = { views: 0.6, shares: 0.2, watch: 0.1, saves: 0.1 };
const CLIP = 3;                       // ±3 = פי 8 / שמינית; מעבר לזה זה רעש של חריג בודד

export const median = a => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const clip = x => Math.max(-CLIP, Math.min(CLIP, x));
const log2ratio = (v, base) => (v != null && base > 0 && v >= 0) ? clip(Math.log2(Math.max(v, base / 2 ** CLIP) / base)) : null;

/** המדדים של פוסט בנקודת ההשוואה: מדידה בגיל קבוע אם ביקשו, אחרת המספר העדכני. */
function at(post, checks, age) {
  const src = age ? checks?.[postKey(post)]?.[age] : post;
  if (!src || src.views == null) return null;
  const reach = src.reach ?? null;
  return {
    views: src.views,
    shareRate: reach > 0 && src.shares != null ? src.shares / reach : null,
    saveRate: reach > 0 && src.saves != null ? src.saves / reach : null,
    watch: src.watch ?? null,
    skip: src.skip ?? null,
  };
}

/**
 * מדרג רשימת פוסטים של חשבון אחד ומאותו סוג (למשל כל הרילים באינסטגרם העברי).
 * lens: { key → אורך בשניות } לחישוב זמן צפייה יחסי (לא חובה).
 * מחזיר { key → { index, score, tier, ratio, baseline, n, basis, provisional, parts } }.
 */
export function scorePosts(posts, { checks = {}, now = Date.now(), lens = {} } = {}) {
  const list = posts.filter(p => Number.isFinite(p.ts)).sort((a, b) => a.ts - b.ts);
  const out = {};
  for (const p of list) {
    const ageH = (now - p.ts) / 36e5, key = postKey(p);
    const mature = ageH >= MATURE_H;
    // ריל צעיר: מחפשים את הגיל הקבוע הגבוה ביותר שכבר נמדד לו
    const age = mature ? null : ['d3', 'h24'].find(a => checks[key]?.[a]);
    const me = mature || age ? at(p, checks, age) : null;     // צעיר בלי מדידה בגיל קבוע: אין מול מה להשוות
    if (!me) { out[key] = { index: null, score: null, tier: null, provisional: true, reason: mature ? 'אין נתוני צפיות' : 'צעיר מדי ואין עדיין מדידה בגיל קבוע' }; continue; }
    // שכנים בזמן, בני-השוואה: לבוגר — בוגרים אחרים; לצעיר — מי שיש לו מדידה באותו גיל
    const peers = list.filter(q => q !== p && (age ? checks[postKey(q)]?.[age] : (now - q.ts) / 36e5 >= MATURE_H))
      .sort((a, b) => Math.abs(a.ts - p.ts) - Math.abs(b.ts - p.ts)).slice(0, NEIGHBORS)
      .map(q => ({ m: at(q, checks, age), len: lens[postKey(q)] })).filter(x => x.m);
    if (peers.length < MIN_NEIGHBORS) { out[key] = { index: null, score: null, tier: null, provisional: true, n: peers.length, reason: `רק ${peers.length} רילים בני-השוואה (צריך ${MIN_NEIGHBORS})` }; continue; }
    const len = lens[key];
    const base = {
      views: median(peers.map(x => x.m.views)),
      shares: median(peers.map(x => x.m.shareRate)),
      saves: median(peers.map(x => x.m.saveRate)),
      watch: median(peers.map(x => x.m.watch != null && x.len > 0 ? x.m.watch / x.len : null)),
      skip: median(peers.map(x => x.m.skip)),
    };
    const r1 = v => v == null ? null : Math.round(v * 10) / 10;
    // המשפך בערכים גולמיים, לאבחון (diagnose.mjs): דילוג %, אחוז צפייה, שיתופים ושמירות ל-1,000 חשיפות — לי ולשכנים
    const funnel = { skip: r1(me.skip), skipBase: r1(base.skip),
      watchPct: me.watch != null && len > 0 ? r1(Math.min(100, me.watch / len * 100)) : null, watchPctBase: base.watch != null ? r1(Math.min(100, base.watch * 100)) : null,
      shares1k: me.shareRate != null ? r1(me.shareRate * 1000) : null, shares1kBase: base.shares != null ? r1(base.shares * 1000) : null,
      saves1k: me.saveRate != null ? r1(me.saveRate * 1000) : null, saves1kBase: base.saves != null ? r1(base.saves * 1000) : null };
    const parts = {
      views: log2ratio(me.views, base.views),
      shares: log2ratio(me.shareRate, base.shares),
      saves: log2ratio(me.saveRate, base.saves),
      watch: me.watch != null && len > 0 ? log2ratio(me.watch / len, base.watch) : null,
    };
    if (parts.views == null) { out[key] = { index: null, score: null, tier: null, provisional: true, reason: 'אין קו בסיס לצפיות' }; continue; }
    let w = 0, sum = 0;
    for (const [k, v] of Object.entries(parts)) if (v != null) { w += WEIGHTS[k]; sum += WEIGHTS[k] * v; }
    const index = sum / w;
    out[key] = {
      index: Math.round(index * 100) / 100,
      score: Math.round(Math.max(0, Math.min(100, 50 + index * (50 / CLIP)))),
      tier: index >= 1 ? 'hit' : index <= -1 ? 'weak' : 'mid',
      ratio: Math.round(me.views / base.views * 100) / 100,
      baseline: Math.round(base.views), n: peers.length,
      basis: age || 'mature', provisional: !mature,
      parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, v == null ? null : Math.round(v * 100) / 100])),
      funnel,
    };
  }
  return out;
}
