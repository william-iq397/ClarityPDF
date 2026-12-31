import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Download,
  FileKey2,
  KeyRound,
  ShieldCheck,
  Trash2,
  Upload,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import {
  buildPerpetualPayload,
  downloadTextFile,
  formatShortArabicDate,
  generateEd25519KeyPair,
  generateLicenseId,
  loadIssuedHistory,
  removeIssuedHistoryRecord,
  sanitizeLicenseFileName,
  saveIssuedHistoryRecord,
  signLicensePayload,
  supportsWebCryptoEd25519,
  verifyLicenseInBrowser,
  type IssuedLicenseRecord,
  type LicenseKeyPairBase64,
} from '../lib/licenseService';
import type { LicenseFile, LicenseStatus } from '../types/desktop';

interface AdminLicensePageProps {
  onBackToApp: () => void;
}

export const AdminLicensePage: React.FC<AdminLicensePageProps> = ({ onBackToApp }) => {
  const keyImportRef = useRef<HTMLInputElement>(null);
  const verifyImportRef = useRef<HTMLInputElement>(null);

  const [serverSigningEnabled, setServerSigningEnabled] = useState(false);
  const [serverPublicKey, setServerPublicKey] = useState('');

  const [keyPair, setKeyPair] = useState<LicenseKeyPairBase64 | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [isGeneratingKeys, setIsGeneratingKeys] = useState(false);

  const [licensee, setLicensee] = useState('');
  const [contact, setContact] = useState('');
  const [seatLabel, setSeatLabel] = useState('');
  const [notes, setNotes] = useState('');
  const [licenseId, setLicenseId] = useState(() => generateLicenseId());
  const [isIssuing, setIsIssuing] = useState(false);
  const [issueError, setIssueError] = useState<string | null>(null);
  const [lastIssued, setLastIssued] = useState<{ fileName: string; file: LicenseFile } | null>(null);

  const [verifyPublicKeyOverride, setVerifyPublicKeyOverride] = useState('');
  const [verifyResult, setVerifyResult] = useState<LicenseStatus | null>(null);
  const [verifyFileName, setVerifyFileName] = useState<string | null>(null);

  const [history, setHistory] = useState<IssuedLicenseRecord[]>(() => loadIssuedHistory());

  useEffect(() => {
    let active = true;
    fetch('/api/license/public-key')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setServerSigningEnabled(Boolean(data.serverSigningEnabled));
        if (typeof data.publicKeySpkiBase64 === 'string') {
          setServerPublicKey(data.publicKeySpkiBase64);
        }
      })
      .catch(() => {
        // Offline / static context
      });
    return () => {
      active = false;
    };
  }, []);

  const activePublicKey = (keyPair?.publicKeySpkiBase64 || serverPublicKey || '').trim();
  const canIssue = serverSigningEnabled || Boolean(keyPair?.privateKeyPkcs8Base64);

  const handleGenerateKeys = async () => {
    setKeyError(null);
    if (!supportsWebCryptoEd25519()) {
      setKeyError('المتصفح الحالي لا يدعم التوقيع الرقمي Ed25519.');
      return;
    }
    setIsGeneratingKeys(true);
    try {
      const next = await generateEd25519KeyPair();
      setKeyPair(next);
    } catch {
      setKeyError('تعذر إنشاء زوج المفاتيح. يرجى استخدام إصدار حديث من Chrome أو Edge أو Firefox.');
    } finally {
      setIsGeneratingKeys(false);
    }
  };

  const handleDownloadKeyPairBackup = () => {
    if (!keyPair) return;
    downloadTextFile(
      JSON.stringify(
        {
          format: 'claritypdf-signing-keypair-v1',
          algorithm: 'Ed25519',
          note: 'احتفظ بهذا الملف في مكان آمن خاص بك فقط. لا تضعه داخل نسخة العملاء.',
          ...keyPair,
        },
        null,
        2,
      ),
      `claritypdf-admin-keypair-${new Date().toISOString().slice(0, 10)}.json`,
    );
  };

  const handleImportKeyPair = async (file: File | undefined) => {
    if (!file) return;
    setKeyError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (
        typeof parsed?.publicKeySpkiBase64 !== 'string' ||
        typeof parsed?.privateKeyPkcs8Base64 !== 'string' ||
        !parsed.publicKeySpkiBase64.trim() ||
        !parsed.privateKeyPkcs8Base64.trim()
      ) {
        setKeyError('ملف المفاتيح غير صالح.');
        return;
      }
      setKeyPair({
        publicKeySpkiBase64: parsed.publicKeySpkiBase64.trim(),
        privateKeyPkcs8Base64: parsed.privateKeyPkcs8Base64.trim(),
        createdAt: String(parsed.createdAt || new Date().toISOString()),
      });
    } catch {
      setKeyError('تعذر قراءة ملف المفاتيح.');
    }
  };

  const handleCopyPublicKey = async () => {
    if (!activePublicKey) return;
    try {
      await navigator.clipboard.writeText(activePublicKey);
      setCopiedKey(true);
      window.setTimeout(() => setCopiedKey(false), 1800);
    } catch {
      setCopiedKey(false);
    }
  };

  const handleIssueLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    setIssueError(null);
    setLastIssued(null);

    if (!licensee.trim()) {
      setIssueError('يرجى إدخال اسم الشركة أو العميل.');
      return;
    }

    if (!canIssue) {
      setIssueError('قم بإنشاء زوج مفاتيح أو استيراد ملف مفاتيحك أولاً لتوقيع الترخيص.');
      return;
    }

    setIsIssuing(true);
    try {
      let signedFile: LicenseFile;
      if (serverSigningEnabled && !keyPair) {
        const resp = await fetch('/api/admin/license/sign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            licenseId,
            licensee,
            contact,
            seatLabel,
            notes,
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          throw new Error(data?.error || 'تعذر توقيع ملف الترخيص.');
        }
        signedFile = data as LicenseFile;
      } else {
        const payload = buildPerpetualPayload({
          licenseId,
          licensee,
          contact,
          seatLabel,
          notes,
        });
        signedFile = await signLicensePayload(payload, keyPair!.privateKeyPkcs8Base64);
      }

      const fileName = sanitizeLicenseFileName(signedFile.payload.licensee, signedFile.payload.licenseId);
      const serialized = JSON.stringify(signedFile, null, 2);
      downloadTextFile(serialized, fileName);

      const nextHistory = saveIssuedHistoryRecord({
        licenseId: signedFile.payload.licenseId,
        licensee: signedFile.payload.licensee,
        contact: signedFile.payload.contact,
        seatLabel: signedFile.payload.seatLabel,
        notes: signedFile.payload.notes,
        issuedAt: signedFile.payload.issuedAt,
        fileName,
      });
      setHistory(nextHistory);
      setLastIssued({ fileName, file: signedFile });
      setLicenseId(generateLicenseId());
    } catch (err: any) {
      setIssueError(err?.message || 'تعذر إصدار ملف الترخيص.');
    } finally {
      setIsIssuing(false);
    }
  };

  const handleVerifyFile = async (file: File | undefined) => {
    if (!file) return;
    setVerifyFileName(file.name);
    const keyToUse = (verifyPublicKeyOverride || activePublicKey).trim();
    const content = await file.text();
    const result = await verifyLicenseInBrowser(content, keyToUse);
    setVerifyResult(result);
  };

  return (
    <div dir="rtl" className="min-h-[100dvh] bg-[#f4f5f7] text-[#111827] flex flex-col">
      <header className="h-14 px-4 sm:px-6 border-b border-[#e2e5ea] bg-white flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <img
            src={`${import.meta.env.BASE_URL}favicon.svg`}
            alt=""
            className="w-7 h-7 rounded-lg shrink-0"
          />
          <span dir="ltr" className="text-[17px] font-bold tracking-tight whitespace-nowrap shrink-0">
            ClarityPDF
          </span>
          <span className="text-[#d1d5db]" aria-hidden="true">/</span>
          <span className="text-sm font-semibold text-[#374151] whitespace-nowrap truncate">
            إصدار التراخيص الدائمة
          </span>
        </div>

        <button
          type="button"
          onClick={onBackToApp}
          className="h-9 px-3 rounded-lg border border-[#d8dde6] bg-white text-xs font-medium text-[#374151] hover:bg-[#f9fafb] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
        >
          <ArrowRight className="w-3.5 h-3.5" />
          العودة للمحرر
        </button>
      </header>

      <main className="flex-1 w-full max-w-[1060px] mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 border-b border-[#e2e5ea] pb-5">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-[#111827]">
              إدارة وإصدار ملفات الترخيص
            </h1>
            <p className="mt-1 text-sm text-[#4b5563] max-w-[60ch]">
              أنشئ ملفات ترخيص دائمة (<span dir="ltr" className="font-mono-tabular">.claritylic</span>) تعمل بدون تاريخ انتهاء وبدون تسجيل دخول. يستورد العميل الملف مرة واحدة ويستخدم التطبيق للأبد.
            </p>
          </div>
          <div className="text-xs text-[#6b7280] font-mono-tabular whitespace-nowrap shrink-0">
            صلاحية دائمة · بدون انتهاء
          </div>
        </div>

        {/* Step 1: Signing Keys */}
        <section className="rounded-xl border border-[#e2e5ea] bg-white p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-[#eef2ff] text-[#2563eb] flex items-center justify-center shrink-0">
                <KeyRound className="w-4.5 h-4.5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-[#111827]">
                  1. مفاتيح التوقيع الرقمي (Ed25519)
                </h2>
                <p className="text-xs text-[#6b7280] mt-0.5 leading-relaxed">
                  {serverSigningEnabled && !keyPair
                    ? 'مفتاح التوقيع مفعّل عبر الخادم. يمكنك إصدار ملفات الترخيص مباشرة.'
                    : keyPair
                      ? 'زوج المفاتيح جاهز في هذه الجلسة. احفظ نسخة من ملف المفاتيح خارج المشروع، والصق المفتاح العام فقط داخل التطبيق.'
                      : 'أنشئ زوج مفاتيح مرة واحدة فقط لكل منتجك، أو استورد ملف مفاتيحك المحفوظ مسبقاً.'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <input
                ref={keyImportRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  void handleImportKeyPair(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => keyImportRef.current?.click()}
                className="h-9 px-3 rounded-lg border border-[#d1d5db] bg-white text-xs font-medium text-[#374151] hover:bg-[#f9fafb] flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                استيراد مفاتيح
              </button>
              <button
                type="button"
                onClick={() => void handleGenerateKeys()}
                disabled={isGeneratingKeys}
                className="h-9 px-3.5 rounded-lg bg-[#111827] text-white text-xs font-semibold hover:bg-[#1f2937] flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
              >
                <KeyRound className="w-3.5 h-3.5" />
                {keyPair ? 'توليد زوج جديد' : 'إنشاء زوج مفاتيح جديد'}
              </button>
            </div>
          </div>

          {keyError && (
            <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{keyError}</span>
            </div>
          )}

          {activePublicKey && (
            <div className="rounded-lg border border-[#e5e7eb] bg-[#f9fafb] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#374151]">
                  المفتاح العام (يوضع داخل التطبيق: <span dir="ltr" className="font-mono-tabular">electron/licenseConfig.cjs</span> و <span dir="ltr" className="font-mono-tabular">src/lib/licenseConfig.ts</span>)
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyPublicKey()}
                  className="h-7 px-2.5 rounded-md border border-[#d1d5db] bg-white text-[11px] font-medium text-[#374151] hover:bg-[#f3f4f6] flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  {copiedKey ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                  {copiedKey ? 'تم النسخ' : 'نسخ'}
                </button>
              </div>
              <div
                dir="ltr"
                className="font-mono-tabular text-[11px] text-[#111827] bg-white border border-[#e5e7eb] rounded-md px-3 py-2 break-all select-all"
              >
                {activePublicKey}
              </div>
              {keyPair && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] text-[#6b7280]">
                    احفظ ملف المفاتيح في جهازك الشخصي فقط ولا تشاركه مع أي عميل.
                  </span>
                  <button
                    type="button"
                    onClick={handleDownloadKeyPairBackup}
                    className="h-8 px-3 rounded-lg border border-[#d1d5db] bg-white text-xs font-medium text-[#111827] hover:bg-[#f3f4f6] flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    تحميل نسخة المفاتيح الخاصة
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
          {/* Step 2: Issue Perpetual License */}
          <form
            onSubmit={(e) => void handleIssueLicense(e)}
            className="lg:col-span-3 rounded-xl border border-[#e2e5ea] bg-white p-5 sm:p-6 space-y-4"
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-[#eef2ff] text-[#2563eb] flex items-center justify-center shrink-0">
                <FileKey2 className="w-4.5 h-4.5" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[#111827]">
                  2. إصدار ملف ترخيص دائم لعميل جديد
                </h2>
                <p className="text-xs text-[#6b7280] mt-0.5">
                  لا يوجد تاريخ انتهاء ولا رموز تحقق. أرسل الملف الناتج للعميل ليقوم باستيراده داخل التطبيق.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="sm:col-span-2">
                <label htmlFor="lic-company" className="block text-xs font-medium text-[#374151] mb-1">
                  اسم الشركة أو العميل <span className="text-red-500">*</span>
                </label>
                <input
                  id="lic-company"
                  type="text"
                  required
                  value={licensee}
                  onChange={(e) => setLicensee(e.target.value)}
                  placeholder="مثال: شركة النور للتجارة العامة"
                  className="w-full h-10 rounded-lg border border-[#d1d5db] bg-[#f9fafb] px-3 text-sm focus:bg-white focus:border-[#2563eb] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="lic-id" className="block text-xs font-medium text-[#374151] mb-1">
                  رقم الترخيص
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    id="lic-id"
                    type="text"
                    dir="ltr"
                    value={licenseId}
                    onChange={(e) => setLicenseId(e.target.value)}
                    className="flex-1 min-w-0 h-10 rounded-lg border border-[#d1d5db] bg-[#f9fafb] px-3 text-xs font-mono-tabular focus:bg-white focus:border-[#2563eb] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setLicenseId(generateLicenseId())}
                    title="توليد رقم جديد"
                    className="w-10 h-10 rounded-lg border border-[#d1d5db] bg-white text-[#4b5563] hover:bg-[#f3f4f6] flex items-center justify-center shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="lic-seat" className="block text-xs font-medium text-[#374151] mb-1">
                  وصف الأجهزة / القسم (اختياري)
                </label>
                <input
                  id="lic-seat"
                  type="text"
                  value={seatLabel}
                  onChange={(e) => setSeatLabel(e.target.value)}
                  placeholder="مثال: قسم الحسابات · 5 أجهزة"
                  className="w-full h-10 rounded-lg border border-[#d1d5db] bg-[#f9fafb] px-3 text-sm focus:bg-white focus:border-[#2563eb] focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="lic-contact" className="block text-xs font-medium text-[#374151] mb-1">
                  بريد التواصل أو الهاتف (اختياري)
                </label>
                <input
                  id="lic-contact"
                  type="text"
                  dir="auto"
                  value={contact}
                  onChange={(e) => setContact(e.target.value)}
                  placeholder="info@company.com"
                  className="w-full h-10 rounded-lg border border-[#d1d5db] bg-[#f9fafb] px-3 text-sm focus:bg-white focus:border-[#2563eb] focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="lic-notes" className="block text-xs font-medium text-[#374151] mb-1">
                  ملاحظات داخلية (اختياري)
                </label>
                <textarea
                  id="lic-notes"
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="مثال: رقم الفاتورة أو العقد"
                  className="w-full rounded-lg border border-[#d1d5db] bg-[#f9fafb] px-3 py-2 text-sm focus:bg-white focus:border-[#2563eb] focus:outline-none resize-none"
                />
              </div>
            </div>

            {issueError && (
              <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{issueError}</span>
              </div>
            )}

            {lastIssued && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span className="truncate">
                    تم إصدار وتحميل <strong dir="ltr" className="font-mono-tabular">{lastIssued.fileName}</strong>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => downloadTextFile(JSON.stringify(lastIssued.file, null, 2), lastIssued.fileName)}
                  className="text-xs font-semibold text-emerald-800 hover:underline whitespace-nowrap shrink-0"
                >
                  تحميل مرة أخرى
                </button>
              </div>
            )}

            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="text-xs text-[#6b7280]">
                النوع: دائم · الصلاحية: مدى الحياة
              </span>
              <button
                type="submit"
                disabled={isIssuing || !canIssue}
                className="h-10 px-5 rounded-lg bg-[#111827] text-white text-xs font-semibold hover:bg-[#1f2937] disabled:opacity-50 flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                {isIssuing ? 'جارٍ الإصدار…' : 'إنشاء وتحميل .claritylic'}
              </button>
            </div>
          </form>

          {/* Step 3: Verify License */}
          <section className="lg:col-span-2 rounded-xl border border-[#e2e5ea] bg-white p-5 sm:p-6 space-y-4 flex flex-col">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-[#f3f4f6] text-[#374151] flex items-center justify-center shrink-0">
                <ShieldCheck className="w-4.5 h-4.5" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[#111827]">
                  3. التحقق من ملف ترخيص
                </h2>
                <p className="text-xs text-[#6b7280] mt-0.5">
                  اختبر أي ملف <span dir="ltr" className="font-mono-tabular">.claritylic</span> للتأكد من سلامة توقيعه وعدم تعديله.
                </p>
              </div>
            </div>

            <div>
              <label htmlFor="verify-key-input" className="block text-[11px] text-[#6b7280] mb-1">
                المفتاح العام المستخدم للفحص (يُستخدم المفتاح النشط افتراضياً)
              </label>
              <input
                id="verify-key-input"
                type="text"
                dir="ltr"
                value={verifyPublicKeyOverride}
                onChange={(e) => setVerifyPublicKeyOverride(e.target.value)}
                placeholder={activePublicKey ? 'يُستخدم المفتاح العام النشط أعلاه' : 'الصق المفتاح العام SPKI Base64'}
                className="w-full h-9 rounded-lg border border-[#d1d5db] bg-[#f9fafb] px-2.5 text-[11px] font-mono-tabular focus:bg-white focus:border-[#2563eb] focus:outline-none"
              />
            </div>

            <input
              ref={verifyImportRef}
              type="file"
              accept=".claritylic,.json"
              className="hidden"
              onChange={(e) => {
                void handleVerifyFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />

            <button
              type="button"
              onClick={() => verifyImportRef.current?.click()}
              className="h-24 rounded-xl border border-dashed border-[#cbd5e1] bg-[#f9fafb] hover:bg-[#f3f4f6] text-xs font-medium text-[#374151] flex flex-col items-center justify-center gap-1.5 transition-colors"
            >
              <Upload className="w-5 h-5 text-[#6b7280]" />
              <span>اختر ملف .claritylic للفحص</span>
              {verifyFileName && (
                <span dir="ltr" className="text-[11px] font-mono-tabular text-[#6b7280]">
                  {verifyFileName}
                </span>
              )}
            </button>

            {verifyResult && (
              <div
                className={`rounded-lg border px-3.5 py-3 text-xs space-y-1 ${
                  verifyResult.valid
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-red-200 bg-red-50 text-red-800'
                }`}
              >
                <div className="font-semibold flex items-center gap-1.5">
                  {verifyResult.valid ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                      ملف ترخيص سليم وموثّق
                    </>
                  ) : (
                    <>
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                      {verifyResult.reason || 'ملف غير صالح'}
                    </>
                  )}
                </div>
                {verifyResult.license && (
                  <div className="text-[11px] text-emerald-800 space-y-0.5 pt-1">
                    <div>العميل: <strong>{verifyResult.license.licensee}</strong></div>
                    <div dir="ltr" className="font-mono-tabular">
                      ID: {verifyResult.license.licenseId}
                    </div>
                    <div>الصلاحية: دائم (بدون انتهاء)</div>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>

        {/* Issued History Table */}
        <section className="rounded-xl border border-[#e2e5ea] bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-[#e2e5ea] flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#111827]">
              سجل التراخيص المُصدَرة من هذا المتصفح
            </h2>
            <span className="text-xs font-mono-tabular text-[#6b7280]">
              {history.length} ترخيص
            </span>
          </div>

          {history.length === 0 ? (
            <div className="px-5 py-10 text-center text-xs text-[#6b7280]">
              لم يتم إصدار أي ملف ترخيص بعد من هذا الجهاز.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="bg-[#f9fafb] border-b border-[#e5e7eb] text-[#6b7280]">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">الشركة / العميل</th>
                    <th className="py-2.5 px-4 font-medium">رقم الترخيص</th>
                    <th className="py-2.5 px-4 font-medium">الأجهزة</th>
                    <th className="py-2.5 px-4 font-medium">تاريخ الإصدار</th>
                    <th className="py-2.5 px-4 font-medium">المدة</th>
                    <th className="py-2.5 px-4 font-medium w-12"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f1f3f6]">
                  {history.map((item) => (
                    <tr key={item.licenseId} className="hover:bg-[#fafbfc]">
                      <td className="py-2.5 px-4 font-medium text-[#111827]">
                        {item.licensee}
                        {item.contact && (
                          <div className="text-[11px] font-normal text-[#6b7280] mt-0.5" dir="auto">
                            {item.contact}
                          </div>
                        )}
                      </td>
                      <td dir="ltr" className="py-2.5 px-4 font-mono-tabular text-[#374151] whitespace-nowrap">
                        {item.licenseId}
                      </td>
                      <td className="py-2.5 px-4 text-[#4b5563] whitespace-nowrap">
                        {item.seatLabel || '—'}
                      </td>
                      <td className="py-2.5 px-4 font-mono-tabular text-[#4b5563] whitespace-nowrap">
                        {formatShortArabicDate(item.issuedAt)}
                      </td>
                      <td className="py-2.5 px-4 text-[#111827] whitespace-nowrap">
                        دائم
                      </td>
                      <td className="py-2.5 px-4">
                        <button
                          type="button"
                          onClick={() => setHistory(removeIssuedHistoryRecord(item.licenseId))}
                          title="إزالة من السجل"
                          className="p-1.5 rounded-md text-[#9ca3af] hover:text-red-600 hover:bg-red-50 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
};
