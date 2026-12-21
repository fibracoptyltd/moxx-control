import { requireOptionalNativeModule } from 'expo-modules-core';

type Status = { state: string; progress: number; error: string; version: string };
type Native = { start(url: string): void; status(): Status; install(): string };
const native = requireOptionalNativeModule<Native>('MoxxUpdater');

export const updateStart = (url: string) => {
  try { native?.start(url); } catch { /* no native module */ }
};
export const updateStatus = (): Status => {
  try { return native?.status() ?? { state: 'unsupported', progress: 0, error: '', version: '' }; }
  catch { return { state: 'unsupported', progress: 0, error: '', version: '' }; }
};
export const updateInstall = () => {
  try { return native?.install() ?? 'unsupported'; } catch { return 'failed'; }
};
