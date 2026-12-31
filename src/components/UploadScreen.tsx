import React, { useRef, useState } from 'react';
import { FileUp, FileText, AlertCircle, Sparkles, Cpu } from 'lucide-react';
import type { EngineMode } from '../types/pdf';
import { isSupportedDocumentFile } from '../lib/documentScanner';
import { SHOW_LOCAL_MODE } from '../lib/featureFlags';

interface UploadScreenProps {
  onSelectFile: (file: File) => void;
  isLoading: boolean;
  error: string | null;
  engineMode: EngineMode;
  onChangeEngineMode: (mode: EngineMode) => void;
}

export const UploadScreen: React.FC<UploadScreenProps> = ({
  onSelectFile,
  isLoading,
  error,
  engineMode,
  onChangeEngineMode,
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

  return (
    <div dir="rtl" className="min-h-[100dvh] flex flex-col bg-[#f4f5f7] text-[#111827]">
      <header className="h-12 sm:h-14 px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-3 border-b border-[#e2e5ea] bg-white">
        <span dir="ltr" className="text-[16px] sm:text-[17px] font-bold tracking-tight text-[#111827] whitespace-nowrap shrink-0">
          ClarityPDF
        </span>

        {/* === [LOCAL MODE SWITCH START] Comment out this block or set SHOW_LOCAL_MODE = false to hide Local Mode === */}
        {SHOW_LOCAL_MODE && (
          <div
            role="group"
            aria-label="وضع المحرك"
            className="inline-flex items-center p-0.5 rounded-lg bg-[#f3f4f6] border border-[#e5e7eb] shrink-0"
          >
            <button
              type="button"
              onClick={() => onChangeEngineMode('ai')}
              className={`h-7 sm:h-8 px-2 sm:px-3 rounded-md text-[11px] sm:text-xs font-medium flex items-center gap-1 transition-all whitespace-nowrap ${
                engineMode === 'ai'
                  ? 'bg-white text-[#111827] shadow-xs'
                  : 'text-[#6b7280] hover:text-[#111827]'
              }`}
            >
              <Sparkles className="w-3 h-3 text-[#2563eb]" />
              <span className="sm:hidden">AI</span>
              <span className="hidden sm:inline">ذكاء اصطناعي (AI)</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeEngineMode('local')}
              className={`h-7 sm:h-8 px-2 sm:px-3 rounded-md text-[11px] sm:text-xs font-medium flex items-center gap-1 transition-all whitespace-nowrap ${
                engineMode === 'local'
                  ? 'bg-white text-[#047857] shadow-xs'
                  : 'text-[#6b7280] hover:text-[#111827]'
              }`}
            >
              <Cpu className="w-3 h-3 text-[#059669]" />
              <span className="sm:hidden">محلي 0$</span>
              <span className="hidden sm:inline">بدون AI (مكتبات · 0$)</span>
            </button>
          </div>
        )}
        {/* === [LOCAL MODE SWITCH END] === */}

        <span className="hidden md:inline text-xs text-[#6b7280] truncate">
          محرر النصوص وتنسيق ملفات PDF
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-8 sm:px-6 sm:py-12">
        <div className="w-full max-w-[560px]">
          <div className="text-center mb-6 sm:mb-8">
            <h1 className="text-[clamp(1.45rem,4.5vw,2.25rem)] font-bold tracking-tight text-[#111827] leading-[1.3] mb-2.5 sm:mb-3 [text-wrap:balance]">
              عدّل أي ملف PDF أو صورة مع الحفاظ على شكلها الأصلي
            </h1>
            <p className="text-sm sm:text-[15px] text-[#4b5563] leading-relaxed max-w-[46ch] mx-auto">
              ارفع ملف PDF أو صورة مباشرة. يتم تحويل الصور إلى PDF تلقائياً مع تحسين الصور الملتقطة بالكاميرا ومطابقة الخط ولون الحبر بدقة.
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
            className={`group rounded-2xl border bg-white px-5 py-10 sm:px-8 sm:py-14 text-center transition-all duration-150 ${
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

            <div className="mx-auto mb-5 w-12 h-12 rounded-xl bg-[#eef2ff] text-[#2563eb] flex items-center justify-center transition-transform duration-150 group-hover:-translate-y-0.5">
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
              يدعم PDF وصور JPG / PNG / WebP · مع تحسين تلقائي للصور غير الممسوحة
            </p>

            {!isLoading && (
              <div className="mt-6">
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

          <div className="mt-6 flex items-center justify-center gap-3 text-xs text-[#6b7280] flex-wrap">
            <span>تحويل الصور تلقائياً</span>
            <span aria-hidden="true">·</span>
            <span>العربية والإنجليزية</span>
            <span aria-hidden="true">·</span>
            <span>
              {engineMode === 'local'
                ? 'وضع المكتبات المحلي (مجاني 100%)'
                : 'مطابقة ذكية بالذكاء الاصطناعي'}
            </span>
          </div>
        </div>
      </main>
    </div>
  );
};
