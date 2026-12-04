'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  settings: {
    load: () => ipcRenderer.invoke('settings:load'),
    save: (patch) => ipcRenderer.invoke('settings:save', patch),
  },
  resume: {
    pick: () => ipcRenderer.invoke('resume:pick'),
    parse: (filePath) => ipcRenderer.invoke('resume:parse', filePath),
  },
  stt: {
    transcribe: (arrayBuffer) => ipcRenderer.invoke('stt:transcribe', arrayBuffer),
  },
  answer: {
    start: (payload) => ipcRenderer.invoke('answer:start', payload),
    cancel: () => ipcRenderer.invoke('answer:cancel'),
    onChunk: (cb) => ipcRenderer.on('answer:chunk', (_e, d) => cb(d)),
    onDone: (cb) => ipcRenderer.on('answer:done', (_e, d) => cb(d)),
    onError: (cb) => ipcRenderer.on('answer:error', (_e, d) => cb(d)),
  },
  test: {
    llm: () => ipcRenderer.invoke('test:llm'),
    stt: () => ipcRenderer.invoke('test:stt'),
  },
  win: {
    toggleTop: () => ipcRenderer.invoke('win:toggle-top'),
    setOpacity: (v) => ipcRenderer.invoke('win:set-opacity', v),
    minimize: () => ipcRenderer.invoke('win:minimize'),
    close: () => ipcRenderer.invoke('win:close'),
  },
  copy: (t) => ipcRenderer.invoke('app:copy', t),
  open: (u) => ipcRenderer.invoke('app:open', u),
});
