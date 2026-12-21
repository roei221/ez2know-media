#!/usr/bin/env node
/**
 * EZ2know — פרסום אוטומטי לאינסטגרם, עם השהיה וביטול בטלגרם. רץ בענן — המחשב יכול להיות כבוי.
 *
 * הזרימה (דרישת רועי, 3.12.2026 "אוטומטי עם השהיה"; 5.12.2026 "שלא אהיה תלוי במחשב"):
 *   1. פוסט גמור נכנס לתור — מהמחשב:  node tools/instagram.mjs add <slug>
 *      → המדיה עולה לריפו הציבורי roei221/ez2know-media (JPEG בגיט, וידאו כנכס ב-Release "media"),
 *        הפוסט מקבל משבצת פנויה לפחות delayHours מעכשיו, ורועי מקבל בטלגרם כפתור "בטל".
 *   2. GitHub Actions בריפו המדיה מריץ כל 15 דקות:  node runner/instagram.mjs run
 *      → אוסף ביטולים מטלגרם, ומפרסם פריט אחד שהגיע זמנו. הקובץ הזה עצמו מועתק ל-runner/
 *        בכל add (syncRunner) — מקור אחד לקוד.
 *   3. בסיום — הודעה בטלגרם עם קישור לפוסט, או עם השגיאה.
 *   4. אחרי שאינסטגרם הצליח — אותו פוסט נשלח לטיוטות בטיקטוק (tools/tiktok.mjs, 6.12.2026).
 *      כישלון בטיקטוק לא נוגע באינסטגרם; הוא נרשם בתור (tiktok/tiktokError) ומדווח בטלגרם.
 *
 * התור: queue.json בריפו המדיה (מקומית: .ig-media/queue.json). כל שינוי בתור = commit + push,
 * עם pull --rebase לפני, כדי שהמחשב והענן לא ידרסו זה את זה.
 * כיתוב: ריל — "igCaption" (שורה אחת שמסתיימת באימוג'י). קרוסלה — "sheetCaption".
 *
 * סודות: מקומית .env (רועי ממלא, לא בצ'אט). בענן — GitHub Secrets של ריפו המדיה:
 *   IG_ACCESS_TOKEN · IG_USER_ID · TELEGRAM_BOT_TOKEN · TELEGRAM_CHAT_ID
 *
 * פקודות:
 *   whoami [--acct en]    בודק את הטוקן ומדפיס חשבון ומזהה (en = G2.Know)
 *   שני חשבונות: סלאג en-… עולה ל-G2.Know (IG_USER_ID_EN, IG_ACCESS_TOKEN_EN או המשותף), במשבצות של accounts.en בקונפיג.
 *   בלי טוקן/מזהה לחשבון — הפריטים שלו מחכים בתור ולא נכשלים. טיקטוק — רק EZ2.know.
 *   (מועד ידני — --at או מהאפליקציה — ננעץ: pin, ו-compact לא מקדים אותו)
 *   add <slug> [--at "2026-12-04 19:00"] [--now]   מכניס לתור (--now = בלי השהיה, לבדיקה)
 *   list                  התור
 *   cancel <slug>         ביטול (התור מתקדם)
 *   hold <slug…> | hold --kind carousel   השהיה — יוצא מהתור ונשאר שמור (status: held)
 *   resume <slug>         מושהה חוזר לתור, במשבצת הפנויה הראשונה
 *   compact [--kind reel] ממלא משבצות שהתפנו
 *   (את כל אלה אפשר גם מעמוד הניהול — לשונית "תור ההעלאות", docs/dash/)
 *   run [--dry]           מה שהענן מריץ
 *   sync-runner           מעדכן את הקוד שבענן בלי להוסיף פוסט
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, copyFileSync, statSync, appendFileSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { sendMessage, sendButtons, getUpdates, answerCallback } from './telegram.mjs';
import { tiktokReady, sendPost as tiktokSend, accessToken as tiktokAuth, creatorInfo } from './tiktok.mjs';
import { askConsent, absorbConsent, afterConsent, tiktokOpts, skipped } from './tiktok-consent.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const IN_REPO = basename(HERE) === 'runner';            // רץ בתוך ריפו המדיה (GitHub Actions)
const ROOT = resolve(HERE, '..');
const MEDIA = IN_REPO ? ROOT : join(ROOT, '.ig-media');
const QUEUE = join(MEDIA, 'queue.json');
const CONF = IN_REPO ? join(HERE, 'publish-config.json') : join(ROOT, 'content', 'publish-config.json');
const CANCELS = join(ROOT, '.ig-cancels.json');          // telegram.mjs כותב לשם (ROOT שלו = אותו ROOT)
const LOG = IN_REPO ? null : join(ROOT, 'out', 'ig-run.log');

const conf = JSON.parse(readFileSync(CONF, 'utf8'));
/* שני חשבונות (9.12.2026): he = EZ2.know, en = G2.Know. החשבון נגזר מהסלאג (en-…), וכל אחד
   עם טוקן, מזהה ומשבצות משלו. ACCT = החשבון שהפעולה הנוכחית עובדת עליו. */
