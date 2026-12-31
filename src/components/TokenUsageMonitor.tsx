import React, { useEffect, useRef, useState } from 'react';
import { Coins, Trash2, ChevronDown, Sparkles } from 'lucide-react';
import {
  SHOW_TOKEN_USAGE_TRACKER,
  estimateGeminiCostUsd,
  formatCostUsd,
  formatTokenNum,
  sumTokenUsage,
  type TokenRequestKind,
  type TokenUsageEvent,
} from '../lib/tokenUsage';
import { SHOW_LOCAL_MODE } from '../lib/featureFlags';

interface TokenUsageMonitorProps {
  events: TokenUsageEvent[];
  onClear: () => void;
}

const KIND_LABELS: Record<TokenRequestKind, string> = {
  'scan-page': 'مسح صفحة',
  'scan-region': 'تحديد منطقة',
  'agent-edit': 'تعديل ذكي',
  'voice-edit': 'أمر صوتي',
};

export const TokenUsageMonitor: React.FC<TokenUsageMonitorProps> = ({ events, onClear }) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  if (!SHOW_TOKEN_USAGE_TRACKER) return null;

  const totals = sumTokenUsage(events);
  const lastEvent = events.length > 0 ? events[events.length - 1] : null;
  const totalCostUsd = estimateGeminiCostUsd(totals);

  return (
    <div ref={wrapRef} dir="rtl" className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="استهلاك التوكنات لطلبات الذكاء الاصطناعي أثناء التعديل"
        className={`h-8 sm:h-9 px-2 sm:px-2.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap ${
          open
            ? 'bg-amber-50 border-amber-300 text-amber-900'
            : 'bg-[#fffbeb] border-[#fde68a] text-[#92400e] hover:bg-amber-100/70'
        }`}
      >
        <Coins className="w-3.5 h-3.5 text-amber-600 shrink-0" />
        <span dir="ltr" className="font-mono-tabular font-semibold">
          {formatTokenNum(totals.totalTokens)}
        </span>
        <span className="hidden lg:inline text-[10px] text-amber-800/80">توكن</span>
        {lastEvent && (
          <span
            dir="ltr"
            className="hidden xl:inline text-[10px] font-mono-tabular px-1.5 py-0.5 rounded bg-white/80 border border-amber-200 text-amber-900"
          >
            +{formatTokenNum(lastEvent.usage.totalTokens)}
          </span>
        )}
        <ChevronDown className={`w-3 h-3 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="fixed sm:absolute left-2 right-2 sm:left-0 sm:right-auto top-13 sm:top-full sm:mt-1.5 sm:w-[340px] rounded-xl border border-[#e5e7eb] bg-white shadow-xl z-50 overflow-hidden text-right">
          {/* Header summary */}
          <div className="px-3.5 py-2.5 bg-[#fffbeb] border-b border-[#fde68a] flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-amber-600" />
              <span className="text-xs font-semibold text-[#111827]">
                مراقب استهلاك التوكنات (AI)
              </span>
            </div>
            {events.length > 0 && (
              <button
                type="button"
                onClick={onClear}
                className="text-[11px] text-red-600 hover:underline flex items-center gap-1"
              >
                <Trash2 className="w-3 h-3" />
                تصفير
              </button>
            )}
          </div>

          {/* Totals Grid */}
          <div className="p-3 grid grid-cols-3 gap-2 border-b border-[#f0f2f5] bg-[#fafbfc]">
            <div className="rounded-lg bg-white border border-[#e5e7eb] px-2.5 py-1.5">
              <div className="text-[10px] text-[#6b7280]">إجمالي التوكن</div>
              <div dir="ltr" className="text-xs font-bold text-[#111827] font-mono-tabular">
                {formatTokenNum(totals.totalTokens)}
              </div>
            </div>
            <div className="rounded-lg bg-white border border-[#e5e7eb] px-2.5 py-1.5">
              <div className="text-[10px] text-[#6b7280]">دخل / خرج</div>
              <div dir="ltr" className="text-[11px] font-semibold text-[#374151] font-mono-tabular">
                {formatTokenNum(totals.inputTokens)} / {formatTokenNum(totals.outputTokens)}
              </div>
            </div>
            <div className="rounded-lg bg-white border border-[#e5e7eb] px-2.5 py-1.5">
              <div className="text-[10px] text-[#6b7280]">التكلفة التقديرية</div>
              <div dir="ltr" className="text-xs font-bold text-emerald-700 font-mono-tabular">
                {formatCostUsd(totalCostUsd)}
              </div>
            </div>
          </div>

          {/* Request history */}
          <div className="max-h-60 overflow-y-auto divide-y divide-[#f3f4f6]">
            {events.length === 0 ? (
              <div className="px-3.5 py-5 text-center text-xs text-[#6b7280]">
                {SHOW_LOCAL_MODE
                  ? 'لم تُرسل أي طلبات AI بعد. الوضع المحلي (بدون AI) يستهلك 0 توكن.'
                  : 'لم تُرسل أي طلبات AI بعد.'}
              </div>
            ) : (
              [...events].reverse().map((ev, idx) => {
                const reqCost = estimateGeminiCostUsd(ev.usage);
                const num = events.length - idx;
                return (
                  <div key={ev.id} className="px-3.5 py-2 hover:bg-[#f9fafb] space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[10px] font-mono-tabular text-[#9ca3af] shrink-0">
                          #{num}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#eef2ff] text-[#2563eb] font-medium shrink-0">
                          {KIND_LABELS[ev.kind]}
                        </span>
                        <span dir="auto" className="text-[11px] text-[#111827] truncate font-medium">
                          {ev.label}
                        </span>
                      </div>
                      <span dir="ltr" className="text-[11px] font-bold font-mono-tabular text-amber-800 shrink-0">
                        {formatTokenNum(ev.usage.totalTokens)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-[#6b7280] font-mono-tabular">
                      <span dir="ltr">
                        ↑{formatTokenNum(ev.usage.inputTokens)} in · ↓{formatTokenNum(ev.usage.outputTokens)} out
                        {ev.usage.thoughtTokens > 0 ? ` · 💭${formatTokenNum(ev.usage.thoughtTokens)}` : ''}
                      </span>
                      <span dir="ltr">{formatCostUsd(reqCost)}</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
