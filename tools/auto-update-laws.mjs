// Автоматическое обновление законодательной базы с russiaonline.wiki.
// Запускается по расписанию GitHub Actions; публикует laws.json и manifest.json в ветку data.
// Локально: node tools/auto-update-laws.mjs --dry-run
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BASE = 'https://russiaonline.wiki';
const OWNER = 'Teikereu';
const REPO = 'Hepler_by_teiker';
const DATA_BRANCH = 'data';
const DRY = process.argv.includes('--dry-run');
function localToken() {
  try {
    return readFileSync(join(homedir(), '.helper-github-token'), 'utf8').trim();
  } catch {
    return '';
  }
}
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || localToken();

async function get(url, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'ru-RU,ru;q=0.9' } });
      if (!r.ok) throw new Error(String(r.status));
      return await r.text();
    } catch (e) {
      last = e;
      await new Promise((res) => setTimeout(res, 800 * (i + 1)));
    }
  }
  throw new Error(`fail ${url}: ${last && last.message}`);
}

function payloadFrom(html) {
  const parts = [];
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    try { parts.push(JSON.parse(m[1])); } catch {}
  }
  return parts.join('');
}

function extractContent(payload) {
  let start = payload.indexOf('<div class="callout"');
  if (start < 0) start = payload.indexOf('<h1');
  if (start < 0) start = payload.search(/<(p|h2|h3)[\s>]/);
  if (start < 0) return '';
  const rest = payload.slice(start);
  const endM = rest.match(/\n?[0-9a-f]{1,3}:(?:\[|I\[)/);
  let content = endM ? rest.slice(0, endM.index) : rest;
  content = content.replace(/[0-9a-f]{1,3}:I\[[\s\S]*$/, '');
  return content;
}

const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", laquo: '«', raquo: '»', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', deg: '°', times: '×', bull: '•', rarr: '→', sect: '§' };
function decode(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => (ENT[n.toLowerCase()] !== undefined ? ENT[n.toLowerCase()] : m));
}
function clean(s) {
  return decode(String(s).replace(/<[^>]+>/g, ' '))
    .replace(/\u200b|\u200c|\u200d|\ufeff/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseLaw(html, slug) {
  const payload = payloadFrom(html);
  const content = extractContent(payload);
  const titleM = payload.match(/<h1[^>]*>([\s\S]{1,200}?)<\/h1>/);
  const title = titleM ? clean(titleM[1]) : slug;
  const doc = { slug, title, sections: [], summary: [], tips: [] };
  let section = { title: 'Документ', level: 1, articles: [] };
  doc.sections.push(section);
  let cur = null;
  let capture = null;

  const re = /<(h1|h2|h3|h4|dl|p|li|blockquote|div|ul|ol)([^>]*)>([\s\S]*?)<\/\1>/g;
  let m;
  while ((m = re.exec(content))) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    const inner = m[3];
    if (tag === 'h1') continue;
    if (tag === 'h2' || tag === 'h3' || tag === 'h4') {
      const text = clean(inner);
      if (!text) continue;
      if (/Коротко и по-человечески/i.test(text)) { capture = 'summary'; cur = null; continue; }
      if (/^С чего начать/i.test(text)) { capture = 'tips'; cur = null; continue; }
      if (/Нормативно-правовой акт подписан|^Подписан/i.test(text)) { capture = null; cur = null; continue; }
      if (/^(Содержание|Промокод)/i.test(text)) continue;
      capture = null;
      if (tag === 'h2') {
        section = { title: text, level: 2, articles: [] };
        doc.sections.push(section);
        cur = null;
      } else if (cur) {
        cur.subsections = cur.subsections || [];
        cur.subsections.push(text);
      } else {
        doc.sections.push({ title: text, level: 3, articles: [] });
        section = doc.sections[doc.sections.length - 1];
      }
      continue;
    }
    if (tag === 'dl') {
      const dt = inner.match(/<dt[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/dt>/);
      const dd = inner.match(/<dd[^>]*>([\s\S]*?)<\/dd>/);
      if (!dt) continue;
      const numRaw = clean(dt[2]).replace(/^Статья\s*/i, '');
      cur = { num: numRaw, anchor: dt[1], name: dd ? clean(dd[1]) : '', parts: [], list: [], penalty: '' };
      section.articles.push(cur);
      continue;
    }
    const dtM = inner.match(/<dt[^>]*id="(st-[^"]+)"[^>]*>([\s\S]*?)<\/dt>/);
    if (tag === 'div' && dtM) {
      const numRaw = clean(dtM[2]).replace(/^Статья\s*/i, '');
      cur = { num: numRaw, anchor: dtM[1], name: clean(inner.replace(/<dt[\s\S]*?<\/dt>/, '')), parts: [], list: [], penalty: '' };
      section.articles.push(cur);
      continue;
    }
    if (tag === 'p' || tag === 'blockquote') {
      const text = clean(inner);
      if (!text) continue;
      if (capture) { doc[capture].push(text); continue; }
      if (!cur) {
        if (!section.intro) section.intro = [];
        section.intro.push(text);
        continue;
      }
      if (/^Наказание\s*:/i.test(text)) { cur.penalty = text.replace(/^Наказание\s*:\s*/i, ''); continue; }
      cur.parts.push(text);
      continue;
    }
    if (tag === 'ul' && /law-points/.test(attrs)) {
      for (const li of inner.matchAll(/<li([^>]*)>([\s\S]*?)<\/li>/g)) {
        const idm = li[1].match(/id="([^"]+)"/);
        if (!idm) continue;
        const numM = li[2].match(/<strong[^>]*>(?:<a[^>]*>)?([\s\S]*?)(?:<\/a>)?<\/strong>/);
        const num = numM ? clean(numM[1]) : '';
        const text = clean(li[2]).replace(/^[\d.]+\s*/, '');
        cur = { num, anchor: idm[1], name: '', parts: [text], list: [], penalty: '' };
        section.articles.push(cur);
      }
      continue;
    }
    if (tag === 'li') {
      const text = clean(inner);
      if (!text) continue;
      if (capture) { doc[capture].push(text); continue; }
      if (!cur) continue;
      cur.list.push(text);
      continue;
    }
    if (tag === 'div') {
      const text = clean(inner);
      if (text && cur && text.length > 20 && !/<(h2|h3|p|dl|ul|ol)/.test(inner)) cur.parts.push(text);
      continue;
    }
  }
  doc.sections = doc.sections.filter((s) => (s.articles && s.articles.length) || (s.intro && s.intro.length));
  return doc;
}

function smartTitle(t) {
  if (!t || t !== t.toUpperCase() || !/[А-ЯЁ]{3}/.test(t)) return t;
  const ABBR = new Set(['ро', 'рф', 'фкз', 'фз', 'гибдд', 'мвд', 'фсб', 'фсо', 'мчс', 'ук', 'коап', 'пдд', 'сми', 'вс', 'ооп', 'жкх', 'снг']);
  return t.toLowerCase()
    .replace(/[а-яё]+/g, (w) => (ABBR.has(w) ? w.toUpperCase() : w))
    .replace(/^[а-яё]/, (c) => c.toUpperCase())
    .replace(/«[а-яё]/, (m) => m.toUpperCase());
}

function kindOf(slug) {
  if (/kodeks-etiki/.test(slug)) return 'Кодекс этики';
  if (/ugolovno-processualnyy|processualnyy/.test(slug)) return 'Процессуальный кодекс';
  if (/ugolovnyy-kodeks/.test(slug)) return 'Уголовный кодекс';
  if (/trudovoy-kodeks/.test(slug)) return 'Трудовой кодекс';
  if (/koap/.test(slug)) return 'КоАП';
  if (/konstituciya/.test(slug)) return 'Конституция';
  if (/fkz/.test(slug)) return 'ФКЗ';
  if (/ustav/.test(slug)) return 'Устав';
  if (/zakon/.test(slug)) return 'Закон';
  return 'ФЗ';
}

function buildLawDocs(laws, meta) {
  const lawDocs = laws.map((d) => {
    const m = meta[d.slug] || {};
    const server = /^arbat-/.test(d.slug) ? 'Арбатский' : /^tver-/.test(d.slug) ? 'Тверской' : 'Кутузовский';
    const title = smartTitle(m.title || d.slug);
    let desc = String(m.desc || '').replace(/^Законы/, '').replace(/^Статус/, '').trim();
    if (title && desc.startsWith(m.title || '')) desc = desc.slice((m.title || '').length).trim();
    const kind = kindOf(d.slug);
    const items = [];
    for (const s of d.sections) {
      for (const a of s.articles) {
        const bodyRaw = [...a.parts, ...(a.list.length ? a.list.map((l) => '• ' + l) : [])].join('\n').trim();
        const body = bodyRaw || a.name;
        if (!body) continue;
        items.push({
          doc: d.slug, num: a.num, name: a.name, text: body,
          penalty: a.penalty || '', section: s.title, anchor: a.anchor,
        });
      }
    }
    return {
      id: d.slug, type: 'law', title, server, kind, desc,
      summary: d.summary || [], tips: d.tips || [],
      url: 'https://russiaonline.wiki/wiki/laws/' + d.slug,
      sections: d.sections.map((s) => ({ title: s.title, items: s.articles.map((a) => ({ num: a.num, name: a.name, text: [...a.parts, ...a.list].join('\n'), penalty: a.penalty })) })),
      items,
    };
  });
  const SERVER_RANK = { 'Кутузовский': 0, 'Тверской': 1, 'Арбатский': 2 };
  lawDocs.sort((a, b) => (SERVER_RANK[a.server] ?? 9) - (SERVER_RANK[b.server] ?? 9) || a.title.localeCompare(b.title, 'ru'));
  return lawDocs;
}

function sha256(buf) { return createHash('sha256').update(buf).digest('hex'); }

async function gh(method, path, body) {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Helper-by-Teiker-laws-updater',
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function main() {
  console.log('fetching law list...');
  const slugs = new Set();
  const meta = {};
  for (let page = 1; page <= 6; page++) {
    const url = BASE + '/wiki/laws' + (page > 1 ? `?page=${page}` : '');
    const html = await get(url);
    const found = [...html.matchAll(/href="\/wiki\/laws\/([a-z0-9\-]+)"/g)].map((m) => m[1]);
    let added = 0;
    for (const s of found) if (!slugs.has(s)) { slugs.add(s); added++; }
    for (const m of html.matchAll(/<a class="group relative flex flex-col[\s\S]*?<\/a>/g)) {
      const block = m[0];
      const slug = (block.match(/href="\/wiki\/laws\/([a-z0-9\-]+)"/) || [])[1];
      if (!slug) continue;
      const title = decode((block.match(/alt="([^"]*)"/) || [])[1] || '');
      const dd = [...block.matchAll(/<dd[^>]*>([\s\S]*?)<\/dd>/g)].map((x) => decode(x[1].replace(/<[^>]+>/g, '').trim()));
      const ps = [...block.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((x) => decode(x[1].replace(/<[^>]+>/g, '').trim())).filter(Boolean);
      meta[slug] = { slug, title, server: dd[0] || '', articles: dd[1] || '', desc: ps[0] || '' };
    }
    console.log('page', page, 'found', found.length, 'new', added);
    if (!added) break;
  }
  console.log('slugs:', slugs.size, 'meta:', Object.keys(meta).length);

  const laws = [];
  for (const slug of slugs) {
    try {
      const html = await get(`${BASE}/wiki/laws/${slug}`);
      const doc = parseLaw(html, slug);
      const articles = doc.sections.reduce((n, s) => n + (s.articles ? s.articles.length : 0), 0);
      console.log('ok', slug, 'articles', articles);
      if (articles) laws.push(doc);
      await new Promise((r) => setTimeout(r, 120));
    } catch (e) {
      console.log('ERR', slug, e.message);
    }
  }
  const lawDocs = buildLawDocs(laws, meta);
  const lawsBuf = Buffer.from(JSON.stringify(lawDocs), 'utf8');
  const hash = sha256(lawsBuf);
  console.log('built laws docs', lawDocs.length, 'items', lawDocs.reduce((n, d) => n + d.items.length, 0), 'bytes', lawsBuf.length, 'sha256', hash);

  if (!token) {
    console.log('GITHUB_TOKEN не задан — dry-run, публикация пропущена.');
    return;
  }
  if (DRY) { console.log('--dry-run: публикация пропущена.'); return; }

  const ref = await gh('GET', `/repos/${OWNER}/${REPO}/git/ref/heads/${DATA_BRANCH}`);
  const parentSha = ref.object.sha;
  const parentCommit = await gh('GET', `/repos/${OWNER}/${REPO}/git/commits/${parentSha}`);
  const remoteManifest = await gh('GET', `/repos/${OWNER}/${REPO}/contents/manifest.json?ref=${DATA_BRANCH}`);
  const manifest = JSON.parse(Buffer.from(remoteManifest.content, 'base64').toString('utf8'));
  if (manifest.laws && manifest.laws.sha256 === hash) {
    console.log('laws.json не изменился — публикация не требуется.');
    return;
  }
  let version = Number(new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 12));
  if (!version || version <= Number(manifest.version || 0)) version = Number(manifest.version || 0) + 1;
  const nextManifest = {
    ...manifest,
    version,
    updatedAt: new Date().toISOString(),
    laws: { file: 'laws.json', sha256: hash, size: lawsBuf.length },
  };
  const manifestBuf = Buffer.from(JSON.stringify(nextManifest, null, 2), 'utf8');
  const blobLaws = await gh('POST', `/repos/${OWNER}/${REPO}/git/blobs`, { content: lawsBuf.toString('base64'), encoding: 'base64' });
  const blobManifest = await gh('POST', `/repos/${OWNER}/${REPO}/git/blobs`, { content: manifestBuf.toString('base64'), encoding: 'base64' });
  const tree = await gh('POST', `/repos/${OWNER}/${REPO}/git/trees`, {
    base_tree: parentCommit.tree.sha,
    tree: [
      { path: 'laws.json', mode: '100644', type: 'blob', sha: blobLaws.sha },
      { path: 'manifest.json', mode: '100644', type: 'blob', sha: blobManifest.sha },
    ],
  });
  const commit = await gh('POST', `/repos/${OWNER}/${REPO}/git/commits`, {
    message: `data: автообновление законов ${version}`,
    tree: tree.sha,
    parents: [parentSha],
  });
  await gh('PATCH', `/repos/${OWNER}/${REPO}/git/refs/heads/${DATA_BRANCH}`, { sha: commit.sha, force: true });
  console.log('published data branch version', version);
}

main().catch((e) => { console.error(e); process.exit(1); });
