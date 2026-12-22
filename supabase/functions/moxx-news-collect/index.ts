// MOXX News collector: gathers Kouga, South African and world headlines into moxx.news_items.
// Headlines and links only. Bulletins are written later in our own words, with the source named.
import { createClient } from 'npm:@supabase/supabase-js@2';

type Item = { url: string; title: string; source: string; section: string; published: string; summary: string };
const UA = 'Mozilla/5.0 (compatible; MOXX-Radio-News/1.0; +https://github.com/fibracoptyltd/moxx-control)';
const strip = (s: string) => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#8217;|&rsquo;|&#8216;|&lsquo;|&#039;|&#39;/g, "'").replace(/&#8220;|&#8221;|&quot;|&ldquo;|&rdquo;/g, '"').replace(/&#8211;|&#8212;/g, '-').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const tag = (x: string, t: string) => { const m = x.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, 'i')); return m ? strip(m[1]) : ''; };

async function get(url: string) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return await r.text();
}

function rss(xml: string, section: string, source: string, limit = 20): Item[] {
  const out: Item[] = [];
  for (const it of xml.split(/<item[\s>]/i).slice(1, limit + 1)) {
    const title = tag(it, 'title');
    let url = tag(it, 'link') || (it.match(/<link[^>]*href="([^"]+)"/i)?.[1] ?? '') || tag(it, 'guid');
    const pub = tag(it, 'pubDate') || tag(it, 'dc:date');
    if (!title || !url) continue;
    let published = '';
    try { if (pub) published = new Date(pub).toISOString(); } catch { /* no date */ }
    out.push({ url, title, source: tag(it, 'source') || source, section, published, summary: tag(it, 'description').slice(0, 400) });
  }
  return out;
}

const feed = (name: string, section: string, url: string, limit = 20) =>
  ({ name, section, run: async () => rss(await get(url), section, name, limit) });

const SOURCES: { name: string; section: string; run: () => Promise<Item[]> }[] = [
  { name: 'Kouga Express', section: 'kouga', run: async () => {
    const j = JSON.parse(await get('https://novanews.co.za/kougaexpress/wp-json/wp/v2/posts?per_page=20&_fields=title,link,date_gmt,excerpt'));
    return j.map((p: any) => ({ url: p.link, title: strip(p.title?.rendered ?? ''), source: 'Kouga Express', section: 'kouga', published: p.date_gmt ? p.date_gmt + 'Z' : '', summary: strip(p.excerpt?.rendered ?? '').slice(0, 400) }));
  } },
  { name: 'Kouga Municipality news', section: 'kouga', run: async () => {
    const h = await get('https://www.kouga.gov.za/news');
    const out: Item[] = []; const seen = new Set<string>();
    for (const m of h.matchAll(/<a[^>]+href="(https:\/\/www\.kouga\.gov\.za\/[a-z0-9-]{25,})"[^>]*>([\s\S]{10,300}?)<\/a>/gi)) {
      const url = m[1], title = strip(m[2]); if (!title || title.length < 15 || seen.has(url)) continue; seen.add(url);
      out.push({ url, title, source: 'Kouga Municipality', section: 'kouga', published: '', summary: '' });
    }
    return out.slice(0, 15);
  } },
  { name: 'Kouga Municipality notices', section: 'notice', run: async () => {
    const h = await get('https://www.kouga.gov.za/notices/status/open');
    const out: Item[] = []; const seen = new Set<string>();
    for (const m of h.matchAll(/<a[^>]+href="((?:https:\/\/www\.kouga\.gov\.za)?\/[^"#?]+)"[^>]*>([\s\S]{6,300}?)<\/a>/gi)) {
      const url = m[1].startsWith('http') ? m[1] : 'https://www.kouga.gov.za' + m[1], title = strip(m[2]);
      if (!/[A-Z]{4}/.test(title) || title.length < 12 || seen.has(url) || /^(HOME|NOTICES|CONTACT)/.test(title)) continue; seen.add(url);
      out.push({ url, title, source: 'Kouga Municipality', section: 'notice', published: '', summary: '' });
    }
    return out.slice(0, 15);
  } },
  feed('Kouga in the news', 'kouga', 'https://www.bing.com/news/search?q=Kouga+OR+%22Jeffreys+Bay%22+OR+Humansdorp+OR+%22St+Francis+Bay%22&format=rss&mkt=en-ZA&setlang=en', 15),
  feed('SAnews', 'sa', 'https://www.sanews.gov.za/rss.xml', 15),
  feed('News24', 'sa', 'https://feeds.news24.com/articles/news24/TopStories/rss', 15),
  feed('The Citizen', 'sa', 'https://www.citizen.co.za/feed/', 15),
  feed('SABC News', 'sa', 'https://www.sabcnews.com/sabcnews/feed/', 15),
  feed('Daily Maverick', 'sa', 'https://www.dailymaverick.co.za/dmrss/', 15),
  feed('BusinessTech', 'sa', 'https://businesstech.co.za/news/feed/', 10),
  feed('IOL', 'sa', 'https://iol.co.za/rss', 15),
  feed('BBC World', 'world', 'https://feeds.bbci.co.uk/news/world/rss.xml', 15),
  feed('Al Jazeera', 'world', 'https://www.aljazeera.com/xml/rss/all.xml', 15),
  feed('Sky News', 'world', 'https://feeds.skynews.com/feeds/rss/world.xml', 15),
  feed('DW', 'world', 'https://rss.dw.com/rdf/rss-en-world', 15),
];

Deno.serve(async () => {
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const report: Record<string, string> = {}; let items: Item[] = [];
  await Promise.all(SOURCES.map(async (s) => {
    try { const got = await s.run(); items = items.concat(got); report[s.name] = `ok ${got.length}`; }
    catch (e) { report[s.name] = `error ${(e as Error).message}`; }
  }));
  const { data, error } = await db.rpc('moxx_news_save', { p_items: items, p_report: report });
  return new Response(JSON.stringify({ saved: data, error: error?.message ?? null, report }), { headers: { 'Content-Type': 'application/json' } });
});
