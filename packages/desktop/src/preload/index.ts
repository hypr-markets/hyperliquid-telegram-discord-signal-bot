import { contextBridge, ipcRenderer } from "electron";

/** The only bridge between the window and the app. No Node access in the window. */
contextBridge.exposeInMainWorld("hypr", {
  init: () => ipcRenderer.invoke("init"),
  saveSettings: (patch: unknown) => ipcRenderer.invoke("saveSettings", patch),
  connect: (network: string) => ipcRenderer.invoke("connect", network),
  disconnect: () => ipcRenderer.invoke("disconnect"),
  start: () => ipcRenderer.invoke("start"),
  stop: (close: boolean) => ipcRenderer.invoke("stop", close),
  resetPractice: () => ipcRenderer.invoke("resetPractice"),
  open: (url: string) => ipcRenderer.invoke("open", url),
  checkUpdate: () => ipcRenderer.invoke("checkUpdate"),
  validate: (config?: unknown) => ipcRenderer.invoke("validate", config),
  on: (event: string, cb: (payload: unknown) => void) => {
    if (!["status", "log", "connection", "settings"].includes(event)) return () => undefined;
    const fn = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on(event, fn);
    return () => ipcRenderer.removeListener(event, fn);
  },
});
