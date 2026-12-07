/**
 * Viral Intelligence — ניסויים: הדרך היחידה להפוך מתאם לסיבה.
 *
 * ניסוי = שאלה אחת, משתנה אחד, שתי גרסאות (או יותר). לכל גרסה משייכים רילים שנבנו בכוונה כך
 * ששאר הדברים דומים ככל האפשר. ההשוואה נעשית על ה-Viral Index — כלומר כל ריל כבר מנורמל מול
 * העמוד בתקופתו — ורק על רילים בוגרים (7 ימים+), כדי ששתי הגרסאות יימדדו באותו גיל.
 *
 * מה שהמודול לא עושה: לא מכריז על מנצח ממדגם קטן. פחות מ-MIN_PER_VARIANT רילים בגרסה = "מוקדם מדי".
 * טהור: בלי קבצים ובלי רשת.
 */
import { median } from './score.mjs';
import { permutationP } from './patterns.mjs';

export const MIN_PER_VARIANT = 3;

export function newExperiment(list, { question, variable, variants, date }) {
  if (!question || !variable || !Array.isArray(variants) || variants.length < 2) throw new Error('ניסוי צריך שאלה, משתנה אחד ולפחות שתי גרסאות');
  if (new Set(variants).size !== variants.length) throw new Error('שמות הגרסאות חייבים להיות שונים');
  const n = Math.max(0, ...list.map(e => +String(e.id).replace(/\D/g, '') || 0)) + 1;
  const exp = { id: `E${n}`, question, variable, variants: variants.map(name => ({ name, slugs: [] })), status: 'open', created: date, result: null };
  list.push(exp); return exp;
}

export function assign(list, id, variant, slug) {
  const exp = list.find(e => e.id === id); if (!exp) throw new Error(`אין ניסוי ${id}`);
  if (exp.status === 'closed') throw new Error(`ניסוי ${id} סגור`);
  const v = exp.variants.find(v => v.name === variant); if (!v) throw new Error(`אין גרסה "${variant}" בניסוי ${id} (יש: ${exp.variants.map(v => v.name).join(' · ')})`);
  for (const e of list) for (const w of e.variants) if (w.slugs.includes(slug) && !(e === exp && w === v))
    throw new Error(`${slug} כבר משויך ל-${e.id}/${w.name} — ריל אחד, ניסוי אחד (אחרת אי אפשר לדעת איזה משתנה פעל)`);
  if (!v.slugs.includes(slug)) v.slugs.push(slug);
  return exp;
}

/** reels: טבלת הרילים מ-analyze. מחזיר את מצב הניסוי; לא משנה את הרשימה. */
export function evaluate(exp, reels, date) {
  const by = Object.fromEntries(reels.filter(r => r.slug && !r.guess).map(r => [r.slug, r]));
  const variants = exp.variants.map(v => {
    const got = v.slugs.map(s => by[s]), ready = got.filter(r => r && r.index != null && !r.provisional);
    return { name: v.name, slugs: v.slugs.length, ready: ready.length, waiting: v.slugs.length - ready.length,
      median: ready.length ? Math.round(median(ready.map(r => r.index)) * 100) / 100 : null, values: ready.map(r => r.index) };
  });
  const enough = variants.every(v => v.ready >= MIN_PER_VARIANT);
  let verdict = 'מוקדם מדי', detail = `צריך לפחות ${MIN_PER_VARIANT} רילים בוגרים (7 ימים+) בכל גרסה`, p = null, winner = null;
  if (enough) {
    const sorted = [...variants].sort((a, b) => b.median - a.median), [a, b] = sorted;
    p = Math.round(permutationP(a.values, b.values, 11) * 1000) / 1000;
    const lift = Math.round(2 ** (a.median - b.median) * 100) / 100;
    if (p < 0.1 && a.median - b.median >= 0.4) { winner = a.name; verdict = 'יש מנצח'; detail = `"${a.name}" פי ${lift} מ"${b.name}" (p=${p}, ${a.ready}+${b.ready} רילים)`; }
    else { verdict = 'אין הבדל ברור'; detail = `"${a.name}" פי ${lift} מ"${b.name}", אבל p=${p} — הפער יכול להיות מקרי. להמשיך או לסגור כ"לא משנה"`; }
  }
  return { id: exp.id, date, verdict, winner, p, detail, variants: variants.map(({ values, ...v }) => v) };
}
