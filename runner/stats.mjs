#!/usr/bin/env node
/**
 * EZ2know — נתונים לעמוד הניהול (דרישת רועי, 6.12.2026: "לראות כמה צפיות, כמה עוקבים,
 * ניתוח של הפוסטים המצליחים").
 *
 * אוסף מאינסטגרם ומטיקטוק: עוקבים, וכל פוסט עם צפיות/לייקים/תגובות/שיתופים, מצמיד לכל פוסט
 * את ה-slug שלו בפרויקט (עמוד תוכן, סוג, פורמט, הוק, אורך) ושומר היסטוריית עוקבים יומית.
 *
 * הפלט: docs/data/stats.enc בריפו המדיה — מוצפן (AES-GCM, מפתח מ-DASH_KEY), כי הריפו
 * והאתר ציבוריים. העמוד docs/dash/ מפענח בדפדפן עם המפתח שבקישור (#k=…, לא נשלח לשרת).
 *
 * רץ בענן בתוך לולאת הפרסום (publish.yml), לכל היותר פעם ב-3 שעות.
 *
 *   node tools/stats.mjs collect [--force]   אוסף ומעלה (מקומית: --force לדלג על ההשהיה)
 *   node tools/stats.mjs meta                כותב runner/meta.json מתוך content/ (רץ גם ב-sync-runner)
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { webcrypto as crypto } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const IN_REPO = basename(HERE) === 'runner';
const ROOT = resolve(HERE, '..');
const MEDIA = IN_REPO ? ROOT : join(ROOT, '.ig-media');
const OUT = join(MEDIA, 'docs', 'data', 'stats.enc');
const STAMP = join(MEDIA, 'docs', 'data', 'updated.json');
const META = join(MEDIA, 'runner', 'meta.json');
const EVERY_H = 3;

if (!IN_REPO && existsSync(join(ROOT, '.env')))
  for (const l of readFileSync(join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const m = l.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const git = (...a) => execFileSync('git', a, { cwd: MEDIA, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const norm = s => (s || '').replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 28);

// ── הצפנה (תואם ל-WebCrypto בדפדפן) ─────────────────────────────────────
const b64 = u => Buffer.from(u).toString('base64');
const unb64 = s => new Uint8Array(Buffer.from(s, 'base64'));
async function keyFrom(pass, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encrypt(obj, pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyFrom(pass, salt), new TextEncoder().encode(JSON.stringify(obj)));
  return JSON.stringify({ v: 1, salt: b64(salt), iv: b64(iv), ct: b64(new Uint8Array(ct)) });
}
async function decrypt(txt, pass) {
  const e = JSON.parse(txt);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(e.iv) }, await keyFrom(pass, unb64(e.salt)), unb64(e.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}

// ── מטא-דאטה מהפרויקט (מקומית בלבד) ──────────────────────────────────────
export function buildMeta() {
  const C = join(ROOT, 'content');
  const arch = Object.fromEntries((JSON.parse(readFileSync(join(C, 'archive.json'), 'utf8')).posts || []).map(p => [p.slug, p]));
  const meta = {};
  const strip = s => (s || '').replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  for (const f of readdirSync(join(C, 'reels')).filter(f => f.endsWith('.json') && !f.endsWith('.vo.json') && !f.startsWith('_') && !f.startsWith('x-'))) {
    let j; try { j = JSON.parse(readFileSync(join(C, 'reels', f), 'utf8')); } catch { continue; }
    const slug = f.replace(/\.json$/, '');
    let len = null;
    try { len = Math.round(JSON.parse(readFileSync(join(ROOT, 'out', 'reels', `${slug}-vo`, 'reel.json'), 'utf8')).scenes.reduce((a, s) => a + (s.dur || 0), 0) * 10) / 10; } catch {}
    const a = arch[slug] || {};
    const fmt = j.engine === '3d' ? (/reel3D/.test(a.topic || '') ? '3D מלא' : '3D') : '2D';
    meta[slug] = { kind: 'reel', lang: slug.startsWith('en-') ? 'en' : 'he', pillar: a.pillar || j.pillar || '', date: a.date || '', format: fmt, len,
      hook: strip((j.scenes?.[0]?.lines || []).join(' ')).slice(0, 140), caps: [norm(j.igCaption), norm(j.sheetCaption), norm(strip((j.scenes?.[0]?.lines || []).join(' ')))].filter(Boolean) };
  }
  for (const f of readdirSync(join(C, 'posts')).filter(f => f.endsWith('.json'))) {
    let j; try { j = JSON.parse(readFileSync(join(C, 'posts', f), 'utf8')); } catch { continue; }
    const slug = f.replace(/\.json$/, ''); const a = arch[slug] || {};
    const title = strip((j.slides?.[0]?.title || '').replace(/[*_]/g, '').replace(/\\n|\n/g, ' '));
    meta[slug] = { kind: 'carousel', lang: slug.startsWith('en-') ? 'en' : 'he', pillar: a.pillar || j.pillar || '', date: a.date || '', format: 'קרוסלה', len: j.slides?.length || null,
      hook: title.slice(0, 140), caps: [norm(j.sheetCaption), norm(j.caption)].filter(Boolean) };
  }
  return meta;
}

// ── אינסטגרם ─────────────────────────────────────────────────────────────
async function instagram() {
  const T = process.env.IG_READ_TOKEN || process.env.IG_ACCESS_TOKEN, ID = process.env.IG_USER_ID;   // טוקן קריאה (insights, לא פג) — נפרד מטוקן הפרסום
  if (!T || !ID) return null;
  const host = T.startsWith('IG') ? 'https://graph.instagram.com/v23.0/' : 'https://graph.facebook.com/v23.0/';
  const get = async (p, q = {}) => { const u = new URL(host + p); for (const [k, v] of Object.entries({ ...q, access_token: T })) u.searchParams.set(k, v); const j = await (await fetch(u)).json(); if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; throw e; } return j; };
  const acct = await get(ID, { fields: 'username,followers_count,media_count' });
  const posts = []; let next = null, page = 0;
  do {
    const j = next ? await (await fetch(next)).json() : await get(`${ID}/media`, { fields: 'id,caption,media_type,media_product_type,timestamp,permalink,like_count,comments_count,thumbnail_url,media_url', limit: '50' });
    for (const m of j.data || []) posts.push(m);
    next = j.paging?.next; page++;
  } while (next && page < 8);
  let insights = true;
  for (const m of posts) {
    if (!insights) break;
    const metric = m.media_product_type === 'REELS' ? 'views,reach,saved,shares,ig_reels_avg_watch_time' : 'views,reach,saved,shares';
    try { const j = await get(`${m.id}/insights`, { metric }); m.ins = Object.fromEntries((j.data || []).map(x => [x.name, x.values?.[0]?.value ?? x.total_value?.value])); }
    catch (e) { if (e.code === 10 || e.code === 190) insights = false; }   // אין הרשאת instagram_manage_insights
  }
  return {
    acct: { username: acct.username, followers: acct.followers_count, media: acct.media_count, insights },
    posts: posts.map(m => ({ p: 'ig', id: m.id, ts: Date.parse(m.timestamp), url: m.permalink, thumb: m.thumbnail_url || (m.media_type === 'IMAGE' || m.media_type === 'CAROUSEL_ALBUM' ? m.media_url : null),
      kind: m.media_product_type === 'REELS' || m.media_type === 'VIDEO' ? 'reel' : 'carousel', caption: (m.caption || '').slice(0, 300),
      likes: m.like_count ?? null, comments: m.comments_count ?? null, views: m.ins?.views ?? null, reach: m.ins?.reach ?? null, saves: m.ins?.saved ?? null, shares: m.ins?.shares ?? null,
      watch: m.ins?.ig_reels_avg_watch_time != null ? Math.round(m.ins.ig_reels_avg_watch_time / 100) / 10 : null })),
  };
}

// ── טיקטוק ───────────────────────────────────────────────────────────────
async function tiktok() {
  const { tiktokReady, accessToken } = await import('./tiktok.mjs');
  if (!tiktokReady()) return null;
  const { token } = await accessToken();
  const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const u = await (await fetch('https://open.tiktokapis.com/v2/user/info/?fields=display_name,follower_count,likes_count,video_count', { headers: H })).json();
  const posts = []; let cursor = undefined, more = true, n = 0;
  while (more && n < 15) {
    const j = await (await fetch('https://open.tiktokapis.com/v2/video/list/?fields=id,title,video_description,create_time,cover_image_url,share_url,duration,view_count,like_count,comment_count,share_count',
      { method: 'POST', headers: H, body: JSON.stringify(cursor ? { max_count: 20, cursor } : { max_count: 20 }) })).json();
    if (j.error && j.error.code !== 'ok') throw new Error(`טיקטוק video/list: ${j.error.code} ${j.error.message}`);
    for (const v of j.data?.videos || []) posts.push(v);
    more = j.data?.has_more; cursor = j.data?.cursor; n++;
  }
  const uu = u.data?.user || {};
  return {
    acct: { name: uu.display_name, followers: uu.follower_count, likes: uu.likes_count, videos: uu.video_count },
    posts: posts.map(v => ({ p: 'tt', id: v.id, ts: v.create_time * 1000, url: v.share_url, thumb: v.cover_image_url, kind: v.duration ? 'reel' : 'carousel', caption: (v.video_description || v.title || '').slice(0, 300),
      dur: v.duration || null, views: v.view_count ?? null, likes: v.like_count ?? null, comments: v.comment_count ?? null, shares: v.share_count ?? null })),
  };
}

// ── שיוך פוסט → slug ─────────────────────────────────────────────────────
function match(posts, meta, queue) {
  const byLink = Object.fromEntries(queue.filter(x => x.permalink).map(x => [x.permalink, x.slug]));
  const idx = Object.entries(meta).flatMap(([slug, m]) => m.caps.map(c => [c, slug]));
  for (const p of posts) {
    p.slug = byLink[p.url] || null;
    if (!p.slug) { const c = norm(p.caption); if (c.length >= 10) { const hit = idx.find(([k]) => k && (k.startsWith(c.slice(0, 20)) || c.startsWith(k.slice(0, 20)) || k.includes(c.slice(0, 16)))); if (hit) p.slug = hit[1]; } }
  }
  // טיקטוק בלי כיתוב: ריל לפי אורך (±1 שנ') ותאריך הפקה קרוב (עד 21 יום לפני הפרסום)
  const used = new Set(posts.filter(p => p.p === 'tt' && p.slug).map(p => p.slug));
  // הסימן החזק: אותו ריל עלה לאינסטגרם באותם ימים (רועי מעלה לשניהם יחד)
  const igAt = Object.fromEntries(posts.filter(p => p.p === 'ig' && p.slug).map(p => [p.slug, p.ts]));
  for (const p of posts.filter(p => p.p === 'tt' && !p.slug && p.dur).sort((a, b) => a.ts - b.ts)) {
    const c = Object.entries(meta).filter(([s, m]) => m.kind === 'reel' && m.lang === 'he' && m.len && !used.has(s) && Math.abs(m.len - p.dur) <= 1.2 && m.date)
      .map(([s, m]) => {
        const ig = igAt[s] != null ? Math.abs(p.ts - igAt[s]) / 864e5 : null, gap = (p.ts - Date.parse(m.date)) / 864e5;
        return { s, ig, gap, dl: Math.abs(m.len - p.dur), score: Math.abs(m.len - p.dur) + (ig != null ? ig : 3 + Math.abs(gap) / 3) };
      }).filter(x => (x.ig != null && x.ig <= 3) || (x.gap >= -1 && x.gap <= 21))
      .sort((a, b) => a.score - b.score);
    const sure = c.length === 1 || (c[0]?.ig != null && c[0].ig <= 2 && c[0].score < c[1].score - 0.8);
    if (sure) { p.slug = c[0].s; p.guess = true; used.add(c[0].s); }
  }
}

// ── איסוף ────────────────────────────────────────────────────────────────
async function collect(force) {
  const pass = process.env.DASH_KEY;
  if (!pass) { console.log('אין DASH_KEY — לא אוסף'); return; }
  if (!force && existsSync(STAMP) && Date.now() - JSON.parse(readFileSync(STAMP, 'utf8')).t < EVERY_H * 36e5) return;
  const meta = existsSync(META) ? JSON.parse(readFileSync(META, 'utf8')) : (IN_REPO ? {} : buildMeta());
  const queue = existsSync(join(MEDIA, 'queue.json')) ? JSON.parse(readFileSync(join(MEDIA, 'queue.json'), 'utf8')) : [];
  let prev = { history: [] };
  if (existsSync(OUT)) try { prev = await decrypt(readFileSync(OUT, 'utf8'), pass); } catch { console.log('⚠ לא הצלחתי לפענח את הקובץ הקודם — מתחילים היסטוריה חדשה'); }

  const errs = [];
  const ig = await instagram().catch(e => { errs.push('אינסטגרם: ' + e.message); return null; });
  const tt = await tiktok().catch(e => { errs.push('טיקטוק: ' + e.message); return null; });
  const posts = [...(ig?.posts || prev.posts?.filter(p => p.p === 'ig') || []), ...(tt?.posts || prev.posts?.filter(p => p.p === 'tt') || [])];
  match(posts, meta, queue);

  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(Date.now());
  const history = (prev.history || []).filter(h => h.d !== day);
  history.push({ d: day, ig: ig?.acct.followers ?? prev.ig?.followers ?? null, tt: tt?.acct.followers ?? prev.tt?.followers ?? null,
    igPosts: ig?.acct.media ?? null, ttLikes: tt?.acct.likes ?? null });
  // סנאפשוט צפיות יומי לכל פוסט — מאפשר "כמה צפיות נוספו השבוע"
  const snaps = prev.snaps || {};
  for (const p of posts) if (p.views != null) { const k = `${p.p}:${p.id}`; (snaps[k] ||= {})[day] = p.views; }

  const slim = Object.fromEntries(Object.entries(meta).map(([k, m]) => [k, { kind: m.kind, lang: m.lang, pillar: m.pillar, date: m.date, format: m.format, len: m.len, hook: m.hook }]));
  const data = { updated: Date.now(), ig: ig?.acct || prev.ig || null, tt: tt?.acct || prev.tt || null, errors: errs, history: history.slice(-800), snaps, posts, meta: slim };

  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, await encrypt(data, pass));
  writeFileSync(STAMP, JSON.stringify({ t: Date.now() }) + '\n');
  console.log(`✓ נתונים: אינסטגרם ${ig ? ig.acct.followers + ' עוקבים, ' + ig.posts.length + ' פוסטים' + (ig.acct.insights ? '' : ' (בלי צפיות — חסרה הרשאת insights)') : '✗'} · טיקטוק ${tt ? tt.acct.followers + ' עוקבים, ' + tt.posts.length + ' סרטונים' : '✗'} · שויכו ${posts.filter(p => p.slug).length}/${posts.length}`);
  for (const e of errs) console.log('⚠', e);

  for (let i = 0; i < 4; i++) {
    try { git('pull', '--rebase', '--autostash', '-q'); } catch {}
    git('add', 'docs/data');
    try { git('commit', '-q', '-m', 'stats: update'); } catch { return; }
    try { git('push', '-q', 'origin', 'HEAD'); return; } catch { git('reset', '-q', '--soft', 'HEAD~1'); await sleep(3000); }
  }
}

// ── CLI ───────────────────────────────────────────────────────────────────
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd] = process.argv.slice(2);
  if (cmd === 'collect') await collect(process.argv.includes('--force'));
  else if (cmd === 'meta') { const m = buildMeta(); mkdirSync(dirname(META), { recursive: true }); writeFileSync(META, JSON.stringify(m) + '\n'); console.log(`✓ meta: ${Object.keys(m).length} פוסטים`); }
  else console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
}
