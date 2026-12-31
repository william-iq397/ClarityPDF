import type {
  LicenseStatus,
  RecentFileEntry,
  SaveRecentPayload,
  StorageInfo,
  UpdaterStatus,
} from '../types/desktop';
import { EMBEDDED_LICENSE_PUBLIC_KEY_SPKI_BASE64 } from './licenseConfig';
import { verifyLicenseInBrowser } from './licenseService';

const BROWSER_RECENT_META_KEY = 'claritypdf_recent_meta_v1';
const BROWSER_LICENSE_KEY = 'claritypdf_license_file_v1';
const IDB_NAME = 'claritypdf_local_files_v1';
const IDB_STORE = 'pdfs';

export function isElectronApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.clarityDesktop?.isElectron);
}

function openFileDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbPutBytes(id: string, bytes: Uint8Array): Promise<void> {
  const db = await openFileDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(bytes.slice().buffer, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGetBytes(id: string): Promise<Uint8Array | null> {
  const db = await openFileDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(id);
    req.onsuccess = () => {
      const res = req.result;
      if (res instanceof ArrayBuffer) resolve(new Uint8Array(res));
      else if (res instanceof Uint8Array) resolve(res);
      else resolve(null);
    };
    req.onerror = () => reject(req.error);
  });
}

