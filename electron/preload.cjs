const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("photoshootDesktop", {
  platform: process.platform,
  chooseDirectory: () => ipcRenderer.invoke("photoshoot:choose-directory")
});
