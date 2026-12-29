import React, { useMemo, useState } from 'react';
import {
  AlignLeft,
  AlignCenter,
  AlignRight,
  RotateCcw,
  Trash2,
  Pipette,
  ChevronDown,
  ChevronUp,
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Search,
  Italic,
} from 'lucide-react';
import type { TextAlign, TextBlock, TextDirection } from '../types/pdf';
import { FONT_OPTIONS, detectDirection } from '../lib/fonts';
import { isBlockModified } from '../lib/pdfEngine';

interface InspectorPanelProps {
  blocks: TextBlock[];
  selectedBlock: TextBlock | null;
  onSelectBlock: (id: string | null) => void;
  onUpdateBlock: (id: string, updater: (b: TextBlock) => TextBlock, recordHistory?: boolean) => void;
  onResetBlock: (id: string) => void;
  onDeleteBlock: (id: string) => void;
  eyedropperActive: boolean;
  onToggleEyedropper: () => void;
  onRunDeepDetect: () => void;
  isAnalyzing: boolean;
}

const WEIGHT_OPTIONS = [
  { value: 300, label: 'Light' },
  { value: 400, label: 'Regular' },
  { value: 500, label: 'Medium' },
  { value: 600, label: 'SemiBold' },
  { value: 700, label: 'Bold' },
  { value: 800, label: 'ExtraBold' },
];

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  blocks,
  selectedBlock,
  onSelectBlock,
  onUpdateBlock,
  onResetBlock,
  onDeleteBlock,
  eyedropperActive,
  onToggleEyedropper,
  onRunDeepDetect,
  isAnalyzing,
}) => {
  const [listFilter, setListFilter] = useState<'all' | 'edited'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showFineMatch, setShowFineMatch] = useState(false);

  const editedCount = useMemo(() => blocks.filter(isBlockModified).length, [blocks]);

  const filteredBlocks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return blocks.filter((b) => {
      if (listFilter === 'edited' && !isBlockModified(b)) return false;
      if (!q) return true;
      return b.text.toLowerCase().includes(q) || b.originalText.toLowerCase().includes(q);
    });
  }, [blocks, listFilter, searchQuery]);

  if (selectedBlock) {
    const modified = isBlockModified(selectedBlock);
    const latinFonts = FONT_OPTIONS.filter((f) => f.script === 'latin' || f.script === 'both');
    const arabicFonts = FONT_OPTIONS.filter((f) => f.script === 'arabic' || f.script === 'both');

    return (
      <aside className="w-[292px] shrink-0 border-l border-[#e2e5ea] bg-white flex flex-col h-full overflow-hidden">
        <div className="h-11 px-4 border-b border-[#e2e5ea] flex items-center justify-between gap-2 shrink-0">
          <button
            onClick={() => onSelectBlock(null)}
            className="text-xs font-medium text-[#4b5563] hover:text-[#111827] flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            All text
          </button>

          <div className="flex items-center gap-1 shrink-0">
            {modified && selectedBlock.source !== 'manual' && (
              <button
                onClick={() => onResetBlock(selectedBlock.id)}
                title="Revert to original document text and style"
                className="p-1.5 rounded-md text-[#4b5563] hover:text-[#111827] hover:bg-[#f3f4f6] transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}
            {selectedBlock.source === 'manual' && (
              <button
                onClick={() => onDeleteBlock(selectedBlock.id)}
                title="Delete added text"
                className="p-1.5 rounded-md text-red-600 hover:bg-red-50 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
          {/* Content Editor */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label
                htmlFor="block-text-input"
                className="text-xs font-semibold text-[#111827]"
              >
                Text content
              </label>
              <span className="text-[11px] text-[#6b7280] font-mono-tabular">
                {selectedBlock.style.direction.toUpperCase()}
              </span>
            </div>
            <textarea
              id="block-text-input"
              dir="auto"
              rows={Math.min(5, Math.max(2, selectedBlock.text.split('\n').length + 1))}
              value={selectedBlock.text}
              onChange={(e) => {
                const nextText = e.target.value;
                onUpdateBlock(
                  selectedBlock.id,
                  (b) => {
                    const autoDir = detectDirection(nextText);
                    return {
                      ...b,
                      text: nextText,
                      style: {
                        ...b.style,
                        direction: b.isCustomFit ? b.style.direction : autoDir,
                      },
                    };
                  },
                  false,
                );
              }}
              onBlur={() => {
                onUpdateBlock(selectedBlock.id, (b) => b, true);
              }}
              placeholder="Type replacement text…"
              className="w-full rounded-lg border border-[#d1d5db] bg-[#f9fafb] px-3 py-2 text-sm text-[#111827] leading-relaxed focus:bg-white focus:border-[#2563eb] focus:outline-none focus:ring-2 focus:ring-[#2563eb]/15 resize-y"
            />
            {selectedBlock.originalText && selectedBlock.text !== selectedBlock.originalText && (
              <p className="mt-1.5 text-[11px] text-[#6b7280] truncate" dir="auto" title={selectedBlock.originalText}>
                Original: {selectedBlock.originalText}
              </p>
            )}
          </div>

          <div className="border-t border-[#eceff3] pt-4 space-y-3.5">
            <div className="text-xs font-semibold text-[#111827]">Font &amp; style match</div>

            {/* Font Family */}
            <div>
              <label htmlFor="font-family-select" className="block text-[11px] text-[#6b7280] mb-1">
                Font family
              </label>
              <select
                id="font-family-select"
                value={selectedBlock.style.fontFamily}
                onChange={(e) =>
                  onUpdateBlock(
                    selectedBlock.id,
                    (b) => ({ ...b, style: { ...b.style, fontFamily: e.target.value } }),
                    true,
                  )
                }
                className="w-full h-9 rounded-lg border border-[#d1d5db] bg-white px-2.5 text-xs text-[#111827] focus:border-[#2563eb] focus:outline-none"
              >
                <optgroup label="Arabic fonts">
                  {arabicFonts.map((f) => (
                    <option key={`ar-${f.id}`} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="English &amp; Latin fonts">
                  {latinFonts.map((f) => (
                    <option key={`la-${f.id}`} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>

            {/* Size + Weight */}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="font-size-input" className="block text-[11px] text-[#6b7280] mb-1">
                  Size (pt)
                </label>
                <input
                  id="font-size-input"
                  type="number"
                  min={5}
                  max={120}
                  step={0.5}
                  value={selectedBlock.style.fontSizePt}
                  onChange={(e) => {
                    const val = Math.max(5, Math.min(120, Number(e.target.value) || 10));
                    onUpdateBlock(
                      selectedBlock.id,
                      (b) => ({ ...b, style: { ...b.style, fontSizePt: val } }),
                      true,
                    );
                  }}
                  className="w-full h-9 rounded-lg border border-[#d1d5db] bg-white px-2.5 text-xs font-mono-tabular text-[#111827] focus:border-[#2563eb] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="font-weight-select" className="block text-[11px] text-[#6b7280] mb-1">
                  Weight
                </label>
                <select
                  id="font-weight-select"
                  value={selectedBlock.style.fontWeight}
                  onChange={(e) =>
                    onUpdateBlock(
                      selectedBlock.id,
                      (b) => ({ ...b, style: { ...b.style, fontWeight: Number(e.target.value) } }),
                      true,
                    )
                  }
                  className="w-full h-9 rounded-lg border border-[#d1d5db] bg-white px-2 text-xs text-[#111827] focus:border-[#2563eb] focus:outline-none"
                >
                  {WEIGHT_OPTIONS.map((w) => (
                    <option key={w.value} value={w.value}>
                      {w.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Alignment + Italic + Direction */}
            <div className="flex items-center gap-2">
              <div className="flex items-center p-0.5 rounded-lg bg-[#f3f4f6] border border-[#e5e7eb] flex-1">
                {(['left', 'center', 'right'] as TextAlign[]).map((align) => {
                  const Icon = align === 'left' ? AlignLeft : align === 'center' ? AlignCenter : AlignRight;
                  const active = selectedBlock.style.align === align;
                  return (
                    <button
                      key={align}
                      onClick={() =>
                        onUpdateBlock(
                          selectedBlock.id,
                          (b) => ({ ...b, style: { ...b.style, align } }),
                          true,
                        )
                      }
                      title={`Align ${align}`}
                      className={`flex-1 h-7 rounded-md flex items-center justify-center transition-colors ${
                        active ? 'bg-white text-[#111827] shadow-sm' : 'text-[#6b7280] hover:text-[#111827]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                    </button>
                  );
                })}
              </div>

              <button
                onClick={() =>
                  onUpdateBlock(
                    selectedBlock.id,
                    (b) => ({ ...b, style: { ...b.style, italic: !b.style.italic } }),
                    true,
                  )
                }
                title="Italic"
                className={`w-8 h-8 rounded-lg border flex items-center justify-center transition-colors ${
                  selectedBlock.style.italic
                    ? 'bg-[#eef2ff] border-[#2563eb] text-[#2563eb]'
                    : 'bg-white border-[#e5e7eb] text-[#6b7280] hover:text-[#111827]'
                }`}
              >
                <Italic className="w-3.5 h-3.5" />
              </button>

              <button
                onClick={() =>
                  onUpdateBlock(
                    selectedBlock.id,
                    (b) => {
                      const nextDir: TextDirection = b.style.direction === 'rtl' ? 'ltr' : 'rtl';
                      return {
                        ...b,
                        isCustomFit: true,
                        style: { ...b.style, direction: nextDir },
                      };
                    },
                    true,
                  )
                }
                title="Toggle text direction (LTR / RTL)"
                className="h-8 px-2.5 rounded-lg border border-[#e5e7eb] bg-white text-[11px] font-mono-tabular font-medium text-[#374151] hover:border-[#9ca3af] whitespace-nowrap shrink-0"
              >
                {selectedBlock.style.direction.toUpperCase()}
              </button>
            </div>

            {/* Ink Color + Eyedropper */}
            <div>
              <label className="block text-[11px] text-[#6b7280] mb-1">Ink color</label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={selectedBlock.style.color}
                  onChange={(e) =>
                    onUpdateBlock(
                      selectedBlock.id,
                      (b) => ({ ...b, style: { ...b.style, color: e.target.value } }),
                      false,
                    )
                  }
                  onBlur={() => onUpdateBlock(selectedBlock.id, (b) => b, true)}
                  className="w-9 h-9 rounded-lg border border-[#d1d5db] p-0.5 bg-white cursor-pointer shrink-0"
                />
                <input
                  type="text"
                  value={selectedBlock.style.color}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (/^#[0-9a-fA-F]{0,6}$/.test(v)) {
                      onUpdateBlock(
                        selectedBlock.id,
                        (b) => ({ ...b, style: { ...b.style, color: v } }),
                        false,
                      );
                    }
                  }}
                  className="flex-1 h-9 rounded-lg border border-[#d1d5db] bg-white px-2.5 text-xs font-mono-tabular text-[#111827] focus:border-[#2563eb] focus:outline-none"
                />
                <button
                  onClick={onToggleEyedropper}
                  title="Pick ink color directly from the PDF page"
                  className={`h-9 px-2.5 rounded-lg border flex items-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    eyedropperActive
                      ? 'bg-[#2563eb] border-[#2563eb] text-white'
                      : 'bg-white border-[#d1d5db] text-[#374151] hover:bg-[#f9fafb]'
                  }`}
                >
                  <Pipette className="w-3.5 h-3.5" />
                  Pick
                </button>
              </div>
            </div>
          </div>

          {/* Fine Optical & Position Matching */}
          <div className="border-t border-[#eceff3] pt-3">
            <button
              onClick={() => setShowFineMatch((s) => !s)}
              className="w-full flex items-center justify-between py-1 text-xs font-semibold text-[#374151] hover:text-[#111827]"
            >
              <span>Optical &amp; position match</span>
              {showFineMatch ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>

            {showFineMatch && (
              <div className="mt-3 space-y-3.5">
                {/* Fit mode */}
                <div className="flex items-center p-0.5 rounded-lg bg-[#f3f4f6] border border-[#e5e7eb]">
                  <button
                    onClick={() =>
                      onUpdateBlock(selectedBlock.id, (b) => ({ ...b, fitMode: 'auto' }), true)
                    }
                    className={`flex-1 py-1.5 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                      selectedBlock.fitMode === 'auto'
                        ? 'bg-white text-[#111827] shadow-sm'
                        : 'text-[#6b7280]'
                    }`}
                  >
                    Fit in slot
                  </button>
                  <button
                    onClick={() =>
                      onUpdateBlock(selectedBlock.id, (b) => ({ ...b, fitMode: 'keep-size' }), true)
                    }
                    className={`flex-1 py-1.5 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                      selectedBlock.fitMode === 'keep-size'
                        ? 'bg-white text-[#111827] shadow-sm'
                        : 'text-[#6b7280]'
                    }`}
                  >
                    Keep exact size
                  </button>
                </div>

                {/* Softness Blur */}
                <div>
                  <div className="flex justify-between text-[11px] text-[#6b7280] mb-1">
                    <span>Scan softness</span>
                    <span className="font-mono-tabular">{selectedBlock.style.blurPx.toFixed(2)}px</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1.4}
                    step={0.05}
                    value={selectedBlock.style.blurPx}
                    onChange={(e) =>
                      onUpdateBlock(
                        selectedBlock.id,
                        (b) => ({ ...b, style: { ...b.style, blurPx: Number(e.target.value) } }),
                        false,
                      )
                    }
                    className="w-full accent-[#2563eb]"
                  />
                </div>

                {/* Paper Grain Blend */}
                <div>
                  <div className="flex justify-between text-[11px] text-[#6b7280] mb-1">
                    <span>Paper grain blend</span>
                    <span className="font-mono-tabular">{Math.round(selectedBlock.style.grainStrength * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={selectedBlock.style.grainStrength}
                    onChange={(e) =>
                      onUpdateBlock(
                        selectedBlock.id,
                        (b) => ({ ...b, style: { ...b.style, grainStrength: Number(e.target.value) } }),
                        false,
                      )
                    }
                    className="w-full accent-[#2563eb]"
                  />
                </div>

                {/* Rotation Angle */}
                <div>
                  <div className="flex justify-between text-[11px] text-[#6b7280] mb-1">
                    <span>Tilt angle</span>
                    <span className="font-mono-tabular">{selectedBlock.style.rotationDeg.toFixed(1)}°</span>
                  </div>
                  <input
                    type="range"
                    min={-15}
                    max={15}
                    step={0.2}
                    value={selectedBlock.style.rotationDeg}
                    onChange={(e) =>
                      onUpdateBlock(
                        selectedBlock.id,
                        (b) => ({ ...b, style: { ...b.style, rotationDeg: Number(e.target.value) } }),
                        false,
                      )
                    }
                    className="w-full accent-[#2563eb]"
                  />
                </div>

                {/* Opacity */}
                <div>
                  <div className="flex justify-between text-[11px] text-[#6b7280] mb-1">
                    <span>Ink density</span>
                    <span className="font-mono-tabular">{Math.round(selectedBlock.style.opacity * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.35}
                    max={1}
                    step={0.02}
                    value={selectedBlock.style.opacity}
                    onChange={(e) =>
                      onUpdateBlock(
                        selectedBlock.id,
                        (b) => ({ ...b, style: { ...b.style, opacity: Number(e.target.value) } }),
                        false,
                      )
                    }
                    className="w-full accent-[#2563eb]"
                  />
                </div>

                {/* Micro position nudge */}
                <div>
                  <div className="flex justify-between text-[11px] text-[#6b7280] mb-1.5">
                    <span>Nudge position</span>
                    <span className="font-mono-tabular">
                      {selectedBlock.offsetXPt.toFixed(1)}, {selectedBlock.offsetYPt.toFixed(1)} pt
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    <button
                      onClick={() =>
                        onUpdateBlock(
                          selectedBlock.id,
                          (b) => ({ ...b, offsetXPt: Number((b.offsetXPt - 0.5).toFixed(1)) }),
                          true,
                        )
                      }
                      className="h-8 rounded-md border border-[#e5e7eb] hover:bg-[#f3f4f6] flex items-center justify-center"
                      title="Move left 0.5pt"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() =>
                        onUpdateBlock(
                          selectedBlock.id,
                          (b) => ({ ...b, offsetYPt: Number((b.offsetYPt - 0.5).toFixed(1)) }),
                          true,
                        )
                      }
                      className="h-8 rounded-md border border-[#e5e7eb] hover:bg-[#f3f4f6] flex items-center justify-center"
                      title="Move up 0.5pt"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() =>
                        onUpdateBlock(
                          selectedBlock.id,
                          (b) => ({ ...b, offsetYPt: Number((b.offsetYPt + 0.5).toFixed(1)) }),
                          true,
                        )
                      }
                      className="h-8 rounded-md border border-[#e5e7eb] hover:bg-[#f3f4f6] flex items-center justify-center"
                      title="Move down 0.5pt"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() =>
                        onUpdateBlock(
                          selectedBlock.id,
                          (b) => ({ ...b, offsetXPt: Number((b.offsetXPt + 0.5).toFixed(1)) }),
                          true,
                        )
                      }
                      className="h-8 rounded-md border border-[#e5e7eb] hover:bg-[#f3f4f6] flex items-center justify-center"
                      title="Move right 0.5pt"
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </aside>
    );
  }

  return (
    <aside className="w-[292px] shrink-0 border-l border-[#e2e5ea] bg-white flex flex-col h-full overflow-hidden">
      <div className="h-11 px-4 border-b border-[#e2e5ea] flex items-center justify-between shrink-0">
        <span className="text-xs font-semibold text-[#111827]">Detected text</span>
        <span className="text-[11px] font-mono-tabular text-[#6b7280]">
          {blocks.length}
        </span>
      </div>

      <div className="p-3 border-b border-[#eceff3] space-y-2.5 shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#9ca3af] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            dir="auto"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Find text or number…"
            className="w-full h-8 pl-8 pr-3 rounded-lg border border-[#e5e7eb] bg-[#f9fafb] text-xs text-[#111827] placeholder:text-[#9ca3af] focus:bg-white focus:border-[#2563eb] focus:outline-none"
          />
        </div>

        <div className="flex items-center p-0.5 rounded-lg bg-[#f3f4f6]">
          <button
            onClick={() => setListFilter('all')}
            className={`flex-1 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              listFilter === 'all' ? 'bg-white text-[#111827] shadow-sm' : 'text-[#6b7280] hover:text-[#111827]'
            }`}
          >
            All ({blocks.length})
          </button>
          <button
            onClick={() => setListFilter('edited')}
            className={`flex-1 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              listFilter === 'edited' ? 'bg-white text-[#111827] shadow-sm' : 'text-[#6b7280] hover:text-[#111827]'
            }`}
          >
            Edited ({editedCount})
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-[#f1f3f6]">
        {isAnalyzing && blocks.length === 0 ? (
          <div className="p-6 text-center space-y-2">
            <div className="w-5 h-5 border-2 border-[#2563eb] border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-xs font-medium text-[#374151]">Reading layout and fonts…</p>
            <p className="text-[11px] text-[#6b7280]">Extracting Arabic, English, and numbers</p>
          </div>
        ) : filteredBlocks.length === 0 ? (
          <div className="p-6 text-center">
            <p className="text-xs text-[#6b7280] mb-3.5 leading-relaxed">
              {listFilter === 'edited'
                ? 'No changes on this page yet. Click any text on the document to edit it.'
                : blocks.length === 0
                  ? 'Ready to edit. Click Scan page to detect all text, or use Select area for one specific field.'
                  : 'No matching text found.'}
            </p>
            {blocks.length === 0 && (
              <button
                onClick={onRunDeepDetect}
                disabled={isAnalyzing}
                className="px-4 py-2 rounded-lg bg-[#111827] text-white text-xs font-semibold hover:bg-[#1f2937] disabled:opacity-50"
              >
                {isAnalyzing ? 'Scanning…' : 'Scan page'}
              </button>
            )}
          </div>
        ) : (
          filteredBlocks.map((block) => {
            const modified = isBlockModified(block);
            return (
              <button
                key={block.id}
                onClick={() => onSelectBlock(block.id)}
                className="w-full text-left px-4 py-2.5 hover:bg-[#f8faff] transition-colors block"
              >
                <div className="flex items-start justify-between gap-2">
                  <span
                    dir="auto"
                    className={`text-xs leading-snug line-clamp-2 ${
                      modified ? 'font-semibold text-[#1d4ed8]' : 'text-[#111827]'
                    }`}
                  >
                    {block.text}
                  </span>
                  {modified && (
                    <span className="text-[10px] font-medium text-[#2563eb] shrink-0">
                      Edited
                    </span>
                  )}
                </div>
                <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[#9ca3af] font-mono-tabular">
                  <span>{block.style.fontSizePt.toFixed(0)}pt</span>
                  <span aria-hidden="true">·</span>
                  <span>{block.style.direction.toUpperCase()}</span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
};
