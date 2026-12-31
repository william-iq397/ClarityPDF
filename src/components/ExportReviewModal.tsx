import React, { useState } from 'react';
import { CheckCircle2, Download, Eye, Paintbrush, Type, X } from 'lucide-react';
import type { ExportReviewItem } from '../lib/pdfEngine';

interface ExportReviewModalProps {
  isOpen: boolean;
  fileName: string;
  items: ExportReviewItem[];
  isDownloading: boolean;
  onConfirmDownload: () => void;
  onClose: () => void;
  onJumpToItem?: (pageIndex: number, blockId?: string) => void;
}

export const ExportReviewModal: React.FC<ExportReviewModalProps> = ({
  isOpen,
  fileName,
  items,
  isDownloading,
  onConfirmDownload,
  onClose,
  onJumpToItem,
}) => {
  const [zoomedItem, setZoomedItem] = useState<ExportReviewItem | null>(null);

  if (!isOpen) return null;

  const touchedPagesCount = new Set(items.map((it) => it.pageIndex)).size;

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-3 sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isDownloading) onClose();
      }}
    >
      <div className="w-full max-w-3xl max-h-[88vh] bg-white rounded-2xl border border-[#e5e8ef] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#e5e8ef] flex items-center justify-between gap-3 shrink-0 bg-[#fafbfd]">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-[#2563eb] shrink-0" />
              <h2 className="text-sm sm:text-base font-bold text-[#111827] truncate">
                مراجعة التعديلات قبل تنزيل PDF
              </h2>
            </div>
            <p className="text-xs text-[#6b7280] mt-0.5 truncate">
              {fileName} · {items.length} تعديل في {touchedPagesCount}{' '}
              {touchedPagesCount === 1 ? 'صفحة' : 'صفحات'}
            </p>
          </div>
          <button
            onClick={onClose}
            disabled={isDownloading}
            aria-label="إغلاق"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-[#6b7280] hover:bg-[#eef1f6] hover:text-[#111827] disabled:opacity-40 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body: Before & After cards for every changed item */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 bg-[#f4f6f9]">
          {items.length === 0 ? (
            <div className="bg-white rounded-xl border border-[#e5e8ef] p-6 text-center text-sm text-[#4b5563]">
              لم يتم إجراء تعديلات على المستند. يمكنك تنزيل النسخة الأصلية مباشرة.
            </div>
          ) : (
            items.map((item, idx) => (
              <div
                key={item.id}
                className="bg-white rounded-xl border border-[#e5e8ef] shadow-xs overflow-hidden"
              >
                {/* Item Meta Bar */}
                <div className="px-3.5 py-2.5 border-b border-[#eef1f6] flex flex-wrap items-center justify-between gap-2 bg-[#fafbfd]">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[11px] font-bold text-[#2563eb] bg-[#eff6ff] border border-[#bfdbfe] px-2 py-0.5 rounded-md">
                      #{idx + 1} · صفحة {item.pageIndex + 1}
                    </span>
                    {item.changeLabels.map((lbl) => (
                      <span
                        key={lbl}
                        className="text-[11px] font-medium text-[#374151] bg-[#f3f4f6] px-2 py-0.5 rounded-md flex items-center gap-1"
                      >
                        {item.kind === 'brush' ? (
                          <Paintbrush className="w-3 h-3 text-[#6b7280]" />
                        ) : (
                          <Type className="w-3 h-3 text-[#6b7280]" />
                        )}
                        {lbl}
                      </span>
                    ))}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setZoomedItem(item)}
                      className="h-7 px-2 rounded-md border border-[#e5e8ef] bg-white text-[11px] font-medium text-[#4b5563] hover:text-[#111827] hover:bg-[#f9fafb] flex items-center gap-1 transition-colors"
                    >
                      <Eye className="w-3 h-3" />
                      <span>تكبير</span>
                    </button>
                    {onJumpToItem && (
                      <button
                        type="button"
                        onClick={() => {
                          onJumpToItem(item.pageIndex, item.blockId);
                          onClose();
                        }}
                        className="h-7 px-2 rounded-md border border-[#dbeafe] bg-[#eff6ff] text-[11px] font-medium text-[#1d4ed8] hover:bg-[#dbeafe] transition-colors"
                      >
                        الانتقال للعنصر
                      </button>
                    )}
                  </div>
                </div>

                {/* Text Diff Summary (when text block) */}
                {item.kind === 'block' && (
                  <div className="px-3.5 py-2 border-b border-[#eef1f6] grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs bg-white">
                    <div className="bg-[#f9fafb] rounded-lg px-2.5 py-1.5 border border-[#eef1f6]">
                      <span className="text-[10px] font-semibold text-[#6b7280] block mb-0.5">
                        النص قبل
                      </span>
                      <p dir="auto" className="text-[#374151] break-words">
                        {item.originalText || '— (عنصر جديد) —'}
                      </p>
                    </div>
                    <div className="bg-[#f0fdf4] rounded-lg px-2.5 py-1.5 border border-[#dcfce7]">
                      <span className="text-[10px] font-semibold text-[#15803d] block mb-0.5">
                        النص بعد
                      </span>
                      <p dir="auto" className="text-[#111827] font-medium break-words">
                        {item.newText || '—'}
                      </p>
                    </div>
                  </div>
                )}

                {item.kind === 'brush' && (
                  <div className="px-3.5 py-2 border-b border-[#eef1f6] text-xs text-[#4b5563]">
                    تعديلات فرشاة المسح ({item.strokeCount ?? 1}{' '}
                    {(item.strokeCount ?? 1) === 1 ? 'ضربة' : 'ضربات'})
                  </div>
                )}

                {/* Before / After Cropped Images (matches Assistant visual grammar) */}
                <div className="grid grid-cols-2 divide-x divide-x-reverse divide-[#eef1f6] bg-[#fafbfd]">
                  <div className="p-2.5">
                    <div className="text-[11px] font-semibold text-[#6b7280] mb-1.5 text-center">
                      قبل (الأصل)
                    </div>
                    <div
                      onClick={() => setZoomedItem(item)}
                      className="rounded-lg border border-[#e5e8ef] bg-white overflow-hidden flex items-center justify-center min-h-[76px] max-h-44 cursor-zoom-in"
                    >
                      <img
                        src={item.beforeDataUrl}
                        alt={`قبل - صفحة ${item.pageIndex + 1}`}
                        className="w-full max-h-44 object-contain"
                      />
                    </div>
                  </div>
                  <div className="p-2.5">
                    <div className="text-[11px] font-semibold text-[#15803d] mb-1.5 text-center">
                      بعد (التعديل)
                    </div>
                    <div
                      onClick={() => setZoomedItem(item)}
                      className="rounded-lg border border-[#bbf7d0] bg-white overflow-hidden flex items-center justify-center min-h-[76px] max-h-44 cursor-zoom-in"
                    >
                      <img
                        src={item.afterDataUrl}
                        alt={`بعد - صفحة ${item.pageIndex + 1}`}
                        className="w-full max-h-44 object-contain"
                      />
                    </div>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#e5e8ef] bg-white flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={isDownloading}
            className="h-9 px-4 rounded-lg border border-[#d8dde6] bg-white text-xs sm:text-sm font-medium text-[#374151] hover:bg-[#f9fafb] disabled:opacity-50 transition-colors"
          >
            إلغاء والعودة للتعديل
          </button>

          <button
            type="button"
            onClick={onConfirmDownload}
            disabled={isDownloading}
            className="h-9 px-5 rounded-lg bg-[#111827] text-white text-xs sm:text-sm font-semibold hover:bg-[#1f2937] disabled:opacity-60 flex items-center gap-2 transition-colors"
          >
            {isDownloading ? (
              <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            <span>تأكيد وتنزيل PDF</span>
          </button>
        </div>
      </div>

      {/* Zoom Lightbox for inspecting fine stroke alignment */}
      {zoomedItem && (
        <div
          className="fixed inset-0 z-[60] bg-black/75 flex items-center justify-center p-4"
          onClick={() => setZoomedItem(null)}
        >
          <div
            className="w-full max-w-4xl bg-white rounded-2xl border border-[#e5e8ef] overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[#e5e8ef] flex items-center justify-between bg-[#fafbfd]">
              <span className="text-xs font-bold text-[#111827]">
                معاينة مكبّرة — صفحة {zoomedItem.pageIndex + 1}
              </span>
              <button
                type="button"
                onClick={() => setZoomedItem(null)}
                className="w-7 h-7 rounded-md flex items-center justify-center text-[#6b7280] hover:bg-[#eef1f6]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-[#e5e8ef] bg-[#f4f6f9]">
              <div className="p-4">
                <div className="text-xs font-semibold text-[#6b7280] mb-2 text-center">
                  قبل (الأصل)
                </div>
                <img
                  src={zoomedItem.beforeDataUrl}
                  alt="قبل مكبر"
                  className="w-full max-h-[65vh] object-contain rounded-lg border border-[#e5e8ef] bg-white"
                />
              </div>
              <div className="p-4">
                <div className="text-xs font-semibold text-[#15803d] mb-2 text-center">
                  بعد (التعديل)
                </div>
                <img
                  src={zoomedItem.afterDataUrl}
                  alt="بعد مكبر"
                  className="w-full max-h-[65vh] object-contain rounded-lg border border-[#bbf7d0] bg-white"
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
