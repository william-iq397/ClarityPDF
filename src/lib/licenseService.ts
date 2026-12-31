import type { LicenseFile, LicensePayload, LicenseStatus } from '../types/desktop';

export const LICENSE_FORMAT = 'claritypdf-license-v1' as const;
export const LICENSE_ALGORITHM = 'Ed25519' as const;

export interface LicenseKeyPairBase64 {
  publicKeySpkiBase64: string;
  privateKeyPkcs8Base64: string;
  createdAt: string;
}

export interface IssuedLicenseRecord {
  licenseId: string;
  licensee: string;
  contact: string;
  seatLabel: string;
  notes: string;
  issuedAt: string;
  fileName: string;
}

const ISSUED_HISTORY_STORAGE_KEY = 'claritypdf_admin_issued_licenses_v1';

/**
 * Byte-for-byte identical canonical JSON serializer matching `electron/licenseVerify.cjs`.
 */
export function canonicalizeLicensePayload(payload: Partial<LicensePayload>): string {
  return JSON.stringify({
    app: String(payload.app ?? ''),
    version: Number(payload.version ?? 1),
    licenseId: String(payload.licenseId ?? ''),
    licensee: String(payload.licensee ?? ''),
    contact: String(payload.contact ?? ''),
    seatLabel: String(payload.seatLabel ?? ''),
    notes: String(payload.notes ?? ''),
    issuedAt: String(payload.issuedAt ?? ''),
    expires: null,
    type: 'perpetual',
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64.trim());
  const buf = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function generateLicenseId(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const rand = new Uint8Array(8);
  crypto.getRandomValues(rand);
  const a = Array.from(rand.slice(0, 4), (n) => chars[n % chars.length]).join('');
  const b = Array.from(rand.slice(4, 8), (n) => chars[n % chars.length]).join('');
  return `CLP-${a}-${b}`;
}

export function buildPerpetualPayload(input: {
  licensee: string;
  contact?: string;
  seatLabel?: string;
  notes?: string;
  licenseId?: string;
}): LicensePayload {
  return {
    app: 'ClarityPDF',
    version: 1,
    licenseId: (input.licenseId || generateLicenseId()).trim(),
    licensee: input.licensee.trim(),
    contact: (input.contact || '').trim(),
    seatLabel: (input.seatLabel || '').trim(),
    notes: (input.notes || '').trim(),
    issuedAt: new Date().toISOString(),
    expires: null,
    type: 'perpetual',
  };
}

export function supportsWebCryptoEd25519(): boolean {
  return typeof crypto !== 'undefined' && typeof crypto.subtle !== 'undefined';
}

export async function generateEd25519KeyPair(): Promise<LicenseKeyPairBase64> {
  const keyPair = (await crypto.subtle.generateKey(
    { name: 'Ed25519' } as AlgorithmIdentifier,
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;

  const spki = await crypto.subtle.exportKey('spki', keyPair.publicKey);
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);

  return {
    publicKeySpkiBase64: bytesToBase64(new Uint8Array(spki)),
    privateKeyPkcs8Base64: bytesToBase64(new Uint8Array(pkcs8)),
    createdAt: new Date().toISOString(),
  };
}

export async function signLicensePayload(
  payload: LicensePayload,
  privateKeyPkcs8Base64: string,
): Promise<LicenseFile> {
  const pkcs8Bytes = base64ToBytes(privateKeyPkcs8Base64);
  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8Bytes,
    { name: 'Ed25519' } as AlgorithmIdentifier,
    false,
    ['sign'],
  );

  const canonical = canonicalizeLicensePayload(payload);
  const encoded = new TextEncoder().encode(canonical);
  const sigBuf = await crypto.subtle.sign({ name: 'Ed25519' } as AlgorithmIdentifier, privateKey, encoded);

  return {
    format: LICENSE_FORMAT,
    algorithm: LICENSE_ALGORITHM,
    payload: {
      ...payload,
      expires: null,
      type: 'perpetual',
    },
    signature: bytesToBase64(new Uint8Array(sigBuf)),
  };
}

export async function verifyLicenseInBrowser(
  rawContent: string,
  trustedPublicKeySpkiBase64: string,
): Promise<LicenseStatus> {
  const trimmedKey = String(trustedPublicKeySpkiBase64 || '').trim();
  if (!trimmedKey) {
    return {
      valid: false,
      configured: false,
      reason: 'لم يتم ضبط المفتاح العام للترخيص بعد داخل إعدادات التطبيق.',
      license: null,
    };
  }

  let parsed: LicenseFile;
  try {
    parsed = JSON.parse(rawContent) as LicenseFile;
  } catch {
    return {
      valid: false,
      configured: true,
      reason: 'ملف الترخيص تالف أو غير صالح (صيغة JSON غير صحيحة).',
      license: null,
    };
  }

  if (!parsed || parsed.format !== LICENSE_FORMAT || parsed.algorithm !== LICENSE_ALGORITHM) {
    return {
      valid: false,
      configured: true,
      reason: 'صيغة ملف الترخيص غير مدعومة.',
      license: null,
    };
  }

  const p = parsed.payload;
  if (
    !p ||
    p.app !== 'ClarityPDF' ||
    p.type !== 'perpetual' ||
    p.expires !== null ||
    typeof p.licenseId !== 'string' ||
    !p.licenseId.trim() ||
    typeof p.licensee !== 'string' ||
    !p.licensee.trim()
  ) {
    return {
      valid: false,
      configured: true,
      reason: 'بيانات ملف الترخيص ناقصة أو غير صالحة.',
      license: null,
    };
  }

  if (typeof parsed.signature !== 'string' || !parsed.signature.trim()) {
    return {
      valid: false,
      configured: true,
      reason: 'التوقيع الرقمي مفقود من ملف الترخيص.',
      license: null,
    };
  }

  try {
    const publicKey = await crypto.subtle.importKey(
      'spki',
      base64ToBytes(trimmedKey),
      { name: 'Ed25519' } as AlgorithmIdentifier,
      false,
      ['verify'],
    );
    const data = new TextEncoder().encode(canonicalizeLicensePayload(p));
    const sig = base64ToBytes(parsed.signature);
    const ok = await crypto.subtle.verify({ name: 'Ed25519' } as AlgorithmIdentifier, publicKey, sig, data);

    if (!ok) {
      return {
        valid: false,
        configured: true,
        reason: 'توقيع ملف الترخيص غير مطابق أو تم تعديل الملف.',
        license: null,
      };
    }

    return {
      valid: true,
      configured: true,
      reason: null,
      license: {
        app: 'ClarityPDF',
        version: Number(p.version || 1),
        licenseId: p.licenseId,
        licensee: p.licensee,
        contact: String(p.contact || ''),
        seatLabel: String(p.seatLabel || ''),
        notes: String(p.notes || ''),
        issuedAt: String(p.issuedAt || ''),
        expires: null,
        type: 'perpetual',
      },
    };
  } catch {
    return {
      valid: false,
      configured: true,
      reason: 'تعذر التحقق من التوقيع الرقمي لملف الترخيص.',
      license: null,
    };
  }
}

export function sanitizeLicenseFileName(licensee: string, licenseId: string): string {
  const safe = licensee
    .trim()
    .replace(/[\s/\\:*?"<>|]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  return `${safe || 'ClarityPDF'}-${licenseId}.claritylic`;
}

export function downloadTextFile(content: string, fileName: string, mimeType = 'application/json;charset=utf-8'): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function loadIssuedHistory(): IssuedLicenseRecord[] {
  try {
    const raw = localStorage.getItem(ISSUED_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveIssuedHistoryRecord(record: IssuedLicenseRecord): IssuedLicenseRecord[] {
  const existing = loadIssuedHistory();
  const next = [record, ...existing.filter((r) => r.licenseId !== record.licenseId)].slice(0, 200);
  try {
    localStorage.setItem(ISSUED_HISTORY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function removeIssuedHistoryRecord(licenseId: string): IssuedLicenseRecord[] {
  const next = loadIssuedHistory().filter((r) => r.licenseId !== licenseId);
  try {
    localStorage.setItem(ISSUED_HISTORY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
  return next;
}

export function formatShortArabicDate(value: string | number): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('ar-IQ', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