const acctOf = slug => (String(slug).startsWith('en-') ? 'en' : 'he');
const ACCT_NAME = { he: 'EZ2.know', en: 'G2.Know' };
let ACCT = 'he';
const useAcct = a => { ACCT = a || 'he'; };
const TOKEN = (a = ACCT) => a === 'en' ? (process.env.IG_ACCESS_TOKEN_EN || process.env.IG_ACCESS_TOKEN) : process.env.IG_ACCESS_TOKEN;
const IGID = (a = ACCT) => a === 'en' ? process.env.IG_USER_ID_EN : process.env.IG_USER_ID;
const aconf = a => (a === 'en' ? { slots: conf.slots, ...(conf.accounts?.en || {}) } : conf);   // משבצות ותקרה לחשבון
const HOST = () => (TOKEN()?.startsWith('IG') ? 'https://graph.instagram.com' : 'https://graph.facebook.com');
const V = conf.apiVersion;
const REPO = conf.mediaRepo;
const RELEASE = 'media';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => { const l = `[${new Date().toISOString()}] ${a.join(' ')}`; console.log(l); if (LOG) try { mkdirSync(dirname(LOG), { recursive: true }); appendFileSync(LOG, l + '\n'); } catch {} };

// ── זמן: משבצות בשעון ישראל ────────────────────────────────────────────────
const TZ = conf.tz;
function tzOffsetMs(ms) {           // ההפרש בין שעון ישראל ל-UTC ברגע נתון (מתחשב בשעון קיץ)
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(ms).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - (ms - ms % 1000);
}
function localToMs(y, mo, d, h, mi) { const guess = Date.UTC(y, mo - 1, d, h, mi); return guess - tzOffsetMs(guess); }
const fmt = ms => new Intl.DateTimeFormat('he-IL', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }).format(ms);
function localDate(ms) { const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(ms).split('-'); return p.map(Number); }

/* משבצת פנויה: פוסט אחד למשבצת, ולכל סוג תקרה יומית (conf.perDay) — כולל מה שכבר פורסם
   באותו יום. תור ארוך לא מציף את הפיד: הוא נמרח על פני הימים הבאים. */
const dayKey = ms => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(ms);
function nextSlot(notBefore, items, kind, acct = 'he') {
  const C = aconf(acct);
  const live = items.filter(x => ['scheduled', 'publishing', 'published'].includes(x.status) && (x.acct || acctOf(x.slug)) === acct).map(x => ({ t: Date.parse(x.at), kind: x.kind }));
  const cap = C.perDay?.[kind] ?? C.slots.length;
  if (cap === 0) throw new Error(`פרסום ${kind === 'carousel' ? 'קרוסלות' : kind} ב-${ACCT_NAME[acct]} כבוי כרגע (perDay.${kind} = 0 ב-publish-config.json)`);
  let [y, mo, d] = localDate(notBefore);
  for (let day = 0; day < 400; day++) {
    const dt = new Date(Date.UTC(y, mo - 1, d) + day * 864e5);
    const slots = (C.kindSlots?.[kind] || C.slots).map(s => { const [h, mi] = s.split(':').map(Number); return localToMs(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(), h, mi); });
    const k = dayKey(slots[0]);
    if (live.filter(x => x.kind === kind && dayKey(x.t) === k).length >= cap) continue;
    for (const t of slots) if (t >= notBefore && !live.some(x => Math.abs(x.t - t) < 60e3)) return t;
  }
  throw new Error('אין משבצת פנויה בשנה הקרובה');
}

