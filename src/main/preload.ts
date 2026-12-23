import { contextBridge, ipcRenderer, webUtils } from 'electron';

const call = async (channel: string, ...args: unknown[]) => {
  const r = await ipcRenderer.invoke(channel, ...args);
  // a plain object: Electron drops extra fields such as `code` from real Errors here
  if (!r.ok) throw { message: r.error, code: r.code, info: r.info };
  return r.value;
};

contextBridge.exposeInMainWorld('pd', {
  call,
  /** where a file dropped on the window is */
  pathOf: (file: File) => webUtils.getPathForFile(file),
  on: (channel: 'drives' | 'drive-lost' | 'view:closed' | 'phone-state' | 'engine-progress' | 'quitting' | 'imports' | 'imported' | 'upload-list' | 'viewer-theme' | 'gallery-progress' | 'adding' | 'adding-scan' | 'added' | 'automatic' | 'helper' | 'view:left', fn: (...a: unknown[]) => void) =>
    ipcRenderer.on(channel, (_e, ...a) => fn(...a)),
});
