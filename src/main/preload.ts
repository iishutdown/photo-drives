import { contextBridge, ipcRenderer } from 'electron';

const call = async (channel: string, ...args: unknown[]) => {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (!r.ok) throw Object.assign(new Error(r.error), { code: r.code });
  return r.value;
};

contextBridge.exposeInMainWorld('pd', {
  call,
  on: (channel: 'drives' | 'drive-lost' | 'view:closed' | 'phone-state', fn: (...a: unknown[]) => void) =>
    ipcRenderer.on(channel, (_e, ...a) => fn(...a)),
});
