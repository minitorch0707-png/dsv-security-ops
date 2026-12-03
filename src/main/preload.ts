import { contextBridge, ipcRenderer } from 'electron';

// The only bridge into the renderer: one bounded call function and a navigation event.
contextBridge.exposeInMainWorld('dsv', {
  call: (method: string, params?: unknown) => ipcRenderer.invoke('dsv:api', String(method), params ?? {}),
  onNavigate: (fn: (route: string) => void) => {
    const h = (_e: unknown, route: string) => fn(String(route));
    ipcRenderer.on('dsv:navigate', h);
    return () => ipcRenderer.removeListener('dsv:navigate', h);
  },
});
