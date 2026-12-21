import { useEffect, useRef, useState } from 'react';
import { AppState, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { C } from './theme';
import { checkPin, fingerprintOn, hasPin, savePin, setFingerprint } from './pin';

type Mode = 'loading' | 'new' | 'again' | 'pin' | 'offer';

// Opens MOXX Control: a 4-digit PIN, with the phone's own fingerprint sensor next to the 0.
export function Lock({ onOpen }: { onOpen: () => void }) {
  const [mode, setMode] = useState<Mode>('loading');
  const [pin, setPin] = useState('');
  const [first, setFirst] = useState('');
  const [msg, setMsg] = useState('');
  const [sub, setSub] = useState('');
  const [fp, setFp] = useState(false);
  const [wait, setWait] = useState(0);
  const fails = useRef(0);
  const asking = useRef(false);
  const fpRef = useRef(false);

  const canFinger = async () => {
    try {
      const [hw, en] = await Promise.all([LocalAuthentication.hasHardwareAsync(), LocalAuthentication.isEnrolledAsync()]);
      return hw && en;
    } catch {
      return false;
    }
  };

  const finger = async () => {
    if (asking.current) return;
    asking.current = true;
    try {
      const r = await LocalAuthentication.authenticateAsync({ promptMessage: 'Open MOXX Control', cancelLabel: 'Use PIN', disableDeviceFallback: true });
      if (r.success) onOpen();
      else setSub('Type your PIN, or tap the fingerprint to try again.');
    } catch {
      setSub('Type your PIN.');
    } finally {
      asking.current = false;
    }
  };

  useEffect(() => {
    (async () => {
      if (!(await hasPin())) {
        setMode('new');
        setMsg('Choose a 4-digit PIN');
        setSub('You use it every time you open MOXX Control.');
        return;
      }
      const on = (await fingerprintOn()) && (await canFinger());
      setFp(on);
      fpRef.current = on;
      setMode('pin');
      setMsg('Enter your PIN');
      setSub(on ? 'Or touch the fingerprint sensor.' : '');
      if (on) setTimeout(finger, 300);
    })();
    const s = AppState.addEventListener('change', (a) => {
      if (a === 'active' && fpRef.current) setTimeout(finger, 300);
    });
    return () => s.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!wait) return;
    const t = setTimeout(() => setWait(0), wait - Date.now());
    return () => clearTimeout(t);
  }, [wait]);

  useEffect(() => {
    if (pin.length < 4) return;
    const p = pin;
    const t = setTimeout(async () => {
      setPin('');
      if (mode === 'new') {
        setFirst(p);
        setMode('again');
        setMsg('Type the same PIN again');
        setSub('');
      } else if (mode === 'again') {
        if (p !== first) {
          setMode('new');
          setMsg('The PINs did not match');
          setSub('Choose a 4-digit PIN again.');
          return;
        }
        await savePin(p);
        if (await canFinger()) {
          setMode('offer');
          setMsg('Use your fingerprint?');
          setSub('Then you just touch the sensor to open the app.');
        } else onOpen();
      } else if (mode === 'pin') {
        if (wait) { setSub('Too many tries. Wait 30 seconds.'); return; }
        if (await checkPin(p)) { fails.current = 0; onOpen(); return; }
        fails.current++;
        if (fails.current >= 5) {
          fails.current = 0;
          setWait(Date.now() + 30000);
          setSub('Wrong PIN 5 times. Wait 30 seconds.');
        } else setSub('Wrong PIN. Forgot it? Tell Claude in the chat.');
      }
    }, 120);
    return () => clearTimeout(t);
  }, [pin, mode, first, wait, onOpen]);

  const press = (d: string) => setPin((v) => (v.length < 4 ? v + d : v));
  const rows = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9']];

  return (
    <View style={s.page}>
      <Image source={require('../assets/logo.png')} style={s.logo} resizeMode="contain" />
      <Text style={s.msg}>{msg}</Text>
      {mode === 'offer' ? (
        <View style={s.offer}>
          <Text style={s.sub}>{sub}</Text>
          <Pressable
            style={[s.btn, s.btnCy]}
            onPress={async () => {
              const r = await LocalAuthentication.authenticateAsync({ promptMessage: 'Turn on fingerprint', cancelLabel: 'Cancel', disableDeviceFallback: true });
              if (r.success) { await setFingerprint(true); onOpen(); }
            }}
          >
            <MaterialCommunityIcons name="fingerprint" size={24} color={C.cyk} />
            <Text style={[s.btnText, { color: C.cyk }]}>Turn on fingerprint</Text>
          </Pressable>
          <Pressable style={s.btn} onPress={async () => { await setFingerprint(false); onOpen(); }}>
            <Text style={s.btnText}>Not now</Text>
          </Pressable>
        </View>
      ) : mode === 'loading' ? null : (
        <>
          <View style={s.dots}>
            {[0, 1, 2, 3].map((i) => <View key={i} style={[s.dot, i < pin.length && s.dotOn]} />)}
          </View>
          <Text style={s.sub}>{sub}</Text>
          <View style={s.pad}>
            {rows.map((r) => (
              <View key={r[0]} style={s.row}>
                {r.map((d) => (
                  <Pressable key={d} style={({ pressed }) => [s.key, pressed && s.keyOn]} onPress={() => press(d)}>
                    <Text style={s.digit}>{d}</Text>
                  </Pressable>
                ))}
              </View>
            ))}
            <View style={s.row}>
              {fp && mode === 'pin' ? (
                <Pressable style={[s.key, s.keyIcon]} onPress={finger} accessibilityLabel="Use fingerprint">
                  <MaterialCommunityIcons name="fingerprint" size={40} color={C.cy} />
                </Pressable>
              ) : <View style={[s.key, s.keyIcon]} />}
              <Pressable style={({ pressed }) => [s.key, pressed && s.keyOn]} onPress={() => press('0')}>
                <Text style={s.digit}>0</Text>
              </Pressable>
              <Pressable style={[s.key, s.keyIcon]} onPress={() => setPin((v) => v.slice(0, -1))} accessibilityLabel="Delete">
                <MaterialCommunityIcons name="backspace-outline" size={32} color={C.cy} />
              </Pressable>
            </View>
          </View>
        </>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: C.bg, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 14 },
  logo: { width: 220, height: 64 },
  msg: { color: C.ink, fontSize: 19, fontWeight: '700', textAlign: 'center' },
  sub: { color: C.mute, fontSize: 14, textAlign: 'center', minHeight: 20, maxWidth: 300 },
  dots: { flexDirection: 'row', gap: 18 },
  dot: { width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: C.cy },
  dotOn: { backgroundColor: C.cy },
  pad: { gap: 14, marginTop: 6 },
  row: { flexDirection: 'row', gap: 18 },
  key: { width: 76, height: 76, borderRadius: 38, borderWidth: 2, borderColor: C.pu, backgroundColor: C.panel, alignItems: 'center', justifyContent: 'center' },
  keyOn: { backgroundColor: C.pu },
  keyIcon: { borderColor: 'transparent', backgroundColor: 'transparent' },
  digit: { color: C.ink, fontSize: 28, fontWeight: '600' },
  offer: { gap: 14, alignItems: 'center', width: '100%' },
  btn: { flexDirection: 'row', gap: 8, minHeight: 52, minWidth: 260, borderRadius: 14, borderWidth: 2, borderColor: C.pu, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18 },
  btnCy: { backgroundColor: C.cy, borderColor: C.cy },
  btnText: { color: C.ink, fontSize: 16, fontWeight: '700' },
});
