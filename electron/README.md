# ClarityPDF Desktop Packaging Guide

## 1. Install Electron build tools locally
Run these commands on your build machine (Windows or macOS):

```bash
npm install
npm install -D electron electron-builder
npm install electron-updater
```

## 2. Generate & embed your Ed25519 public key (one time)
1. Open the `/admin` page in the web app (`http://localhost:3000/admin`).
2. Click **إنشاء زوج مفاتيح جديد (Ed25519)**.
3. **Download & store the private key safely** outside this repository (never commit or ship it inside the installer!).
4. Paste the generated **Public Key (SPKI Base64)** into BOTH files:
   - `electron/licenseConfig.cjs` → `EMBEDDED_LICENSE_PUBLIC_KEY_SPKI_BASE64`
   - `src/lib/licenseConfig.ts` → `EMBEDDED_LICENSE_PUBLIC_KEY_SPKI_BASE64`

Now every `.claritylic` file you issue in `/admin` works forever offline with zero expiration, zero login, and zero tokens.

## 3. Run in Electron dev mode
```bash
npm run electron:dev
```
(Start the Vite server on port 3000 first if you want live reload, or build static files first via `npm run electron:build`.)

## 4. Build installers for customers
```bash
# Unpacked preview
npm run electron:pack

# Windows installer (.exe) / macOS (.dmg)
npm run electron:build
```
Outputs are created in `release/`.

## 5. Automatic app updates
1. Edit `electron-builder.yml` under `publish:` with your GitHub org/repo (or change `provider: generic` to your HTTPS update server).
2. Bump `"version"` in `package.json` for each new release (e.g. `1.0.1`).
3. Run `npm run electron:build -- --publish always` with `GH_TOKEN` set.
4. Existing customer installs automatically check for updates from **التحديثات** and install cleanly while keeping `Documents/ClarityPDF/` and their license intact.

## 6. Local company data directory
On first launch, ClarityPDF automatically creates:
- Windows: `C:\Users\<User>\Documents\ClarityPDF\`
- macOS: `~/Documents/ClarityPDF/`
  - `files/` — physical saved PDFs
  - `db.json` — local recent-files index
  - `license.claritylic` — imported perpetual license
