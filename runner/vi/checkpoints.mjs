/**
 * Viral Intelligence — נקודות מדידה בגילים קבועים.
 *
 * כדי להשוות שני סרטונים הוגן, משווים אותם באותו גיל אחרי הפרסום: 24 שעות, 3 ימים, 7 ימים, 30 יום.
 * האוסף רץ כל 3 שעות; בכל ריצה, לכל פוסט שחצה גיל כזה ועדיין אין לו מדידה — שומרים אחת.
 *
 * כלל הברזל: לא ממלאים בדיעבד. פוסט שכבר עבר את החלון (למשל פוסט ישן מלפני שהמנוע קם) לא
 * מקבל מדידה "משוערת" — הנקודה נשארת ריקה, והניתוח יודע שהיא חסרה.
 *
 * טהור: בלי קבצים ובלי רשת. רץ גם בענן (runner/vi/).
 */
export const AGES = { h24: 24, d3: 72, d7: 168, d30: 720 };            // שעות
export const TOLERANCE = { h24: 6, d3: 12, d7: 24, d30: 48 };          // כמה שעות איחור עוד נחשב "באותו גיל"
const FIELDS = ['views', 'reach', 'likes', 'comments', 'saves', 'shares', 'reposts', 'watch', 'skip', 'viewTime'];

export const postKey = p => `${p.p}:${p.id}`;

/** אילו נקודות מדידה צריך לשמור עכשיו לפוסט הזה. מחזיר { h24: {...}, ... } — רק החדשות. */
export function dueChecks(post, existing = {}, now = Date.now(), followers = null) {
  const out = {};
  if (!post || !Number.isFinite(post.ts) || post.views == null) return out;   // בלי צפיות אין מה למדוד
  const ageH = (now - post.ts) / 36e5;
  for (const [name, h] of Object.entries(AGES)) {
    if (existing[name]) continue;
    if (ageH < h || ageH > h + TOLERANCE[name]) continue;                      // מוקדם מדי, או שהחלון נסגר
    const c = { at: now, ageH: Math.round(ageH * 10) / 10 };
    for (const f of FIELDS) if (post[f] != null) c[f] = post[f];
    if (followers != null) c.followers = followers;
    out[name] = c;
  }
  return out;
}

/** מעדכן את מאגר המדידות במקום. מחזיר כמה נקודות נוספו. */
export function recordChecks(checks, posts, now = Date.now(), followersBy = {}) {
  let added = 0;
  for (const p of posts) {
    const k = postKey(p), due = dueChecks(p, checks[k], now, followersBy[p.p] ?? null);
    for (const [name, c] of Object.entries(due)) { (checks[k] ||= {})[name] = c; added++; }
  }
  return added;
}
