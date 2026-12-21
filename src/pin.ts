import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';

// The PIN never leaves the phone. Only a salted hash is kept, in the phone's secure store.
const PIN_KEY = 'moxx.pin.hash';
const SALT_KEY = 'moxx.pin.salt';
const FP_KEY = 'moxx.fingerprint';

async function salt() {
  let s = await SecureStore.getItemAsync(SALT_KEY);
  if (!s) {
    s = Array.from(Crypto.getRandomBytes(16), (b) => b.toString(16).padStart(2, '0')).join('');
    await SecureStore.setItemAsync(SALT_KEY, s);
  }
  return s;
}
const hash = async (pin: string) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, `${await salt()}:${pin}`);

export const hasPin = async () => !!(await SecureStore.getItemAsync(PIN_KEY));
export const savePin = async (pin: string) => SecureStore.setItemAsync(PIN_KEY, await hash(pin));
export const checkPin = async (pin: string) => (await hash(pin)) === (await SecureStore.getItemAsync(PIN_KEY));
export const fingerprintOn = async () => (await SecureStore.getItemAsync(FP_KEY)) === '1';
export const setFingerprint = async (on: boolean) => SecureStore.setItemAsync(FP_KEY, on ? '1' : '0');
