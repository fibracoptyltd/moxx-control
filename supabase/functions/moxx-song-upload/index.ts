// MOXX song upload: the MOXX Control app sends a new song from the phone straight into the station's
// private song store. Only an approved phone can ask for an upload link. Nothing goes on air by itself:
// each song waits in "Waiting to go on air" until it is added to the station.
import { createClient } from 'npm:@supabase/supabase-js@2';

const BUCKET = 'moxx-songs';
const EXT: Record<string, string> = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a',
  'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/flac': 'flac',
  'audio/x-flac': 'flac', 'audio/ogg': 'ogg',
};

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  let b: any = {};
  try { b = await req.json(); } catch { return json({ error: 'bad request' }, 400); }
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const ok = await db.rpc('moxx_device_ok', { p_token: String(b.token ?? '') });
  if (ok.error || ok.data !== true) return json({ error: 'not approved' }, 403);

  if (b.action === 'list') {
    const r = await db.rpc('moxx_upload_list');
    return json({ uploads: r.data ?? [] });
  }

  if (b.action === 'sign') {
    // Suno adds "(Remix)", "(Remastered)" and the like, in any order and repeated: strip all of it from the end.
    const title = stripTail(String(b.title ?? '')).slice(0, 120);
    if (!title) return json({ error: 'song name missing' }, 400);
    const bytes = Number(b.bytes ?? 0);
    if (bytes > 100 * 1024 * 1024) return json({ error: 'file too big (100 MB at most)' }, 400);
    const mime = String(b.mime ?? '');
    const fromName = String(b.name ?? '').toLowerCase().match(/\.(mp3|m4a|aac|wav|flac|ogg)$/)?.[1];
    const ext = EXT[mime] ?? fromName ?? 'mp3';
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const slug = title.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase().slice(0, 60) || 'song';
    const path = `incoming/${stamp}-${slug}.${ext}`;
    const s = await db.storage.from(BUCKET).createSignedUploadUrl(path);
    if (s.error) return json({ error: s.error.message }, 500);
    const row = await db.rpc('moxx_upload_new', { p_title: title, p_lang: b.lang === 'EN' ? 'EN' : 'AF', p_path: path, p_bytes: bytes || null, p_mime: mime || ext });
    if (row.error) return json({ error: row.error.message }, 500);
    return json({ id: row.data, url: s.data.signedUrl, contentType: mime || 'audio/mpeg' });
  }

  if (b.action === 'done' || b.action === 'failed') {
    const r = await db.rpc('moxx_upload_status', { p_id: Number(b.id), p_status: b.action === 'done' ? 'waiting' : 'failed' });
    if (r.error) return json({ error: r.error.message }, 500);
    return json({ ok: true });
  }

  return json({ error: 'unknown action' }, 400);
});

function stripTail(t: string) {
  const tail = /[\s\-\u2013(\[]*(re-?mix(es|ed)?|re-?master(ed)?|re-?mastered version|remaster version)[\s)\]]*$/i;
  let x = t.trim(), prev = '';
  while (x !== prev) { prev = x; x = x.replace(tail, '').trim(); }
  return x || t.trim();
}

function json(o: unknown, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
}
