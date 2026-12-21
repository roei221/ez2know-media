#!/usr/bin/env node
/**
 * EZ2know — שער ההסכמה של טיקטוק.
 *
 * ✋ למה זה קיים: טיקטוק **אוסרים** פרסום ישיר אוטומטי לגמרי. ההנחיות
 * (content-sharing-guidelines) דורשות לפני כל העלאה: הסכמה מפורשת של היוצר ·
 * בחירת רמת פרטיות **ידנית, בלי ערך ברירת מחדל** · תגובות/דואט/סטיץ' כבויים
 * כברירת מחדל ונדלקים רק ידנית · תצוגה מקדימה · והצהרת Music Usage Confirmation.
 * אפליקציה שלא עומדת בזה נדחית באודיט, ובלי אודיט init מחזיר
 * 403 unaudited_client_can_only_post_to_private_accounts (נבדק 21.12.2026).
 *
 * הפתרון הוא מה שבאפר ולייטר עושים: ההסכמה קורית **בשלב התזמון** ולא בשלב
 * הפרסום. רועי לוחץ פעם אחת בטלגרם כשהפוסט נכנס לתור, והפרסום עצמו אוטומטי.
 *
 * 🚫 בלי לחיצה — אין פרסום ישיר. הפוסט נופל חזרה לטיוטה (ההתנהגות הקיימת),
 * ולעולם לא מתפרסם ציבורית בלי שהלחיצה נרשמה. זה שער, לא נוחות.
 *
 * הזרימה:
 *   instagram.mjs add  → askConsent()      שולח את ההודעה עם הכפתורים
 *   telegram.mjs       → noteTikTok()      לוכד את הלחיצה ל-.tt-consent.json
 *   instagram.mjs run  → absorbConsent()   מחיל על התור · afterConsent() משיב
 *   instagram.mjs      → tiktokOpts(it)    מה למסור ל-sendPost
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sendButtons, answerCallback, sendMessage } from './telegram.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
export const TTC = join(ROOT, '.tt-consent.json');

const MUSIC_DOC = 'https://www.tiktok.com/legal/page/global/music-usage-confirmation/';

const PRIV = {
  PUBLIC_TO_EVERYONE: '🌍 ציבורי',
  MUTUAL_FOLLOW_FRIENDS: '👥 חברים',
  SELF_ONLY: '🔒 רק אני',
};
const PRIV_HE = { PUBLIC_TO_EVERYONE: 'ציבורי', MUTUAL_FOLLOW_FRIENDS: 'חברים', SELF_ONLY: 'רק אני' };
const TOGGLES = { comment: '💬 תגובות', duet: '🔁 דואט', stitch: '✂️ סטיץ׳' };

const read = () => { try { return JSON.parse(readFileSync(TTC, 'utf8')); } catch { return []; } };
const write = a => writeFileSync(TTC, JSON.stringify(a, null, 2), 'utf8');

/** ברירת המחדל של פריט בתור: אין הסכמה, הכול כבוי. */
export const blankConsent = () => ({ consent: false, privacy: null, comment: false, duet: false, stitch: false });

/**
 * שולח את הודעת ההסכמה. options = רמות הפרטיות ש-creator_info החזיר —
 * ההנחיות דורשות להציג בדיוק אותן ולא רשימה קבועה.
 */
