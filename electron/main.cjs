'use strict';

const { app, BrowserWindow, ipcMain, nativeImage, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { verifyLicenseContent } = require('./licenseVerify.cjs');
const { EMBEDDED_LICENSE_PUBLIC_KEY_SPKI_BASE64 } = require('./licenseConfig.cjs');

let mainWindow = null;
let autoUpdater = null;

try {
  // Optional dependency when running unpacked or in dev before installing electron-updater
  ({ autoUpdater } = require('electron-updater'));
} catch {
  autoUpdater = null;
}

const isDev = !app.isPackaged;
const APP_ID = 'com.claritypdf.desktop';
const MAX_PDF_BYTES = 120 * 1024 * 1024; // 120 MB safety cap

if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
}

function getAppIconPath() {
  const fileName = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  const candidates = [
    path.join(process.resourcesPath || '', 'build', fileName),
    path.resolve(__dirname, '../build', fileName),
    path.resolve(__dirname, '../public', 'icon.png'),
  ];
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore unreadable path
    }
  }
  return path.resolve(__dirname, '../build', fileName);
}

function loadAppIcon() {
  const iconPath = getAppIconPath();
  const img = nativeImage.createFromPath(iconPath);
  return img.isEmpty() ? iconPath : img;
}

function getStoragePaths() {
  const documentsDir = app.getPath('documents');
  const clarityDir = path.resolve(documentsDir, 'ClarityPDF');
  const filesDir = path.resolve(clarityDir, 'files');
  const dbPath = path.resolve(clarityDir, 'db.json');
  const licensePath = path.resolve(clarityDir, 'license.claritylic');
  return { clarityDir, filesDir, dbPath, licensePath };
}

function ensureStorageReady() {
  const paths = getStoragePaths();
  fs.mkdirSync(paths.filesDir, { recursive: true });
  if (!fs.existsSync(paths.dbPath)) {
    fs.writeFileSync(paths.dbPath, JSON.stringify({ version: 1, recentFiles: [] }, null, 2), 'utf8');
  }
  return paths;
}

function resolveInside(baseDir, fileName) {
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, fileName);
  if (!resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error('مسار الملف خارج مجلد ClarityPDF غير مسموح به.');
  }
  return resolved;
}

function sanitizePdfFileName(rawName) {
  const base = path
    .basename(String(rawName || 'document.pdf'))
    .replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_')
    .trim()
    .slice(0, 120);
  if (!base) return `document-${Date.now()}.pdf`;
  return base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`;
}

function readDb() {
  const { dbPath } = ensureStorageReady();
  try {
    const raw = fs.readFileSync(dbPath, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      version: 1,
      recentFiles: Array.isArray(parsed?.recentFiles) ? parsed.recentFiles : [],
    };
  } catch {
    return { version: 1, recentFiles: [] };
  }
}

function writeDb(db) {
  const { dbPath } = ensureStorageReady();
  const tempPath = `${dbPath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify({ version: 1, recentFiles: db.recentFiles }, null, 2), 'utf8');
  fs.renameSync(tempPath, dbPath);
}

function sendUpdaterStatus(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('updater:status', payload);
  }
}

let isManualUpdateCheck = false;
let updateCheckTimer = null;

