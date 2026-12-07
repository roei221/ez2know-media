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
import { diagnose, funnelSummary } from './diagnose.mjs';

export const DIMS = {
  format: 'פורמט', pillar: 'עמוד תוכן', subject: 'סוג הנושא', story: 'סוג הסיפור', emotion: 'הרגש',
  hookType: 'סוג הפתיח', hookTraits: 'מה יש בפתיח', hookLenBucket: 'אורך הפתיח', hookVisual: 'הפריים הראשון',
  lenBucket: 'אורך', sceneBucket: 'מספר סצנות', cutBucket: 'קצב עריכה', paceBucket: 'קצב קריינות',
  numBucket: 'מספרים בתסריט', sfxBucket: 'סאונד', endType: 'סיום', door: 'דלת (כלל 26)',
  hookSecBucket: 'משך משפט הפתיחה', hookCheckBucket: 'בדיקות פתיח', maxSceneBucket: 'הסצנה הארוכה ביותר',
  motionBucket: 'תנועה על המסך', hookMotionBucket: 'תנועה ב-3 השניות הראשונות', deadBucket: 'רגעים בלי שינוי', cutsBucket: 'קפיצות חדות בפועל',
  hookCamera: 'מצלמה בפתיח', hookWorld: 'אירוע בפתיח',
  hour: 'שעת פרסום', weekday: 'יום פרסום',
};

/**
 * בדיקה ממוקדת מול שלב במשפך: מאפייני פתיח מול שיעור הדילוג, מאפייני קצב ותנועה מול אחוז הצפייה,
 * ומאפייני תוכן מול שיתופים. הקשר ישיר יותר מאשר מול הציון הכולל — פתיח משפיע קודם כול על מי שמדלג.
 * כל ערך נמדד יחסית לשכנים בזמן (כמו הציון), וגבוה = טוב.
 */
export const STAGES = [
  { id: 'hook', label: 'מחזיק את הפתיח', unit: '% דילגו', lowIsGood: true,
    dims: ['hookType', 'hookTraits', 'hookLenBucket', 'hookSecBucket', 'hookCheckBucket', 'hookVisual', 'hookMotionBucket', 'hookCamera', 'hookWorld', 'format'],
    get: r => r.funnel?.skip != null && r.funnel.skipBase != null ? r.funnel.skipBase - r.funnel.skip : null, raw: r => r.funnel.skip },
  { id: 'hold', label: 'מחזיק עד הסוף', unit: '% מהריל נצפו',
    dims: ['lenBucket', 'sceneBucket', 'cutBucket', 'paceBucket', 'maxSceneBucket', 'motionBucket', 'deadBucket', 'cutsBucket', 'numBucket', 'sfxBucket', 'story', 'format'],
    get: r => r.funnel?.watchPct != null && r.funnel.watchPctBase != null ? r.funnel.watchPct - r.funnel.watchPctBase : null, raw: r => r.funnel.watchPct },
  { id: 'share', label: 'משתפים', unit: 'שיתופים ל-1,000 חשיפות',
    dims: ['subject', 'story', 'emotion', 'endType', 'pillar', 'door'],
    get: r => r.parts?.shares ?? null, raw: r => r.funnel.shares1k },
];

const IL = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: 'numeric', hour12: false, weekday: 'short' });
const DAYS = { Sun: 'ראשון', Mon: 'שני', Tue: 'שלישי', Wed: 'רביעי', Thu: 'חמישי', Fri: 'שישי', Sat: 'שבת' };
export function when(ts) {
  const parts = Object.fromEntries(IL.formatToParts(ts).map(x => [x.type, x.value])), h = +parts.hour % 24;
  return { weekday: DAYS[parts.weekday], hour: h < 6 ? 'לילה (0–6)' : h < 11 ? 'בוקר (6–11)' : h < 15 ? 'צהריים (11–15)' : h < 19 ? 'אחה״צ (15–19)' : 'ערב (19–24)' };
}

