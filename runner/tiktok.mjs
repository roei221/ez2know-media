#!/usr/bin/env node
/**
 * EZ2know — טיקטוק. כל פוסט שעולה לאינסטגרם נשלח באותה ריצה גם לטיקטוק (דרישת רועי, 6.12.2026).
 *
 * שני מצבים, והבחירה ביניהם ב-tiktok.direct שב-publish-config.json (או TIKTOK_DIRECT=1):
 *
 *   direct=false (ברירת מחדל) — "Upload to TikTok": הפוסט נוחת בתיבת ההתראות של רועי כטיוטה
 *     והוא לוחץ פרסם (ויכול להוסיף שיר). ב-inbox אין כיתוב ב-API.
 *   direct=true — Direct Post: הפוסט עולה לבד, ציבורי, **עם הכיתוב**. זה מה שהופך את
 *     טיקטוק לאוטומטי לגמרי.
 *
 * ✋ החסם לפרסום הישיר אינו הקוד אלא **אישור האפליקציה**. ההרשאה video.publish כבר ניתנה,
 * ו-creator_info מחזיר PUBLIC_TO_EVERYONE — אבל טיקטוק אוכפים את מצב האודיט ברגע ה-init:
 * אפליקציה לא מאושרת מקבלת 403 unaudited_client_can_only_post_to_private_accounts ומוגבלת
 * ל-SELF_ONLY. האפליקציה "ez2.k publisher" נרשמה כ-Sandbox (6.12.2026) ולא ידוע אם אושרה מאז.
 * לכן direct נשאר כבוי עד שפרסום ישיר יוכח בפועל — עוברים אליו רק אחרי שהוא הצליח פעם אחת.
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
 *   node tools/tiktok.mjs whoami              חשבון + עוקבים
 *   node tools/tiktok.mjs creator            מצב היוצר + אילו רמות פרטיות מותרות (קריאה בלבד)
 *   node tools/tiktok.mjs test <slug>        שולח ריל/קרוסלה מקומיים לטיוטות (בדיקה)
 *   node tools/tiktok.mjs direct <slug> [privacy]
 *       מפרסם ישירות. ⚠ זה פרסום אמיתי לחשבון. ברירת המחדל SELF_ONLY — פוסט פרטי
 *       שרק רועי רואה, והוא הבדיקה שמכריעה אם האפליקציה אושרה. public = ציבורי.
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
async function assertPulled(urls) {
  for (const u of urls) {
    if (!u.startsWith(PAGES)) throw new Error(`טיקטוק מושכים תמונות רק מ-${PAGES}: ${u}`);
    let ok = false;
    for (let i = 0; i < 24 && !ok; i++) { ok = (await fetch(u, { method: 'HEAD' })).ok; if (!ok) await sleep(10e3); }
    if (!ok) throw new Error(`התמונה לא עלתה ל-GitHub Pages: ${u}`);
  }
}

export async function uploadPhotos(urls, title, description) {
  await assertPulled(urls);
  const d = await call('post/publish/content/init/', {
    post_info: { title: title.slice(0, 90), description: description.slice(0, 4000) },
    source_info: { source: 'PULL_FROM_URL', photo_cover_index: 0, photo_images: urls.slice(0, 35) },
    post_mode: 'MEDIA_UPLOAD', media_type: 'PHOTO',
  });
  return waitStatus(d.publish_id);
}

/* הגדרת היעד: direct=true מפרסם ישירות וציבורית. env גובר על publish-config.json */
function directMode() {
  if (process.env.TIKTOK_DIRECT != null) return /^(1|true|yes)$/i.test(process.env.TIKTOK_DIRECT);
  for (const c of [join(HERE, 'publish-config.json'), join(ROOT, 'content', 'publish-config.json')])
    if (existsSync(c)) { try { return !!JSON.parse(readFileSync(c, 'utf8')).tiktok?.direct; } catch {} }
  return false;
}

/* טיקטוק מחייבים לשאול את זה לפני כל פרסום ישיר. מחזיר גם אילו רמות פרטיות מותרות */
export async function creatorInfo() {
  return call('post/publish/creator_info/query/', {});
}

