import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';

// MOXX's own locked section of the database. The publishable key only reaches two functions,
// and every call is refused unless this phone has been approved.
const URL = 'https://ahbcixfknqgqvmauhnyo.supabase.co';
const KEY = 'sb_publishable_WHCnCd1TlqCiFKyoKpLE4w_A_Jim7iB';
const TOKEN_KEY = 'moxx.device.token';

let token: string | null = null;

export async function deviceToken() {
  if (token) return token;
  let t = await SecureStore.getItemAsync(TOKEN_KEY);
  if (!t) {
    t = Array.from(Crypto.getRandomBytes(32), (b) => b.toString(16).padStart(2, '0')).join('');
    await SecureStore.setItemAsync(TOKEN_KEY, t);
  }
  token = t;
  return t;
}

/** Short code that Claude matches when approving this phone. */
export async function deviceCode() {
  const h = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, await deviceToken());
  return h.slice(0, 6).toUpperCase();
}

async function rpc<T>(name: string, body: object): Promise<T> {
  const r = await fetch(`${URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`server ${r.status}`);
  return (await r.json()) as T;
}

export type Approval = 'approved' | 'pending' | 'full' | 'bad' | 'offline';

export async function register(label: string): Promise<Approval> {
  try {
    return await rpc<Approval>('moxx_register', { p_token: await deviceToken(), p_label: label });
  } catch {
    return 'offline';
  }
}

export type InboxItem = { id: number; cat: string; body: string; status: string; reply: string | null; ts: string };
export type Sponsor = { id: number; name: string; contact: string | null; idea: string | null; status: string; ts: string };
export type Day = { day: string; peak: number; uniq: number };
export type Top = { song: number; hearts: number; name?: string | null };
export type Feedback = { id: number; kind: string; song: number | null; name: string | null; body: string; status: string; ts: string };
export type Visit = { day: string; ref: string; people: number };
export type State = { inbox: InboxItem[]; sponsors: Sponsor[]; traffic: Day[]; top?: Top[]; feedback?: Feedback[]; visits?: Visit[] };

export async function call<T = { ok: boolean }>(action: string, data: object = {}): Promise<T> {
  return rpc<T>('moxx_call', { p_token: await deviceToken(), p_action: action, p_data: data });
}

// New songs from the phone go straight into the station's private song store.
const SONG_FN = `${URL}/functions/v1/moxx-song-upload`;
async function songFn<T>(body: object): Promise<T> {
  const r = await fetch(SONG_FN, {
    method: 'POST',
    headers: { apikey: KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: await deviceToken(), ...body }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `server ${r.status}`);
  return j as T;
}

export type Upload = { id: number; ts: string; title: string; lang: string; status: string; bytes: number | null };

export async function listUploads(): Promise<Upload[]> {
  return (await songFn<{ uploads: Upload[] }>({ action: 'list' })).uploads;
}

export async function uploadSong(
  f: { uri: string; alt?: string; name: string; size?: number | null; mimeType?: string | null },
  title: string,
  lang: 'AF' | 'EN',
): Promise<void> {
  const s = await songFn<{ id: number; url: string; contentType: string }>({
    action: 'sign', title, lang, name: f.name, bytes: f.size ?? 0, mime: f.mimeType ?? '',
  });
  try {
    // Phone songs are read through Android's media store first, then by their file path, then with the path encoded.
    const tries = [f.uri, f.alt, f.alt?.startsWith('file://') ? 'file://' + encodeURI(decodeURI(f.alt.slice(7))).replace(/'/g, '%27') : undefined]
      .filter((u): u is string => !!u);
    let blob: Blob | null = null;
    for (const u of tries) {
      try { const b = await (await fetch(u)).blob(); if (!blob || b.size > blob.size) blob = b; if (b.size >= 50000) break; } catch { /* next way */ }
    }
    if (!blob) throw new Error('The song could not be read on this phone. Use "Other folders" and pick it there.');
    if (blob.size < 50000) throw new Error('The song did not read properly on this phone. Try "Other folders" and pick it there.');
    const r = await fetch(s.url, { method: 'PUT', headers: { 'Content-Type': s.contentType }, body: blob });
    if (!r.ok) throw new Error(`upload ${r.status}`);
  } catch (e) {
    await songFn({ action: 'failed', id: s.id }).catch(() => undefined);
    throw e;
  }
  await songFn({ action: 'done', id: s.id });
}

export type Listener = { place: string; network: string; device: string; player: string; minutes: number; you: boolean; ip: string };

/** Who is tuned in right now (approved phones only). */
export async function listeners(): Promise<Listener[]> {
  const r = await fetch(`${URL}/functions/v1/moxx-listeners`, {
    method: 'POST',
    headers: { apikey: KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: await deviceToken() }),
  });
  if (!r.ok) throw new Error(`server ${r.status}`);
  return ((await r.json()) as { listeners: Listener[] }).listeners ?? [];
}

/** Put the whole song list back on the station. Works even when the database hangs. */
export async function resetStation(): Promise<string> {
  const r = await fetch(`${URL}/functions/v1/moxx-rescue`, {
    method: 'POST',
    headers: { apikey: KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'button', token: await deviceToken() }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `server ${r.status}`);
  return j.message || 'Done.';
}
