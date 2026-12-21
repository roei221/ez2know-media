#!/usr/bin/env node
/**
 * EZ2know — גשר טלגרם
 *
 * הלולאה היומית:
 *   1. הסקיל שולח לך את הפרומפטים, כל אחד כהודעה נפרדת
 *   2. אתה מייצר ב-GPT ו**משיב לאותה הודעה** עם התמונה
 *   3. הסקיל אוסף, משייך לשקופית הנכונה לפי reply_to_message_id, ומרנדר
 *
 * הגדרה:
 *   1. @BotFather בטלגרם → /newbot → מקבל טוקן
 *   2. שים בקובץ .env בשורש הפרויקט:  TELEGRAM_BOT_TOKEN=...
 *   3. שלח הודעה כלשהי לבוט, ואז:  node tools/telegram.mjs whoami
 *      → מדפיס את ה-chat id. הוסף ל-.env כ-TELEGRAM_CHAT_ID
 *
 * פקודות:
 *   node tools/telegram.mjs whoami
 *   node tools/telegram.mjs send "טקסט"
 *   node tools/telegram.mjs poll            — מציג הודעות חדשות
 *   node tools/telegram.mjs collect <slug>  — מוריד תמונות שהושבו ומשייך לשקופיות
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname, resolve, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const STATE = join(ROOT, '.telegram-state.json');

// ── קונפיג ──────────────────────────────────────────────────────────────────
function loadEnv() {
  const f = join(ROOT, '.env');
  if (!existsSync(f)) return;
  for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
}
loadEnv();

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT  = process.env.TELEGRAM_CHAT_ID;
const API   = TOKEN ? `https://api.telegram.org/bot${TOKEN}` : null;

function needToken() {
  if (!TOKEN) {
    console.error('חסר TELEGRAM_BOT_TOKEN. צור בוט אצל @BotFather ושים אותו ב-.env');
    process.exit(1);
  }
}
function needChat() {
  needToken();
  if (!CHAT) {
    console.error('חסר TELEGRAM_CHAT_ID. שלח הודעה לבוט ואז הרץ: node tools/telegram.mjs whoami');
    process.exit(1);
  }
}

async function call(method, body) {
  const res = await fetch(`${API}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!json.ok) {
    if (res.status === 401) {
      console.error('הטוקן נדחה על ידי טלגרם. בדוק ש-TELEGRAM_BOT_TOKEN ב-.env הועתק במלואו,');
      console.error('בלי רווחים ובלי מרכאות. הוא נראה בערך כך:  123456789:AAE...');
      process.exit(1);
    }
    throw new Error(`${method}: ${json.description}`);
  }
  return json.result;
}

async function callForm(method, form) {
  const res = await fetch(`${API}/${method}`, { method: 'POST', body: form });
  const json = await res.json();
  if (!json.ok) throw new Error(`${method}: ${json.description}`);
  return json.result;
}

// ── שליחה ───────────────────────────────────────────────────────────────────
/** mode: 'Markdown' | 'HTML' | null (טקסט גולמי) */
export async function sendMessage(text, { replyTo, mode = 'Markdown' } = {}) {
  needChat();
  return call('sendMessage', {
    chat_id: CHAT,
    text,
    parse_mode: mode ?? undefined,
    reply_to_message_id: replyTo,
    link_preview_options: { is_disabled: true },
  });
}

/** בריחה ל-HTML של טלגרם. */
export const htmlEscape = s => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** תצוגה מקדימה — טלגרם דוחסת. מתאים לפריוויו בלבד. */
export async function sendPhoto(path, caption) {
  needChat();
  const form = new FormData();
  form.append('chat_id', CHAT);
  if (caption) form.append('caption', caption);
  form.append('photo', new Blob([readFileSync(path)]), path.split(/[\\/]/).pop());
  return callForm('sendPhoto', form);
}