// ── ריפו המדיה + התור ─────────────────────────────────────────────────────
function git(...a) { return execFileSync('git', a, { cwd: MEDIA, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
function gh(...a) { return execFileSync('gh', a, { cwd: MEDIA, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
function ensureMediaRepo() {
  if (!existsSync(join(MEDIA, '.git'))) execFileSync('gh', ['repo', 'clone', REPO, MEDIA], { stdio: 'inherit' });
}
const pull = () => git('pull', '--rebase', '--autostash', '-q');
function push(msg, paths) {
  git('add', '-A', ...paths);
  try { git('commit', '-q', '-m', msg); } catch { return false; }        // אין שינוי
  try { git('push', '-q', 'origin', 'HEAD'); return true; }
  catch { pull(); git('push', '-q', 'origin', 'HEAD'); return true; }
}
const readQ = () => (existsSync(QUEUE) ? JSON.parse(readFileSync(QUEUE, 'utf8')) : []);
const writeQ = q => writeFileSync(QUEUE, JSON.stringify(q, null, 2) + '\n', 'utf8');

/* כל שינוי בתור: pull → שינוי על התור הטרי → commit → push. נכשל ה-push (הצד השני דחף
   בינתיים)? מבטלים את ה-commit ומריצים שוב על התור החדש. */
async function commitQueue(msg, mutate) {
  for (let i = 0; i < 4; i++) {
    pull();
    const q = readQ(); const r = await mutate(q); writeQ(q);
    git('add', 'queue.json');
    if (IN_REPO) for (const f of ['.ig-cancels.json', '.tt-consent.json']) if (existsSync(join(MEDIA, f))) git('add', f);
    try { git('commit', '-q', '-m', msg); } catch { return r; }
    try { git('push', '-q', 'origin', 'HEAD'); return r; } catch { git('reset', '-q', '--hard', 'HEAD~1'); await sleep(3000); }
  }
  throw new Error('לא הצלחתי לדחוף את התור לגיטהאב אחרי 4 ניסיונות');
}

// ── תוכן: מהפרויקט (מקומית) ────────────────────────────────────────────────
function describe(slug) {
  const reelJson = join(ROOT, 'content', 'reels', `${slug}.json`);
  const postJson = join(ROOT, 'content', 'posts', `${slug}.json`);
  if (existsSync(reelJson)) {
    const j = JSON.parse(readFileSync(reelJson, 'utf8'));
    const video = join(ROOT, 'out', 'reels', `${slug}-vo.mp4`);
    const cover = join(ROOT, 'out', 'reels', `${slug}-vo`, 'cover.png');
    if (!existsSync(video)) throw new Error(`אין ${video} — הריל לא רונדר עם קריינות`);
    // ריל: שורה אחת שמסתיימת באימוג'י (דרישת רועי, 4.12.2026). הקרוסלה נשארת עם sheetCaption המלא
    const c = (j.igCaption || '').trim();
    if (!c) throw new Error(`אין "igCaption" ב-${slug}.json — לריל נדרש תיאור של שורה אחת שמסתיים באימוג'י`);
    if (/\n/.test(c)) throw new Error(`igCaption של ${slug} חייב להיות שורה אחת`);
    if (!/\p{Extended_Pictographic}️?$/u.test(c)) throw new Error(`igCaption של ${slug} חייב להסתיים באימוג'י`);
    if (c.length > 150) throw new Error(`igCaption של ${slug} ארוך מדי (${c.length} תווים) — שורה אחת תמציתית`);
    return { kind: 'reel', caption: c, video, cover: existsSync(cover) ? cover : null };
  }
  if (existsSync(postJson)) {
    const j = JSON.parse(readFileSync(postJson, 'utf8'));
    const dir = join(ROOT, 'out', slug, 'master');
    const imgs = existsSync(dir) ? readdirSync(dir).filter(f => /^\d+\.png$/.test(f)).sort() : [];
    if (imgs.length < 2 || imgs.length > 10) throw new Error(`קרוסלה צריכה 2–10 שקופיות ב-${dir}, נמצאו ${imgs.length}`);
    return { kind: 'carousel', caption: j.sheetCaption, images: imgs.map(f => join(dir, f)) };
  }
  throw new Error(`לא נמצא content/reels/${slug}.json או content/posts/${slug}.json`);
}

function checkCaption(c) {
  if (!c || !c.trim()) throw new Error('אין כיתוב');
  if (c.length > 2200) throw new Error(`הכיתוב ארוך מ-2200 תווים (${c.length})`);
  const tags = (c.match(/#[^\s#]+/g) || []).length;
  if (tags > 30) throw new Error(`${tags} האשטגים — המקסימום הוא 30`);
}

/* מעלה לריפו את כל מה שהענן צריך כדי לפרסם בלי המחשב: <slug>/post.json + JPEG-ים,
   והווידאו כנכס ב-Release (לא בגיט — שלא ינפח את ההיסטוריה). */
function ensureRelease() {
  try { gh('release', 'view', RELEASE, '-R', REPO); }
  catch { gh('release', 'create', RELEASE, '-R', REPO, '--title', 'media', '--notes', 'סרטונים שממתינים לפרסום. נמחקים אחרי שעלו לאינסטגרם.'); }
}
function stage(slug, d) {
  const dir = join(MEDIA, slug); mkdirSync(dir, { recursive: true });
  const jpg = (src, name, size) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', src, ...(size ? ['-vf', `scale=${size.replace('x', ':')}:flags=lanczos`] : []), '-q:v', '2', join(dir, name)]);
  const post = { kind: d.kind, caption: d.caption };
  if (d.kind === 'carousel') {
    post.images = d.images.map((src, i) => { const n = `${String(i + 1).padStart(2, '0')}.jpg`; jpg(src, n, '1080x1350'); return n; });
    pagesCopy(slug, post.images);
  } else {
    if (d.cover) { jpg(d.cover, 'cover.jpg', null); post.cover = 'cover.jpg'; }
    ensureRelease();
    const tmp = join(tmpdir(), `${slug}.mp4`); copyFileSync(d.video, tmp);
    gh('release', 'upload', RELEASE, tmp, '--clobber', '-R', REPO);
    post.video = `${slug}.mp4`; post.videoBytes = statSync(d.video).size;
  }
  writeFileSync(join(dir, 'post.json'), JSON.stringify(post, null, 2) + '\n', 'utf8');
  push(`media: ${slug}`, [slug, 'docs']);
}
/* טיקטוק מושכים תמונות רק מהכתובת המאומתת ב-GitHub Pages (docs/) — עותק של ה-JPEG-ים לשם */
function pagesCopy(slug, names) {
  const pd = join(MEDIA, 'docs', 'm', slug); mkdirSync(pd, { recursive: true });
  for (const n of names) copyFileSync(join(MEDIA, slug, n), join(pd, n));
}

/* הקוד שרץ בענן = עותק של הקובץ הזה + telegram.mjs + הקונפיג. מתעדכן בכל add. */
function syncRunner() {
  const rd = join(MEDIA, 'runner'); mkdirSync(rd, { recursive: true });
  copyFileSync(fileURLToPath(import.meta.url), join(rd, 'instagram.mjs'));
  copyFileSync(join(ROOT, 'tools', 'telegram.mjs'), join(rd, 'telegram.mjs'));
  copyFileSync(join(ROOT, 'tools', 'tiktok.mjs'), join(rd, 'tiktok.mjs'));
  copyFileSync(join(ROOT, 'tools', 'tiktok-consent.mjs'), join(rd, 'tiktok-consent.mjs'));
  copyFileSync(join(ROOT, 'tools', 'stats.mjs'), join(rd, 'stats.mjs'));           // עמוד הניהול
  mkdirSync(join(rd, 'vi'), { recursive: true });                                  // מנוע הלמידה — stats.mjs מייבא אותם
  for (const f of ['checkpoints', 'score', 'patterns', 'analyze', 'experiments', 'diagnose']) copyFileSync(join(ROOT, 'tools', 'vi', f + '.mjs'), join(rd, 'vi', f + '.mjs'));
  { const ex = {}; for (const l of ['he', 'en']) { const f = join(ROOT, 'content', 'intel', l, 'experiments.json'); if (existsSync(f)) ex[l] = JSON.parse(readFileSync(f, 'utf8'));
      const c = join(ROOT, 'content', 'intel', l, 'config.json'); if (existsSync(c)) (ex._config ||= {})[l] = JSON.parse(readFileSync(c, 'utf8')); }   // הגדרות הניתוח (since)
    writeFileSync(join(rd, 'experiments.json'), JSON.stringify(ex) + '\n'); }                       // הניסויים — כדי שעמוד הניהול יראה אותם
  try { execFileSync(process.execPath, [join(ROOT, 'tools', 'stats.mjs'), 'meta'], { stdio: 'ignore' }); } catch {}
  copyFileSync(CONF, join(rd, 'publish-config.json'));
  return push('runner: sync', ['runner']);
}

// ── תוכן: מהריפו (מה שהענן מפרסם) ─────────────────────────────────────────
function loadPost(slug) {
  const f = join(MEDIA, slug, 'post.json');
  if (!existsSync(f)) throw new Error(`אין ${slug}/post.json בריפו המדיה — הפוסט לא הועלה דרך add`);
  return JSON.parse(readFileSync(f, 'utf8'));
}

// ── Instagram API ─────────────────────────────────────────────────────────
async function api(method, path, params = {}) {
  if (!TOKEN()) throw new Error(ACCT === 'en' ? 'חסר טוקן ל-G2.Know' : 'חסר IG_ACCESS_TOKEN');
  const url = new URL(`${HOST()}/${V}/${path}`);
  const body = new URLSearchParams({ ...params, access_token: TOKEN() });
  let res;
  if (method === 'GET') { body.forEach((v, k) => url.searchParams.set(k, v)); res = await fetch(url); }
  else res = await fetch(url, { method, body });
  const j = await res.json();
  if (j.error) {
    const e = new Error(`${path}: ${j.error.message} (code ${j.error.code}${j.error.error_subcode ? '/' + j.error.error_subcode : ''})`);
    e.code = j.error.code; throw e;
  }
  return j;
}

async function waitReady(id, label) {
  for (let i = 0; i < 60; i++) {                       // עד 10 דקות
    const { status_code, status } = await api('GET', id, { fields: 'status_code,status' });
    if (status_code === 'FINISHED') return;
    if (status_code === 'ERROR' || status_code === 'EXPIRED') throw new Error(`${label}: ${status_code} — ${status || ''}`);
    await sleep(10e3);
  }
  throw new Error(`${label}: לא הסתיים עיבוד אחרי 10 דקות`);
}

async function publish(creationId) {
  const { id } = await api('POST', `${IGID()}/media_publish`, { creation_id: creationId });
  let permalink = '';
  try { ({ permalink } = await api('GET', id, { fields: 'permalink' })); } catch {}
  return { mediaId: id, permalink };
}

async function liveUrls(slug, names) {             // כתובות קבועות לפי commit, ומוודאים שהן חיות
  const base = `https://raw.githubusercontent.com/${REPO}/${git('rev-parse', 'HEAD')}/${slug}/`;
  const urls = names.map(n => base + n);
  for (const u of urls) {
    for (let i = 0; i < 12; i++) { const r = await fetch(u, { method: 'HEAD' }); if (r.ok) break; await sleep(5e3); if (i === 11) throw new Error(`הקובץ לא נגיש: ${u}`); }
  }
  return urls;
}

// ── פרסום פריט ────────────────────────────────────────────────────────────
async function publishItem(it) {
  const p = loadPost(it.slug); checkCaption(p.caption);
  if (p.kind === 'carousel') {
    const urls = await liveUrls(it.slug, p.images);
    const kids = [];
    for (const u of urls) kids.push((await api('POST', `${IGID()}/media`, { image_url: u, is_carousel_item: 'true' })).id);
    for (const k of kids) await waitReady(k, 'שקופית');
    const { id } = await api('POST', `${IGID()}/media`, { media_type: 'CAROUSEL', children: kids.join(','), caption: p.caption });
    await waitReady(id, 'קרוסלה');
    return publish(id);
  }
  // ריל — אינסטגרם מושך את הווידאו בעצמו מה-Release (video_url). העלאה ישירה (resumable,
  // rupload) נכשלת עם טוקן Unified login ב-ProcessingFailedError — נבדק 5.12.2026
  const videoUrl = `https://github.com/${REPO}/releases/download/${RELEASE}/${p.video}`;
  const head = await fetch(videoUrl, { method: 'HEAD' });
  if (!head.ok) throw new Error(`הווידאו לא נמצא ב-Release: ${p.video} (${head.status})`);
  const params = { media_type: 'REELS', video_url: videoUrl, caption: p.caption, share_to_feed: 'true' };
  if (p.cover) params.cover_url = (await liveUrls(it.slug, [p.cover]))[0];
  const { id } = await api('POST', `${IGID()}/media`, params);
  await waitReady(id, 'ריל');
  return publish(id);
}

/* אחרי ביטול: הפריטים מאותו סוג שאחריו מתקדמים, כל אחד למשבצת הפנויה המוקדמת ביותר.
   רק מקדימים, לעולם לא מאחרים — וגם לא לפני שעברו delayHours מההודעה שלו בטלגרם. */
const itAcct = x => x.acct || acctOf(x.slug);
function compact(q, kind, acct = null) {             // acct ריק = שני החשבונות, כל אחד בנפרד
  if (!acct) return ['he', 'en'].flatMap(a => compact(q, kind, a));
  const later = q.filter(x => x.status === 'scheduled' && x.kind === kind && itAcct(x) === acct && !x.pin).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const moved = [];
  for (const it of later) {
    const cur = Date.parse(it.at);
    const notBefore = Math.max(Date.now() + 20 * 60e3, Date.parse(it.addedAt || 0) + conf.delayHours * 36e5);
    let t; try { t = nextSlot(notBefore, q.filter(x => x !== it), kind, acct); } catch { continue; }
    if (t < cur) { it.at = new Date(t).toISOString(); moved.push(`${it.slug}: ${fmt(t)}`); }
  }
  return moved;
}
const tellMoved = async moved => {
  if (!moved.length) return;
  log('התור התקדם:', moved.join(' · '));
  await sendMessage(`⏩ התור התקדם אחרי הביטול:\n${moved.join('\n')}`, { mode: null }).catch(() => {});
};

// ── ביטולים מטלגרם ────────────────────────────────────────────────────────
/* מחזיר את רשימת הביטולים שהוחלו; ההודעות לטלגרם נשלחות אחרי שהתור נדחף (afterCancels) */
async function absorbCancels(q) {
  try { await getUpdates({ consume: false }); } catch (e) { log('טלגרם לא זמין:', e.message); }
  let consent = [];
  try { consent = absorbConsent(q); } catch (e) { log('אישורי טיקטוק:', e.message); }   // לא נוגע באינסטגרם
  let all = []; try { all = JSON.parse(readFileSync(CANCELS, 'utf8')); } catch {}
  const done = [];
  for (const c of all.filter(c => !c.done)) {
    const it = q.find(x => x.slug === c.slug && x.status === 'scheduled');
    c.done = true;
    if (it) { it.status = 'cancelled'; it.cancelledAt = new Date().toISOString(); log('בוטל מטלגרם:', c.slug); }
    done.push({ ...c, hit: !!it, kind: it?.kind });
  }
  if (done.length) writeFileSync(CANCELS, JSON.stringify(all, null, 2));
  const moved = [...new Set(done.filter(c => c.hit).map(c => c.kind))].flatMap(k => compact(q, k));
  return { done, moved, consent };
}
async function afterCancels({ done, moved, consent = [] }) {
  try { await afterConsent(consent); } catch (e) { log('מענה אישורי טיקטוק:', e.message); }
  for (const c of done) {
    if (c.cbq) await answerCallback(c.cbq, c.hit ? `בוטל: ${c.slug}` : `${c.slug} כבר לא בתור`);
    if (c.hit) await sendMessage(`🛑 בוטל — ${c.slug} לא יעלה.`, { mode: null }).catch(() => {});
  }
  await tellMoved(moved);
}

// ── CLI ───────────────────────────────────────────────────────────────────
const [cmd, ...args] = process.argv.slice(2);
const flag = n => args.includes(n);
const opt = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
if (!IN_REPO && ['add', 'list', 'cancel', 'run', 'sync-runner', 'restage', 'retry', 'hold', 'resume', 'compact'].includes(cmd)) { ensureMediaRepo(); }

if (cmd === 'whoami') {
  useAcct(opt('--acct') || 'he'); console.log('חשבון:', ACCT_NAME[ACCT]);
  if (!TOKEN()) throw new Error(ACCT === 'en' ? 'אין טוקן ל-G2.Know (IG_ACCESS_TOKEN_EN או IG_ACCESS_TOKEN)' : 'חסר IG_ACCESS_TOKEN');
  const fields = HOST().includes('instagram') ? 'user_id,username,account_type' : (IGID() ? 'id,username' : 'id,name');
  let me = await api('GET', IGID() && !HOST().includes('instagram') ? IGID() : 'me', { fields });
  if (!IGID() && !HOST().includes('instagram')) {
    // טוקן Facebook / Unified login: /me הוא המשתמש, לא חשבון האינסטגרם — מחפשים אותו
    let ig = null;
    try { const a = await api('GET', 'me/accounts', { fields: 'name,instagram_business_account{id,username}' }); ig = a.data?.find(p => p.instagram_business_account)?.instagram_business_account; } catch {}
    if (!ig) { console.log(me); throw new Error('לא נמצא חשבון אינסטגרם דרך הטוקן — את המזהה מעתיקים ממסך "Generate access tokens" במטא'); }
    me = ig;
  }
  console.log(me);
  const id = me.user_id || me.id;
  const idVar = ACCT === 'en' ? 'IG_USER_ID_EN' : 'IG_USER_ID';
  if (IGID() && IGID() !== id) console.log(`⚠ ${idVar} (${IGID()}) שונה מ-${id}`);
  if (!IGID()) console.log(`הוסף ל-.env:  ${idVar}=${id}`);
  try { const l = await api('GET', `${id}/content_publishing_limit`, { fields: 'quota_usage,config' }); console.log('מכסת פרסום:', JSON.stringify(l.data?.[0])); } catch (e) { console.log('מכסת פרסום: לא נבדקה —', e.message); }

} else if (cmd === 'sync-runner') {
  console.log(syncRunner() ? '✓ הקוד בענן עודכן' : 'הקוד בענן כבר מעודכן');

} else if (cmd === 'restage') {                       // מעלה מחדש את המדיה של פוסט שכבר בתור (בלי לגעת בתור)
  const slug = args[0]; const d = describe(slug); checkCaption(d.caption);
  pull(); stage(slug, d); console.log(`✓ ${slug} הועלה לריפו המדיה`);

} else if (cmd === 'add') {
  if (IN_REPO) throw new Error('add רץ רק מהמחשב');
  const slug = args[0]; if (!slug) throw new Error('שימוש: add <slug>');
  const acct = acctOf(slug); useAcct(acct);
  if (!TOKEN() || !IGID()) throw new Error(acct === 'en' ? 'חסר IG_USER_ID_EN (ואולי IG_ACCESS_TOKEN_EN) ב-.env — G2.Know עוד לא מחובר לאינסטגרם' : 'חסרים IG_ACCESS_TOKEN או IG_USER_ID ב-.env — לא מכניס לתור פוסט שלא יוכל לעלות');
  const d = describe(slug); checkCaption(d.caption);
  pull();
  if (readQ().some(x => x.slug === slug && ['scheduled', 'publishing', 'published'].includes(x.status))) throw new Error(`${slug} כבר בתור או פורסם`);
  syncRunner();
  stage(slug, d);
  let cancels;
  const at = await commitQueue(`queue: + ${slug}`, async q => {
    cancels = await absorbCancels(q);
    let t;
    if (flag('--now')) t = Date.now() + 60e3;
    else if (opt('--at')) { const [dd, tt] = opt('--at').split(' '); const [y, mo, da] = dd.split('-').map(Number); const [h, mi] = tt.split(':').map(Number); t = localToMs(y, mo, da, h, mi); }
    else t = nextSlot(Date.now() + conf.delayHours * 36e5, q, d.kind, acct);
    q.push({ slug, acct, ...(opt('--at') ? { pin: true } : {}), kind: d.kind, at: new Date(t).toISOString(), status: 'scheduled', addedAt: new Date().toISOString() });
    return t;
  });
  await afterCancels(cancels);
  console.log(`✓ ${slug} (${d.kind}) יעלה ב-${fmt(at)}`);
  const first = d.caption.split('\n')[0].slice(0, 140);
  await sendButtons(`📅 ${d.kind === 'reel' ? 'ריל' : 'קרוסלה'} בתור לאינסטגרם — ${ACCT_NAME[acct]}\n${slug}\nיעלה: ${fmt(at)}\n\n${first}\n\nלא לגעת = עולה אוטומטית.`, [[{ text: '🛑 בטל', data: `cancel:${slug}` }]])
    .catch(e => console.log('⚠ הודעת טלגרם לא נשלחה:', e.message));
  // טיקטוק רץ רק על EZ2.know. בלי לחיצה כאן הפוסט ילך לטיוטות כמו היום — זה שער, לא נוחות
  if (acct === 'he' && tiktokReady())
    try {
      const info = await creatorInfo();
      await askConsent(slug, { caption: d.caption, options: info.privacy_level_options, kind: d.kind });
    } catch (e) { console.log('⚠ הודעת ההסכמה לטיקטוק לא נשלחה:', e.message); }

} else if (cmd === 'retry') {                         // פריט שנכשל חוזר לתור ועולה בריצה הבאה (בלי השהיה נוספת — כבר הוכרז)
  const slug = args[0];
  await commitQueue(`queue: retry ${slug}`, q => {
    const it = q.find(x => x.slug === slug && x.status === 'failed'); if (!it) throw new Error(`${slug} לא במצב failed`);
    Object.assign(it, { status: 'scheduled', retries: (it.retries || 0) + 1, lastError: it.error }); delete it.error;
  });
  console.log(`✓ ${slug} חזר לתור`);

} else if (cmd === 'list') {
  if (!IN_REPO) pull();
  for (const x of readQ()) console.log(`${x.status.padEnd(10)} ${fmt(Date.parse(x.at))}  ${itAcct(x)}  ${x.kind.padEnd(8)} ${x.slug}${x.permalink ? '  ' + x.permalink : ''}${x.error ? '  ✗ ' + x.error : ''}`);

} else if (cmd === 'cancel') {
  const moved = await commitQueue(`queue: - ${args[0]}`, q => {
    const it = q.find(x => x.slug === args[0] && x.status === 'scheduled');
    if (!it) throw new Error(`${args[0]} לא בתור`);
    it.status = 'cancelled'; it.cancelledAt = new Date().toISOString();
    return compact(q, it.kind);
  });
  console.log('✓ בוטל'); for (const m of moved) console.log('  ⏩', m);
  await tellMoved(moved);

} else if (cmd === 'hold') {                          // מושהה: יוצא מהתור בלי להימחק, אפשר להחזיר (resume). hold --kind carousel = כל הסוג
  const kind = opt('--kind'); const slugs = kind ? null : args.filter(a => !a.startsWith('--'));
  const r = await commitQueue(`queue: hold ${kind || slugs.join(' ')}`, q => {
    const hit = q.filter(x => x.status === 'scheduled' && (kind ? x.kind === kind : slugs.includes(x.slug)));
    for (const it of hit) Object.assign(it, { status: 'held', heldAt: new Date().toISOString() });
    const kinds = [...new Set(hit.map(x => x.kind))];
    return { n: hit.length, moved: kinds.flatMap(k => compact(q, k)) };
  });
  console.log(`✓ הושהו ${r.n}`); for (const m of r.moved) console.log('  ⏩', m);

} else if (cmd === 'resume') {                        // מושהה → חוזר לתור במשבצת הפנויה הראשונה (אחרי delayHours)
  const slug = args[0];
  const at = await commitQueue(`queue: resume ${slug}`, q => {
    const it = q.find(x => x.slug === slug && x.status === 'held'); if (!it) throw new Error(`${slug} לא מושהה`);
    const t = nextSlot(Date.now() + conf.delayHours * 36e5, q, it.kind, itAcct(it));
    Object.assign(it, { status: 'scheduled', at: new Date(t).toISOString(), addedAt: new Date().toISOString() }); delete it.heldAt; delete it.pin;
    return t;
  });
  console.log(`✓ ${slug} חזר לתור — ${fmt(at)}`);

} else if (cmd === 'compact') {                       // ממלא משבצות שהתפנו (רק מקדים, לעולם לא מאחר)
  const kind = opt('--kind') || 'reel';
  const moved = await commitQueue(`queue: compact ${kind}`, q => compact(q, kind));
  console.log(moved.length ? moved.map(m => '⏩ ' + m).join('\n') : 'אין מה להקדים');

} else if (cmd === 'run') {
  const dry = flag('--dry');
  if (!IN_REPO && !flag('--local')) { console.log('הפרסום רץ בענן (GitHub Actions בריפו המדיה). להרצה מקומית: run --local'); process.exit(0); }
  pull();
  if (!readQ().some(x => ['scheduled', 'publishing'].includes(x.status))) process.exit(0);   // תור ריק — לא פונים לשום שירות
  const ready = a => !!(TOKEN(a) && IGID(a));         // חשבון בלי טוקן/מזהה — הפריטים שלו מחכים, לא נכשלים
  if (!ready('he') && !ready('en')) { console.log('⚠ אין טוקן/מזהה לאף חשבון (GitHub Secrets) — לא נוגעים בתור'); process.exit(0); }

  // ביטולים + פריטים שנתקעו ב-publishing (ריצה שנקטעה). אחרי 20 דק' בודקים באינסטגרם אם
  // הפריט בכל זאת עלה (לפי הכיתוב); אם לא — מחזירים לתור.
  let cancels;
  await commitQueue('queue: cancels/stuck', async q => {
    cancels = await absorbCancels(q);
    for (const it of q.filter(x => x.status === 'publishing' && Date.now() - Date.parse(x.startedAt || 0) > 20 * 60e3 && ready(itAcct(x)))) {
      useAcct(itAcct(it));
      try {
        const cap = loadPost(it.slug).caption.trim();
        const { data = [] } = await api('GET', `${IGID()}/media`, { fields: 'caption,permalink,timestamp', limit: '15' });
        const hit = data.find(m => (m.caption || '').trim() === cap);
        if (hit) { Object.assign(it, { status: 'published', publishedAt: hit.timestamp, permalink: hit.permalink }); log('✓ נמצא שכבר פורסם:', it.slug); }
        else { it.status = 'scheduled'; it.retries = (it.retries || 0) + 1; log('↻ ריצה קודמת נקטעה, מנסה שוב:', it.slug); }
      } catch (e) { log('⚠ בדיקת פריט תקוע נכשלה:', it.slug, e.message); }
    }
  });
  await afterCancels(cancels);

  const due = readQ().filter(x => x.status === 'scheduled' && Date.parse(x.at) <= Date.now() && ready(itAcct(x))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (!due.length) { if (dry) console.log('אין פריטים שהגיע זמנם'); process.exit(0); }
  const slug = due[0].slug;                           // פריט אחד לריצה — לא מציפים את הפיד
  const acct = itAcct(due[0]); useAcct(acct); const tag = acct === 'en' ? ' (G2.Know)' : '';
  if (dry) { const p = loadPost(slug); checkCaption(p.caption); console.log(`[dry] היה מפרסם ${slug} (${p.kind})`); process.exit(0); }

  await commitQueue(`queue: publishing ${slug}`, q => { Object.assign(q.find(x => x.slug === slug && x.status === 'scheduled') || {}, { status: 'publishing', startedAt: new Date().toISOString() }); });
  let res, err;
  try { res = await publishItem({ slug }); } catch (e) { err = e; }
  await commitQueue(`queue: ${err ? 'failed' : 'published'} ${slug}`, q => {
    const it = q.find(x => x.slug === slug && x.status === 'publishing'); if (!it) return;
    if (err) Object.assign(it, { status: 'failed', error: err.message });
    else Object.assign(it, { status: 'published', publishedAt: new Date().toISOString(), ...res });
  });
  if (err) {
    log('✗ נכשל:', slug, err.message);
    await sendMessage(`❌ הפרסום נכשל${tag} — ${slug}\n${err.message}\n\nלנסות שוב: node tools/instagram.mjs retry ${slug}`, { mode: null }).catch(() => {});
  } else {
    log('✓ פורסם:', slug, res.permalink);
    const p = loadPost(slug);
    let tt = '';
    const qit = (() => { try { return readQ().find(x => x.slug === slug); } catch { return null; } })();
    if (acct === 'he' && tiktokReady() && !skipped(qit)) {   // רק EZ2.know. כישלון בטיקטוק לא נוגע באינסטגרם
      const topts = tiktokOpts(qit);                         // direct רק אם ההסכמה נרשמה בטלגרם
      let tr, te;
      try { tr = await tiktokSend(slug, p, { videoUrl: `https://github.com/${REPO}/releases/download/${RELEASE}/${p.video}`, ...topts }); } catch (e) { te = e; }
      await commitQueue(`queue: tiktok ${slug}`, q => {
        const it = q.find(x => x.slug === slug && x.status === 'published'); if (!it) return;
        if (te) Object.assign(it, { tiktok: 'failed', tiktokError: te.message }); else Object.assign(it, { tiktok: tr.status, tiktokId: tr.publishId });
      });
      if (te) { log('✗ טיקטוק:', slug, te.message); tt = `\n\n⚠ טיקטוק נכשל: ${te.message}`; }
      else {
        log('✓ טיקטוק:', slug, tr.status);
        tt = tr.status === 'PUBLISH_COMPLETE'
          ? `\n\n🎵 טיקטוק: פורסם אוטומטית (${tr.privacy || '—'}), עם הכיתוב.`
          : p.kind === 'reel'
            ? `\n\n🎵 טיקטוק: הריל מחכה לך בטיוטות (התראות בטיקטוק). כיתוב להעתקה:\n${p.caption}`
            : `\n\n🎵 טיקטוק: הקרוסלה מחכה לך בטיוטות, עם הכיתוב. מוסיפים שיר ומפרסמים.`;
      }
      try { if ((await tiktokAuth()).rotated) tt += '\n\n⚠ טוקן הרענון של טיקטוק התחלף — צריך לעדכן את TIKTOK_REFRESH_TOKEN'; } catch {}
    }
    await sendMessage(`✅ פורסם באינסטגרם${tag} — ${slug}\n${res.permalink}${tt}`, { mode: null }).catch(() => {});
    if (p.video) try { gh('release', 'delete-asset', RELEASE, p.video, '-y', '-R', REPO); } catch {}   // לא צריך יותר
  }

} else {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
}
