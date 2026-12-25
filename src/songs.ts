import list from '../site/songs.json';

// The song list lives on the MOXX website (site/songs.json). The app fetches it while it runs, so a new song never
// needs a new app version. The copy inside the app is only for when there is no internet.
export type Song = [number, string, 'AF' | 'EN' | 'SURF', number];
export const SONG_LIST = 'https://fibracoptyltd.github.io/moxx-control/songs.json';
export const SONGS: Song[] = [...(list.songs as Song[])];
export const IDS: number[] = [...list.ids]; // seconds: Station ID 1, Station ID 2, Surf Hour intro, Braaityd intro
// Song numbers that are off the Main playlist. Their files are kept on the station, but they do not play.
export const OFF: number[] = [...list.off];
export const playing = () => SONGS.filter((x) => !OFF.includes(x[0]));

/** Fetch the newest list. True when something changed. A bad or missing answer leaves the list as it is. */
export async function refreshSongs(): Promise<boolean> {
  try {
    const r = await fetch(`${SONG_LIST}?x=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) return false;
    const j = await r.json();
    const good = Array.isArray(j?.songs) && j.songs.length > 0 && Array.isArray(j.off) && Array.isArray(j.ids)
      && j.songs.every((x: any, i: number) => Array.isArray(x) && x[0] === i + 1 && typeof x[1] === 'string' && typeof x[3] === 'number');
    if (!good || JSON.stringify([j.songs, j.off, j.ids]) === JSON.stringify([SONGS, OFF, IDS])) return false;
    SONGS.splice(0, SONGS.length, ...j.songs);
    OFF.splice(0, OFF.length, ...j.off);
    IDS.splice(0, IDS.length, ...j.ids);
    return true;
  } catch { return false; }
}
