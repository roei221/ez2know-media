#!/usr/bin/env node
/**
 * EZ2know — טיקטוק. כל פוסט שעולה לאינסטגרם נשלח באותה ריצה גם לטיקטוק (דרישת רועי, 6.12.2026).
 *
 * מצב: "Upload to TikTok" — הפוסט נוחת בתיבת ההתראות של רועי בטיקטוק כטיוטה, והוא לוחץ פרסם
 * (ויכול להוסיף שם שיר). פרסום ישיר וציבורי דורש שטיקטוק יאשרו את האפליקציה (Submit for review);
 * עד אז אפליקציה לא מאושרת מפרסמת רק פרטי. האפליקציה: "ez2.k publisher", כרגע ב-Sandbox.
 *
 * ריל:     FILE_UPLOAD — מורידים את ה-mp4 מה-Release של ריפו המדיה ודוחפים לטיקטוק.
 *          ב-inbox אין כיתוב ב-API; הכיתוב נשלח לרועי בטלגרם להעתקה.
 * קרוסלה:  PULL_FROM_URL — טיקטוק מושכים תמונות רק מכתובת מאומתת:
 *          https://roei221.github.io/ez2know-media/  (GitHub Pages, התיקייה docs/ בריפו המדיה).
 *          לכן add מעתיק את ה-JPEG-ים גם ל-docs/m/<slug>/.
 *
 * סודות: TIKTOK_CLIENT_KEY · TIKTOK_CLIENT_SECRET · TIKTOK_REFRESH_TOKEN (שנה תוקף) —
 *        .env מקומית, GitHub Secrets בענן.
 *
 *   node tools/tiktok.mjs whoami          חשבון + עוקבים
 *   node tools/tiktok.mjs test <slug>     שולח ריל/קרוסלה מקומיים לטיוטות (בדיקה)
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const API = 'https://open.tiktokapis.com/v2';
export const PAGES = 'https://roei221.github.io/ez2know-media/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

if (basename(HERE) !== 'runner' && existsSync(join(ROOT, '.env')))       // מקומית: .env
  for (const l of readFileSync(join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const m = l.match(/^(TIKTOK_[A-Z_]+)=(.*)$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }

export const tiktokReady = () => !!(process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET && process.env.TIKTOK_REFRESH_TOKEN);

let cached = null;
export async function accessToken() {
  if (cached) return cached;
  const j = await (await fetch(`${API}/oauth/token/`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_key: process.env.TIKTOK_CLIENT_KEY, client_secret: process.env.TIKTOK_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: process.env.TIKTOK_REFRESH_TOKEN }) })).json();
  if (!j.access_token) throw new Error(`טיקטוק: חידוש ההרשאה נכשל — ${j.error_description || j.error || JSON.stringify(j)}. צריך לחבר מחדש (קישור ההתחברות)`);
  cached = { token: j.access_token, rotated: j.refresh_token && j.refresh_token !== process.env.TIKTOK_REFRESH_TOKEN, refreshDays: Math.round((j.refresh_expires_in || 0) / 86400) };
  return cached;
}

async function call(path, body, method = 'POST') {
  const { token } = await accessToken();
  const r = await fetch(`${API}/${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (j.error && j.error.code !== 'ok') throw new Error(`טיקטוק ${path}: ${j.error.code} — ${j.error.message}`);
  return j.data;
}

export async function whoami() {
  return (await call('user/info/?fields=display_name,follower_count,following_count,likes_count,video_count', null, 'GET')).user;
}

/* ריל → טיוטה. bytes = Buffer של ה-mp4 */
export async function uploadVideo(bytes) {
  const size = bytes.length;
  // צ'אנקים: 5–64MB; קובץ עד 64MB עולה בצ'אנק אחד. מעבר לזה — 10MB, והאחרון בולע את השארית
  const chunk = size <= 64e6 ? size : 10_000_000;
  const count = size <= 64e6 ? 1 : Math.floor(size / chunk);
  const d = await call('post/publish/inbox/video/init/', { source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunk, total_chunk_count: count } });
  for (let i = 0; i < count; i++) {
    const a = i * chunk, b = i === count - 1 ? size : a + chunk;
    const r = await fetch(d.upload_url, { method: 'PUT', headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(b - a), 'Content-Range': `bytes ${a}-${b - 1}/${size}` }, body: bytes.subarray(a, b) });
    if (!r.ok && r.status !== 206) throw new Error(`טיקטוק: העלאת הווידאו נכשלה (${r.status}) ${await r.text().catch(() => '')}`);
  }
  return waitStatus(d.publish_id);
}

