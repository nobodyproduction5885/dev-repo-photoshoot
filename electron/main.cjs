const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { stagePortableRuntime } = require("./portable-runtime.cjs");
let mainWindow;
let connection;
let opening;

async function createWindow() {
  const root = app.getAppPath();
  process.env.PHOTOSHOOT_HOME ||= path.join(os.homedir(), ".repo-photoshoot");
  const client = await import(pathToFileURL(path.join(root, "dist-node", "authority.js")).href);
  if (await client.readAuthority()) {
    connection = await client.connectAuthority();
  } else {
    // A detached service must not use a directory that the portable launcher
    // removes when its UI process exits. Cache only this verified distribution.
    const runtime = app.isPackaged && process.env.PORTABLE_EXECUTABLE_FILE
      ? (await stagePortableRuntime({ sourceDirectory: path.dirname(process.execPath), home: process.env.PHOTOSHOOT_HOME })).directory
      : undefined;
    const serviceRoot = runtime ? path.join(runtime, "resources", "app.asar") : root;
    const resources = runtime ? path.join(runtime, "resources") : process.resourcesPath;
    const bundled = app.isPackaged ? path.join(resources, "app.asar.unpacked") : root;
    connection = await client.ensureAuthority({
      standalone: path.join(serviceRoot, "dist-node", "standalone.js"),
      executablePath: runtime ? path.join(runtime, "Repo Photoshoot.exe") : process.execPath,
      environment: {
        ELECTRON_RUN_AS_NODE: "1", PHOTOSHOOT_HOME: process.env.PHOTOSHOOT_HOME,
        PHOTOSHOOT_APP_ROOT: bundled, PHOTOSHOOT_DEMO_ROOT: path.join(bundled, "examples", "demo-repo"),
        PHOTOSHOOT_STATIC_DIR: path.join(serviceRoot, "dist"),
        PHOTOSHOOT_NATIVE_HELPER: app.isPackaged ? path.join(resources, "native", "x64", "photoshoot-wgc.exe") : path.join(root, "native", "windows", "bin", "x64", "photoshoot-wgc.exe")
      }
    });
  }
  const endpoint = connection, origin = endpoint.origin;
  const window = new BrowserWindow({ width: 1500, height: 940, minWidth: 1080, minHeight: 720, show: false, title: "Repo Photoshoot", autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true, partition: "photoshoot-studio" }
  });
  mainWindow = window;
  window.webContents.session.webRequest.onBeforeSendHeaders({ urls: [origin + "/api/*"] }, (details, callback) => {
    if (new URL(details.url).origin === origin) {
      details.requestHeaders["x-photoshoot-token"] = endpoint.token;
      details.requestHeaders["x-photoshoot-instance"] = endpoint.instanceId;
    }
    callback({ requestHeaders: details.requestHeaders });
  });
  window.webContents.on("will-navigate", (event, url) => { if (new URL(url).origin !== origin) event.preventDefault(); });
  window.webContents.setWindowOpenHandler(({ url }) => {
    const target = new URL(url);
    if (["https:", "http:"].includes(target.protocol) && target.origin !== origin) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.once("ready-to-show", () => { if (!window.isDestroyed()) window.show(); });
  window.once("closed", () => { if (mainWindow === window) mainWindow = undefined; });
  await window.loadURL(origin);
}
async function openOrFocus() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show(); mainWindow.focus(); return;
  }
  if (!opening) opening = createWindow().finally(() => { opening = undefined; });
  await opening;
}
ipcMain.handle("photoshoot:choose-directory", async (event) => {
  const owner = mainWindow;
  if (!owner || owner.isDestroyed() || event.sender !== owner.webContents || !connection) {
    throw new Error("Directory selection requires the active Photoshoot Studio window.");
  }
  let senderOrigin;
  try { senderOrigin = new URL(event.sender.getURL()).origin; }
  catch { throw new Error("Untrusted directory selection origin."); }
  if (senderOrigin !== connection.origin) throw new Error("Directory selection requires the current Photoshoot authority origin.");
  const result = await dialog.showOpenDialog(owner, { title: "Select repository root", properties: ["openDirectory", "createDirectory"] });
  if (owner.isDestroyed()) throw new Error("Studio window closed during directory selection.");
  return result.canceled ? undefined : result.filePaths[0];
});
if (!app.requestSingleInstanceLock()) app.quit();
else {
  const open = () => { void openOrFocus().catch(error => { dialog.showErrorBox("Repo Photoshoot could not connect", error.message); app.quit(); }); };
  app.on("second-instance", open);
  app.whenReady().then(() => { open(); app.on("activate", open); });
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
}
