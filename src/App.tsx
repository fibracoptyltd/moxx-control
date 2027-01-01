import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState, Dimensions, FlatList, Image, type ScrollViewInstance, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView,
  Share, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { requestNotificationPermissionsAsync, setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as DocumentPicker from 'expo-document-picker';
import * as MediaLibrary from 'expo-media-library/legacy';
import { C } from './theme';
import { Lock } from './Lock';
import { playing, refreshSongs, SONGS } from './songs';
import { Approval, Listener, Upload, call, deviceCode, listUploads, listeners, register, resetStation, State, uploadSong } from './api';
import {
  PANEL_HOME, PANEL_LIBRARY, PANEL_STATS, PLAYER_PAGE, STREAM_URL, Slot, Stats,
  Play, clock, langOf, mmss, nameOf, played, stats, toSlots,
} from './station';
import { updateInstall, updateStart, updateStatus } from '../modules/moxx-updater';

const BUILD = Number(Constants.expoConfig?.extra?.build ?? 1);
const UPDATE_LIST = 'https://github.com/fibracoptyltd/moxx-control/releases/latest/download/manifest.json';
const LOCK_AFTER = 5 * 60 * 1000;
const TABS: { name: string; icon: keyof typeof MaterialCommunityIcons.glyphMap }[] = [
  { name: 'Home', icon: 'home-variant' },
  { name: 'Listeners', icon: 'headphones' },
  { name: 'Music', icon: 'music-note' },
  { name: 'Audience', icon: 'account-group' },
  { name: 'Inbox', icon: 'message-text' },
  { name: 'More', icon: 'dots-horizontal-circle' },
];
const TOPICS = ['News', 'WhatsApp', 'Adverts', 'Sponsors', 'Songs', 'Ideas'];

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <Root />
    </SafeAreaProvider>
  );
}

// The radio player lives above the lock screen and the pages, so it keeps playing when the app is in the
// background, when the app locks itself, or when you swipe to another page.
type Radio = { player: ReturnType<typeof useAudioPlayer>; on: boolean; toggle: () => Promise<void> };
const RadioCtx = React.createContext<Radio | null>(null);
function useRadio() { return React.useContext(RadioCtx)!; }

function RadioProvider({ children }: { children: React.ReactNode }) {
  const player = useAudioPlayer(null);
  const [on, setOn] = useState(false);
  const toggle = useCallback(async () => {
    if (on) {
      player.pause();
      try { player.setActiveForLockScreen(false); } catch { /* not active */ }
      try { player.replace(null); } catch { /* stopped anyway */ } // let go of the station, so it does not see a phone that stopped listening
      setOn(false);
      return;
    }
    await requestNotificationPermissionsAsync().catch(() => undefined);
    await setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: 'doNotMix' }).catch(() => undefined);
    player.replace({ uri: STREAM_URL });
    try {
      player.setActiveForLockScreen(true, { title: 'MOXX Radio', artist: 'Live from Jeffreys Bay', artworkUrl: 'https://fibracoptyltd.github.io/moxx-control/icon.png' });
    } catch { /* plays anyway */ }
    player.play();
    setOn(true);
  }, [on, player]);
  return <RadioCtx.Provider value={{ player, on, toggle }}>{children}</RadioCtx.Provider>;
}

function Root() {
  return <RadioProvider><Gate /></RadioProvider>;
}

function Gate() {
  const [open, setOpen] = useState(false);
  const away = useRef(0);
  useEffect(() => {
    const s = AppState.addEventListener('change', (a) => {
      if (a !== 'active') { if (!away.current) away.current = Date.now(); return; }
      if (away.current && Date.now() - away.current > LOCK_AFTER) setOpen(false);
      away.current = 0;
    });
    return () => s.remove();
  }, []);
  const onOpen = useCallback(() => setOpen(true), []);
  if (!open) return <Lock onOpen={onOpen} />;
  return <Main onLock={() => setOpen(false)} />;
}

