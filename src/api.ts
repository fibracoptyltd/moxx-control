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
export type Top = { song: number; hearts: number };
export type Feedback = { id: number; kind: string; song: number | null; name: string | null; body: string; status: string; ts: string };
export type Visit = { day: string; ref: string; people: number };
export type State = { inbox: InboxItem[]; sponsors: Sponsor[]; traffic: Day[]; top?: Top[]; feedback?: Feedback[]; visits?: Visit[] };

export async function call<T = { ok: boolean }>(action: string, data: object = {}): Promise<T> {
  return rpc<T>('moxx_call', { p_token: await deviceToken(), p_action: action, p_data: data });
}