export async function askConsent(slug, { caption = '', options = Object.keys(PRIV), kind = 'reel' } = {}) {
  const first = String(caption).split('\n').map(s => s.trim()).filter(Boolean)[0] || slug;
  const avail = options.filter(o => PRIV[o]);
  const text =
    `🎵 טיקטוק — ${kind === 'reel' ? 'ריל' : 'קרוסלה'} ${slug}\n\n` +
    `תצוגה מקדימה:\n"${first.slice(0, 180)}"\n\n` +
    `בחר רמת פרטיות כדי לאשר את ההעלאה. אין ברירת מחדל — בלי בחירה הפוסט ` +
    `יישלח לטיוטות כמו היום ולא יתפרסם מעצמו.\n\n` +
    `תגובות, דואט וסטיץ׳ כבויים. הקש עליהם כדי להדליק.\n\n` +
    `בלחיצה על רמת פרטיות אתה מאשר את ההעלאה ומסכים ל-Music Usage Confirmation של טיקטוק:\n${MUSIC_DOC}`;
  return sendButtons(text, [
    avail.map(o => ({ text: PRIV[o], data: `tt:priv:${slug}:${o}` })),
    Object.entries(TOGGLES).map(([k, t]) => ({ text: t, data: `tt:tog:${slug}:${k}` })),
    [{ text: '⏭️ בלי טיקטוק', data: `tt:skip:${slug}` }],
  ]);
}

/**
 * מחיל לחיצות שנלכדו על התור. מחזיר רשימה למענה בטלגרם (afterConsent),
 * באותו דפוס שהביטולים עובדים בו: קודם דוחפים את התור, אחר כך משיבים.
 */
export function absorbConsent(q) {
  const all = read();
  const acted = [];
  for (const c of all.filter(x => !x.done)) {
    const it = q.find(x => x.slug === c.slug && x.status === 'scheduled');
    c.done = true;
    if (!it) { acted.push({ ...c, hit: false }); continue; }
    it.tt = { ...blankConsent(), ...(it.tt || {}) };
    if (c.act === 'priv' && PRIV[c.val]) {
      Object.assign(it.tt, { consent: true, privacy: c.val, skip: false, consentAt: new Date().toISOString() });
    } else if (c.act === 'skip') {
      Object.assign(it.tt, { consent: false, privacy: null, skip: true });
    } else if (c.act === 'tog' && c.val in TOGGLES) {
      it.tt[c.val] = !it.tt[c.val];
    }
    acted.push({ ...c, hit: true, state: { ...it.tt } });
  }
  if (acted.length) write(all);
  return acted;
}

/** מענה לטלגרם אחרי שהתור נדחף. */
export async function afterConsent(acted) {
  for (const c of acted) {
    if (!c.hit) { if (c.cbq) await answerCallback(c.cbq, `${c.slug} כבר לא בתור`); continue; }
    const s = c.state;
    let msg;
    if (c.act === 'priv') msg = `אושר · ${PRIV_HE[s.privacy]}`;
    else if (c.act === 'skip') msg = 'בלי טיקטוק';
    else msg = `${TOGGLES[c.val].replace(/^\S+\s/, '')}: ${s[c.val] ? 'דלוק' : 'כבוי'}`;
    if (c.cbq) await answerCallback(c.cbq, msg);
    if (c.act === 'priv')
      await sendMessage(`🎵 ${c.slug} יתפרסם בטיקטוק — ${PRIV_HE[s.privacy]}, עם הכיתוב.`, { mode: null }).catch(() => {});
    if (c.act === 'skip')
      await sendMessage(`⏭️ ${c.slug} לא ייצא לטיקטוק.`, { mode: null }).catch(() => {});
  }
}

/**
 * מה למסור ל-tiktok.sendPost. פרסום ישיר **רק** כשההסכמה נרשמה;
 * אחרת טיוטה, בדיוק כמו היום.
 */
export function tiktokOpts(it) {
  const t = it?.tt;
  if (!t?.consent || !t.privacy) return { direct: false };
  return { direct: true, privacy: t.privacy, comment: !!t.comment, duet: !!t.duet, stitch: !!t.stitch };
}

/** האם הפריט נדחה מטיקטוק לגמרי */
export const skipped = it => !!it?.tt?.skip;

// ── CLI ───────────────────────────────────────────────────────────────────
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, slug] = process.argv.slice(2);
  if (cmd === 'ask') await askConsent(slug || 'demo-slug', { caption: 'שורת כיתוב לדוגמה' });
  else if (cmd === 'pending') console.log(read().filter(x => !x.done));
  else console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
}