/* בוחר את רמת הפרטיות הגבוהה ביותר שהחשבון מרשה, מתוך מה ש-creator_info החזיר */
function pickPrivacy(opts, want = 'PUBLIC_TO_EVERYONE') {
  if (Array.isArray(opts) && opts.includes(want)) return want;
  for (const p of ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'])
    if (Array.isArray(opts) && opts.includes(p)) return p;
  return 'SELF_ONLY';
}

/* ריל → פרסום ישיר. privacy=SELF_ONLY הוא בדיקה שלא חושפת כלום */
export async function directPostVideo(bytes, title, { privacy, comment = false, duet = false, stitch = false } = {}) {
  const info = await creatorInfo();
  const level = privacy || pickPrivacy(info.privacy_level_options);
  if (!(info.privacy_level_options || []).includes(level))
    throw new Error(`טיקטוק: החשבון לא מרשה ${level}`);
  const size = bytes.length;
  const chunk = size <= 64e6 ? size : 10_000_000;
  const count = size <= 64e6 ? 1 : Math.floor(size / chunk);
  const d = await call('post/publish/video/init/', {
    post_info: {
      title: (title || '').slice(0, 2200),
      privacy_level: level,
      // כבוי כברירת מחדל (דרישת ההנחיות); נדלק רק אם רועי הדליק ידנית והחשבון מרשה
      disable_comment: info.comment_disabled || !comment,
      disable_duet: info.duet_disabled || !duet,
      disable_stitch: info.stitch_disabled || !stitch,
    },
    source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunk, total_chunk_count: count },
  });
  for (let i = 0; i < count; i++) {
    const a = i * chunk, b = i === count - 1 ? size : a + chunk;
    const r = await fetch(d.upload_url, { method: 'PUT', headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(b - a), 'Content-Range': `bytes ${a}-${b - 1}/${size}` }, body: bytes.subarray(a, b) });
    if (!r.ok && r.status !== 206) throw new Error(`טיקטוק: העלאת הווידאו נכשלה (${r.status}) ${await r.text().catch(() => '')}`);
  }
  return { ...(await waitStatus(d.publish_id)), privacy: level };
}

/* קרוסלה → פרסום ישיר. urls = כתובות תחת PAGES */
export async function directPostPhotos(urls, title, description, { privacy } = {}) {
  await assertPulled(urls);
  const info = await creatorInfo();
  const level = privacy || pickPrivacy(info.privacy_level_options);
  const d = await call('post/publish/content/init/', {
    post_info: { title: title.slice(0, 90), description: description.slice(0, 4000), privacy_level: level, disable_comment: !!info.comment_disabled, auto_add_music: true },
    source_info: { source: 'PULL_FROM_URL', photo_cover_index: 0, photo_images: urls.slice(0, 35) },
    post_mode: 'DIRECT_POST', media_type: 'PHOTO',
  });
  return { ...(await waitStatus(d.publish_id)), privacy: level };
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
export async function sendPost(slug, p, { videoUrl, direct, privacy, comment, duet, stitch } = {}) {
  const dp = direct ?? directMode();
  const opts = { privacy, comment, duet, stitch };
  if (p.kind === 'carousel') {
    const urls = p.images.map(n => `${PAGES}m/${slug}/${n}`);
    const lines = p.caption.split('\n').map(s => s.trim()).filter(Boolean);
    const title = lines[0] || slug;
    return dp ? directPostPhotos(urls, title, p.caption, opts) : uploadPhotos(urls, title, p.caption);
  }
  const r = await fetch(videoUrl);
  if (!r.ok) throw new Error(`טיקטוק: לא הצלחתי להוריד את הווידאו (${r.status})`);
  const bytes = Buffer.from(await r.arrayBuffer());
  // ב-inbox אין כיתוב ב-API; בפרסום ישיר הכיתוב כן נשלח
  return dp ? directPostVideo(bytes, p.caption, opts) : uploadVideo(bytes);
}

// ── CLI ───────────────────────────────────────────────────────────────────
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, slug] = process.argv.slice(2);
  if (cmd === 'whoami') {
    console.log(await whoami());
    const a = await accessToken(); console.log(`ההרשאה תקפה עוד ~${a.refreshDays} ימים${a.rotated ? ' · ⚠ טוקן הרענון התחלף — לעדכן .env ו-GitHub Secret' : ''}`);
  } else if (cmd === 'creator') {
    const d = await creatorInfo();
    console.log(`@${d.creator_username} · ${d.creator_nickname}`);
    console.log('רמות פרטיות מותרות:', (d.privacy_level_options || []).join(', '));
    console.log('אורך וידאו מרבי:', d.max_video_post_duration_sec, 'שנ\'');
  } else if (cmd === 'direct') {
    const arg = (process.argv[4] || 'self').toLowerCase();
    const privacy = arg === 'public' ? 'PUBLIC_TO_EVERYONE' : arg === 'friends' ? 'MUTUAL_FOLLOW_FRIENDS' : 'SELF_ONLY';
    const video = join(ROOT, 'out', 'reels', `${slug}-vo.mp4`);
    if (!existsSync(video)) throw new Error(`אין וידאו: ${video}`);
    const reel = join(ROOT, 'content', 'reels', `${slug}.json`);
    const caption = existsSync(reel) ? (JSON.parse(readFileSync(reel, 'utf8')).igCaption || '') : '';
    console.log(`פרסום ישיר · ${privacy} · ${(statSync(video).size / 1e6).toFixed(1)} MB`);
    console.log(await directPostVideo(readFileSync(video), caption, { privacy }));
  } else if (cmd === 'test') {
    const video = join(ROOT, 'out', 'reels', `${slug}-vo.mp4`);
    if (existsSync(video)) { console.log('שולח ריל', (statSync(video).size / 1e6).toFixed(1), 'MB'); console.log(await uploadVideo(readFileSync(video))); }
    else { const p = JSON.parse(readFileSync(join(ROOT, '.ig-media', slug, 'post.json'), 'utf8')); console.log(await sendPost(slug, p)); }
  } else console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
}