function setupAutoUpdater() {
  if (!autoUpdater || isDev) return;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    if (isManualUpdateCheck) {
      sendUpdaterStatus({ state: 'checking', message: 'جارٍ البحث عن تحديثات…' });
    }
  });

  autoUpdater.on('update-available', (info) => {
    isManualUpdateCheck = false;
    sendUpdaterStatus({
      state: 'available',
      version: info?.version || '',
      message: `يتوفر إصدار جديد (${info?.version || ''}).`,
    });
  });

  autoUpdater.on('update-not-available', () => {
    if (isManualUpdateCheck) {
      isManualUpdateCheck = false;
      sendUpdaterStatus({
        state: 'up-to-date',
        version: app.getVersion(),
        message: `أنت تستخدم أحدث إصدار (${app.getVersion()}).`,
      });
    }
  });

  autoUpdater.on('download-progress', (progress) => {
    sendUpdaterStatus({
      state: 'downloading',
      progress: Math.round(progress?.percent || 0),
      message: `جارٍ تنزيل التحديث… ${Math.round(progress?.percent || 0)}%`,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    isManualUpdateCheck = false;
    sendUpdaterStatus({
      state: 'downloaded',
      version: info?.version || '',
      message: `اكتمل تنزيل الإصدار (${info?.version || ''}).`,
    });
  });

  autoUpdater.on('error', () => {
    if (isManualUpdateCheck) {
      isManualUpdateCheck = false;
      sendUpdaterStatus({
        state: 'error',
        message: 'تعذر الوصول إلى خادم التحديثات حالياً.',
      });
    }
  });
}

function scheduleAutoUpdateChecks() {
  if (!autoUpdater || isDev) return;
  const runSilentCheck = () => {
    isManualUpdateCheck = false;
    void autoUpdater.checkForUpdates().catch(() => {
      // Silent background check — never disturb user if offline or unconfigured
    });
  };
  // Check shortly after launch, then every 4 hours
  setTimeout(runSilentCheck, 3500);
  if (updateCheckTimer) clearInterval(updateCheckTimer);
  updateCheckTimer = setInterval(runSilentCheck, 4 * 60 * 60 * 1000);
}

function getCurrentLicenseStatus() {
  const { licensePath } = ensureStorageReady();
  const trustedKey = process.env.CLARITY_LICENSE_PUBLIC_KEY || EMBEDDED_LICENSE_PUBLIC_KEY_SPKI_BASE64;
  if (!fs.existsSync(licensePath)) {
    return {
      valid: false,
      configured: Boolean(String(trustedKey || '').trim()),
      reason: String(trustedKey || '').trim()
        ? 'لم يتم استيراد ملف الترخيص بعد.'
        : 'لم يتم ضبط المفتاح العام للترخيص بعد داخل إعدادات التطبيق.',
      license: null,
      storedPath: licensePath,
    };
  }
  const content = fs.readFileSync(licensePath, 'utf8');
  const result = verifyLicenseContent(content, trustedKey);
  return { ...result, storedPath: licensePath };
}

function registerIpcHandlers() {
  ipcMain.handle('storage:getInfo', () => {
    const { clarityDir, filesDir } = ensureStorageReady();
    return {
      isElectron: true,
      appVersion: app.getVersion(),
      clarityDir,
      filesDir,
      platform: process.platform,
    };
  });

  ipcMain.handle('storage:listRecent', () => {
    const { filesDir } = ensureStorageReady();
    const db = readDb();
    const validEntries = db.recentFiles
      .filter((entry) => {
        if (!entry || typeof entry.storedFileName !== 'string') return false;
        try {
          const resolved = resolveInside(filesDir, path.basename(entry.storedFileName));
          return fs.existsSync(resolved);
        } catch {
          return false;
        }
      })
      .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));

    if (validEntries.length !== db.recentFiles.length) {
      writeDb({ version: 1, recentFiles: validEntries });
    }
    return validEntries;
  });

  ipcMain.handle('storage:saveFile', (_event, payload) => {
    const { filesDir } = ensureStorageReady();
    const bytes = payload?.bytes instanceof Uint8Array
      ? Buffer.from(payload.bytes)
      : payload?.bytes instanceof ArrayBuffer
        ? Buffer.from(new Uint8Array(payload.bytes))
        : null;

    if (!bytes || bytes.length === 0 || bytes.length > MAX_PDF_BYTES) {
      throw new Error('حجم ملف PDF غير صالح أو يتجاوز الحد المسموح.');
    }

    const displayName = sanitizePdfFileName(payload?.fileName);
    const id = typeof payload?.id === 'string' && /^[a-zA-Z0-9_-]{4,64}$/.test(payload.id)
      ? payload.id
      : `doc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const storedFileName = `${id}.pdf`;
    const targetPath = resolveInside(filesDir, storedFileName);

    fs.writeFileSync(targetPath, bytes);

    const db = readDb();
    const entry = {
      id,
      fileName: displayName,
      storedFileName,
      savedPath: targetPath,
      sizeBytes: bytes.length,
      pageCount: Math.max(1, Number(payload?.pageCount || 1)),
      editedCount: Math.max(0, Number(payload?.editedCount || 0)),
      updatedAt: Date.now(),
      thumbnailDataUrl:
        typeof payload?.thumbnailDataUrl === 'string' && payload.thumbnailDataUrl.startsWith('data:image/')
          ? payload.thumbnailDataUrl.slice(0, 120000)
          : undefined,
    };

    const next = [entry, ...db.recentFiles.filter((r) => r.id !== id)].slice(0, 50);
    writeDb({ version: 1, recentFiles: next });
    return entry;
  });

  ipcMain.handle('storage:openFile', (_event, id) => {
    const { filesDir } = ensureStorageReady();
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{4,64}$/.test(id)) {
      throw new Error('معرّف الملف غير صالح.');
    }
    const db = readDb();
    const entry = db.recentFiles.find((r) => r.id === id);
    if (!entry) {
      throw new Error('الملف غير موجود في السجل.');
    }
    const targetPath = resolveInside(filesDir, path.basename(entry.storedFileName));
    if (!fs.existsSync(targetPath)) {
      throw new Error('لم يتم العثور على الملف الفعلي داخل مجلد ClarityPDF.');
    }
    const data = fs.readFileSync(targetPath);

    // Update last opened timestamp
    entry.updatedAt = Date.now();
    writeDb({
      version: 1,
      recentFiles: [entry, ...db.recentFiles.filter((r) => r.id !== id)],
    });

    return {
      entry,
      bytes: new Uint8Array(data),
    };
  });

  ipcMain.handle('storage:deleteRecent', (_event, payload) => {
    const { filesDir } = ensureStorageReady();
    const id = typeof payload === 'string' ? payload : payload?.id;
    const removePhysicalFile = typeof payload === 'object' ? Boolean(payload?.deleteFile) : false;

    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{4,64}$/.test(id)) {
      return false;
    }

    const db = readDb();
    const entry = db.recentFiles.find((r) => r.id === id);
    if (entry && removePhysicalFile) {
      try {
        const targetPath = resolveInside(filesDir, path.basename(entry.storedFileName));
        if (fs.existsSync(targetPath)) {
          fs.unlinkSync(targetPath);
        }
      } catch {
        // Ignore deletion errors
      }
    }

    writeDb({
      version: 1,
      recentFiles: db.recentFiles.filter((r) => r.id !== id),
    });
    return true;
  });

  ipcMain.handle('storage:openFolder', async () => {
    const { clarityDir } = ensureStorageReady();
    await shell.openPath(clarityDir);
    return clarityDir;
  });

  ipcMain.handle('license:getStatus', () => getCurrentLicenseStatus());

  ipcMain.handle('license:import', (_event, rawContent) => {
    if (typeof rawContent !== 'string' || rawContent.length === 0 || rawContent.length > 64 * 1024) {
      return {
        valid: false,
        configured: Boolean(
          String(process.env.CLARITY_LICENSE_PUBLIC_KEY || EMBEDDED_LICENSE_PUBLIC_KEY_SPKI_BASE64).trim(),
        ),
        reason: 'ملف الترخيص غير صالح أو يتجاوز الحجم المسموح.',
        license: null,
      };
    }

    const trustedKey = process.env.CLARITY_LICENSE_PUBLIC_KEY || EMBEDDED_LICENSE_PUBLIC_KEY_SPKI_BASE64;
    const verified = verifyLicenseContent(rawContent, trustedKey);
    if (!verified.valid) {
      return verified;
    }

    const { licensePath } = ensureStorageReady();
    fs.writeFileSync(licensePath, rawContent, 'utf8');
    return { ...verified, storedPath: licensePath };
  });

  ipcMain.handle('license:clear', () => {
    const { licensePath } = ensureStorageReady();
    if (fs.existsSync(licensePath)) {
      fs.unlinkSync(licensePath);
    }
    return getCurrentLicenseStatus();
  });

  ipcMain.handle('updater:check', async () => {
    if (isDev || !autoUpdater) {
      const status = {
        state: 'dev',
        version: app.getVersion(),
        message: 'التحقق التلقائي من التحديثات يعمل بعد حزم التطبيق (Installer).',
      };
      sendUpdaterStatus(status);
      return status;
    }
    try {
      isManualUpdateCheck = true;
      await autoUpdater.checkForUpdates();
      return { state: 'checking', version: app.getVersion(), message: 'جارٍ البحث عن تحديثات…' };
    } catch {
      isManualUpdateCheck = false;
      const status = {
        state: 'error',
        version: app.getVersion(),
        message: 'تعذر الوصول إلى خادم التحديثات.',
      };
      sendUpdaterStatus(status);
      return status;
    }
  });

  ipcMain.handle('updater:download', async () => {
    if (isDev || !autoUpdater) return false;
    await autoUpdater.downloadUpdate();
    return true;
  });

  ipcMain.handle('updater:install', () => {
    if (isDev || !autoUpdater) return false;
    // isSilent=false (standard install), isForceRunAfter=true (reopen ClarityPDF automatically)
    autoUpdater.quitAndInstall(false, true);
    return true;
  });
}

function createWindow() {
  const appIcon = loadAppIcon();
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'ClarityPDF',
    icon: appIcon,
    backgroundColor: '#f4f5f7',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (process.platform !== 'darwin' && typeof mainWindow.setIcon === 'function') {
    mainWindow.setIcon(appIcon);
  }

  // Block untrusted popups and allow only safe https links externally
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl && isDev) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.resolve(__dirname, '../dist/index.html'));
  }

  mainWindow.webContents.once('did-finish-load', () => {
    scheduleAutoUpdateChecks();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  if (process.platform === 'darwin' && app.dock) {
    const dockIcon = loadAppIcon();
    if (dockIcon && typeof dockIcon !== 'string' && !dockIcon.isEmpty()) {
      app.dock.setIcon(dockIcon);
    }
  }
  ensureStorageReady();
  registerIpcHandlers();
  setupAutoUpdater();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  if (updateCheckTimer) {
    clearInterval(updateCheckTimer);
    updateCheckTimer = null;
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
