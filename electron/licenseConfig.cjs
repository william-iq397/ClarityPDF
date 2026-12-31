'use strict';

/**
 * Embedded Ed25519 PUBLIC KEY (SPKI DER encoded as Base64) used by the desktop app
 * to verify perpetual `.claritylic` license files completely offline.
 *
 * IMPORTANT:
 * - Paste ONLY the PUBLIC key generated from `/admin` here before building installers.
 * - NEVER put your private signing key in this file or anywhere inside `electron/` or `src/`.
 * - Keep the private key safely backed up outside the repository.
 */
const EMBEDDED_LICENSE_PUBLIC_KEY_SPKI_BASE64 = 'MCowBQYDK2VwAyEAplsuCi02ns1+tbjlAdVHpiT7FKcyg3qiLBPePu4Vh48=';

module.exports = {
  EMBEDDED_LICENSE_PUBLIC_KEY_SPKI_BASE64,
};
