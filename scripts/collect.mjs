// 유튜브 영상과 네이버 뉴스를 모아 data/feed.json 에 저장합니다.
// 키는 GitHub의 Secrets에서만 읽습니다. 이 파일에 키를 적지 마세요.
import { readFile, writeFile } from 'node:fs/promises';

const env = process.env;
const YT = env.YT_BASE || 'https://www.googleapis.com/youtube/v3';
const NV = env.NV_BASE || 'https://naverapihub.apigw.ntruss.com/search/v1/news';
const root = new URL('../', import.meta.url);
const conf = JSON.parse(await readFile(new URL('keywords.json', root), 'utf8'));
const out = new URL('data/feed.json', root);
const old = await readFile(out, 'utf8').then(JSON.parse).catch(() => ({ news: [], videos: null }));

const now = new Date();
const since = new Date(now - conf.keepDays * 864e5);
const kst = (d) => new Date(new Date(d).getTime() + 324e5).toISOString().slice(0, 10);
const errors = [];

async function get(url, headers, label) {
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error(`${label}: 오류 ${r.status}`); // 주소에는 키가 있으므로 출력하지 않음
  return r.json();
}

async function youtube() {
  const key = env.YOUTUBE_API_KEY;
  if (!key) { errors.push('YOUTUBE_API_KEY가 없어 영상을 건너뜀'); return null; }
  const cat = new Map();
  for (const k of conf.youtube) {
    try {
      const p = new URLSearchParams({ part: 'snippet', type: 'video', q: k.q, order: 'viewCount', maxResults: '25', regionCode: 'KR', relevanceLanguage: 'ko', publishedAfter: since.toISOString().slice(0, 19) + 'Z', key });
      const d = await get(`${YT}/search?${p}`, {}, `유튜브 검색(${k.q})`);
      for (const v of d.items || []) if (v.id?.videoId && !cat.has(v.id.videoId)) cat.set(v.id.videoId, k.cat);
    } catch (e) { errors.push(e.message); }
  }
  const ids = [...cat.keys()], items = [];
  const words = conf.youtube.map((k) => k.q.replace(/\s/g, ''));
  for (let i = 0; i < ids.length; i += 50) {
    try {
      const p = new URLSearchParams({ part: 'snippet,statistics', id: ids.slice(i, i + 50).join(','), key });
      const d = await get(`${YT}/videos?${p}`, {}, '유튜브 조회수');
      for (const v of d.items || []) {
        const s = v.snippet;
        // 제목에 검색어와 한글이 있는 영상만 남김
        if (!/[가-힣]/.test(s.title) || !words.some((w) => s.title.replace(/\s/g, '').includes(w))) continue;
        items.push({ title: s.title, url: `https://www.youtube.com/watch?v=${v.id}`, channel: s.channelTitle, date: kst(s.publishedAt), views: Number(v.statistics?.viewCount || 0), cat: cat.get(v.id) });
      }
    } catch (e) { errors.push(e.message); }
  }
  return items.length ? { asOf: now.toISOString(), items: items.sort((a, b) => b.views - a.views).slice(0, 60) } : null;
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const clean = (s) => String(s || '').replace(/<\/?b>/g, '').replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (m, d, h, n) => (d ? String.fromCodePoint(+d) : h ? String.fromCodePoint(parseInt(h, 16)) : ENT[n] ?? m)).trim();
const norm = (s) => s.replace(/[^가-힣A-Za-z0-9]/g, '').toLowerCase();
const pairs = (s) => new Set([...norm(s)].slice(0, -1).map((c, i) => norm(s).slice(i, i + 2)));
const alike = (a, b) => { const A = pairs(a), B = pairs(b); let n = 0; for (const x of A) if (B.has(x)) n++; return n / Math.max(1, Math.min(A.size, B.size)) > 0.6; };

async function naver() {
  const id = env.NAVER_CLIENT_ID, secret = env.NAVER_CLIENT_SECRET;
  if (!id || !secret) { errors.push('네이버 키가 없어 뉴스를 건너뜀'); return []; }
  const found = [];
  for (const k of conf.news) {
    try {
      const p = new URLSearchParams({ query: k.q, display: '50', sort: 'date', format: 'json' });
      const d = await get(`${NV}?${p}`, { 'X-NCP-APIGW-API-KEY-ID': id, 'X-NCP-APIGW-API-KEY': secret }, `네이버 뉴스(${k.q})`);
      for (const a of d.items || []) {
        const title = clean(a.title), url = a.originallink || a.link, at = new Date(a.pubDate);
        if (!/^https?:\/\//.test(url) || isNaN(at) || at < since) continue;
        if (!k.must.some((w) => title.includes(w)) || conf.excludeWords.some((w) => title.includes(w))) continue;
        found.push({ cat: k.cat, date: kst(at), seen: kst(now), brand: conf.brands.find((b) => title.includes(b)) || '기타', title, sum: clean(a.description), outlet: new URL(url).hostname.replace(/^(www|m|news)\./, ''), url });
      }
    } catch (e) { errors.push(e.message); }
  }
  return found;
}

const [videos, fresh] = [await youtube(), await naver()];
const news = [];
// 먼저 잡힌 기사를 우선 남기고, 같은 주소나 비슷한 제목(3일 이내)은 하나로 합침
for (const n of [...(old.news || []), ...fresh]) {
  if (n.date < kst(since)) continue;
  if (news.some((m) => m.url === n.url || (Math.abs(new Date(m.date) - new Date(n.date)) <= 3 * 864e5 && alike(m.title, n.title)))) continue;
  news.push(n);
}
news.sort((a, b) => b.date.localeCompare(a.date));
await writeFile(out, JSON.stringify({ collectedAt: now.toISOString(), news, videos: videos || old.videos || null, errors }, null, 1));
console.log(`기사 ${news.length}건, 영상 ${(videos || old.videos)?.items.length || 0}개`);
for (const e of errors) console.log('확인 필요 -', e);