function Main({ onLock }: { onLock: () => void }) {
  const insets = useSafeAreaInsets();
  const W = Dimensions.get('window').width;
  const pager = useRef<ScrollViewInstance>(null);
  const [page, setPage] = useState(0);
  const [st, setSt] = useState<Stats | null>(null);
  const [cur, setCur] = useState<Slot[] | null>(null);
  const [who, setWho] = useState<Listener[] | null>(null);
  const [live, setLive] = useState<'ok' | 'off' | 'wait'>('wait');
  const [now, setNow] = useState(Date.now());
  const [recent, setRecent] = useState<Play[]>([]);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [code, setCode] = useState('');
  const [data, setData] = useState<State | null>(null);
  const [topic, setTopic] = useState('News');
  const [newer, setNewer] = useState<string | null>(null);
  const logged = useRef('');

  // Live station data every 15 seconds.
  const pull = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([stats(), played()]);
      setSt(a);
      setCur(toSlots(b));
      setRecent(b);
      setLive('ok');
      const key = `${a.peak}-${a.uniq}`;
      if (logged.current !== key) {
        logged.current = key;
        call('traffic', { peak: a.peak, uniq: a.uniq }).catch(() => undefined);
      }
    } catch {
      setLive('off');
    }
  }, []);
  // Who is listening, every 30 seconds.
  useEffect(() => {
    const get = () => listeners().then(setWho).catch(() => undefined);
    get();
    const t = setInterval(get, 30000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    pull();
    const t = setInterval(pull, 15000);
    const c = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(t); clearInterval(c); };
  }, [pull]);

  // This phone's approval, then the inbox, sponsors and history.
  const load = useCallback(async () => {
    const a = await register(`${Platform.OS} ${Platform.Version}`);
    setApproval(a);
    if (a !== 'approved') return;
    try {
      const s = await call<State>('state');
      setData(s);
      AsyncStorage.setItem('moxx.state', JSON.stringify(s)).catch(() => undefined);
    } catch { /* keep what we have */ }
  }, []);
  useEffect(() => {
    deviceCode().then(setCode);
    AsyncStorage.getItem('moxx.state').then((v) => { if (v) setData(JSON.parse(v)); }).catch(() => undefined);
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [load]);

  // The song names, from the website list. Checked every 2 minutes, so a new song never needs an app update.
  useEffect(() => {
    const get = () => refreshSongs().then((changed) => { if (changed) setNow(Date.now()); });
    get();
    const t = setInterval(get, 120000);
    return () => clearInterval(t);
  }, []);

  // Is there a newer version?
  useEffect(() => {
    const look = () => {
      fetch(`${UPDATE_LIST}?x=${Date.now()}`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((m) => { if (Number(m.version) > BUILD) setNewer(String(m.version)); })
        .catch(() => undefined);
    };
    look();
    // Also every time the app comes back on screen, because it can stay open for days.
    const sub = AppState.addEventListener('change', (a) => { if (a === 'active') look(); });
    return () => sub.remove();
  }, []);

  // What played recently, newest first. The station plays in random order, so there is no 'next'.
  const q = cur ?? ([] as Slot[]);

  const go = (i: number) => {
    pager.current?.scrollTo({ x: i * W, animated: true });
    setPage(i);
  };

  const pages = [
    <HomePage key="h" st={st} q={q} now={now} live={live} recent={recent} />,
    <ListenersPage key="l" st={st} who={who} />,
    <MusicPage key="m" q={q} onAsk={() => { setTopic('Songs'); go(4); }} />,
    <AudiencePage key="a" st={st} data={data} />,
    <InboxPage key="i" data={data} approval={approval} code={code} topic={topic} setTopic={setTopic} reload={load} />,
    <MorePage key="o" data={data} approval={approval} newer={newer} onLock={onLock} reload={load} />,
  ];

  return (
    <View style={[s.app, { paddingTop: insets.top }]}>
      {newer ? (
        <Pressable style={s.update} onPress={() => go(5)}>
          <MaterialCommunityIcons name="download-circle" size={20} color={C.cyk} />
          <Text style={s.updateText}>New MOXX Control ready. Tap to update.</Text>
        </Pressable>
      ) : null}
      <ScrollView
        ref={pager}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(e) => setPage(Math.round(e.nativeEvent.contentOffset.x / W))}
        keyboardShouldPersistTaps="handled"
      >
        {pages.map((p, i) => <View key={i} style={{ width: W, flex: 1 }}>{p}</View>)}
      </ScrollView>
      <View style={[s.tabs, { paddingBottom: Math.max(insets.bottom, 8) }]}>
        {TABS.map((t, i) => (
          <Pressable key={t.name} style={s.tab} onPress={() => go(i)} accessibilityLabel={t.name}>
            <MaterialCommunityIcons name={t.icon} size={24} color={page === i ? C.cy : C.mute} />
            <Text style={[s.tabText, page === i && { color: C.cy }]}>{t.name}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/* ---------- small parts ---------- */

const Tag = ({ l }: { l: string }) => (
  <Text style={[s.tag, l === 'ID' && { borderColor: C.or, color: C.or }, l === 'NEWS' && { borderColor: C.cy, color: C.cy }]}>{l === 'SURF' ? 'SURF' : l}</Text>
);
const Btn = ({ label, onPress, cy, icon }: { label: string; onPress: () => void; cy?: boolean; icon?: keyof typeof MaterialCommunityIcons.glyphMap }) => (
  <Pressable onPress={onPress} style={({ pressed }) => [s.btn, cy && s.btnCy, pressed && { opacity: 0.7 }]}>
    {icon ? <MaterialCommunityIcons name={icon} size={20} color={cy ? C.cyk : C.ink} /> : null}
    <Text style={[s.btnText, cy && { color: C.cyk }]}>{label}</Text>
  </Pressable>
);
const Head = ({ title, sub }: { title: string; sub?: string }) => (
  <View style={{ marginBottom: 10 }}>
    <Text style={s.h2}>{title}</Text>
    {sub ? <Text style={s.small}>{sub}</Text> : null}
  </View>
);
const Row = ({ it, now }: { it: Slot; now?: boolean }) => (
  <View style={[s.row, it.id === 5 ? { borderColor: C.cy } : it.id && it.id < 5 ? { borderColor: C.or } : null, now && { borderColor: C.cy }]}>
    <Text style={s.rowTime}>{now ? 'NOW' : clock(it.start)}</Text>
    <Text style={[s.rowName, it.id === 5 ? { color: C.cy } : it.id && it.id < 5 ? { color: C.or } : null]} numberOfLines={1}>
      {it.id ? nameOf(it) : `${String(it.song).padStart(2, '0')} ${nameOf(it)}`}
    </Text>
    <Tag l={langOf(it)} />
    <Text style={s.rowLen}>{mmss(it.len)}</Text>
  </View>
);

/* ---------- pages ---------- */

// Everything the station played on one day, midnight to midnight, newest on top. Slides up and down inside its own block.
const pad2 = (n: number) => String(n).padStart(2, '0');
const dayKey = (back: number) => {
  const d = new Date(); d.setDate(d.getDate() - back);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const DayLog = React.memo(function DayLog({ recent }: { recent: Play[] }) {
  const [back, setBack] = useState(0); // 0 = today, 1 = yesterday
  const [saved, setSaved] = useState<{ day: string; list: Play[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const list = useRef<FlatList<Slot>>(null);
  const day = dayKey(back);
  useEffect(() => {
    let live = true;
    const get = () => call<Play[]>('plays', { day })
      .then((x) => { if (live) { setSaved({ day, list: x }); setFailed(false); } })
      .catch(() => { if (live) setFailed(true); });
    get();
    const t = back === 0 ? setInterval(get, 60000) : undefined;
    return () => { live = false; if (t) clearInterval(t); };
  }, [day, back]);
  const rows = useMemo(() => {
    const at = new Map<number, Play>();
    for (const p of saved?.day === day ? saved.list : []) at.set(p.playedat, p);
    for (const p of recent) at.set(p.playedat, p);
    const all = toSlots([...at.values()].sort((a, b) => b.playedat - a.playedat));
    const from = new Date(`${day}T00:00:00`).getTime(), to = from + 24 * 3600 * 1000;
    return all.filter((x) => x.start >= from && x.start < to);
  }, [saved, recent, day]);
  const news = rows.filter((x) => x.id === 5).length, ids = rows.filter((x) => x.id > 0 && x.id < 5).length;
  const move = (n: number) => { setBack(n); list.current?.scrollToOffset({ offset: 0, animated: false }); };
  const title = back === 0 ? 'PLAYED TODAY' : back === 1 ? 'PLAYED YESTERDAY' : `PLAYED ${day.slice(8)}/${day.slice(5, 7)}/${day.slice(2, 4)}`;
  return (
    <View style={[s.card, { flex: 1, minHeight: 190, paddingBottom: 6 }]}>
      <View style={s.between}>
        <View style={{ flex: 1 }}>
          <Text style={s.label}>{title}</Text>
          <Text style={s.small}>{rows.length - news - ids} songs, {ids} station IDs, {news} news</Text>
        </View>
        <Pressable hitSlop={8} onPress={() => move(Math.min(60, back + 1))} accessibilityLabel="Day before">
          <MaterialCommunityIcons name="chevron-left" size={30} color={C.cy} />
        </Pressable>
        <Pressable hitSlop={8} disabled={back === 0} onPress={() => move(Math.max(0, back - 1))} accessibilityLabel="Day after">
          <MaterialCommunityIcons name="chevron-right" size={30} color={back === 0 ? C.line : C.cy} />
        </Pressable>
      </View>
      <FlatList
        ref={list}
        style={{ flex: 1 }}
        data={rows}
        keyExtractor={(x) => String(x.start)}
        renderItem={({ item, index }) => <Row it={item} now={back === 0 && index === 0} />}
        ItemSeparatorComponent={Gap}
        initialNumToRender={14}
        nestedScrollEnabled
        persistentScrollbar
        indicatorStyle="white"
        ListEmptyComponent={<Text style={s.small}>{failed ? 'Can not get the list right now.' : saved?.day === day ? 'Nothing recorded on this day.' : 'Loading...'}</Text>}
      />
    </View>
  );
});
const Gap = () => <View style={{ height: 6 }} />;

function HomePage({ st, q, now, live, recent }: { st: Stats | null; q: Slot[]; now: number; live: string; recent: Play[] }) {
  const { player, on, toggle } = useRadio();
  const ps = useAudioPlayerStatus(player);
  const c = q[0];
  const done = c ? Math.min(c.len, (now - c.start) / 1000) : 0;
  return (
    <View style={[s.page, { flex: 1 }]}>
      <View style={s.hero}>
        <Image source={require('../assets/logo.png')} style={s.heroLogo} resizeMode="contain" />
        <View style={[s.chip, { borderColor: st?.onAir ? C.cy : C.red }]}>
          <View style={[s.chipDot, { backgroundColor: st?.onAir ? C.cy : C.red }]} />
          <Text style={[s.chipText, { color: st?.onAir ? C.cy : C.red }]}>
            {live === 'wait' ? 'CHECKING' : st?.onAir ? 'ON AIR' : 'OFF AIR'}
          </Text>
        </View>
      </View>
      <View style={s.card}>
        <Text style={s.label}>NOW PLAYING</Text>
        {c ? (
          <>
            <Text style={s.now} numberOfLines={2}>{c.id ? nameOf(c) : nameOf(c)}</Text>
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              <Tag l={langOf(c)} />
              {!c.id ? <Text style={s.small}>Song {String(c.song).padStart(2, '0')}</Text> : null}
            </View>
            <View style={s.bar}><View style={[s.fill, { width: `${(done / c.len) * 100}%` }]} /></View>
            <View style={s.between}>
              <Text style={s.small}>{mmss(done)}</Text>
              <Text style={s.small}>{mmss(c.len)}</Text>
            </View>
          </>
        ) : (
          <Text style={s.small}>{live === 'off' ? 'Can not reach the station right now.' : 'Loading...'}</Text>
        )}
        <Btn
          cy
          icon={on ? 'stop' : 'play'}
          label={on ? (ps.isBuffering ? 'Connecting...' : 'Stop listening') : 'Listen live'}
          onPress={toggle}
        />
      </View>
      <ResetButton />
      <DayLog recent={recent} />
      <View style={s.tiles}>
        <View style={s.tile}><Text style={s.big}>{st?.now ?? '-'}</Text><Text style={s.small}>Listening now</Text></View>
        <View style={s.tile}><Text style={s.big}>{st?.peak ?? '-'}</Text><Text style={s.small}>Peak</Text></View>
      </View>
    </View>
  );
}

// One song repeating, or the station stuck: switches the whole song list back on. Never stops the station.
function ResetButton() {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const go = async () => {
    if (busy) return;
    setBusy(true); setNote('This takes up to a minute.');
    try { setNote(await resetStation()); } catch (e) { setNote(`Reset did not work: ${e instanceof Error ? e.message : 'no connection'}`); }
    setBusy(false);
  };
  return (
    <View style={{ gap: 6 }}>
      <Btn icon="restart" label={busy ? 'Resetting...' : 'Reset station'} onPress={go} />
      {note ? <Text style={s.small}>{note}</Text> : null}
    </View>
  );
}

// Second page: one card per listener, details on their own lines, scrolls up and down.
function ListenersPage({ st, who }: { st: Stats | null; who: Listener[] | null }) {
  const people = (who ?? []).filter((l) => l.device !== 'Robot').length;
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={[s.page, { paddingBottom: 24 }]}>
      <View style={s.tiles}>
        <View style={s.tile}><Text style={s.big}>{st?.now ?? '-'}</Text><Text style={s.small}>Listening now</Text></View>
        <View style={s.tile}><Text style={s.big}>{who === null ? '-' : people}</Text><Text style={s.small}>Real people</Text></View>
        <View style={s.tile}><Text style={s.big}>{st?.peak ?? '-'}</Text><Text style={s.small}>Peak</Text></View>
      </View>
      <Text style={s.label}>WHO IS LISTENING</Text>
      {who === null ? <Text style={s.small}>Loading...</Text> : who.length === 0 ? <Text style={s.small}>Nobody right now.</Text> : null}
      {(who ?? []).map((l, i) => (
        <View key={i} style={[s.card, { borderWidth: 1, borderColor: l.you ? C.cy : l.device === 'Robot' ? C.mute : C.pu }]}>
          <View style={s.between}>
            <Text style={[s.now, { fontSize: 18 }]}>{l.you ? 'YOU' : l.device === 'Robot' ? 'Bot, not a person' : `Listener ${i + 1}`}</Text>
            <Text style={[s.small, { color: C.cy }]}>{l.minutes} min</Text>
          </View>
          {l.place ? <Text style={[s.small, { color: C.ink }]}>Place: {l.place}</Text> : null}
          {l.network ? <Text style={s.small}>Network: {l.network}</Text> : null}
          {l.device ? <Text style={s.small}>Device: {l.device}</Text> : null}
          {l.player ? <Text style={s.small}>Player: {l.player}</Text> : null}
          {l.ip ? <Text style={s.small}>Address: {l.ip}</Text> : null}
        </View>
      ))}
    </ScrollView>
  );
}

function MusicPage({ q, onAsk }: { q: Slot[]; onAsk: () => void }) {
  const [pg, setPg] = useState(0);
  const per = 7;
  const rows = q.slice(pg * per, pg * per + per);
  const pages = Math.max(1, Math.ceil(q.length / per));
  return (
    <ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
      <Head title="Music" sub={`${playing().length} songs: ${playing().filter((x) => x[2] === 'AF').length} Afrikaans, ${playing().filter((x) => x[2] !== 'AF').length} English, plus the boer music. Surf Hour every day 06:00 to 07:00. Braaityd Friday and Saturday 18:00 to 19:00.`} />
      <View style={s.card}>
        <View style={s.between}>
          <Text style={s.label}>RECENTLY PLAYED</Text>
          <Text style={s.small}>Page {pg + 1} of {pages}</Text>
        </View>
        {rows.map((it, i) => <Row key={`${pg}-${i}`} it={it} now={pg === 0 && i === 0} />)}
        <View style={s.between}>
          <Btn label="Newer" icon="chevron-left" onPress={() => setPg(Math.max(0, pg - 1))} />
          <Btn label="Older" icon="chevron-right" onPress={() => setPg(Math.min(pages - 1, pg + 1))} />
        </View>
      </View>
      <View style={{ gap: 10 }}>
        <Btn cy icon="message-arrow-right" label="Ask Claude to change the order" onPress={onAsk} />
        <Btn icon="upload" label="Song library on the station" onPress={() => Linking.openURL(PANEL_LIBRARY)} />
      </View>
      <NewSong />
    </ScrollView>
  );
}

const MB = (b?: number | null) => (b ? `${(b / 1048576).toFixed(1)} MB` : '');
const TAIL = /[\s\-\u2013(\[]*(re-?mix(es|ed)?|re-?master(ed)?|re-?mastered version|remaster version)[\s)\]]*$/i;
const cleanName = (n: string) => {
  let x = n.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim(), prev = '';
  while (x !== prev) { prev = x; x = x.replace(TAIL, '').trim(); } // drop Remix / Remaster tails in any order
  return x;
};

function NewSong() {
  const [file, setFile] = useState<{ uri: string; alt?: string; name: string; size?: number | null; mimeType?: string | null } | null>(null);
  const [phone, setPhone] = useState<MediaLibrary.Asset[] | null>(null);
  const [find, setFind] = useState('');
  const [title, setTitle] = useState('');
  const [lang, setLang] = useState<'AF' | 'EN'>('AF');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [list, setList] = useState<Upload[]>([]);
  const refresh = useCallback(() => { listUploads().then(setList).catch(() => undefined); }, []);
  useEffect(() => { refresh(); }, [refresh]);
  // Songs saved on the phone itself (Downloads, Music, Suno), newest first.
  const showPhone = async () => {
    setMsg('');
    const p = await MediaLibrary.requestPermissionsAsync(false, ['audio']);
    if (!p.granted) { setMsg('Allow MOXX Control to see the music on this phone, then try again.'); return; }
    const r = await MediaLibrary.getAssetsAsync({ mediaType: MediaLibrary.MediaType.audio, sortBy: [[MediaLibrary.SortBy.modificationTime, false]], first: 300 });
    setPhone(r.assets);
    if (!r.assets.length) setMsg('No songs found on this phone. Use "Other folders" below.');
  };
  const choosePhone = (a: MediaLibrary.Asset) => {
    const ext = (a.filename.split('.').pop() || 'mp3').toLowerCase();
    setFile({ uri: `content://media/external/audio/media/${a.id}`, alt: a.uri, name: a.filename, size: null, mimeType: ext === 'wav' ? 'audio/wav' : ext === 'm4a' ? 'audio/mp4' : 'audio/mpeg' });
    setTitle(cleanName(a.filename));
    setPhone(null); setFind('');
  };
  const pick = async () => {
    setMsg('');
    const r = await DocumentPicker.getDocumentAsync({ type: ['audio/*'], copyToCacheDirectory: true, multiple: false });
    if (r.canceled || !r.assets?.length) return;
    const a = r.assets[0];
    setFile(a);
    setTitle(cleanName(a.name));
    setPhone(null);
  };
  const shown = (phone ?? []).filter((a) => !find.trim() || a.filename.toLowerCase().includes(find.trim().toLowerCase())).slice(0, 6);
  const send = async () => {
    if (!file || !title.trim()) { setMsg('Choose the song file and check its name first.'); return; }
    setBusy(true);
    setMsg(`Uploading ${MB(file.size)}...`);
    try {
      await uploadSong(file, title.trim(), lang);
      setMsg(`"${title.trim()}" is uploaded. It goes on air by itself in about 5 minutes.`);
      setFile(null); setTitle('');
      refresh();
    } catch (e) {
      const m = (e as Error).message; setMsg(/approv/i.test(m) ? 'This phone is not yet allowed to upload songs. Ask Claude to allow it.' : `Upload did not finish: ${m}. Check the signal and try again.`);
    } finally {
      setBusy(false);
    }
  };
  const waiting = list.filter((u) => ['waiting', 'converting', 'publishing'].includes(u.status));
  return (
    <View style={s.card}>
      <View style={s.between}>
        <Text style={s.label}>NEW SONG FROM YOUR PHONE</Text>
        {waiting.length ? <Text style={[s.small, { color: C.or }]}>{waiting.length} on the way</Text> : null}
      </View>
      {!file && !phone ? (
        <>
          <Btn cy icon="cellphone-sound" label="Songs on this phone" onPress={showPhone} />
          <Btn icon="folder-music" label="Other folders" onPress={pick} />
        </>
      ) : !file && phone ? (
        <>
          <TextInput style={s.field} value={find} onChangeText={setFind} placeholder="Search song name" placeholderTextColor={C.mute} />
          {shown.map((a) => (
            <Pressable key={a.id} onPress={() => choosePhone(a)} style={[s.topic, { paddingVertical: 10 }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Text style={[s.body, { flex: 1 }]} numberOfLines={1}>{cleanName(a.filename)}</Text>
                {(() => { const x = (a.filename.split('.').pop() || '').toUpperCase(); const mp3 = x === 'MP3'; return (
                  <Text style={{ color: C.cyk, backgroundColor: mp3 ? C.cy : C.or, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 2, fontSize: 13, fontWeight: '800', overflow: 'hidden' }}>{x || '?'}</Text>
                ); })()}
              </View>
              <Text style={s.small}>{new Date(a.modificationTime).toLocaleDateString('en-ZA')} · {Math.floor(a.duration / 60)}:{String(Math.round(a.duration % 60)).padStart(2, '0')}</Text>
            </Pressable>
          ))}
          <View style={s.tiles}>
            <Btn label="Back" icon="arrow-left" onPress={() => { setPhone(null); setFind(''); }} />
            <Btn label="Other folders" icon="folder-music" onPress={pick} />
          </View>
        </>
      ) : (
        <>
          <TextInput style={s.field} value={title} onChangeText={setTitle} placeholder="Song name" placeholderTextColor={C.mute} />
          <View style={s.tiles}>
            {(['AF', 'EN'] as const).map((l) => (
              <Pressable key={l} onPress={() => setLang(l)} style={[s.topic, { flex: 1, alignItems: 'center' }, lang === l && s.topicOn]}>
                <Text style={[s.topicText, lang === l && { color: C.cyk }]}>{l === 'AF' ? 'Afrikaans' : 'English'}</Text>
              </Pressable>
            ))}
          </View>
          <View style={s.tiles}>
            <Btn label="Cancel" icon="close" onPress={() => { setFile(null); setTitle(''); setMsg(''); }} />
            <Btn cy icon="cloud-upload" label={busy ? 'Uploading...' : 'Upload'} onPress={busy ? () => undefined : send} />
          </View>
        </>
      )}
      {msg ? <Text style={s.small}>{msg}</Text> : null}
      {waiting.slice(0, 2).map((u) => (
        <Text key={u.id} style={s.small} numberOfLines={1}>Going on air in a few minutes: {u.title} ({u.lang})</Text>
      ))}
    </View>
  );
}

function AudiencePage({ st, data }: { st: Stats | null; data: State | null }) {
  const days = [...(data?.traffic ?? [])].reverse();
  const max = Math.max(1, ...days.map((d) => d.peak));
  return (
    <View style={s.page}>
      <Head title="Audience" sub="Straight from the station, every 15 seconds." />
      <View style={s.tiles}>
        <View style={s.tile}><Text style={[s.big, { color: C.cy }]}>{st?.now ?? '-'}</Text><Text style={s.small}>Listening now</Text></View>
        <View style={s.tile}><Text style={s.big}>{st?.peak ?? '-'}</Text><Text style={s.small}>Peak</Text></View>
      </View>
      <Text style={s.small}>{st ? `${st.uniq} different people right now · average listen ${mmss(st.avg)}` : ' '}</Text>
      <View style={s.card}>
        <Text style={s.label}>TOP SONGS BY HEARTS</Text>
        {(data?.top ?? []).slice(0, 5).map((t, i) => (
          <View key={t.song} style={s.between}>
            <Text style={s.body} numberOfLines={1}>{i + 1}. {SONGS[t.song - 1]?.[1] ?? t.name ?? `Song ${t.song}`}</Text>
            <Text style={[s.small, { color: C.or }]}>{t.hearts} ♥</Text>
          </View>
        ))}
        {!(data?.top ?? []).length ? <Text style={s.small}>Hearts from the listening page show here.</Text> : null}
        {(data?.visits ?? []).length ? <Text style={s.small}>Today: {(data?.visits ?? []).filter((v) => v.day === (data?.visits ?? [])[0].day).map((v) => `${v.ref || 'direct'} ${v.people}`).join(' · ')}</Text> : null}
      </View>
      <View style={s.card}>
        <Text style={s.label}>PEAK PER DAY</Text>
        <View style={s.bars}>
          {days.length ? days.map((d) => (
            <View key={d.day} style={s.barCol}>
              <Text style={s.small}>{d.peak}</Text>
              <View style={[s.barV, { height: 8 + (d.peak / max) * 90 }]} />
              <Text style={s.small}>{d.day.slice(8, 10)}/{d.day.slice(5, 7)}</Text>
            </View>
          )) : <Text style={s.small}>Days show here as they are logged.</Text>}
        </View>
      </View>
      <Btn icon="chart-line" label="Hour by hour on the station" onPress={() => Linking.openURL(PANEL_STATS)} />
    </View>
  );
}

function Pending({ approval, code }: { approval: Approval | null; code: string }) {
  if (approval === 'approved') return null;
  return (
    <View style={[s.card, { borderColor: C.or }]}>
      <Text style={[s.label, { color: C.or }]}>{approval === 'offline' ? 'NO CONNECTION' : 'THIS PHONE NEEDS APPROVAL'}</Text>
      <Text style={s.body}>
        {approval === 'offline'
          ? 'Can not reach the MOXX database right now. It tries again every minute.'
          : `Tell Claude in the chat: approve MOXX phone ${code}`}
      </Text>
    </View>
  );
}

function InboxPage({ data, approval, code, topic, setTopic, reload }: {
  data: State | null; approval: Approval | null; code: string; topic: string; setTopic: (t: string) => void; reload: () => void;
}) {
  const [txt, setTxt] = useState('');
  const [msg, setMsg] = useState('');
  const [view, setView] = useState<'claude' | 'listeners'>('claude');
  const mark = async (id: number, status: string) => {
    try { await call('feedback_status', { id, status }); reload(); } catch { setMsg('Not saved. Try again.'); }
  };
  const fb = (data?.feedback ?? []).filter((f) => f.status !== 'removed');
  if (view === 'listeners') {
    return (
      <View style={s.page}>
        <View style={s.between}>
          <Head title="Listeners" sub="Comments, shoutouts, requests and notices." />
          <Pressable onPress={() => setView('claude')} style={[s.topic, s.topicOn]}><Text style={[s.topicText, { color: C.cyk }]}>To Claude</Text></Pressable>
        </View>
        <ScrollView contentContainerStyle={{ gap: 8 }}>
          {fb.slice(0, 12).map((f) => (
            <View key={f.id} style={s.card}>
              <View style={s.between}>
                <Text style={s.tag}>{f.kind}{f.song ? ` · ${SONGS[f.song - 1]?.[1] ?? f.song}` : ''}</Text>
                <Text style={[s.small, { color: f.status === 'approved' ? C.cy : C.or }]}>{f.status}</Text>
              </View>
              <Text style={s.body}>{f.name ? `${f.name}: ` : ''}{f.body}</Text>
              <View style={s.tiles}>
                <Btn label="Approve" icon="check" onPress={() => mark(f.id, 'approved')} />
                <Btn label="Remove" icon="close" onPress={() => mark(f.id, 'removed')} />
              </View>
            </View>
          ))}
          {!fb.length ? <Text style={s.small}>Nothing from listeners yet.</Text> : null}
        </ScrollView>
      </View>
    );
  }
  const send = async () => {
    if (!txt.trim()) return;
    try {
      await call('add_inbox', { cat: topic, body: txt.trim() });
      setTxt('');
      setMsg('Sent. Claude picks it up when you say "check the app".');
      reload();
    } catch {
      setMsg('Not sent. Check the connection and try again.');
    }
  };
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={s.page}>
        <View style={s.between}>
          <Head title="Inbox" sub="Instructions and ideas for Claude." />
          <Pressable onPress={() => setView('listeners')} style={s.topic}><Text style={s.topicText}>Listeners {fb.filter((f) => f.status === 'pending').length || ''}</Text></Pressable>
        </View>
        <Pending approval={approval} code={code} />
        <View style={s.chips}>
          {TOPICS.map((t) => (
            <Pressable key={t} onPress={() => setTopic(t)} style={[s.topic, topic === t && s.topicOn]}>
              <Text style={[s.topicText, topic === t && { color: C.cyk }]}>{t}</Text>
            </Pressable>
          ))}
        </View>
        <TextInput
          style={s.input}
          multiline
          value={txt}
          onChangeText={setTxt}
          placeholder={`Your ${topic.toLowerCase()} instruction for Claude`}
          placeholderTextColor={C.mute}
        />
        <Btn cy icon="send" label="Send to Claude" onPress={send} />
        {msg ? <Text style={s.small}>{msg}</Text> : null}
        <View style={[s.card, { flex: 1 }]}>
          <Text style={s.label}>LATEST</Text>
          {(data?.inbox ?? []).slice(0, 3).map((m) => (
            <View key={m.id} style={s.msgRow}>
              <View style={s.between}>
                <Text style={s.tag}>{m.cat}</Text>
                <Text style={[s.small, { color: m.status === 'Answered' ? C.cy : C.or }]}>{m.status}</Text>
              </View>
              <Text style={s.body} numberOfLines={2}>{m.body}</Text>
              {m.reply ? <Text style={[s.small, { color: C.cy }]} numberOfLines={2}>Claude: {m.reply}</Text> : null}
            </View>
          ))}
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

function MorePage({ data, approval, newer, onLock, reload }: {
  data: State | null; approval: Approval | null; newer: string | null; onLock: () => void; reload: () => void;
}) {
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [idea, setIdea] = useState('');
  const [msg, setMsg] = useState('');
  const [up, setUp] = useState(updateStatus());
  useEffect(() => {
    if (up.state !== 'downloading') return;
    const t = setInterval(() => setUp(updateStatus()), 500);
    return () => clearInterval(t);
  }, [up.state]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (a) => {
      if (a === 'active' && updateStatus().state === 'need_permission') updateInstall();
    });
    return () => sub.remove();
  }, []);
  const addSponsor = async () => {
    if (!name.trim()) { setMsg('Type the sponsor name first.'); return; }
    try {
      await call('add_sponsor', { name: name.trim(), contact: contact.trim(), idea: idea.trim() });
      setName(''); setContact(''); setIdea('');
      setMsg('Sponsor lead saved.');
      reload();
    } catch {
      setMsg(approval === 'approved' ? 'Not saved. Try again.' : 'This phone still needs approval.');
    }
  };
  const update = () => {
    if (up.state === 'ready' || up.state === 'need_permission' || up.state === 'installing') updateInstall();
    else { updateStart(UPDATE_LIST); setUp({ ...up, state: 'downloading', progress: 0 }); }
  };
  const upLine =
    up.state === 'downloading' ? `Downloading ${up.progress}%`
    : up.state === 'need_permission' ? 'Turn on "Allow from this source", then press back.'
    : up.state === 'installing' ? 'Tap "Update" on the Android screen.'
    : up.state === 'failed' ? `Could not finish: ${up.error}`
    : newer ? `Version ${newer} is ready. You have ${BUILD}.` : `You have the latest version (${BUILD}).`;
  return (
    <ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
      <Head title="More" />
      <View style={s.card}>
        <Text style={s.label}>STATION</Text>
        <View style={s.tiles}>
          <Btn icon="power" label="Start or stop" onPress={() => Linking.openURL(PANEL_HOME)} />
          <Btn icon="share-variant" label="Share player" onPress={() => Share.share({ message: `Listen to MOXX Radio: ${PLAYER_PAGE}` })} />
        </View>
      </View>
      <View style={s.card}>
        <Text style={s.label}>SPONSOR LEAD ({data?.sponsors.length ?? 0} saved)</Text>
        <TextInput style={s.field} value={name} onChangeText={setName} placeholder="Business name" placeholderTextColor={C.mute} />
        <TextInput style={s.field} value={contact} onChangeText={setContact} placeholder="Contact person or number" placeholderTextColor={C.mute} />
        <TextInput style={s.field} value={idea} onChangeText={setIdea} placeholder="Idea, for example a weekend surf report" placeholderTextColor={C.mute} />
        <Btn icon="handshake" label="Save sponsor" onPress={addSponsor} />
        {msg ? <Text style={s.small}>{msg}</Text> : null}
      </View>
      <View style={s.card}>
        <Text style={s.label}>APP</Text>
        <Text style={s.small}>{upLine}</Text>
        <View style={s.tiles}>
          <Btn cy icon="download" label={up.state === 'downloading' ? `${up.progress}%` : 'Update'} onPress={update} />
          <Btn icon="lock" label="Lock now" onPress={onLock} />
        </View>
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  app: { flex: 1, backgroundColor: C.bg },
  page: { flexGrow: 1, padding: 16, gap: 12 },
  update: { flexDirection: 'row', gap: 8, alignItems: 'center', backgroundColor: C.cy, paddingVertical: 8, paddingHorizontal: 14 },
  updateText: { color: C.cyk, fontWeight: '700' },
  hero: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#1a0f2e', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: C.pu },
  heroLogo: { width: 150, height: 44 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1.5, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  chipDot: { width: 8, height: 8, borderRadius: 4 },
  chipText: { fontWeight: '800', fontSize: 12, letterSpacing: 1 },
  card: { backgroundColor: C.panel, borderWidth: 1, borderColor: C.line, borderRadius: 16, padding: 14, gap: 8 },
  label: { color: C.mute, fontSize: 12, fontWeight: '700', letterSpacing: 1.2 },
  now: { color: C.ink, fontSize: 24, fontWeight: '800' },
  bar: { height: 6, borderRadius: 3, backgroundColor: C.line, overflow: 'hidden', marginTop: 4 },
  fill: { height: 6, backgroundColor: C.cy },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  small: { color: C.mute, fontSize: 13 },
  body: { color: C.ink, fontSize: 15 },
  big: { color: C.ink, fontSize: 30, fontWeight: '800' },
  h2: { color: C.ink, fontSize: 32, fontWeight: '800' },
  tag: { color: '#d8b4ff', borderColor: C.pu, borderWidth: 1, borderRadius: 999, paddingHorizontal: 7, fontSize: 11, fontWeight: '700', overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, borderLeftWidth: 3, borderColor: C.pu, paddingLeft: 8, paddingVertical: 5 },
  rowTime: { color: C.mute, width: 42, fontSize: 13, fontWeight: '700' },
  rowName: { color: C.ink, flex: 1, fontSize: 15 },
  rowLen: { color: C.mute, fontSize: 12, width: 36, textAlign: 'right' },
  tiles: { flexDirection: 'row', gap: 12 },
  tile: { flex: 1, backgroundColor: C.panel, borderWidth: 1, borderColor: C.line, borderRadius: 16, padding: 14, alignItems: 'center' },
  bars: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-around', minHeight: 140 },
  barCol: { alignItems: 'center', gap: 4 },
  barV: { width: 24, borderRadius: 6, backgroundColor: C.pu },
  btn: { flex: 1, flexDirection: 'row', gap: 8, minHeight: 48, borderRadius: 12, borderWidth: 2, borderColor: C.pu, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  btnCy: { backgroundColor: C.cy, borderColor: C.cy },
  btnText: { color: C.ink, fontWeight: '700', fontSize: 15 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  topic: { borderWidth: 1.5, borderColor: C.pu, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  topicOn: { backgroundColor: C.cy, borderColor: C.cy },
  topicText: { color: C.ink, fontWeight: '600' },
  input: { minHeight: 90, maxHeight: 130, backgroundColor: C.panel2, borderRadius: 12, borderWidth: 1, borderColor: C.line, color: C.ink, padding: 12, fontSize: 16, textAlignVertical: 'top' },
  field: { backgroundColor: C.panel2, borderRadius: 12, borderWidth: 1, borderColor: C.line, color: C.ink, paddingHorizontal: 12, minHeight: 46, fontSize: 16 },
  msgRow: { borderTopWidth: 1, borderColor: C.line, paddingTop: 8, gap: 4 },
  tab: { flex: 1, alignItems: 'center', gap: 2, paddingTop: 8 },
  tabText: { color: C.mute, fontSize: 10, fontWeight: '600' },
  tabs: { flexDirection: 'row', backgroundColor: C.panel, borderTopWidth: 1, borderColor: C.line },
});