async function idbDeleteBytes(id: string): Promise<void> {
  const db = await openFileDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function readBrowserRecentMeta(): RecentFileEntry[] {
  try {
    const raw = localStorage.getItem(BROWSER_RECENT_META_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeBrowserRecentMeta(entries: RecentFileEntry[]): void {
  try {
    localStorage.setItem(BROWSER_RECENT_META_KEY, JSON.stringify(entries));
  } catch {
    // Ignore quota errors
  }
}

async function getBrowserTrustedPublicKey(): Promise<string> {
  if (EMBEDDED_LICENSE_PUBLIC_KEY_SPKI_BASE64.trim()) {
    return EMBEDDED_LICENSE_PUBLIC_KEY_SPKI_BASE64.trim();
  }
  try {
    const resp = await fetch('/api/license/public-key');
    if (!resp.ok) return '';
    const data = await resp.json();
    return typeof data?.publicKeySpkiBase64 === 'string' ? data.publicKeySpkiBase64.trim() : '';
  } catch {
    return '';
  }
}

export const desktopBridge = {
  isElectron(): boolean {
    return isElectronApp();
  },

  async getStorageInfo(): Promise<StorageInfo> {
    if (window.clarityDesktop?.storage) {
      return window.clarityDesktop.storage.getInfo();
    }
    return {
      isElectron: false,
      appVersion: '1.0.0',
      clarityDir: 'Documents/ClarityPDF',
      filesDir: 'Documents/ClarityPDF/files',
      platform: 'web',
    };
  },

  async listRecent(): Promise<RecentFileEntry[]> {
    if (window.clarityDesktop?.storage) {
      return window.clarityDesktop.storage.listRecent();
    }
    return readBrowserRecentMeta().sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  },

  async saveRecentFile(payload: SaveRecentPayload): Promise<RecentFileEntry | null> {
    try {
      if (window.clarityDesktop?.storage) {
        return await window.clarityDesktop.storage.saveFile(payload);
      }
      const id = payload.id || `web_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      await idbPutBytes(id, payload.bytes);
      const entry: RecentFileEntry = {
        id,
        fileName: payload.fileName,
        sizeBytes: payload.bytes.byteLength,
        pageCount: Math.max(1, payload.pageCount || 1),
        editedCount: Math.max(0, payload.editedCount || 0),
        updatedAt: Date.now(),
        thumbnailDataUrl: payload.thumbnailDataUrl?.slice(0, 80000),
      };
      const existing = readBrowserRecentMeta().filter((r) => r.id !== id);
      writeBrowserRecentMeta([entry, ...existing].slice(0, 12));
      return entry;
    } catch {
      return null;
    }
  },

  async openRecentFile(id: string): Promise<{ entry: RecentFileEntry; bytes: Uint8Array } | null> {
    if (window.clarityDesktop?.storage) {
      return window.clarityDesktop.storage.openFile(id);
    }
    const entries = readBrowserRecentMeta();
    const entry = entries.find((r) => r.id === id);
    if (!entry) return null;
    const bytes = await idbGetBytes(id);
    if (!bytes) return null;
    const updated = { ...entry, updatedAt: Date.now() };
    writeBrowserRecentMeta([updated, ...entries.filter((r) => r.id !== id)]);
    return { entry: updated, bytes };
  },

  async deleteRecent(id: string, deleteFile = true): Promise<boolean> {
    if (window.clarityDesktop?.storage) {
      return window.clarityDesktop.storage.deleteRecent({ id, deleteFile });
    }
    try {
      if (deleteFile) await idbDeleteBytes(id);
    } catch {
      // Ignore deletion errors
    }
    writeBrowserRecentMeta(readBrowserRecentMeta().filter((r) => r.id !== id));
    return true;
  },

  async openClarityFolder(): Promise<string | null> {
    if (window.clarityDesktop?.storage) {
      return window.clarityDesktop.storage.openFolder();
    }
    return null;
  },

  async getLicenseStatus(): Promise<LicenseStatus> {
    if (window.clarityDesktop?.license) {
      return window.clarityDesktop.license.getStatus();
    }
    const trustedKey = await getBrowserTrustedPublicKey();
    const stored = (() => {
      try {
        return localStorage.getItem(BROWSER_LICENSE_KEY);
      } catch {
        return null;
      }
    })();

    if (!stored) {
      return {
        valid: false,
        configured: Boolean(trustedKey),
        reason: trustedKey
          ? 'لم يتم استيراد ملف الترخيص بعد.'
          : 'لم يتم ضبط المفتاح العام للترخيص بعد داخل إعدادات التطبيق.',
        license: null,
      };
    }

    return verifyLicenseInBrowser(stored, trustedKey);
  },

  async importLicense(rawContent: string): Promise<LicenseStatus> {
    if (window.clarityDesktop?.license) {
      return window.clarityDesktop.license.importLicense(rawContent);
    }
    const trustedKey = await getBrowserTrustedPublicKey();
    const verified = await verifyLicenseInBrowser(rawContent, trustedKey);
    if (verified.valid) {
      try {
        localStorage.setItem(BROWSER_LICENSE_KEY, rawContent);
      } catch {
        // Ignore storage errors
      }
    }
    return verified;
  },

  async clearLicense(): Promise<LicenseStatus> {
    if (window.clarityDesktop?.license) {
      return window.clarityDesktop.license.clearLicense();
    }
    try {
      localStorage.removeItem(BROWSER_LICENSE_KEY);
    } catch {
      // Ignore storage errors
    }
    return this.getLicenseStatus();
  },

  async checkForUpdates(): Promise<UpdaterStatus> {
    if (window.clarityDesktop?.updater) {
      return window.clarityDesktop.updater.checkForUpdates();
    }
    return {
      state: 'dev',
      version: '1.0.0',
      message: 'التحقق التلقائي من التحديثات متاح داخل نسخة سطح المكتب المثبتة.',
    };
  },

  async downloadUpdate(): Promise<boolean> {
    if (window.clarityDesktop?.updater) {
      return window.clarityDesktop.updater.downloadUpdate();
    }
    return false;
  },

  async installUpdate(): Promise<boolean> {
    if (window.clarityDesktop?.updater) {
      return window.clarityDesktop.updater.installUpdate();
    }
    return false;
  },

  onUpdaterStatus(callback: (status: UpdaterStatus) => void): () => void {
    if (window.clarityDesktop?.updater) {
      return window.clarityDesktop.updater.onStatus(callback);
    }
    return () => {};
  },
};