/* קרוסלה → טיוטה. urls = כתובות תחת PAGES */
export async function uploadPhotos(urls, title, description) {
  for (const u of urls) {
    if (!u.startsWith(PAGES)) throw new Error(`טיקטוק מושכים תמונות רק מ-${PAGES}: ${u}`);
    let ok = false;
    for (let i = 0; i < 24 && !ok; i++) { ok = (await fetch(u, { method: 'HEAD' })).ok; if (!ok) await sleep(10e3); }
    if (!ok) throw new Error(`התמונה לא עלתה ל-GitHub Pages: ${u}`);
  }
  const d = await call('post/publish/content/init/', {
    post_info: { title: title.slice(0, 90), description: description.slice(0, 4000) },
    source_info: { source: 'PULL_FROM_URL', photo_cover_index: 0, photo_images: urls.slice(0, 35) },
    post_mode: 'MEDIA_UPLOAD', media_type: 'PHOTO',
  });
  return waitStatus(d.publish_id);
}

async function waitStatus(publish_id) {
  for (let i = 0; i < 36; i++) {                           // עד 6 דקות
    const d = await call('post/publish/status/fetch/', { publish_id });
    if (d.status === 'SEND_TO_USER_INBOX' || d.status === 'PUBLISH_COMPLETE') return { publishId: publish_id, status: d.status };
    if (d.status === 'FAILED') throw new Error(`טיקטוק: העיבוד נכשל — ${d.fail_reason || 'unknown'}`);
    await sleep(10e3);
  }
  return { publishId: publish_id, status: 'PROCESSING' };
}

/* מה שהרץ בענן קורא אחרי שאינסטגרם הצליח. p = post.json, mediaUrl(name) = כתובת ב-Pages */
export async function sendPost(slug, p, { videoUrl } = {}) {
  if (p.kind === 'carousel') {
    const urls = p.images.map(n => `${PAGES}m/${slug}/${n}`);
    const lines = p.caption.split('\n').map(s => s.trim()).filter(Boolean);
    return uploadPhotos(urls, lines[0] || slug, p.caption);
  }
  const r = await fetch(videoUrl);
  if (!r.ok) throw new Error(`טיקטוק: לא הצלחתי להוריד את הווידאו (${r.status})`);
  return uploadVideo(Buffer.from(await r.arrayBuffer()));
}

// ── CLI ───────────────────────────────────────────────────────────────────
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, slug] = process.argv.slice(2);
  if (cmd === 'whoami') {
    console.log(await whoami());
    const a = await accessToken(); console.log(`ההרשאה תקפה עוד ~${a.refreshDays} ימים${a.rotated ? ' · ⚠ טוקן הרענון התחלף — לעדכן .env ו-GitHub Secret' : ''}`);
  } else if (cmd === 'test') {
    const video = join(ROOT, 'out', 'reels', `${slug}-vo.mp4`);
    if (existsSync(video)) { console.log('שולח ריל', (statSync(video).size / 1e6).toFixed(1), 'MB'); console.log(await uploadVideo(readFileSync(video))); }
    else { const p = JSON.parse(readFileSync(join(ROOT, '.ig-media', slug, 'post.json'), 'utf8')); console.log(await sendPost(slug, p)); }
  } else console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
}
