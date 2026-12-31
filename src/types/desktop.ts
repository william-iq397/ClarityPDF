export interface RecentFileEntry {
  id: string;
  fileName: string;
  storedFileName?: string;
  savedPath?: string;
  sizeBytes: number;
  pageCount: number;
  editedCount: number;
  updatedAt: number;
  thumbnailDataUrl?: string;
}

export interface StorageInfo {
  isElectron: boolean;
  appVersion: string;
  clarityDir: string;
  filesDir: string;
  platform: string;
}

export interface LicensePayload {
  app: 'ClarityPDF';
  version: number;
  licenseId: string;
  licensee: string;
  contact: string;
  seatLabel: string;
  notes: string;
  issuedAt: string;
  expires: null;
  type: 'perpetual';
}

export interface LicenseFile {
  format: 'claritypdf-license-v1';
  algorithm: 'Ed25519';
  payload: LicensePayload;
  signature: string;
}

export interface LicenseStatus {
  valid: boolean;
  configured: boolean;
  reason: string | null;
  license: LicensePayload | null;
  storedPath?: string;
}

export type UpdaterState =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up-to-date'
  | 'downloading'
  | 'downloaded'
  | 'dev'
  | 'error';

export interface UpdaterStatus {
  state: UpdaterState;
  version?: string;
  progress?: number;
  message: string;
}

export interface SaveRecentPayload {
  id?: string;
  fileName: string;
  bytes: Uint8Array;
  pageCount: number;
  editedCount: number;
  thumbnailDataUrl?: string;
}

export interface ClarityDesktopApi {
  isElectron: true;
  storage: {
    getInfo: () => Promise<StorageInfo>;
    listRecent: () => Promise<RecentFileEntry[]>;
    saveFile: (payload: SaveRecentPayload) => Promise<RecentFileEntry>;
    openFile: (id: string) => Promise<{ entry: RecentFileEntry; bytes: Uint8Array }>;
    deleteRecent: (payload: { id: string; deleteFile?: boolean } | string) => Promise<boolean>;
    openFolder: () => Promise<string>;
  };
  license: {
    getStatus: () => Promise<LicenseStatus>;
    importLicense: (rawContent: string) => Promise<LicenseStatus>;
    clearLicense: () => Promise<LicenseStatus>;
  };
  updater: {
    checkForUpdates: () => Promise<UpdaterStatus>;
    downloadUpdate: () => Promise<boolean>;
    installUpdate: () => Promise<boolean>;
    onStatus: (callback: (status: UpdaterStatus) => void) => () => void;
  };
}

declare global {
  interface Window {
    clarityDesktop?: ClarityDesktopApi;
  }
}