/** איכות מלאה — ללא דחיסה. ככה שולחים קרוסלות מוכנות. */
export async function sendDocument(path, caption) {
  needChat();
  const form = new FormData();
  form.append('chat_id', CHAT);
  if (caption) form.append('caption', caption);
  form.append('document', new Blob([readFileSync(path)]), path.split(/[\\/]/).pop());
  return callForm('sendDocument', form);
}

// ── קבלה ────────────────────────────────────────────────────────────────────
function readState() {
  try { return JSON.parse(readFileSync(STATE, 'utf8')); } catch { return { offset: 0 }; }
}
function writeState(s) { writeFileSync(STATE, JSON.stringify(s, null, 2), 'utf8'); }

export async function getUpdates({ consume = true } = {}) {
  needToken();
  const st = readState();
  const res = await call('getUpdates', { offset: st.offset, timeout: 0 });
  noteCancels(res);
  noteTikTok(res);
  if (consume && res.length) {
    st.offset = res[res.length - 1].update_id + 1;
    writeState(st);
  }
  return res;
}

/* ביטולי פרסום (tools/instagram.mjs) — נשמרים מכל מי שקורא עדכונים, כדי שקורא
   אחר (collect) שמקדם את ה-offset לא יבלע ביטול. כפתור "cancel:<slug>" או "/cancel <slug>". */
const CANCELS = join(ROOT, '.ig-cancels.json');
function noteCancels(res) {
  const found = [];
  for (const u of res) {
    const d = u.callback_query?.data, t = u.message?.text?.trim();
    const m = (d && d.match(/^cancel:(\S+)$/)) || (t && t.match(/^\/?(?:cancel|בטל)\s+(\S+)/i));
    if (m) found.push({ slug: m[1], update: u.update_id, cbq: u.callback_query?.id });
  }
  if (!found.length) return;
  let all = []; try { all = JSON.parse(readFileSync(CANCELS, 'utf8')); } catch {}
  for (const c of found) if (!all.some(x => x.update === c.update)) all.push(c);
  writeFileSync(CANCELS, JSON.stringify(all, null, 2), 'utf8');
}

/* אישורי טיקטוק (tools/tiktok-consent.mjs). טיקטוק דורשים הסכמה מפורשת ובחירת
   פרטיות ידנית לפני כל העלאה, ולכן הלחיצה הזאת היא שער חוסם ולא נוחות.
   "tt:<פעולה>:<slug>[:<ערך>]" — נשמר כאן מאותה סיבה שביטול נשמר: כל קורא
   עדכונים מקדם את ה-offset, ובלי שמירה הלחיצה תיבלע. */
const TTC = join(ROOT, '.tt-consent.json');
function noteTikTok(res) {
  const found = [];
  for (const u of res) {
    const d = u.callback_query?.data;
    const m = d && d.match(/^tt:(priv|skip|tog):([^:]+)(?::(\S+))?$/);
    if (m) found.push({ act: m[1], slug: m[2], val: m[3] || null, update: u.update_id, cbq: u.callback_query?.id });
  }
  if (!found.length) return;
  let all = []; try { all = JSON.parse(readFileSync(TTC, 'utf8')); } catch {}
  for (const c of found) if (!all.some(x => x.update === c.update)) all.push(c);
  writeFileSync(TTC, JSON.stringify(all, null, 2), 'utf8');
}

/** הודעה עם כפתורים: buttons = [[{ text, data }]] */
export async function sendButtons(text, buttons) {
  needChat();
  return call('sendMessage', {
    chat_id: CHAT, text, link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: buttons.map(r => r.map(b => ({ text: b.text, callback_data: b.data }))) },
  });
}
export async function answerCallback(id, text) {
  try { await call('answerCallbackQuery', { callback_query_id: id, text }); } catch {}
}

/** מוריד קובץ מטלגרם לנתיב מקומי. */
export async function downloadFile(fileId, destPath) {
  needToken();
  const info = await call('getFile', { file_id: fileId });
  const res = await fetch(`https://api.telegram.org/file/bot${TOKEN}/${info.file_path}`);
  if (!res.ok) throw new Error(`הורדה נכשלה: ${res.status}`);
  mkdirSync(dirname(destPath), { recursive: true });
  writeFileSync(destPath, Buffer.from(await res.arrayBuffer()));
  return { path: destPath, size: info.file_size, remote: info.file_path };
}

