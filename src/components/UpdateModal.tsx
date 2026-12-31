import React from 'react';
import { Download, RefreshCw, X } from 'lucide-react';
import type { UpdaterStatus } from '../types/desktop';

interface UpdateModalProps {
  status: UpdaterStatus | null;
  dismissed: boolean;
  onDownload: () => void;
  onInstallAndRestart: () => void;
  onDismiss: () => void;
}

export const UpdateModal: React.FC<UpdateModalProps> = ({
  status,
  dismissed,
  onDownload,
  onInstallAndRestart,
  onDismiss,
}) => {
  if (
    !status ||
    dismissed ||
    (status.state !== 'available' &&
      status.state !== 'downloading' &&
      status.state !== 'downloaded')
  ) {
    return null;
  }

  const isDownloaded = status.state === 'downloaded';
  const isDownloading = status.state === 'downloading';
  const progress = Math.max(0, Math.min(100, Number(status.progress ?? 0)));

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-[60] bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="تحديث جديد لـ ClarityPDF"
    >
      <div className="w-full max-w-[420px] rounded-2xl bg-white border border-[#e2e5ea] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#eceff3] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={`${import.meta.env.BASE_URL}favicon.svg`}
              alt=""
              className="w-7 h-7 rounded-lg shrink-0"
            />
            <h2 className="text-sm font-bold text-[#111827] truncate">
              {isDownloaded
                ? 'التحديث جاهز للتثبيت'
                : 'يتوفر إصدار جديد من ClarityPDF'}
            </h2>
          </div>

          <button
            type="button"
            onClick={onDismiss}
            aria-label="لاحقاً"
            className="p-1.5 rounded-lg text-[#6b7280] hover:text-[#111827] hover:bg-[#f3f4f6] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <p className="text-xs text-[#4b5563] leading-relaxed">
            {isDownloaded ? (
              <>
                تم تنزيل الإصدار{' '}
                {status.version && (
                  <strong dir="ltr" className="font-mono-tabular text-[#111827]">
                    v{status.version}
                  </strong>
                )}{' '}
                بالكامل. اضغط بالأسفل ليتم التثبيت وإعادة تشغيل التطبيق تلقائياً. ملفاتك في مجلد ClarityPDF وترخيصك لن تتأثر.
              </>
            ) : isDownloading ? (
              <>
                جارٍ تنزيل الإصدار{' '}
                {status.version && (
                  <strong dir="ltr" className="font-mono-tabular text-[#111827]">
                    v{status.version}
                  </strong>
                )}{' '}
                في الخلفية… سيعمل التثبيت فور الضغط بعد اكتمال التنزيل.
              </>
            ) : (
              <>
                يتوفر الإصدار{' '}
                {status.version && (
                  <strong dir="ltr" className="font-mono-tabular text-[#111827]">
                    v{status.version}
                  </strong>
                )}{' '}
                الآن. اضغط «تحديث الآن» لتنزيله وتثبيته مع الحفاظ على جميع ملفاتك وترخيصك.
              </>
            )}
          </p>

          {isDownloading && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[#6b7280]">
                <span>جارٍ التنزيل…</span>
                <span dir="ltr">{progress}%</span>
              </div>
              <div className="w-full h-2 rounded-full bg-[#f1f5f9] overflow-hidden">
                <div
                  className="h-full bg-[#2563eb] rounded-full transition-all duration-200"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onDismiss}
              className="h-9 px-3.5 rounded-lg border border-[#d1d5db] bg-white text-xs font-medium text-[#374151] hover:bg-[#f9fafb] whitespace-nowrap"
            >
              لاحقاً
            </button>

            {isDownloaded ? (
              <button
                type="button"
                onClick={onInstallAndRestart}
                className="h-9 px-4 rounded-lg bg-[#111827] text-white text-xs font-semibold hover:bg-[#1f2937] flex items-center gap-1.5 whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                تحديث وإعادة التشغيل
              </button>
            ) : isDownloading ? (
              <button
                type="button"
                disabled
                className="h-9 px-4 rounded-lg bg-[#111827] text-white text-xs font-semibold opacity-60 flex items-center gap-1.5 whitespace-nowrap cursor-wait"
              >
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                جارٍ التجهيز…
              </button>
            ) : (
              <button
                type="button"
                onClick={onDownload}
                className="h-9 px-4 rounded-lg bg-[#2563eb] text-white text-xs font-semibold hover:bg-[#1d4ed8] flex items-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                تحديث الآن
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
