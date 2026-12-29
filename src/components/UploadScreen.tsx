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
      setLocalError('Please choose a valid PDF file (.pdf).');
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
    <div className="min-h-screen flex flex-col bg-[#f4f5f7] text-[#111827]">
      <header className="h-14 px-6 flex items-center justify-between border-b border-[#e2e5ea] bg-white">
        <span className="text-[17px] font-bold tracking-tight text-[#111827] whitespace-nowrap shrink-0">
          ClarityPDF
        </span>
        <span className="text-xs text-[#6b7280] whitespace-nowrap shrink-0">
          PDF layout &amp; text editor
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-[560px]">
          <div className="text-center mb-8">
            <h1 className="text-[clamp(1.75rem,3vw,2.35rem)] font-bold tracking-tight text-[#111827] leading-[1.15] mb-3 [text-wrap:balance]">
              Edit any PDF without losing its original look
            </h1>
            <p className="text-[15px] text-[#4b5563] leading-relaxed max-w-[46ch] mx-auto">
              Upload a digital or scanned PDF. Change Arabic, English, or numbers while matching the exact font, ink color, and layout.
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
            aria-label="Upload PDF file"
            className={`group rounded-2xl border bg-white px-8 py-14 text-center transition-all duration-150 ${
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
              {isLoading ? 'Opening your PDF…' : 'Drop a PDF here, or click to browse'}
            </p>
            <p className="text-xs text-[#6b7280]">
              PDF format only · Unedited pages and pixels stay completely untouched
            </p>

            {!isLoading && (
              <div className="mt-6">
                <span className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#111827] text-white text-sm font-medium group-hover:bg-[#1f2937] transition-colors">
                  <FileText className="w-4 h-4" />
                  Select PDF file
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
            <span>Arabic &amp; English</span>
            <span aria-hidden="true">·</span>
            <span>Scanned &amp; photo PDFs</span>
            <span aria-hidden="true">·</span>
            <span>Exact style cloning</span>
          </div>
        </div>
      </main>
    </div>
  );
};
