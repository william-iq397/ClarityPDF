import React, { useRef, useState } from 'react';
import { FileUp, FileText, AlertCircle } from 'lucide-react';

interface UploadScreenProps {
  onSelectFile: (file: File) => void;
  isLoading: boolean;
  error: string | null;
}

export const UploadScreen: React.FC<UploadScreenProps> = ({ onSelectFile, isLoading, error }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const handleFile = (file: File | undefined) => {
    if (!file) return;
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      setLocalError('يرجى اختيار ملف PDF صالح بصيغة (.pdf).');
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
      <header className="h-12 sm:h-14 px-4 sm:px-6 flex items-center justify-between gap-3 border-b border-[#e2e5ea] bg-white">
        <span dir="ltr" className="text-[16px] sm:text-[17px] font-bold tracking-tight text-[#111827] whitespace-nowrap shrink-0">
          ClarityPDF
        </span>
        <span className="text-[11px] sm:text-xs text-[#6b7280] truncate">
          محرر النصوص وتنسيق ملفات PDF
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-8 sm:px-6 sm:py-12">
        <div className="w-full max-w-[560px]">
          <div className="text-center mb-6 sm:mb-8">
            <h1 className="text-[clamp(1.45rem,4.5vw,2.25rem)] font-bold tracking-tight text-[#111827] leading-[1.3] mb-2.5 sm:mb-3 [text-wrap:balance]">
              عدّل أي ملف PDF مع الحفاظ على شكله الأصلي تماماً
            </h1>
            <p className="text-sm sm:text-[15px] text-[#4b5563] leading-relaxed max-w-[46ch] mx-auto">
              ارفع ملف PDF رقمي أو ممسوح ضوئياً. عدّل العربية أو الإنجليزية أو الأرقام مع مطابقة الخط ولون الحبر والتنسيق الأصلي بدقة.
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
            aria-label="رفع ملف PDF"
            className={`group rounded-2xl border bg-white px-5 py-10 sm:px-8 sm:py-14 text-center transition-all duration-150 ${
              isDragging
                ? 'border-[#2563eb] ring-4 ring-[#2563eb]/10 bg-[#f8faff]'
                : 'border-[#d8dde6] hover:border-[#94a3b8]'
            } ${isLoading ? 'opacity-75 cursor-wait' : 'cursor-pointer'}`}
          >
            <input
              ref={inputRef}
              type="file"
              accept=".pdf,application/pdf"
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
              {isLoading ? 'جارٍ فتح ملف PDF…' : 'اسحب ملف PDF وأفلته هنا، أو انقر للاختيار'}
            </p>
            <p className="text-xs text-[#6b7280]">
              صيغة PDF فقط · تبقى الصفحات والمساحات غير المعدّلة مطابقة للأصل تماماً
            </p>

            {!isLoading && (
              <div className="mt-6">
                <span className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#111827] text-white text-sm font-medium group-hover:bg-[#1f2937] transition-colors">
                  <FileText className="w-4 h-4" />
                  اختيار ملف PDF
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

          <div className="mt-8 flex items-center justify-center gap-3 text-xs text-[#6b7280] flex-wrap">
            <span>العربية والإنجليزية</span>
            <span aria-hidden="true">·</span>
            <span>الملفات الممسوحة والصور</span>
            <span aria-hidden="true">·</span>
            <span>مطابقة دقيقة للتنسيق</span>
          </div>
        </div>
      </main>
    </div>
  );
};
