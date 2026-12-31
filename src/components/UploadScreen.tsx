import React, { useRef, useState } from 'react';
import {
  FileUp,
  FileText,
  AlertCircle,
  BookOpen,
  FolderOpen,
  Trash2,
  FileKey2,
  RefreshCw,
  Download,
} from 'lucide-react';
import { isSupportedDocumentFile } from '../lib/documentScanner';
import type { LicenseStatus, RecentFileEntry, StorageInfo, UpdaterStatus } from '../types/desktop';
import { formatFileSize, formatShortArabicDate } from '../lib/licenseService';

interface UploadScreenProps {
  onSelectFile: (file: File) => void;
  isLoading: boolean;
  error: string | null;
  recentFiles: RecentFileEntry[];
  storageInfo: StorageInfo | null;
  licenseStatus: LicenseStatus | null;
  updaterStatus: UpdaterStatus | null;
  onOpenRecent: (id: string) => void;
  onDeleteRecent: (id: string) => void;
  onOpenClarityFolder: () => void;
  onOpenTutorial: () => void;
  onOpenLicenseModal: () => void;
  onCheckUpdates: () => void;
  onDownloadUpdate: () => void;
  onInstallUpdate: () => void;
}

export const UploadScreen: React.FC<UploadScreenProps> = ({
  onSelectFile,
  isLoading,
  error,
  recentFiles,
  storageInfo,
  licenseStatus,
  updaterStatus,
  onOpenRecent,
  onDeleteRecent,
  onOpenClarityFolder,
  onOpenTutorial,
  onOpenLicenseModal,
  onCheckUpdates,
  onDownloadUpdate,
  onInstallUpdate,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const handleFile = (file: File | undefined) => {
    if (!file) return;
    if (!isSupportedDocumentFile(file)) {
      setLocalError('يرجى اختيار ملف PDF أو صورة بصيغة (JPG / PNG / WebP).');
      return;
    }
    setLocalError(null);
    onSelectFile(file);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    handleFile(file);
  };

  const activeError = localError || error;
  const appVersion = storageInfo?.appVersion || '1.0.0';

  return (
    <div dir="rtl" className="min-h-[100dvh] flex flex-col bg-[#f4f5f7] text-[#111827]">
      <header className="h-14 px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-3 border-b border-[#e2e5ea] bg-white shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <img
            src={`${import.meta.env.BASE_URL}favicon.svg`}
            alt=""
            className="w-7 h-7 rounded-lg shrink-0"
          />
          <span dir="ltr" className="text-[16px] sm:text-[17px] font-bold tracking-tight text-[#111827] whitespace-nowrap shrink-0">
            ClarityPDF
          </span>
          <span dir="ltr" className="hidden sm:inline text-xs font-mono-tabular text-[#9ca3af] whitespace-nowrap shrink-0">
            v{appVersion}
          </span>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenTutorial}
            className="h-8 sm:h-9 px-2.5 sm:px-3 rounded-lg border border-[#d8dde6] bg-white text-xs font-medium text-[#374151] hover:bg-[#f9fafb] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <BookOpen className="w-3.5 h-3.5 text-[#2563eb]" />
            <span>الدليل الكامل</span>
          </button>

          <button
            type="button"
            onClick={onOpenLicenseModal}
            className="h-8 sm:h-9 px-2.5 sm:px-3 rounded-lg border border-[#d8dde6] bg-white text-xs font-medium text-[#374151] hover:bg-[#f9fafb] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <FileKey2 className="w-3.5 h-3.5 text-[#4b5563]" />
            <span className="hidden sm:inline">
              {licenseStatus?.valid ? 'مرخّص' : 'الترخيص'}
            </span>
          </button>

          <button
            type="button"
            onClick={onCheckUpdates}
            disabled={updaterStatus?.state === 'checking' || updaterStatus?.state === 'downloading'}
            className="h-8 sm:h-9 px-2.5 sm:px-3 rounded-lg border border-[#d8dde6] bg-white text-xs font-medium text-[#374151] hover:bg-[#f9fafb] flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60 transition-colors"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-[#4b5563] ${
                updaterStatus?.state === 'checking' ? 'animate-spin' : ''
              }`}
            />
            <span className="hidden md:inline">التحديثات</span>
          </button>
        </div>
      </header>

      {/* Updater notification bar (shown only when active) */}
      {updaterStatus && updaterStatus.state !== 'idle' && (
        <div className="bg-[#f8faff] border-b border-[#dbeafe] px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[#1e3a8a]">
          <span>{updaterStatus.message}</span>
          <div className="flex items-center gap-2 shrink-0">
            {updaterStatus.state === 'available' && (
              <button
                type="button"
                onClick={onDownloadUpdate}
                className="h-7 px-3 rounded-md bg-[#2563eb] text-white text-[11px] font-semibold hover:bg-[#1d4ed8] flex items-center gap-1 whitespace-nowrap"
              >
                <Download className="w-3 h-3" />
                تنزيل التحديث
              </button>
            )}
            {updaterStatus.state === 'downloaded' && (
              <button
                type="button"
                onClick={onInstallUpdate}
                className="h-7 px-3 rounded-md bg-[#111827] text-white text-[11px] font-semibold hover:bg-[#1f2937] whitespace-nowrap"
              >
                إعادة التشغيل والتثبيت
              </button>
            )}
          </div>
        </div>
      )}

      <main className="flex-1 flex flex-col items-center px-4 py-8 sm:px-6 sm:py-12">
        <div className="w-full max-w-[680px] space-y-8">
          {/* Hero Upload */}
          <div>
            <div className="text-center mb-6 sm:mb-7">
              <h1 className="text-[clamp(1.45rem,4vw,2.2rem)] font-bold tracking-tight text-[#111827] leading-[1.3] mb-2.5 [text-wrap:balance]">
                عدّل أي ملف PDF أو صورة مع الحفاظ على شكلها الأصلي
              </h1>
              <p className="text-sm sm:text-[15px] text-[#4b5563] leading-relaxed max-w-[50ch] mx-auto">
                ارفع ملف PDF أو صورة مباشرة. يتم تحويل الصور غير الممسوحة ضوئياً إلى PDF تلقائياً مع تحسين الإضاءة ومطابقة الخط ولون الحبر داخل جهازك.
              </p>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={onDrop}
              onClick={() => !isLoading && inputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && !isLoading) {
                  e.preventDefault();
                  inputRef.current?.click();
                }
              }}
              aria-label="رفع ملف PDF أو صورة"
              className={`group rounded-2xl border bg-white px-5 py-9 sm:px-8 sm:py-12 text-center transition-all duration-150 ${
                isDragging
                  ? 'border-[#2563eb] ring-4 ring-[#2563eb]/10 bg-[#f8faff]'
                  : 'border-[#d8dde6] hover:border-[#94a3b8]'
              } ${isLoading ? 'opacity-75 cursor-wait' : 'cursor-pointer'}`}
            >
              <input
                ref={inputRef}
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => {
                  handleFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />

              <div className="mx-auto mb-4 w-12 h-12 rounded-xl bg-[#eef2ff] text-[#2563eb] flex items-center justify-center transition-transform duration-150 group-hover:-translate-y-0.5">
                {isLoading ? (
                  <div className="w-5 h-5 border-2 border-[#2563eb] border-t-transparent rounded-full animate-spin" />
                ) : (
                  <FileUp className="w-6 h-6" strokeWidth={1.8} />
                )}
              </div>

              <p className="text-[15px] font-semibold text-[#111827] mb-1.5">
                {isLoading ? 'جارٍ تجهيز الملف…' : 'اسحب ملف PDF أو صورة وأفلتها هنا، أو انقر للاختيار'}
              </p>
              <p className="text-xs text-[#6b7280]">
                يدعم PDF وصور JPG / PNG / WebP · تحسين تلقائي للصور غير الممسوحة
              </p>

              {!isLoading && (
                <div className="mt-5">
                  <span className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#111827] text-white text-sm font-medium group-hover:bg-[#1f2937] transition-colors">
                    <FileText className="w-4 h-4" />
                    اختيار ملف PDF أو صورة
                  </span>
                </div>
              )}
            </div>

            {activeError && (
              <div className="mt-4 flex items-center gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{activeError}</span>
              </div>
            )}

            <div className="mt-5 flex items-center justify-center gap-3 text-xs text-[#6b7280] flex-wrap">
              <span>تحويل الصور تلقائياً</span>
              <span aria-hidden="true">·</span>
              <span>العربية والإنجليزية</span>
              <span aria-hidden="true">·</span>
              <span>تخزين محلي داخل Documents/ClarityPDF</span>
              {licenseStatus?.valid && licenseStatus.license && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#374151] font-medium">
                    مرخّص لـ {licenseStatus.license.licensee}
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Recent Files in Documents/ClarityPDF */}
          <section className="rounded-2xl border border-[#e2e5ea] bg-white overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-[#eceff3] flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-[#111827]">
                  الملفات الأخيرة
                </h2>
                <p dir="ltr" className="text-[11px] font-mono-tabular text-[#6b7280] truncate text-right">
                  {storageInfo?.clarityDir || 'Documents/ClarityPDF'}
                </p>
              </div>
              {storageInfo?.isElectron && (
                <button
                  type="button"
                  onClick={onOpenClarityFolder}
                  className="h-8 px-3 rounded-lg border border-[#d8dde6] bg-white text-xs font-medium text-[#374151] hover:bg-[#f9fafb] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  فتح المجلد
                </button>
              )}
            </div>

            {recentFiles.length === 0 ? (
              <div className="px-5 py-8 text-center text-xs text-[#6b7280]">
                لا توجد ملفات محفوظة في مجلد ClarityPDF بعد. عند فتح أو تصدير أي ملف ستظهر نسخته هنا للوصول السريع.
              </div>
            ) : (
              <div className="divide-y divide-[#f1f3f6]">
                {recentFiles.map((item) => (
                  <div
                    key={item.id}
                    className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3 hover:bg-[#fafbfc] transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenRecent(item.id)}
                      className="flex items-center gap-3 min-w-0 flex-1 text-right"
                    >
                      <div className="w-9 h-11 rounded border border-[#e5e7eb] bg-[#f9fafb] overflow-hidden flex items-center justify-center shrink-0">
                        {item.thumbnailDataUrl ? (
                          <img
                            src={item.thumbnailDataUrl}
                            alt={item.fileName}
                            className="w-full h-full object-contain bg-white"
                          />
                        ) : (
                          <FileText className="w-4 h-4 text-[#9ca3af]" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div dir="auto" className="text-xs font-semibold text-[#111827] truncate">
                          {item.fileName}
                        </div>
                        <div className="mt-0.5 text-[11px] font-mono-tabular text-[#6b7280] flex items-center gap-1.5 flex-wrap">
                          <span>{item.pageCount} {item.pageCount === 1 ? 'صفحة' : 'صفحات'}</span>
                          <span aria-hidden="true">·</span>
                          <span dir="ltr">{formatFileSize(item.sizeBytes)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatShortArabicDate(item.updatedAt)}</span>
                          {item.editedCount > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-[#2563eb]">{item.editedCount} تعديل</span>
                            </>
                          )}
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => onDeleteRecent(item.id)}
                      title="إزالة من الملفات الأخيرة"
                      aria-label={`إزالة ${item.fileName}`}
                      className="p-2 rounded-lg text-[#9ca3af] hover:text-red-600 hover:bg-red-50 transition-colors shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
};
