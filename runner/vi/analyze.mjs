/**
 * Viral Intelligence — הניתוח המלא לחשבון אחד: ציון לכל ריל + דפוסים.
 *
 * קלט: הפוסטים שנאספו (stats), נקודות המדידה, ומאפייני התוכן לפי slug.
 * פלט: טבלת רילים מדורגת ותובנות. טהור — אותו קוד רץ בענן (לעמוד הניהול) ובמחשב (למאגר הידע).
 *
 * הפרדת חשבונות: הפונקציה מקבלת שפה אחת ופלטפורמה אחת, ומסננת לפיהן. נתוני העמוד העברי
 * והעמוד האנגלי לעולם לא נכנסים לאותו חישוב.
 */
import { postKey } from './checkpoints.mjs';
import { scorePosts, median } from './score.mjs';
import { findPatterns } from './patterns.mjs';

export const DIMS = {
  format: 'פורמט', pillar: 'עמוד תוכן', subject: 'סוג הנושא', story: 'סוג הסיפור', emotion: 'הרגש',
  hookType: 'סוג הפתיח', hookTraits: 'מה יש בפתיח', hookLenBucket: 'אורך הפתיח', hookVisual: 'הפריים הראשון',
  lenBucket: 'אורך', sceneBucket: 'מספר סצנות', cutBucket: 'קצב עריכה', paceBucket: 'קצב קריינות',
  numBucket: 'מספרים בתסריט', camera: 'תנועות מצלמה', sfxBucket: 'סאונד', endType: 'סיום', door: 'דלת (כלל 26)',
  hour: 'שעת פרסום', weekday: 'יום פרסום',
};

const IL = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: 'numeric', hour12: false, weekday: 'short' });
const DAYS = { Sun: 'ראשון', Mon: 'שני', Tue: 'שלישי', Wed: 'רביעי', Thu: 'חמישי', Fri: 'שישי', Sat: 'שבת' };
export function when(ts) {
  const parts = Object.fromEntries(IL.formatToParts(ts).map(x => [x.type, x.value])), h = +parts.hour % 24;
  return { weekday: DAYS[parts.weekday], hour: h < 6 ? 'לילה (0–6)' : h < 11 ? 'בוקר (6–11)' : h < 15 ? 'צהריים (11–15)' : h < 19 ? 'אחה״צ (15–19)' : 'ערב (19–24)' };
}

/**
 * data: { posts, checks }  ·  features: { slug → features }  ·  opts: { lang, platform, now }
 */
export function analyze(data, features = {}, { lang = 'he', platform = 'ig', now = Date.now() } = {}) {
  const isLang = slug => (String(slug).startsWith('en-') ? 'en' : 'he') === lang;
  // חשבון אחד = פלטפורמה אחת + שפה אחת. פוסט בלי slug שייך לחשבון הזה (נאסף ממנו) אבל אין לו מאפיינים.
  const reels = (data.posts || []).filter(p => p.p === platform && p.kind === 'reel' && (!p.slug || isLang(p.slug)));
  const seen = new Set(), uniq = reels.filter(p => !seen.has(postKey(p)) && seen.add(postKey(p)));   // כפילויות מה-API
  const lens = Object.fromEntries(uniq.filter(p => p.slug && features[p.slug]?.len).map(p => [postKey(p), features[p.slug].len]));
  const scores = scorePosts(uniq, { checks: data.checks || {}, now, lens });

  const table = uniq.map(p => {
    const s = scores[postKey(p)] || {}, f = p.slug ? features[p.slug] || null : null;
    return {
      key: postKey(p), slug: p.slug || null, guess: !!p.guess, url: p.url, ts: p.ts,
      ageD: Math.round((now - p.ts) / 864e5 * 10) / 10,
      views: p.views ?? null, reach: p.reach ?? null, likes: p.likes ?? null, comments: p.comments ?? null,
      saves: p.saves ?? null, shares: p.shares ?? null, watch: p.watch ?? null, skip: p.skip ?? null,
      ...s, f: f ? { ...f, ...when(p.ts) } : null,
    };
  }).sort((a, b) => (b.index ?? -99) - (a.index ?? -99));

  // לדפוסים נכנסים רק רילים בוגרים, עם ציון, שיש להם מאפייני תוכן ושהשיוך שלהם ודאי
  const rows = table.filter(r => r.index != null && !r.provisional && r.f && !r.guess).map(r => ({ slug: r.slug, index: r.index, tier: r.tier, f: r.f }));
  const { insights, tests, expectedFalse } = findPatterns(rows, Object.keys(DIMS));
  for (const i of insights) i.label = DIMS[i.dim];

  const scored = table.filter(r => r.index != null && !r.provisional);
  return {
    lang, platform, updated: now,
    summary: {
      reels: uniq.length, scored: scored.length, analyzed: rows.length,
      unmatched: uniq.filter(p => !p.slug).length, provisional: table.filter(r => r.provisional).length,
      medianViews: median(scored.map(r => r.views)),
      hits: scored.filter(r => r.tier === 'hit').length, weak: scored.filter(r => r.tier === 'weak').length,
      tests, expectedFalse,
    },
    reels: table, insights,
  };
}
