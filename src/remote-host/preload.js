// Ponte da janela invisível do acesso pelo celular (host.js) com o processo principal.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('remoteHost', {
  onConfig: (cb) => ipcRenderer.on('rh:config', (_e, config) => cb(config)),
  onSend: (cb) => ipcRenderer.on('rh:send', (_e, key, text) => cb(key, text)),
  onDrop: (cb) => ipcRenderer.on('rh:drop', (_e, key) => cb(key)),
  ready: () => ipcRenderer.send('rh:ready'),
  status: (status) => ipcRenderer.send('rh:status', status),
  open: (key, fps) => ipcRenderer.send('rh:open', key, fps),
  message: (key, text) => ipcRenderer.send('rh:message', key, text),
  close: (key) => ipcRenderer.send('rh:close', key),
});
