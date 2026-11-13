'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('state:get'),
  onState: (cb) => ipcRenderer.on('state', (_e, state) => cb(state)),
  refresh: () => ipcRenderer.send('refresh'),
  addAccount: (account) => ipcRenderer.invoke('account:add', account),
  removeAccount: (id) => ipcRenderer.invoke('account:remove', id),
  renameAccount: (id, name) => ipcRenderer.invoke('account:rename', id, name),
  login: (id) => ipcRenderer.send('account:login', id),
  pickFile: () => ipcRenderer.invoke('file:pick'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  resize: (width, height) => ipcRenderer.send('window:resize', width, height),
  setAccountColor: (id, color) => ipcRenderer.invoke('account:color', id, color),
  collapse: () => ipcRenderer.send('window:collapse'),
  expand: () => ipcRenderer.send('window:expand'),
  quit: () => ipcRenderer.send('app:quit'),
});
