import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  Square,
  SendHorizontal,
  PanelLeftClose,
  Wand2,
  X,
  Brain,
  Trash2,
  Sparkles,
  Cpu,
} from 'lucide-react';
import type { EngineMode, TextBlock } from '../types/pdf';
import { isBlockModified } from '../lib/pdfEngine';
import {
  getScriptLabelAr,
  getTopFontForProfile,
  type AiMemoryState,
  type ScriptBucket,
} from '../lib/aiMemory';

import {
  SHOW_TOKEN_USAGE_TRACKER,
  formatTokenNum,
  type TokenUsageMetrics,
} from '../lib/tokenUsage';
import { SHOW_LOCAL_MODE } from '../lib/featureFlags';

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  isVoice?: boolean;
  beforeThumb?: string;
  afterThumb?: string;
  appliedSummary?: string;
  tokenUsage?: TokenUsageMetrics;
  error?: boolean;
}

interface AgentChatPanelProps {
  messages: AgentMessage[];
  selectedBlock: TextBlock | null;
  isBusy: boolean;
  busyText?: string;
  hasScannedBlocks: boolean;
  engineMode: EngineMode;
  onChangeEngineMode: (mode: EngineMode) => void;
  memory: AiMemoryState;
  onClearMemory: () => void;
  onSendText: (text: string) => void;
  onSendVoice: (audioBase64: string, audioMimeType: string) => void;
  onAutoMatch: () => void;
  onCancelBusy?: () => void;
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
  busyText,
  hasScannedBlocks,
  engineMode,
  onChangeEngineMode,
  memory,
  onClearMemory,
  onSendText,
  onSendVoice,
  onAutoMatch,
  onCancelBusy,
  onCollapse,
}) => {
  const [input, setInput] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);
  const [showMemory, setShowMemory] = useState(false);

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
      <div className="h-11 px-3 border-b border-[#e2e5ea] flex items-center justify-between gap-1.5 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-xs font-semibold text-[#111827] whitespace-nowrap truncate">
            {engineMode === 'local' ? 'المساعد المحلي' : 'المساعد الذكي'}
          </span>
          {/* === [LOCAL MODE SWITCH START] Comment out this block or set SHOW_LOCAL_MODE = false to hide Local Mode === */}
          {SHOW_LOCAL_MODE && (
            <button
              type="button"
              onClick={() => onChangeEngineMode(engineMode === 'ai' ? 'local' : 'ai')}
              title="التبديل بين الذكاء الاصطناعي والوضع المحلي المجاني (بدون AI)"
              className={`h-6 px-1.5 rounded-md border text-[10px] font-semibold flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 ${
                engineMode === 'local'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                  : 'bg-[#eef2ff] border-[#c7d2fe] text-[#2563eb] hover:bg-[#e0e7ff]'
              }`}
            >
              {engineMode === 'local' ? <Cpu className="w-3 h-3" /> : <Sparkles className="w-3 h-3" />}
              <span>{engineMode === 'local' ? '0$ محلي' : 'AI'}</span>
            </button>
          )}
          {/* === [LOCAL MODE SWITCH END] === */}
          <button
            type="button"
            onClick={() => setShowMemory((v) => !v)}
            title="عرض ما تعلّمه النظام من تعديلاتك السابقة"
            className={`h-6 px-1.5 rounded-md border text-[10px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 ${
              showMemory
                ? 'bg-[#eef2ff] border-[#2563eb] text-[#2563eb]'
                : 'bg-[#f9fafb] border-[#e5e7eb] text-[#4b5563] hover:bg-[#f3f4f6]'
            }`}
          >
            <Brain className="w-3 h-3" />
            <span className="font-mono-tabular">{memory.totalLearnedEdits}</span>
          </button>
        </div>
        <button
          onClick={onCollapse}
          title="إخفاء لوحة المساعد"
          className="p-1.5 rounded-md text-[#6b7280] hover:text-[#111827] hover:bg-[#f3f4f6] transition-colors shrink-0"
        >
          <PanelLeftClose className="w-4 h-4" />
        </button>
      </div>

      {/* Expandable Learned Memory Panel */}
      {showMemory && (
        <div className="px-3.5 py-2.5 border-b border-[#e2e5ea] bg-[#f8faff] space-y-2 text-[11px] shrink-0 max-h-56 overflow-y-auto">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#111827]">
              ذاكرة التعلّم الذكي
            </span>
            {(memory.totalLearnedEdits > 0 || memory.aiCorrections.length > 0 || memory.userInstructions.length > 0) && (
              <button
                type="button"
                onClick={onClearMemory}
                className="text-[10px] text-red-600 hover:underline flex items-center gap-1"
              >
                <Trash2 className="w-3 h-3" />
                مسح
              </button>
            )}
          </div>

          {memory.totalLearnedEdits === 0 && memory.userInstructions.length === 0 ? (
            <p className="text-[#6b7280] leading-relaxed">
              يتعلّم المساعد تلقائياً من كل تعديل يدوي أو تصحيح تجريه على الخطوط والسُمك والحجم والميل ليبدأ دائماً بخبرة سابقة في المرات القادمة.
            </p>
          ) : (
            <div className="space-y-2">
              {Object.entries(memory.byScript).map(([key, profile]) => {
                if (!profile) return null;
                const topFont = getTopFontForProfile(profile);
                return (
                  <div key={key} className="rounded-lg bg-white border border-[#e5e7eb] px-2.5 py-1.5 space-y-0.5">
                    <div className="flex items-center justify-between text-[#111827] font-medium">
                      <span>{getScriptLabelAr(key as ScriptBucket)}</span>
                      <span className="text-[10px] text-[#6b7280] font-mono-tabular">
                        {profile.sampleCount} تعديل
                      </span>
                    </div>
                    <div className="text-[10px] text-[#4b5563] leading-snug">
                      {topFont && <span>الخط المفضّل: {topFont} · </span>}
                      <span>السُمك: {profile.avgWeight} · </span>
                      <span>النعومة: {profile.avgBlurPx.toFixed(2)}px</span>
                    </div>
                  </div>
                );
              })}

              {memory.aiCorrections.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] font-semibold text-[#4b5563]">
                    آخر التصحيحات المحفوظة:
                  </div>
                  {memory.aiCorrections.slice(-4).reverse().map((c) => {
                    const fieldMap: Record<string, string> = {
                      fontFamily: 'الخط',
                      fontWeight: 'السُمك',
                      fontSizePt: 'الحجم',
                      color: 'اللون',
                      letterSpacingPt: 'التباعد',
                      blurPx: 'النعومة',
                      grainStrength: 'الملمس',
                      opacity: 'الكثافة',
                      rotationDeg: 'الميل',
                      offsetXPt: 'إزاحة أفقية',
                      offsetYPt: 'إزاحة عمودية',
                    };
                    return (
                      <div key={c.id} className="text-[10px] text-[#374151] flex items-center justify-between gap-2 bg-white/70 rounded px-2 py-1 border border-[#eceff3]">
                        <span>
                          {getScriptLabelAr(c.script)} · {fieldMap[c.field] || c.field}
                        </span>
                        <span dir="ltr" className="font-mono-tabular text-[#2563eb] truncate max-w-[115px]">
                          {String(c.aiValue)} → {String(c.userValue)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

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
            {engineMode === 'local'
              ? hasScannedBlocks
                ? 'وضع المكتبات المجاني (بدون AI): اكتب أمرك النصي أو عدّل مباشرة من اللوحة.'
                : 'وضع المكتبات المجاني: اكتب طلبك وسيمسح الصفحة محلياً تلقائياً ثم ينفّذ تعديلك.'
              : hasScannedBlocks
                ? 'اختر أي نص، أو اطلب التعديل كتابياً أو صوتياً بالعربية أو الإنجليزية.'
                : 'اكتب طلبك مباشرةً وسيمسح المساعد الصفحة تلقائياً ثم ينفّذ التعديل فوراً.'}
          </p>
        )}
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-3.5 py-3.5 space-y-3">
        {messages.length === 0 ? (
          <div className="py-4 space-y-3">
            <p className="text-xs text-[#6b7280] leading-relaxed">
              {engineMode === 'local'
                ? 'يعمل هذا الوضع بالمكتبات المفتوحة فقط (Tesseract OCR + تحليل البكسلات المحلي + PDF-lib) بتكلفة 0$ بدون أي اتصال بـ AI.'
                : 'اطلب تعديل النص أو مقارنة التعديل بالأصل بصرياً لمطابقة سُمك الخط ولون الحبر والتباعد وزاوية الميل بدقة.'}
            </p>
            <div className="space-y-1.5">
              {(engineMode === 'local'
                ? [
                    'طابق التعديل مع الأصل',
                    'أنحف قليلاً وأغمق',
                    'غيّر المجموع إلى 600 الف',
                  ]
                : [
                    'طابق التعديل مع الأصل تماماً',
                    'اجعل الأرقام أنحف وأغمق قليلاً',
                    'غيّر السنة إلى ٢٠٢٦ وطابق الخط الأصلي',
                  ]
              ).map((prompt) => (
                <button
                  key={prompt}
                  dir="auto"
                  disabled={isBusy}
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
                  <p className="mt-1.5 pt-1.5 border-t border-black/10 text-[10px] text-[#4b5563] whitespace-pre-wrap">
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
                {/* === [TOKEN TRACKER START] Comment out to hide per-message tokens === */}
                {SHOW_TOKEN_USAGE_TRACKER && m.tokenUsage && (
                  <div
                    dir="ltr"
                    className="mt-1.5 pt-1 border-t border-black/10 text-[10px] font-mono-tabular text-amber-800 flex items-center justify-between gap-2"
                  >
                    <span>Tokens: {formatTokenNum(m.tokenUsage.totalTokens)}</span>
                    <span className="text-[#6b7280]">
                      ↑{formatTokenNum(m.tokenUsage.inputTokens)} ↓{formatTokenNum(m.tokenUsage.outputTokens)}
                    </span>
                  </div>
                )}
                {/* === [TOKEN TRACKER END] === */}
              </div>
            </div>
          ))
        )}

        {isBusy && (
          <div className="flex items-end">
            <div className="rounded-xl bg-[#f3f4f6] px-3 py-2 text-xs text-[#4b5563] flex items-center gap-2">
              <div className="w-3 h-3 border-2 border-[#2563eb] border-t-transparent rounded-full animate-spin shrink-0" />
              <span>{busyText || 'جارٍ المقارنة والمطابقة…'}</span>
              {onCancelBusy && (
                <button
                  type="button"
                  onClick={onCancelBusy}
                  className="mr-1 px-1.5 py-0.5 rounded bg-white border border-[#d1d5db] text-[10px] font-medium text-[#374151] hover:bg-red-50 hover:text-red-600 hover:border-red-200 transition-colors"
                >
                  إلغاء
                </button>
              )}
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
              placeholder={
                engineMode === 'local'
                  ? 'اكتب أمراً محلياً (مثال: غيّر 2024 إلى 2026)…'
                  : 'اكتب طلبك أو أرسل رسالة صوتية…'
              }
              className="flex-1 min-h-[40px] sm:min-h-[38px] max-h-28 resize-none rounded-lg border border-[#d1d5db] bg-[#f9fafb] px-3 py-2 text-base sm:text-xs text-[#111827] placeholder:text-[#9ca3af] focus:bg-white focus:border-[#2563eb] focus:outline-none"
            />
            {engineMode === 'ai' && (
              <button
                onClick={() => void handleStartRecording()}
                disabled={isBusy}
                title="تسجيل رسالة صوتية (بالعربية أو الإنجليزية)"
                className="w-[40px] h-[40px] sm:w-[38px] sm:h-[38px] rounded-lg border border-[#d1d5db] bg-white text-[#374151] hover:bg-[#f3f4f6] flex items-center justify-center shrink-0 disabled:opacity-45 transition-colors"
              >
                <Mic className="w-4 h-4" />
              </button>
            )}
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