/**
 * data: { posts, checks }  ·  features: { slug → features }  ·  opts: { lang, platform, now }
 */
export function analyze(data, features = {}, { lang = 'he', platform = 'ig', now = Date.now(), since = null } = {}) {
  // since: מנתחים רק רילים שפורסמו מהתאריך הזה והלאה (דרישת רועי, 7.12.2026: רק מעידן התלת-ממד). גם קו הבסיס נבנה רק מהם.
  const isLang = slug => (String(slug).startsWith('en-') ? 'en' : 'he') === lang;
  // חשבון אחד = פלטפורמה אחת + שפה אחת. פוסט בלי slug שייך לחשבון הזה (נאסף ממנו) אבל אין לו מאפיינים.
  const reels = (data.posts || []).filter(p => p.p === platform && p.kind === 'reel' && (!p.slug || isLang(p.slug)) && (!since || p.ts >= since));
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
  // אבחון לכל ריל מדורג: באיזה שלב נפל או ניצח. "שבוע חלש" = רילים אחרים מ-±3.5 ימים
  for (const r of table) if (r.index != null && !r.provisional) {
    const near = table.filter(q => q !== r && q.ratio != null && !q.provisional && Math.abs(q.ts - r.ts) <= 3.5 * 864e5);
    r.dx = diagnose(r, { n: near.length, ratio: near.length ? Math.round(median(near.map(q => q.ratio)) * 100) / 100 : null });
  }

  // לדפוסים נכנסים רק רילים בוגרים, עם ציון, שיש להם מאפייני תוכן ושהשיוך שלהם ודאי
  const rows = table.filter(r => r.index != null && !r.provisional && r.f && !r.guess).map(r => ({ slug: r.slug, index: r.index, tier: r.tier, f: r.f, funnel: r.funnel, parts: r.parts }));
  const main = findPatterns(rows, Object.keys(DIMS));
  const staged = STAGES.map(st => findPatterns(rows, st.dims, st));
  const insights = [main, ...staged].flatMap(x => x.insights), tests = main.tests + staged.reduce((a, x) => a + x.tests, 0);
  const expectedFalse = Math.round(tests * 0.05 * 10) / 10;
  const rank = { high: 0, medium: 1, low: 2 };
  insights.sort((x, y) => rank[x.confidence] - rank[y.confidence] || Math.abs(y.diff) - Math.abs(x.diff));
  for (const i of insights) i.label = DIMS[i.dim];
  // תובנת שלב: המספר שנבדק הוא הפער מהרילים הסמוכים (לא הערך הגולמי), ולכן זה גם מה שמוצג.
  const pts = v => Math.abs(Math.round(v * 10) / 10), ratio = v => Math.round(2 ** v * 100) / 100;
  const FX = {
    hook: v => v >= 0 ? `דילגו ${pts(v)} נק׳ אחוז פחות מהרגיל` : `דילגו ${pts(v)} נק׳ אחוז יותר מהרגיל`,
    hold: v => v >= 0 ? `נצפה ${pts(v)} נק׳ אחוז יותר מהרגיל` : `נצפה ${pts(v)} נק׳ אחוז פחות מהרגיל`,
    share: v => `שיתופים פי ${ratio(v)} מהרגיל`,
  };
  for (const i of insights) if (i.stage) i.fx = `${FX[i.stage](i.median)} (השאר: ${FX[i.stage](i.restMedian).replace(' מהרגיל', '')})`;

  const scored = table.filter(r => r.index != null && !r.provisional);
  return {
    lang, platform, updated: now,
    summary: {
      reels: uniq.length, scored: scored.length, analyzed: rows.length,
      unmatched: uniq.filter(p => !p.slug).length, provisional: table.filter(r => r.provisional).length,
      medianViews: median(scored.map(r => r.views)),
      hits: scored.filter(r => r.tier === 'hit').length, weak: scored.filter(r => r.tier === 'weak').length,
      tests, expectedFalse, funnel: funnelSummary(table), since,
    },
    reels: table, insights,
  };
}
