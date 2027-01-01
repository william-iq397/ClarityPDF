import React, { useEffect, useRef, useState } from 'react';
import {
  SendHorizontal,
  PanelLeftClose,
  Wand2,
  Brain,
  Trash2,
} from 'lucide-react';
import type { TextBlock } from '../types/pdf';
import { isBlockModified } from '../lib/pdfEngine';
import {
  getScriptLabelAr,
  getTopFontForProfile,
  type AiMemoryState,
  type ScriptBucket,
} from '../lib/aiMemory';

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  beforeThumb?: string;
  afterThumb?: string;
  appliedSummary?: string;
  error?: boolean;
}

interface AgentChatPanelProps {
  messages: AgentMessage[];
  selectedBlock: TextBlock | null;
  isBusy: boolean;
  busyText?: string;
  hasScannedBlocks: boolean;
  memory: AiMemoryState;
  onClearMemory: () => void;
  onSendText: (text: string) => void;
  onAutoMatch: () => void;
  onCancelBusy?: () => void;
  onCollapse: () => void;
  showAiModeToggle?: boolean;
  engineMode?: 'local' | 'ai';
  onChangeEngineMode?: (mode: 'local' | 'ai') => void;
}

export const AgentChatPanel: React.FC<AgentChatPanelProps> = ({
  messages,
  selectedBlock,
  isBusy,
  busyText,
  hasScannedBlocks,
  memory,
  onClearMemory,
  onSendText,
  onAutoMatch,
  onCancelBusy,
  onCollapse,
  showAiModeToggle = false,
  engineMode = 'local',
  onChangeEngineMode,
}) => {
  const [input, setInput] = useState('');
  const [showMemory, setShowMemory] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isBusy]);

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
            المساعد السريع
          </span>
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

      {/* Optional web-only AI / Local mode switcher (hidden in Electron & when flag is off) */}
      {showAiModeToggle && onChangeEngineMode && (
        <div className="px-3 py-2 border-b border-[#e2e5ea] bg-[#fafbfc] shrink-0">
          <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-[#eef0f3] text-[11px] font-medium">
            <button
              type="button"
              onClick={() => onChangeEngineMode('ai')}
              className={`h-7 rounded-md transition-colors whitespace-nowrap ${
                engineMode === 'ai'
                  ? 'bg-white text-[#111827] shadow-xs font-semibold'
                  : 'text-[#6b7280] hover:text-[#111827]'
              }`}
            >
              وضع الذكاء الاصطناعي
            </button>
            <button
              type="button"
              onClick={() => onChangeEngineMode('local')}
              className={`h-7 rounded-md transition-colors whitespace-nowrap ${
                engineMode === 'local'
                  ? 'bg-white text-[#111827] shadow-xs font-semibold'
                  : 'text-[#6b7280] hover:text-[#111827]'
              }`}
            >
              وضع محلي
            </button>
          </div>
        </div>
      )}

      {/* Expandable Learned Memory Panel */}
      {showMemory && (
        <div className="px-3.5 py-2.5 border-b border-[#e2e5ea] bg-[#f8faff] space-y-2 text-[11px] shrink-0 max-h-56 overflow-y-auto">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#111827]">
              ذاكرة التعلّم المحلية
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
              يتعلّم المساعد تلقائياً من كل تعديل يدوي تجريه على الخطوط والسُمك والحجم والميل ليبدأ دائماً بخبرة سابقة في المرات القادمة.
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
                        <span className="truncate">
                          {getScriptLabelAr(c.script)} · {fieldMap[c.field] || c.field}
                        </span>
                        <span dir="ltr" className="font-mono-tabular text-[#2563eb] truncate max-w-[115px] shrink-0">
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
            {hasScannedBlocks
              ? 'اختر أي نص، أو اكتب أمر التعديل السريع مباشرةً بالعربية أو الإنجليزية.'
              : 'اكتب طلبك مباشرةً وسيمسح البرنامج الصفحة تلقائياً ثم ينفّذ تعديلك.'}
          </p>
        )}
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-3.5 py-3.5 space-y-3">
        {messages.length === 0 ? (
          <div className="py-4 space-y-3">
            <p className="text-xs text-[#6b7280] leading-relaxed">
              اكتب أمرك لتعديل النص أو لمطابقة السُمك والحجم ولون الحبر والكثافة والتباعد مع المستند الأصلي.
            </p>
            <div className="space-y-1.5">
              {[
                'طابق التعديل مع الأصل',
                'أنحف قليلاً وأغمق',
                'غيّر المجموع إلى 600 الف',
              ].map((prompt) => (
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
              </div>
            </div>
          ))
        )}

        {isBusy && (
          <div className="flex items-end">
            <div className="rounded-xl bg-[#f3f4f6] px-3 py-2 text-xs text-[#4b5563] flex items-center gap-2">
              <div className="w-3 h-3 border-2 border-[#2563eb] border-t-transparent rounded-full animate-spin shrink-0" />
              <span>{busyText || 'جارٍ التنفيذ…'}</span>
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
            placeholder="اكتب أمراً سريعاً (مثال: غيّر 2024 إلى 2026)…"
            className="flex-1 min-w-0 min-h-[40px] sm:min-h-[38px] max-h-28 resize-none rounded-lg border border-[#d1d5db] bg-[#f9fafb] px-3 py-2 text-base sm:text-xs text-[#111827] placeholder:text-[#9ca3af] focus:bg-white focus:border-[#2563eb] focus:outline-none"
          />
          <button
            onClick={submitText}
            disabled={isBusy || !input.trim()}
            title="إرسال الأمر"
            className="w-[40px] h-[40px] sm:w-[38px] sm:h-[38px] rounded-lg bg-[#111827] text-white hover:bg-[#1f2937] flex items-center justify-center shrink-0 disabled:opacity-35 transition-colors"
          >
            <SendHorizontal className="w-4 h-4 rotate-180" />
          </button>
        </div>
      </div>
    </aside>
  );
};
