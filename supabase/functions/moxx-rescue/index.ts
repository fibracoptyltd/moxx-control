// MOXX song reset. Two callers:
// 1. The GitHub autopilot, every few minutes: if the database that picks the songs hangs, the song list goes back on.
// 2. The "Reset station" button in the MOXX Control app.
// The rotation lives in the database and leaves only 1 to 4 songs ticked in Main, so a hanging database means one song
// repeats. The reset makes Main hold exactly the songs on the public list, one file per song. It only changes song ticks
// in Main, never deletes or stops anything, and doing it twice changes nothing. The rotation takes over by itself when
// the database is back. While the database is down a phone can not be looked up, so then the button only does this same
// harmless reset. When the database answers, the phone must be an approved one.
import { createRemoteJWKSet, jwtVerify } from 'npm:jose@5';

const GH_JWKS = createRemoteJWKSet(new URL('https://token.actions.githubusercontent.com/.well-known/jwks'));
async function fromAutopilot(token: string) {
  try {
    const { payload } = await jwtVerify(token, GH_JWKS, { issuer: 'https://token.actions.githubusercontent.com', audience: 'moxx-panel' });
    return payload.repository === 'fibracoptyltd/moxx-control' && payload.ref === 'refs/heads/main' && String(payload.workflow_ref ?? '').includes('/.github/workflows/station-autopilot.yml@');
  } catch { return false; }
}
const HOST = 'https://pstnet3.shoutcastnet.com';
const BASE = `${HOST}/audio/`;
const PORT = '10360';
const USERS = ['10360', 'moxxradio@gmail.com'];
const CHRISTMAS = [70, 71, 72, 73, 74]; // only for December
const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, apikey, authorization' };
const j = (o: unknown, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { ...CORS, 'Content-Type': 'application/json' } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dec = (x: string) => x.replace(/&amp;/g, '&').replace(/&#039;|&#39;/g, "'").replace(/&quot;/g, '"');
const norm = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');

class Session {
  jar = new Map<string, string>();
  take(r: Response) {
    for (const c of r.headers.getSetCookie?.() ?? []) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim()); }
  }
  get cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(path: string, init: RequestInit = {}) {
    let url = BASE + path;
    for (let hop = 0; hop < 6; hop++) {
      const r = await fetch(url, { ...init, redirect: 'manual', headers: { ...(init.headers ?? {}), Cookie: this.cookie, 'User-Agent': 'Mozilla/5.0 MOXX-Radio-Server' } });
      this.take(r);
      const loc = r.headers.get('location');
      if (r.status >= 300 && r.status < 400 && loc) { url = new URL(loc, url).toString(); init = { method: 'GET' }; continue; }
      return { status: r.status, url, text: await r.text() };
    }
    throw new Error('too many redirects');
  }
}
async function login() {
  const pw = (Deno.env.get('MOXX_PANEL_PASSWORD') ?? '').trim();
  for (const user of USERS) {
    const s = new Session();
    await s.req('login.php');
    const r = await s.req('login.php', { method: 'POST', headers: FORM, body: new URLSearchParams({ username: user, password: pw, submit: '' }).toString() });
    if (!/login\.php/.test(r.url) && /Logout/i.test(r.text)) return s;
  }
  return null;
}
async function library(s: Session) {
  const t = (await s.req(`library.php?portbase=${PORT}`)).text;
  const files = [...t.matchAll(/class="form-check-input scn-bulk-cb[^"]*"[^>]*value="([^"]+)"/g)].map((m) => dec(m[1]));
  const lists: Record<string, string[]> = {};
  for (const m of t.matchAll(/data-list="([^"]+)" data-file="([^"]+)"[^>]*checked/g)) (lists[m[1]] ??= []).push(dec(m[2]));
  const csrf = t.match(/token = "([0-9a-f]{16,})"/)?.[1] ?? t.match(/bulkToken = "([0-9a-f]{16,})"/)?.[1] ?? '';
  return { files, lists, main: lists.main ?? [], csrf };
}
// null: no answer, the database hangs. Otherwise the answer's status.
async function rpc(name: string, body: unknown): Promise<number | null> {
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  try {
    const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/rest/v1/rpc/${name}`, { method: 'POST', signal: AbortSignal.timeout(7000), headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    await r.text();
    return r.status;
  } catch { return null; }
}
async function databaseUp() {
  if ((await rpc('moxx_upload_maxnum', {})) === 200) return true;
  await sleep(2000);
  return (await rpc('moxx_upload_maxnum', {})) === 200;
}
async function songsPlayed(): Promise<string[]> {
  try {
    const p = await (await fetch(`${HOST}:10364/played?sid=1&type=json`, { signal: AbortSignal.timeout(7000) })).json();
    return p.map((x: { title: string }) => String(x.title)).filter((t: string) => /^(MOXX - \d|Diamant 4)/.test(t));
  } catch { return []; }
}

let lastButton = 0;
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  let b: any = {}; try { b = await req.json(); } catch { /* none */ }
  const button = b?.action === 'button' && /^[0-9a-f]{64}$/.test(String(b.token ?? ''));
  if (!button && !(b?.oidc && (await fromAutopilot(String(b.oidc))))) return j({ error: 'not allowed' }, 403);
  const up = await databaseUp();
  if (!button && up && !b.dry) return j({ database: 'ok' });
  if (button && up) {
    const st = await rpc('moxx_call', { p_token: String(b.token), p_action: 'state', p_data: {} });
    if (st !== 200) return j({ error: 'This phone is not approved.' }, 403);
    const last = (await songsPlayed()).slice(0, 4);
    if (!(last.length >= 3 && new Set(last).size === 1)) return j({ ok: true, database: 'ok', changed: 0, message: 'The station is working. The songs change normally and the database answers, so nothing had to be reset.' });
  }
  if (button) {
    if (Date.now() - lastButton < 20000) return j({ ok: true, message: 'Reset was just done. Give it a minute.' });
    lastButton = Date.now();
  }
  let songs = (b.songs ?? []) as [number, string][];
  if (button) {
    const l = await (await fetch('https://raw.githubusercontent.com/fibracoptyltd/moxx-control/main/site/songs.json')).json();
    songs = l.songs.filter((x: [number, string]) => !l.off.includes(x[0]));
  }
  const december = new Date().getUTCMonth() === 11;
  songs = songs.filter((x) => december || !CHRISTMAS.includes(Number(x[0])));
  const s = await login();
  if (!s) return j({ database: up ? 'ok' : 'down', error: 'The station panel did not let the reset in.' }, 502);
  let lib = await library(s);
  const want: string[] = [], missing: string[] = [];
  for (const [num, title] of songs) {
    const f = lib.files.find((x) => { const m = x.match(/^MOXX - (\d+) (.+)\.mp3$/); return !!m && Number(m[1]) === Number(num) && norm(m[2]) === norm(String(title)); });
    if (f) want.push(f); else missing.push(`${num} ${title}`);
  }
  const tick = want.filter((f) => !lib.main.includes(f));
  const untick = lib.main.filter((f) => /^MOXX - \d+ /.test(f) && !want.includes(f));
  const info = { database: up ? 'ok' : 'down', was: lib.main.length, want: want.length, missing };
  if (b.dry && !button) return j({ ...info, tick, untick, lists: lib.lists, files: lib.files });
  if (want.length < 30) return j({ ...info, error: 'Too few songs found, nothing changed.' }, 500);
  for (const [on, files] of [['1', tick], ['0', untick]] as [string, string[]][]) {
    if (!files.length) continue;
    const body = new URLSearchParams({ portbase: PORT, csrf: lib.csrf, list: 'main', on });
    for (const f of files) body.append('files[]', f);
    await s.req('librarysave.php', { method: 'POST', headers: { ...FORM, 'X-Requested-With': 'XMLHttpRequest' }, body: body.toString() });
  }
  lib = await library(s);
  const n = lib.main.filter((f) => want.includes(f)).length;
  const news = up ? '' : ' The database is still stuck, so there is no fresh news yet.';
  if (button) return j({ ok: n >= 30, database: info.database, changed: tick.length + untick.length, now: n, message: (tick.length + untick.length ? `Done. ${n} songs are switched on. The next song comes after the one playing now.` : `All ${n} songs are already switched on.`) + news });
  return j({ ...info, ticked: tick.length, unticked: untick.length, now: lib.main.length, lists: Object.fromEntries(Object.entries(lib.lists).map(([k, v]) => [k, k === 'main' ? v.length : v])) });
});
