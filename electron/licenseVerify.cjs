'use strict';

const crypto = require('crypto');

const LICENSE_FORMAT = 'claritypdf-license-v1';
const LICENSE_ALGORITHM = 'Ed25519';

/**
 * Produces the canonical UTF-8 JSON representation that is signed and verified.
 * Must stay byte-for-byte identical with `canonicalizeLicensePayload` in `src/lib/licenseService.ts`.
 */
function canonicalizeLicensePayload(payload) {
  return JSON.stringify({
    app: String(payload?.app ?? ''),
    version: Number(payload?.version ?? 1),
    licenseId: String(payload?.licenseId ?? ''),
    licensee: String(payload?.licensee ?? ''),
    contact: String(payload?.contact ?? ''),
    seatLabel: String(payload?.seatLabel ?? ''),
    notes: String(payload?.notes ?? ''),
    issuedAt: String(payload?.issuedAt ?? ''),
    expires: null,
    type: 'perpetual',
  });
}

function spkiBase64ToKeyObject(spkiBase64) {
  const der = Buffer.from(String(spkiBase64).trim(), 'base64');
  return crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
}

/**
 * Verifies a parsed `.claritylic` file strictly against a trusted Ed25519 public key (SPKI Base64).
 * Never trusts any public key embedded inside the license file itself.
 */
function verifyLicenseContent(rawContent, trustedPublicKeySpkiBase64) {
  const trimmedKey = String(trustedPublicKeySpkiBase64 || '').trim();
  if (!trimmedKey) {
    return {
      valid: false,
      configured: false,
      reason: 'لم يتم ضبط المفتاح العام للترخيص بعد داخل إعدادات التطبيق.',
      license: null,
    };
  }

  let parsed;
  try {
    parsed = typeof rawContent === 'string' ? JSON.parse(rawContent) : rawContent;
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

  const payload = parsed.payload;
  if (
    !payload ||
    payload.app !== 'ClarityPDF' ||
    payload.type !== 'perpetual' ||
    payload.expires !== null ||
    typeof payload.licenseId !== 'string' ||
    !payload.licenseId.trim() ||
    typeof payload.licensee !== 'string' ||
    !payload.licensee.trim()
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
    const publicKey = spkiBase64ToKeyObject(trimmedKey);
    const data = Buffer.from(canonicalizeLicensePayload(payload), 'utf8');
    const signature = Buffer.from(parsed.signature.trim(), 'base64');
    const ok = crypto.verify(null, data, publicKey, signature);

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
        app: payload.app,
        version: Number(payload.version || 1),
        licenseId: payload.licenseId,
        licensee: payload.licensee,
        contact: String(payload.contact || ''),
        seatLabel: String(payload.seatLabel || ''),
        notes: String(payload.notes || ''),
        issuedAt: String(payload.issuedAt || ''),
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

module.exports = {
  LICENSE_FORMAT,
  LICENSE_ALGORITHM,
  canonicalizeLicensePayload,
  verifyLicenseContent,
};