/** מחלץ את מזהה הקובץ בעדיפות לאיכות הגבוהה ביותר. */
function bestFile(msg) {
  // document = ללא דחיסה. תמיד עדיף.
  if (msg.document?.mime_type?.startsWith('image/')) {
    return { id: msg.document.file_id, name: msg.document.file_name, compressed: false };
  }
  if (msg.photo?.length) {
    const p = msg.photo[msg.photo.length - 1];   // הגדול ביותר
    return { id: p.file_id, name: null, compressed: true };
  }
  return null;
}

// ── CLI ─────────────────────────────────────────────────────────────────────
// רץ רק כשהקובץ הופעל ישירות, לא כשהוא מיובא כמודול.
const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
const [, , cmd, ...args] = isMain ? process.argv : [];

if (cmd === 'whoami') {
  const ups = await getUpdates({ consume: false });
  if (!ups.length) {
    console.log('אין הודעות. שלח הודעה כלשהי לבוט בטלגרם ונסה שוב.');
  } else {
    const seen = new Map();
    for (const u of ups) {
      const m = u.message ?? u.channel_post;
      if (m?.chat) seen.set(m.chat.id, m.chat);
    }
    for (const [id, chat] of seen) {
      console.log(`chat id: ${id}   (${chat.type}${chat.username ? ' @' + chat.username : ''})`);
    }
    console.log('\nהוסף ל-.env:   TELEGRAM_CHAT_ID=' + [...seen.keys()][0]);
  }

} else if (cmd === 'send') {
  const r = await sendMessage(args.join(' '));
  console.log('נשלח · message_id =', r.message_id);

} else if (cmd === 'poll') {
  const ups = await getUpdates({ consume: false });
  if (!ups.length) console.log('אין הודעות חדשות.');
  for (const u of ups) {
    const m = u.message;
    if (!m) continue;
    const f = bestFile(m);
    console.log([
      `#${m.message_id}`,
      m.reply_to_message ? `↩ ${m.reply_to_message.message_id}` : '',
      f ? `[${f.compressed ? '⚠ תמונה דחוסה' : '✓ קובץ מלא'}]` : '',
      (m.text ?? m.caption ?? '').slice(0, 60),
    ].filter(Boolean).join('  '));
  }

} else if (cmd === 'collect') {
  const slug = args[0];
  if (!slug) { console.error('שימוש: node tools/telegram.mjs collect <slug>'); process.exit(1); }

  const mapPath = join(ROOT, 'out', slug, 'telegram-map.json');
  if (!existsSync(mapPath)) {
    console.error(`לא נמצא ${mapPath} — הסקיל יוצר אותו כששולח את הפרומפטים.`);
    process.exit(1);
  }
  // { "<message_id>": { slideIndex, assetPath } }
  const map = JSON.parse(readFileSync(mapPath, 'utf8'));

  const ups = await getUpdates();
  let got = 0, warned = 0, skipped = 0;

  // כשממתינה שקופית אחת בלבד, תמונה בלי reply משויכת אליה אוטומטית.
  const entries = [...new Set(Object.values(map).map(v => v.slideIndex))];
  const soleEntry = entries.length === 1 ? Object.values(map)[0] : null;

  for (const u of ups) {
    const m = u.message;
    if (!m) continue;

    const f = bestFile(m);
    const parent = m.reply_to_message?.message_id;
    let target = parent ? map[parent] : null;

    if (!f) {
      if (m.text) { console.log(`· דילוג על הודעת טקסט: "${m.text.slice(0, 40)}"`); skipped++; }
      else { console.log('· דילוג: הודעה בלי תמונה (מדבקה? וידאו? קובץ שאינו תמונה?)'); skipped++; }
      continue;
    }

    if (!target && soleEntry) {
      console.log('· תמונה ללא reply — שויכה לשקופית היחידה שממתינה');
      target = soleEntry;
    }
    if (!target) {
      console.log(`· תמונה שהושבה להודעה ${parent ?? '(ללא)'} שאינה במיפוי — דילוג`);
      skipped++;
      continue;
    }

    if (f.compressed) { console.warn(`⚠ שקופית ${target.slideIndex + 1}: נשלחה כתמונה ולא כקובץ — איכות ירודה`); warned++; }

    const ext = f.name ? (extname(f.name) || '.png') : '.jpg';
    const dest = join(ROOT, target.assetPath.replace(/\.[^.]+$/, ext));
    await downloadFile(f.id, dest);
    console.log(`✓ שקופית ${target.slideIndex + 1} → ${dest.replace(ROOT, '.')}`);
    got++;
  }

  if (!ups.length) console.log('לא הגיעו עדכונים חדשים מטלגרם.');
  console.log(`\nנאספו ${got} תמונות${warned ? ` · ${warned} דחוסות` : ''}${skipped ? ` · ${skipped} דולגו` : ''}`);
  if (got) console.log(`הרץ:  node render/render.mjs content/posts/${slug}.json`);

} else if (cmd === 'collect-reel') {
  // ── receiveGeneratedAssets() ──
  // ה-brief נשלח כגוש אחד, ולכן אין הודעה נפרדת להשיב עליה לכל תמונה.
  // השיוך הוא **לפי סדר הגעה**, והמיפוי מוצג לאישור.
  const slug = args[0];
  if (!slug) { console.error('שימוש: node tools/telegram.mjs collect-reel <slug>'); process.exit(1); }

  const mapPath = [join(ROOT, 'out', 'reels', slug, 'asset-map.json'),
                   join(ROOT, 'out', slug, 'asset-map.json')].find(existsSync);
  if (!mapPath) { console.error('לא נמצא asset-map.json — הרץ קודם: node tools/image-brief.mjs ' + slug); process.exit(1); }
  const map = JSON.parse(readFileSync(mapPath, 'utf8'));

  const destDir = join(ROOT, map.dir);
  mkdirSync(destDir, { recursive: true });

  // ממשיכים מהמקום שבו עצרנו, כדי שאפשר יהיה לשלוח בכמה מנות
  const taken = new Set(existsSync(destDir)
    ? readdirSync(destDir).map(f => f.replace(/\.[^.]+$/, '')) : []);
  let slot = map.order.findIndex(o => !taken.has(o.name));
  if (slot < 0) { console.log('כל האסטים כבר קיימים. למחליף תמונה — מחק אותה ידנית והרץ שוב.'); process.exit(0); }

  const ups = await getUpdates();
  let got = 0, warned = 0;

  for (const u of ups) {
    const m = u.message; if (!m) continue;
    const f = bestFile(m);
    if (!f) { if (m.text) console.log(`· דילוג על טקסט: "${m.text.slice(0, 40)}"`); continue; }
    if (slot >= map.order.length) { console.log('· התקבלו יותר תמונות ממה שה-brief ביקש — דילוג'); break; }

    const o = map.order[slot];
    if (f.compressed) { console.warn(`⚠ ${o.name}: נשלחה כתמונה ולא כקובץ — איכות ירודה`); warned++; }

    const ext = f.name ? (extname(f.name) || '.png') : '.jpg';
    await downloadFile(f.id, join(destDir, o.name + ext));
    console.log(`✓ ${o.name}${ext}  ←  ${o.title}`);
    slot++; got++;
  }

  if (!got) console.log('לא הגיעו תמונות חדשות.');
  else {
    const left = map.order.length - slot;
    console.log(`\nנאספו ${got}${warned ? ` · ${warned} דחוסות` : ''}` + (left > 0 ? ` · ממתינות עוד ${left}` : ' · הסט מלא'));
    console.log('בדיקה:  node tools/image-brief.mjs ' + slug + ' --validate');
  }

} else if (cmd) {
  console.error('פקודה לא מוכרת: ' + cmd);
  process.exit(1);
}
