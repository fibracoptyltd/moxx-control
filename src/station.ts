import { IDS, OFF, SONGS } from './songs';

// Live from the station's own status server. A phone app can read it directly.
const BASE = 'https://pstnet3.shoutcastnet.com:10364';
export const STREAM_URL = `${BASE}/stream`;
export const PLAYER_PAGE = 'https://pstnet3.shoutcastnet.com/audio/players/10360.php';
export const PANEL_HOME = 'https://pstnet3.shoutcastnet.com/audio/home.php';
export const PANEL_LIBRARY = 'https://pstnet3.shoutcastnet.com/audio/library.php?portbase=10360';
export const PANEL_STATS = 'https://pstnet3.shoutcastnet.com/audio/stats.php?portbase=10360';

export type Stats = { now: number; peak: number; uniq: number; avg: number; onAir: boolean; title: string };
export type Item = { id: number; song: number; since: number; next: number; title?: string }; // id 0 = a song, 5 = the news, 6 = anything else (title says what)
export type Slot = Item & { start: number; len: number };

export const lenOf = (it: Item) => (it.id ? IDS[it.id - 1] ?? 10 : SONGS[it.song - 1]?.[3] ?? 240);
// Songs newer than this app version: the name comes from the station itself, so a new song never shows as only a number.
const HEARD: Record<number, string> = {};
const ID_NAMES = ['Station ID 1', 'Station ID 2', 'Surf Hour intro', 'Braaityd intro'];
export const nameOf = (it: Item) => (it.id >= 5 ? it.title ?? 'MOXX Radio' : it.id ? ID_NAMES[it.id - 1] ?? 'Station ID' : SONGS[it.song - 1]?.[1] ?? HEARD[it.song] ?? `Song ${it.song}`);
export const langOf = (it: Item) => (it.id === 5 ? 'NEWS' : it.id === 6 ? (/diamant/i.test(it.title ?? '') ? 'BOER' : 'AIR') : it.id ? 'ID' : SONGS[it.song - 1]?.[2] ?? 'NEW');

/** The number of the song that plays after this one, skipping songs that are off the playlist. */
export const after = (song: number) => {
  let n = song;
  do n = (n % SONGS.length) + 1; while (OFF.includes(n));
  return n;
};

export const step = (st: Item): Item => {
  if (st.id) return { id: 0, song: st.song, since: 0, next: st.next };
  const since = st.since + 1;
  if (since >= 5) return { id: st.next, song: after(st.song), since: 0, next: st.next === 1 ? 2 : 1 };
  return { id: 0, song: after(st.song), since, next: st.next };
};

const parse = (t: string): { id: number; song: number } | null => {
  const id = /Station ID (\d)/i.exec(t);
  if (id) return { id: Number(id[1]), song: 0 };
  if (/Surf Hour intro/i.test(t)) return { id: 3, song: 0 };
  if (/Braaityd intro/i.test(t)) return { id: 4, song: 0 };
  const s = /MOXX\s*-\s*(\d{2})\b\s*(.*)/i.exec(t);
  if (s) {
    const name = s[2].replace(/\s*Radio Edit$/i, '').trim();
    if (name) HEARD[Number(s[1])] = name;
    return { id: 0, song: Number(s[1]) };
  }
  // A name with an accent (Silwer Reën) comes through without its number: find it by name, the newest one first.
  const plain = (x: string) => x.normalize('NFD').replace(/[^a-z0-9]/gi, '').toLowerCase();
  const n = plain(t.replace(/^moxx\s*-\s*/i, ''));
  const hit = [...SONGS].reverse().find((x) => plain(x[1]) === n);
  if (hit) return { id: 0, song: hit[0] };
  return null;
};

async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(`${BASE}${path}${path.includes('?') ? '&' : '?'}x=${Date.now()}`, { cache: 'no-store' });
  if (!r.ok) throw new Error(String(r.status));
  return (await r.json()) as T;
}

export async function stats(): Promise<Stats> {
  const j = await getJson<any>('/stats?sid=1&json=1');
  return {
    now: Number(j.currentlisteners) || 0,
    peak: Number(j.peaklisteners) || 0,
    uniq: Number(j.uniquelisteners) || 0,
    avg: Number(j.averagetime) || 0,
    onAir: Number(j.streamstatus) === 1,
    title: String(j.songtitle || ''),
  };
}

/** What is playing now and when it started, worked out from the station's played list. */
export async function nowPlaying(): Promise<Slot | null> {
  const list = await getJson<{ playedat: number; title: string }[]>('/played?sid=1&type=json');
  if (!list.length) return null;
  const items = list.map((p) => ({ at: p.playedat * 1000, p: parse(p.title) }));
  const cur = items[0];
  if (!cur.p) return null;
  // Songs since the last station ID, and which ID played last.
  let since = 0;
  let lastId = 0;
  let lastSong = 0;
  for (let i = cur.p.id ? 1 : 0; i < items.length; i++) {
    const p = items[i].p;
    if (!p) continue;
    if (p.id) { lastId = p.id; break; }
    if (!lastSong) lastSong = p.song;
    since++;
  }
  let it: Item;
  if (cur.p.id) {
    it = { id: cur.p.id, song: lastSong ? after(lastSong) : 1, since: 0, next: cur.p.id === 1 ? 2 : 1 };
  } else {
    it = { id: 0, song: cur.p.song, since: Math.max(0, since - 1), next: lastId === 1 ? 2 : 1 };
  }
  return { ...it, start: cur.at, len: lenOf(it) };
}

// Lengths of the 16 Diamant 4 tracks in seconds.
const D4_LEN = [163, 163, 157, 132, 174, 212, 174, 173, 166, 141, 165, 208, 125, 198, 177, 152];
export type Play = { playedat: number; title: string };

/** Turn the station's played list (newest first) into rows. Nothing is left out: news, station IDs and boer music too. */
export function toSlots(list: Play[]): Slot[] {
  return list.map((p, i) => {
    const x = parse(p.title);
    const news = !x && /\b(news|nuus)\b/i.test(p.title);
    const it: Item = x
      ? { id: x.id, song: x.song, since: 0, next: 1 }
      : { id: news ? 5 : 6, song: 0, since: 0, next: 1, title: news ? 'News' : p.title.replace(/^MOXX( Radio)?\s*-\s*/i, '').trim() || 'MOXX Radio' };
    // How long it really played: until the next one started. The newest one has no next yet.
    const real = i > 0 ? list[i - 1].playedat - p.playedat : 0;
    const known = it.id === 5 ? 600 : it.id === 6 ? D4_LEN[Number(/^Diamant 4 - (\d+)/i.exec(it.title ?? '')?.[1] ?? 0) - 1] ?? 180 : lenOf(it);
    return { ...it, start: p.playedat * 1000, len: real > 0 && real < 3600 ? real : known };
  });
}

/** What the station played last (about 20 items), newest first: the first one is playing now. */
export async function played(): Promise<Play[]> {
  return getJson<Play[]>('/played?sid=1&type=json');
}

/** The current item plus what follows, with start times. */
export function queue(cur: Slot, count: number): Slot[] {
  const out: Slot[] = [cur];
  let st: Item = cur;
  let t = cur.start + cur.len * 1000;
  while (out.length < count) {
    st = step(st);
    const len = lenOf(st);
    out.push({ ...st, start: t, len });
    t += len * 1000;
  }
  return out;
}

export const mmss = (s: number) => {
  s = Math.max(0, Math.round(s));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
export const clock = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
