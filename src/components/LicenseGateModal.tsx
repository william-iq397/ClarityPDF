import React, { useRef, useState } from 'react';
import { AlertCircle, Check, FileKey2, Trash2, Upload, X } from 'lucide-react';
import type { LicenseStatus } from '../types/desktop';
import { formatShortArabicDate } from '../lib/licenseService';

interface LicenseGateModalProps {
  isOpen: boolean;
  blocking: boolean;
  status: LicenseStatus;
  onImportContent: (rawContent: string) => Promise<LicenseStatus>;
  onClearLicense?: () => Promise<void>;
  onClose?: () => void;
}

export const LicenseGateModal: React.FC<LicenseGateModalProps> = ({
  isOpen,
  blocking,
  status,
  onImportContent,
  onClearLicense,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setFeedbackError(null);
    setIsImporting(true);
    try {
      const content = await file.text();
      const result = await onImportContent(content);
      if (!result.valid) {
        setFeedbackError(result.reason || 'ملف الترخيص غير صالح.');
      }
    } catch {
      setFeedbackError('تعذر قراءة ملف الترخيص.');
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="تفعيل ترخيص ClarityPDF"
    >
      <div className="w-full max-w-[460px] rounded-2xl bg-white border border-[#e2e5ea] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#e5e7eb] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#eef2ff] text-[#2563eb] flex items-center justify-center shrink-0">
              <FileKey2 className="w-4 h-4" />
            </div>
            <h2 className="text-sm font-bold text-[#111827] truncate">
              ترخيص ClarityPDF الدائم
            </h2>
          </div>
          {!blocking && onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="إغلاق"
              className="p-1.5 rounded-lg text-[#6b7280] hover:text-[#111827] hover:bg-[#f3f4f6]"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="p-5 space-y-4">
          {status.valid && status.license ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-emerald-900">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                  التطبيق مفعّل بالكامل مدى الحياة
                </div>
                <div className="text-xs text-emerald-900 space-y-1 pt-1">
                  <div>
                    الجهة المرخّصة: <strong>{status.license.licensee}</strong>
                  </div>
                  <div className="font-mono-tabular">
                    رقم الترخيص: <span dir="ltr">{status.license.licenseId}</span>
                  </div>
                  {status.license.seatLabel && (
                    <div>النطاق: {status.license.seatLabel}</div>
                  )}
                  <div className="font-mono-tabular">
                    تاريخ الإصدار: {formatShortArabicDate(status.license.issuedAt)} · دائم بدون انتهاء
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                {onClearLicense && (
                  <button
                    type="button"
                    onClick={() => void onClearLicense()}
                    className="h-9 px-3 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    إزالة الترخيص
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="h-9 px-3.5 rounded-lg border border-[#d1d5db] bg-white hover:bg-[#f9fafb] text-xs font-medium text-[#374151] whitespace-nowrap mr-auto"
                >
                  استيراد ملف آخر
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-xs text-[#4b5563] leading-relaxed">
                استورد ملف الترخيص (<span dir="ltr" className="font-mono-tabular">.claritylic</span>) المرسل لشركتك مرة واحدة فقط. يعمل التطبيق محلياً مدى الحياة بدون تسجيل دخول وبدون تاريخ انتهاء.
              </p>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  void handleFile(e.dataTransfer.files?.[0]);
                }}
                onClick={() => !isImporting && fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' || e.key === ' ') && !isImporting) {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className={`rounded-xl border border-dashed px-5 py-9 text-center cursor-pointer transition-colors ${
                  isDragging
                    ? 'border-[#2563eb] bg-[#f8faff]'
                    : 'border-[#cbd5e1] bg-[#f9fafb] hover:bg-[#f3f4f6]'
                }`}
              >
                <div className="mx-auto mb-3 w-10 h-10 rounded-xl bg-white border border-[#e2e5ea] text-[#2563eb] flex items-center justify-center">
                  {isImporting ? (
                    <div className="w-4 h-4 border-2 border-[#2563eb] border-t-transparent rounded-full animate-spin" />
                  ) : (
                    <Upload className="w-5 h-5" />
                  )}
                </div>
                <p className="text-sm font-semibold text-[#111827]">
                  اسحب ملف .claritylic هنا أو انقر للاختيار
                </p>
                <p className="text-[11px] text-[#6b7280] mt-1">
                  يُحفظ الترخيص تلقائياً داخل مجلد ClarityPDF
                </p>
              </div>

              {(feedbackError || (!status.configured && status.reason)) && (
                <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700 leading-relaxed">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{feedbackError || status.reason}</span>
                </div>
              )}

              {!blocking && onClose && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={onClose}
                    className="h-9 px-4 rounded-lg border border-[#d1d5db] text-xs font-medium text-[#374151] hover:bg-[#f9fafb]"
                  >
                    إغلاق
                  </button>
                </div>
              )}
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept=".claritylic,.json"
            className="hidden"
            onChange={(e) => {
              void handleFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
      </div>
    </div>
  );
};
