// The only things the page can ask the Windows app to do.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');
if (location.origin === 'http://localhost:4818') contextBridge.exposeInMainWorld('crateApp', {
  zoom: z => ipcRenderer.send('zoom', +z),
  mini: on => ipcRenderer.send('mini', on === true),
  state: x => ipcRenderer.send('state', { on: x.on === true, has: x.has === true }),
  on: fn => { ipcRenderer.on('do', (e, x) => fn(String(x))); }
});
