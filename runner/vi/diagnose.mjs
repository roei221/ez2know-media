/**
 * Viral Intelligence — אבחון ריל: באיזה שלב של המשפך הוא נפל (או ניצח).
 *
 * השיטה: עץ ההחלטה של reel-diagnosis מתוך ottowebmaster/otto-content-skills (MIT) — מותאם לנתונים שלנו:
 *   0. הפצה   — כל מה שפורסם באותם ימים היה חלש? אז הבעיה כנראה לא בתוכן.
 *   1. פתיח    — שיעור הדילוג (reels_skip_rate) גרוע מהרגיל ← הפריים הראשון או המשפט הראשון.
 *   2. החזקה   — אחוז הצפייה (זמן צפייה ממוצע / אורך) נמוך מהרגיל ← קצב או אורך.
 *   3. שיתוף   — שיתופים ל-1,000 חשיפות נמוכים ← אין סיבה לשלוח לחבר.
 *   4. עוקבים  — לא נשפט: ה-API לא מוסר עוקבים חדשים לריל. לא ממציאים.
 * עוצרים בשלב הראשון שנכשל: ברגע ששלב מסביר את הנפילה, הבאים לא נשפטים.
 *
 * "הרגיל" = חציון 20 הרילים שפורסמו סמוך (אותו קו בסיס של הציון), לא ממוצע תעשייתי.
 * הספים (15% / 15% / 40%) הם שיקול דעת, לא תוצאה סטטיסטית. האבחון אומר מה נמדד; למה זה קרה — השערה.
 * ריל בודד אף פעם לא מוכיח סיבה. טהור: בלי קבצים ובלי רשת.
 */
export const MARGIN = { skip: 1.15, watch: 0.85, shares: 0.6 };
const pct = v => v == null ? null : Math.round(v * 10) / 10;

/** r: שורת ריל מ-analyze (עם funnel). week: { n, ratio } — חציון היחס של רילים שפורסמו ±3.5 ימים. */
export function diagnose(r, week = null) {
  const f = r.funnel || {}, steps = [];
  const cmp = (v, base, worse, better) => v == null || base == null ? 'unknown' : worse(v, base) ? 'worse' : better(v, base) ? 'better' : 'same';
  const weekBad = week && week.n >= 3 && week.ratio != null && week.ratio <= 0.5;
  steps.push({ id: 'distribution', label: 'הפצה', status: !week || week.n < 3 ? 'unknown' : weekBad ? 'worse' : 'same',
    note: !week || week.n < 3 ? 'אין מספיק רילים מאותם ימים כדי לשפוט' : `${week.n} רילים אחרים מאותם ימים קיבלו פי ${week.ratio} מהרגיל` });
  steps.push({ id: 'hook', label: 'פתיח', me: pct(f.skip), base: pct(f.skipBase), unit: '% דילגו',
    status: cmp(f.skip, f.skipBase, (v, b) => v > b * MARGIN.skip, (v, b) => v < b / MARGIN.skip) });
  steps.push({ id: 'hold', label: 'החזקה', me: pct(f.watchPct), base: pct(f.watchPctBase), unit: '% מהריל נצפו',
    status: cmp(f.watchPct, f.watchPctBase, (v, b) => v < b * MARGIN.watch, (v, b) => v > b / MARGIN.watch),
    note: f.watchPct == null ? 'אורך הריל או זמן הצפייה חסרים — לא שופטים לפי שניות בלבד' : undefined });
  steps.push({ id: 'share', label: 'שיתוף', me: pct(f.shares1k), base: pct(f.shares1kBase), unit: 'שיתופים ל-1,000 חשיפות',
    status: !(f.shares1kBase > 0) ? 'unknown' : cmp(f.shares1k, f.shares1kBase, (v, b) => v < b * MARGIN.shares, (v, b) => v > b / MARGIN.shares),
    note: f.shares1kBase === 0 ? 'בדרך כלל אין שיתופים בכלל — השלב לא מבדיל בין רילים' : undefined });
  steps.push({ id: 'follow', label: 'עוקבים', status: 'unknown', note: 'ה-API לא מוסר עוקבים חדשים לריל' });

  const under = r.index != null && r.index <= -0.5, over = r.index != null && r.index >= 0.5;
  let step = null, verdict;
  if (under) {
    const i = steps.findIndex(s => s.status === 'worse');
    if (i >= 0) { step = steps[i].id; for (const s of steps.slice(i + 1)) if (s.status !== 'unknown') { s.judged = s.status; s.status = 'skipped'; } }
    const s = steps[i];
    verdict = !s ? 'המדדים שנמדדו קרובים לרגיל — הסיבה לנפילה לא נראית בנתונים האלה'
      : s.id === 'distribution' ? 'כל מה שפורסם באותם ימים היה חלש — כנראה הפצה, לא התוכן'
      : s.id === 'hook' ? `נפל בפתיח: ${s.me}% דילגו בשניות הראשונות, מול ${s.base}% בדרך כלל`
      : s.id === 'hold' ? `הפתיח החזיק, אבל הצופים עזבו באמצע: נצפו ${s.me}% מהריל, מול ${s.base}% בדרך כלל`
      : `צפו עד הסוף אבל לא שיתפו: ${s.me} שיתופים ל-1,000 חשיפות, מול ${s.base} בדרך כלל`;
  } else if (over) {
    const wins = steps.filter(s => s.status === 'better');
    step = wins[0]?.id || null;
    verdict = wins.length ? `ניצח ב${wins.map(s => s.label).join(' וב')}: ${wins.map(s => `${s.me} מול ${s.base} ${s.unit}`).join(' · ')}` : 'הצליח בצפיות, אבל אף שלב שנמדד לא בולט מעל הרגיל';
  } else verdict = r.index == null ? 'אין ציון — לא מאבחנים' : 'ריל רגיל — קרוב לקו הבסיס של העמוד';
  return { kind: under ? 'under' : over ? 'over' : r.index == null ? 'none' : 'typical', step, verdict, steps,
    caveat: 'נמדד: המספרים. למה זה קרה — השערה. ריל בודד לא מוכיח סיבה.' };
}

/** כמה מהרילים החלשים נפלו בכל שלב, וכמה מהחזקים ניצחו בכל שלב. */
export function funnelSummary(reels) {
  const count = kind => { const c = { n: 0, distribution: 0, hook: 0, hold: 0, share: 0, none: 0 };
    for (const r of reels) if (r.dx?.kind === kind) { c.n++; c[r.dx.step || 'none']++; } return c; };
  return { weak: count('under'), strong: count('over') };
}
