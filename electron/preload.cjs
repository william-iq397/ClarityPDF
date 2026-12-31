'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('clarityDesktop', {
  isElectron: true,
  storage: {
    getInfo: () => ipcRenderer.invoke('storage:getInfo'),
    listRecent: () => ipcRenderer.invoke('storage:listRecent'),
    saveFile: (payload) => ipcRenderer.invoke('storage:saveFile', payload),
    openFile: (id) => ipcRenderer.invoke('storage:openFile', id),
    deleteRecent: (payload) => ipcRenderer.invoke('storage:deleteRecent', payload),
    openFolder: () => ipcRenderer.invoke('storage:openFolder'),
  },
  license: {
    getStatus: () => ipcRenderer.invoke('license:getStatus'),
    importLicense: (rawContent) => ipcRenderer.invoke('license:import', rawContent),
    clearLicense: () => ipcRenderer.invoke('license:clear'),
  },
  updater: {
    checkForUpdates: () => ipcRenderer.invoke('updater:check'),
    downloadUpdate: () => ipcRenderer.invoke('updater:download'),
    installUpdate: () => ipcRenderer.invoke('updater:install'),
    onStatus: (callback) => {
      const listener = (_event, status) => callback(status);
      ipcRenderer.on('updater:status', listener);
      return () => ipcRenderer.removeListener('updater:status', listener);
    },
  },
});
