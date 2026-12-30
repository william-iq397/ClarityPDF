import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  Square,
  SendHorizontal,
  PanelLeftClose,
  Wand2,
  X,
} from 'lucide-react';
import type { TextBlock } from '../types/pdf';
import { isBlockModified } from '../lib/pdfEngine';

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  isVoice?: boolean;
  beforeThumb?: string;
  afterThumb?: string;
  appliedSummary?: string;
  error?: boolean;
}

interface AgentChatPanelProps {
  messages: AgentMessage[];
  selectedBlock: TextBlock | null;
  isBusy: boolean;
  hasScannedBlocks: boolean;
  onSendText: (text: string) => void;
  onSendVoice: (audioBase64: string, audioMimeType: string) => void;
  onAutoMatch: () => void;
  onCollapse: () => void;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export const AgentChatPanel: React.FC<AgentChatPanelProps> = ({
  messages,
  selectedBlock,
  isBusy,
  hasScannedBlocks,
  onSendText,
  onSendVoice,
  onAutoMatch,
  onCollapse,
}) => {
  const [input, setInput] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const cancelFlagRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isBusy]);

  const stopStream = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setIsRecording(false);
    setRecordSeconds(0);
  };

  useEffect(() => {
    return () => {
      cancelFlagRef.current = true;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      stopStream();
    };
  }, []);

  const handleStartRecording = async () => {
    setMicError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setMicError('التسجيل الصوتي غير مدعوم في هذا المتصفح.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const preferredTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg;codecs=opus',
        'audio/ogg',
      ];
      const mimeType =
        preferredTypes.find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) ||
        '';

      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];
      cancelFlagRef.current = false;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const chosenMime = recorder.mimeType || mimeType || 'audio/webm';
        const cancelled = cancelFlagRef.current;
        const blob = new Blob(chunksRef.current, { type: chosenMime });
        chunksRef.current = [];
        stopStream();

        if (cancelled || blob.size < 400) return;

        const reader = new FileReader();
        reader.onloadend = () => {
          const result = typeof reader.result === 'string' ? reader.result : '';
          if (result) {
            onSendVoice(result, chosenMime);
          }
        };
        reader.readAsDataURL(blob);
      };

      recorder.start();
      setIsRecording(true);
      setRecordSeconds(0);
      timerRef.current = window.setInterval(() => {
        setRecordSeconds((s) => s + 1);
      }, 1000);
    } catch {
      setMicError('تم رفض صلاحية الميكروفون. اسمح بالوصول لإرسال الرسائل الصوتية.');
      stopStream();
    }
  };

  const handleStopAndSend = () => {
    cancelFlagRef.current = false;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  const handleCancelRecording = () => {
    cancelFlagRef.current = true;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    } else {
      stopStream();
    }
  };

  const submitText = () => {
    const trimmed = input.trim();
    if (!trimmed || isBusy) return;
    setInput('');
    onSendText(trimmed);
  };

  const selectedModified = selectedBlock ? isBlockModified(selectedBlock) : false;

  return (
    <aside
      dir="rtl"
      className="w-[min(340px,92vw)] lg:w-[300px] shrink-0 border-r border-[#e2e5ea] bg-white flex flex-col h-full overflow-hidden shadow-2xl lg:shadow-none"
    >
      {/* Header */}
      <div className="h-11 px-3.5 border-b border-[#e2e5ea] flex items-center justify-between gap-2 shrink-0">
        <span className="text-xs font-semibold text-[#111827] whitespace-nowrap">
          المساعد الذكي
        </span>
        <button
          onClick={onCollapse}
          title="إخفاء لوحة المساعد"
          className="p-1.5 rounded-md text-[#6b7280] hover:text-[#111827] hover:bg-[#f3f4f6] transition-colors"
        >
          <PanelLeftClose className="w-4 h-4" />
        </button>
      </div>

      {/* Selected context bar */}
      <div className="px-3.5 py-2 border-b border-[#f0f2f5] bg-[#fafbfc] shrink-0">
        {selectedBlock ? (
          <div className="flex items-center justify-between gap-2">
            <span
              dir="auto"
              className="text-[11px] text-[#374151] truncate min-w-0"
              title={selectedBlock.text}
            >
              قيد التعديل: <strong className="font-semibold text-[#111827]">{selectedBlock.text}</strong>
            </span>
            {selectedModified && (
              <button
                onClick={onAutoMatch}
                disabled={isBusy}
                title="مقارنة قبل وبعد ومطابقة الشكل الأصلي تلقائياً"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#eef2ff] text-[#2563eb] hover:bg-[#e0e7ff] text-[11px] font-medium whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <Wand2 className="w-3 h-3" />
                مطابقة
              </button>
            )}
          </div>
        ) : (
          <p className="text-[11px] text-[#6b7280] leading-snug">
            {hasScannedBlocks
              ? 'اختر أي نص، أو اطلب التعديل كتابياً أو صوتياً بالعربية أو الإنجليزية.'
              : 'اضغط على مسح الصفحة أولاً، أو استخدم تحديد منطقة لاختيار حقل.'}
          </p>
        )}
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-3.5 py-3.5 space-y-3">
        {messages.length === 0 ? (
          <div className="py-4 space-y-3">
            <p className="text-xs text-[#6b7280] leading-relaxed">
              اطلب تعديل النص أو مقارنة التعديل بالأصل بصرياً لمطابقة سُمك الخط ولون الحبر والتباعد وزاوية الميل بدقة.
            </p>
            <div className="space-y-1.5">
              {[
                'طابق التعديل مع الأصل تماماً',
                'اجعل الأرقام أنحف وأغمق قليلاً',
                'غيّر السنة إلى ٢٠٢٦ وطابق الخط الأصلي',
              ].map((prompt) => (
                <button
                  key={prompt}
                  dir="auto"
                  disabled={!hasScannedBlocks || isBusy}
                  onClick={() => onSendText(prompt)}
                  className="w-full text-right px-3 py-2 rounded-lg border border-[#e5e7eb] hover:border-[#cbd5e1] hover:bg-[#f9fafb] text-xs text-[#374151] transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className={`flex flex-col ${m.role === 'user' ? 'items-start' : 'items-end'}`}
            >
              <div
                dir="auto"
                className={`max-w-[92%] rounded-xl px-3 py-2 text-xs leading-relaxed ${
                  m.role === 'user'
                    ? 'bg-[#111827] text-white'
                    : m.error
                      ? 'bg-red-50 border border-red-200 text-red-700'
                      : 'bg-[#f3f4f6] text-[#111827]'
                }`}
              >
                {m.isVoice && (
                  <div className="text-[10px] opacity-75 mb-0.5 flex items-center gap-1">
                    <Mic className="w-2.5 h-2.5" />
                    رسالة صوتية
                  </div>
                )}
                <p className="whitespace-pre-wrap">{m.text}</p>
                {m.appliedSummary && (
                  <p className="mt-1.5 pt-1.5 border-t border-black/10 text-[10px] text-[#4b5563]">
                    {m.appliedSummary}
                  </p>
                )}
                {m.beforeThumb && m.afterThumb && (
                  <div className="mt-2 grid grid-cols-2 gap-1.5">
                    <div className="rounded overflow-hidden border border-[#d1d5db] bg-white">
                      <img src={m.beforeThumb} alt="الأصل" className="w-full h-11 object-contain" />
                      <div className="text-[9px] text-center text-[#6b7280] py-0.5 bg-[#f9fafb]">
                        قبل
                      </div>
                    </div>
                    <div className="rounded overflow-hidden border border-[#d1d5db] bg-white">
                      <img src={m.afterThumb} alt="التعديل" className="w-full h-11 object-contain" />
                      <div className="text-[9px] text-center text-[#2563eb] py-0.5 bg-[#f8faff]">
                        بعد
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ))
        )}

        {isBusy && (
          <div className="flex items-end">
            <div className="rounded-xl bg-[#f3f4f6] px-3 py-2 text-xs text-[#4b5563] flex items-center gap-2">
              <div className="w-3 h-3 border-2 border-[#2563eb] border-t-transparent rounded-full animate-spin" />
              <span>جارٍ المقارنة والمطابقة…</span>
            </div>
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="p-3 pb-[max(12px,env(safe-area-inset-bottom))] border-t border-[#e2e5ea] bg-white shrink-0">
        {micError && (
          <div className="mb-2 flex items-start justify-between gap-2 rounded-lg bg-red-50 border border-red-200 px-2.5 py-1.5 text-[11px] text-red-700">
            <span>{micError}</span>
            <button onClick={() => setMicError(null)} className="shrink-0" aria-label="إغلاق">
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        {isRecording ? (
          <div className="flex items-center justify-between gap-2 h-10 px-3 rounded-lg border border-red-200 bg-red-50">
            <div className="flex items-center gap-2 text-xs font-medium text-red-700">
              <span className="w-2 h-2 rounded-full bg-red-600 animate-pulse" />
              <span className="font-mono-tabular">جارٍ التسجيل {formatDuration(recordSeconds)}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                onClick={handleCancelRecording}
                title="إلغاء التسجيل"
                className="px-2 py-1 rounded text-[11px] text-[#4b5563] hover:bg-white"
              >
                إلغاء
              </button>
              <button
                onClick={handleStopAndSend}
                title="إرسال الرسالة الصوتية"
                className="h-7 px-2.5 rounded-md bg-[#111827] text-white text-[11px] font-medium flex items-center gap-1 hover:bg-[#1f2937]"
              >
                <Square className="w-2.5 h-2.5 fill-current" />
                إرسال
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-end gap-1.5">
            <textarea
              dir="auto"
              rows={1}
              value={input}
              disabled={isBusy}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  submitText();
                }
              }}
              placeholder="اكتب طلبك أو أرسل رسالة صوتية…"
              className="flex-1 min-h-[40px] sm:min-h-[38px] max-h-28 resize-none rounded-lg border border-[#d1d5db] bg-[#f9fafb] px-3 py-2 text-base sm:text-xs text-[#111827] placeholder:text-[#9ca3af] focus:bg-white focus:border-[#2563eb] focus:outline-none"
            />
            <button
              onClick={() => void handleStartRecording()}
              disabled={isBusy}
              title="تسجيل رسالة صوتية (بالعربية أو الإنجليزية)"
              className="w-[40px] h-[40px] sm:w-[38px] sm:h-[38px] rounded-lg border border-[#d1d5db] bg-white text-[#374151] hover:bg-[#f3f4f6] flex items-center justify-center shrink-0 disabled:opacity-45 transition-colors"
            >
              <Mic className="w-4 h-4" />
            </button>
            <button
              onClick={submitText}
              disabled={isBusy || !input.trim()}
              title="إرسال الرسالة"
              className="w-[40px] h-[40px] sm:w-[38px] sm:h-[38px] rounded-lg bg-[#111827] text-white hover:bg-[#1f2937] flex items-center justify-center shrink-0 disabled:opacity-35 transition-colors"
            >
              <SendHorizontal className="w-4 h-4 rotate-180" />
            </button>
          </div>
        )}
      </div>
    </aside>
  );
};
