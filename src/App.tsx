import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  FolderOpen,
  ChevronLeft,
  ChevronRight,
  Minus,
  Plus,
  ScanText,
  Crop,
  Undo2,
  Redo2,
  Eye,
  MousePointer2,
  AlertCircle,
  Check,
  X,
} from 'lucide-react';
import type { BoundingBoxNorm, PageState, TextBlock } from './types/pdf';
import {
  analyzePageWithAI,
  exportEditedPdf,
  extractNativeBlocks,
  isBlockModified,
  loadPdfFile,
  renderPageToCanvas,
  triggerPdfDownload,
  type LoadedPdfSession,
} from './lib/pdfEngine';
import { ensureFontLoaded } from './lib/fonts';
import { sampleBlockPixels } from './lib/imageForensics';
import { UploadScreen } from './components/UploadScreen';
import { InspectorPanel } from './components/InspectorPanel';
import { PdfCanvasView, type InteractionTool } from './components/PdfCanvasView';

function clonePages(pages: PageState[]): PageState[] {
  return pages.map((p) => ({
    ...p,
    blocks: p.blocks.map((b) => ({
      ...b,
      box: { ...b.box },
      style: { ...b.style },
      originalStyle: { ...b.originalStyle },
    })),
  }));
}

export default function App() {
  const openInputRef = useRef<HTMLInputElement>(null);
  const sessionRef = useRef<LoadedPdfSession | null>(null);
  const viewportWrapRef = useRef<HTMLDivElement>(null);

  const [fileName, setFileName] = useState<string | null>(null);
  const [pages, setPages] = useState<PageState[]>([]);
  const [currentPageIndex, setCurrentPageIndex] = useState(0);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [tool, setTool] = useState<InteractionTool>('select');
  const [compareOriginal, setCompareOriginal] = useState(false);

  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [isAnalyzingPage, setIsAnalyzingPage] = useState(false);
  const [isAnalyzingRegion, setIsAnalyzingRegion] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [historyPast, setHistoryPast] = useState<PageState[][]>([]);
  const [historyFuture, setHistoryFuture] = useState<PageState[][]>([]);

  // Preload key Arabic + Latin fonts quietly on mount for crisp immediate rendering
  useEffect(() => {
    void Promise.all([
      ensureFontLoaded('dm-sans', 400),
      ensureFontLoaded('dm-sans', 700),
      ensureFontLoaded('times-serif', 400),
      ensureFontLoaded('noto-sans-arabic', 400),
      ensureFontLoaded('noto-sans-arabic', 700),
      ensureFontLoaded('amiri', 400),
    ]);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr));
    }, 2800);
  }, []);

  const currentPage = pages[currentPageIndex] ?? null;
  const currentBaseCanvas = sessionRef.current?.pageCanvases.get(currentPageIndex) ?? null;

  const selectedBlock = useMemo(() => {
    if (!currentPage || !selectedBlockId) return null;
    return currentPage.blocks.find((b) => b.id === selectedBlockId) ?? null;
  }, [currentPage, selectedBlockId]);

  const totalEditedCount = useMemo(
    () => pages.reduce((sum, p) => sum + p.blocks.filter(isBlockModified).length, 0),
    [pages],
  );

  const fitPageToViewport = useCallback((pageWpt: number) => {
    const availW = window.innerWidth - (pages.length > 1 ? 112 : 0) - 292 - 72;
    if (availW > 200 && pageWpt > 0) {
      const ideal = availW / (pageWpt * 1.333);
      setZoom(Number(Math.max(0.45, Math.min(1.5, ideal)).toFixed(2)));
    }
  }, [pages.length]);

  const ensurePageRendered = useCallback(
    async (pageIdx: number, session: LoadedPdfSession) => {
      const { canvas, widthPt, heightPt, rotationDeg, thumbnailUrl } = await renderPageToCanvas(
        session,
        pageIdx,
      );

      setPages((prev) =>
        prev.map((p) =>
          p.pageIndex === pageIdx
            ? {
                ...p,
                widthPt,
                heightPt,
                rotationDeg,
                renderWidth: canvas.width,
                renderHeight: canvas.height,
                thumbnailUrl,
              }
            : p,
        ),
      );

      return { widthPt, heightPt };
    },
    [],
  );

  const handleOpenPdf = useCallback(
    async (file: File) => {
      setIsLoadingFile(true);
      setErrorBanner(null);
      setSelectedBlockId(null);
      setHistoryPast([]);
      setHistoryFuture([]);
      setTool('select');

      try {
        const session = await loadPdfFile(file);
        sessionRef.current = session;

        // Pre-populate lightweight page placeholders
        const initialPages: PageState[] = [];
        for (let i = 0; i < session.pageCount; i++) {
          const pg = await session.pdfDoc.getPage(i + 1);
          const vp = pg.getViewport({ scale: 1 });
          initialPages.push({
            pageIndex: i,
            widthPt: vp.width,
            heightPt: vp.height,
            rotationDeg: pg.rotate || 0,
            renderWidth: 0,
            renderHeight: 0,
            blocks: [],
            nativeExtracted: false,
            aiAnalyzed: false,
            isScannedOrPhoto: false,
            estimatedBlur: 0,
            estimatedGrain: 0,
            thumbnailUrl: '',
          });
        }

        setFileName(session.fileName);
        setPages(initialPages);
        setCurrentPageIndex(0);

        const first = initialPages[0];
        const availW = window.innerWidth - (session.pageCount > 1 ? 112 : 0) - 292 - 72;
        if (availW > 200 && first.widthPt > 0) {
          const ideal = availW / (first.widthPt * 1.333);
          setZoom(Number(Math.max(0.45, Math.min(1.35, ideal)).toFixed(2)));
        }

        await ensurePageRendered(0, session);

        // Quietly generate thumbnails for remaining pages (up to 12 pages)
        const thumbLimit = Math.min(session.pageCount, 12);
        for (let i = 1; i < thumbLimit; i++) {
          void renderPageToCanvas(session, i).then(({ canvas, widthPt, heightPt, rotationDeg, thumbnailUrl }) => {
            setPages((prev) =>
              prev.map((p) =>
                p.pageIndex === i
                  ? {
                      ...p,
                      widthPt,
                      heightPt,
                      rotationDeg,
                      renderWidth: canvas.width,
                      renderHeight: canvas.height,
                      thumbnailUrl,
                    }
                  : p,
              ),
            );
          });
        }
      } catch (err: any) {
        setErrorBanner(
          err?.message?.includes('password')
            ? 'This PDF is password-protected. Please unlock it first.'
            : 'Could not open this PDF file. Please try another PDF.',
        );
      } finally {
        setIsLoadingFile(false);
      }
    },
    [ensurePageRendered],
  );

  // Render switched page immediately without starting a scan
  const handleSelectPage = useCallback(
    async (pageIdx: number) => {
      const session = sessionRef.current;
      if (!session || pageIdx < 0 || pageIdx >= session.pageCount) return;
      setCurrentPageIndex(pageIdx);
      setSelectedBlockId(null);
      setTool('select');

      const target = pages[pageIdx];
      if (!target || target.renderWidth === 0) {
        await ensurePageRendered(pageIdx, session);
      }
    },
    [pages, ensurePageRendered],
  );

  const handleRunDeepDetect = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || !currentPage) return;

    let canvas = session.pageCanvases.get(currentPageIndex);
    if (!canvas) {
      const rendered = await renderPageToCanvas(session, currentPageIndex);
      canvas = rendered.canvas;
    }

    setIsAnalyzingPage(true);
    setErrorBanner(null);
    setSelectedBlockId(null);

    try {
      // Try fast native extraction first; use precision AI visual scan for scans/photos or broken Arabic encoding
      let nextBlocks: TextBlock[] = [];
      let isScannedOrPhoto = false;
      let estimatedBlur = 0;
      let estimatedGrain = 0;

      const nativeRes = await extractNativeBlocks(
        session,
        currentPageIndex,
        canvas,
        currentPage.widthPt,
        currentPage.heightPt,
      );

      if (!nativeRes.needsVisualOcr && nativeRes.blocks.length > 0) {
        // Digital PDF with clean embedded text — instant scan!
        nextBlocks = nativeRes.blocks;
      } else {
        const result = await analyzePageWithAI(canvas, currentPageIndex, currentPage.heightPt);
        nextBlocks = result.blocks;
        isScannedOrPhoto = result.isScannedOrPhoto;
        estimatedBlur = result.estimatedBlur;
        estimatedGrain = result.estimatedGrain;
      }

      setHistoryPast((past) => [...past.slice(-24), clonePages(pages)]);
      setHistoryFuture([]);

      setPages((prev) =>
        prev.map((p) =>
          p.pageIndex === currentPageIndex
            ? {
                ...p,
                blocks: nextBlocks,
                nativeExtracted: true,
                aiAnalyzed: nativeRes.needsVisualOcr || nativeRes.blocks.length === 0,
                isScannedOrPhoto,
                estimatedBlur,
                estimatedGrain,
              }
            : p,
        ),
      );
      showToast(`Found ${nextBlocks.length} editable text areas`);
    } catch (err: any) {
      setErrorBanner(err?.message || 'Page scan failed.');
    } finally {
      setIsAnalyzingPage(false);
    }
  }, [currentPage, currentPageIndex, pages, showToast]);

  const handleDrawRegionComplete = useCallback(
    async (box: BoundingBoxNorm) => {
      const session = sessionRef.current;
      if (!session || !currentPage) return;
      const canvas = session.pageCanvases.get(currentPageIndex);
      if (!canvas) return;

      setTool('select');
      setIsAnalyzingRegion(true);
      setErrorBanner(null);

      try {
        const result = await analyzePageWithAI(canvas, currentPageIndex, currentPage.heightPt, box);
        setHistoryPast((past) => [...past.slice(-24), clonePages(pages)]);
        setHistoryFuture([]);

        if (result.blocks.length > 0) {
          setPages((prev) =>
            prev.map((p) =>
              p.pageIndex === currentPageIndex
                ? { ...p, blocks: [...p.blocks, ...result.blocks] }
                : p,
            ),
          );
          setSelectedBlockId(result.blocks[0].id);
          showToast('Extracted selected area');
        } else {
          // Empty spot: let user type new text seamlessly matching the local background/ink
          const sampled = sampleBlockPixels(canvas, box);
          const fontSizePt = Math.max(8, Math.min(48, Number((box.h * currentPage.heightPt * 0.72).toFixed(1))));
          const manualId = `man_${Math.random().toString(36).slice(2, 9)}`;
          const newBlock: TextBlock = {
            id: manualId,
            pageIndex: currentPageIndex,
            source: 'manual',
            originalText: '',
            text: '',
            box,
            offsetXPt: 0,
            offsetYPt: 0,
            eraseBackground: false,
            bgColorHint: sampled.bgHex,
            style: {
              fontFamily: 'arial-helvetica',
              fontCategory: 'sans',
              fontSizePt,
              fontWeight: 400,
              italic: false,
              color: sampled.inkHex,
              align: 'left',
              direction: 'ltr',
              letterSpacingPt: 0,
              lineHeight: 1.18,
              rotationDeg: 0,
              opacity: 1,
              blurPx: sampled.estimatedBlurPx * 0.5,
              grainStrength: sampled.grainStdDev > 2 ? 0.6 : 0,
            },
            originalStyle: {
              fontFamily: 'arial-helvetica',
              fontCategory: 'sans',
              fontSizePt,
              fontWeight: 400,
              italic: false,
              color: sampled.inkHex,
              align: 'left',
              direction: 'ltr',
              letterSpacingPt: 0,
              lineHeight: 1.18,
              rotationDeg: 0,
              opacity: 1,
              blurPx: sampled.estimatedBlurPx * 0.5,
              grainStrength: sampled.grainStdDev > 2 ? 0.6 : 0,
            },
            confidence: 1,
            isCustomFit: false,
            fitMode: 'auto',
          };
          setPages((prev) =>
            prev.map((p) =>
              p.pageIndex === currentPageIndex ? { ...p, blocks: [...p.blocks, newBlock] } : p,
            ),
          );
          setSelectedBlockId(manualId);
          showToast('Added text area');
        }
      } catch (err: any) {
        setErrorBanner(err?.message || 'Could not detect text in the selected box.');
      } finally {
        setIsAnalyzingRegion(false);
      }
    },
    [currentPage, currentPageIndex, pages, showToast],
  );

  const handleUpdateBlock = useCallback(
    (id: string, updater: (b: TextBlock) => TextBlock, recordHistory = false) => {
      if (recordHistory) {
        setHistoryPast((past) => [...past.slice(-24), clonePages(pages)]);
        setHistoryFuture([]);
      }
      setPages((prev) =>
        prev.map((p) =>
          p.pageIndex === currentPageIndex
            ? {
                ...p,
                blocks: p.blocks.map((b) => (b.id === id ? updater(b) : b)),
              }
            : p,
        ),
      );
    },
    [currentPageIndex, pages],
  );

  const handleResetBlock = useCallback(
    (id: string) => {
      handleUpdateBlock(
        id,
        (b) => ({
          ...b,
          text: b.originalText,
          offsetXPt: 0,
          offsetYPt: 0,
          style: { ...b.originalStyle },
          isCustomFit: false,
          fitMode: 'auto',
        }),
        true,
      );
    },
    [handleUpdateBlock],
  );

  const handleDeleteBlock = useCallback(
    (id: string) => {
      setHistoryPast((past) => [...past.slice(-24), clonePages(pages)]);
      setHistoryFuture([]);
      setPages((prev) =>
        prev.map((p) =>
          p.pageIndex === currentPageIndex
            ? { ...p, blocks: p.blocks.filter((b) => b.id !== id) }
            : p,
        ),
      );
      setSelectedBlockId(null);
    },
    [currentPageIndex, pages],
  );

  const handleUndo = useCallback(() => {
    if (historyPast.length === 0) return;
    const previous = historyPast[historyPast.length - 1];
    setHistoryPast((past) => past.slice(0, -1));
    setHistoryFuture((future) => [clonePages(pages), ...future.slice(0, 24)]);
    setPages(previous);
  }, [historyPast, pages]);

  const handleRedo = useCallback(() => {
    if (historyFuture.length === 0) return;
    const next = historyFuture[0];
    setHistoryFuture((future) => future.slice(1));
    setHistoryPast((past) => [...past.slice(-24), clonePages(pages)]);
    setPages(next);
  }, [historyFuture, pages]);

  const handleSampleColor = useCallback(
    (hex: string) => {
      if (selectedBlockId) {
        handleUpdateBlock(
          selectedBlockId,
          (b) => ({ ...b, style: { ...b.style, color: hex } }),
          true,
        );
        showToast(`Sampled ink color ${hex}`);
      }
      setTool('select');
    },
    [handleUpdateBlock, selectedBlockId, showToast],
  );

  const handleDownloadPdf = useCallback(async () => {
    const session = sessionRef.current;
    if (!session) return;
    setIsExporting(true);
    setErrorBanner(null);

    try {
      const pdfBytes = await exportEditedPdf(session, pages);
      triggerPdfDownload(pdfBytes, session.fileName);
      showToast('Edited PDF downloaded');
    } catch (err: any) {
      setErrorBanner(err?.message || 'Failed to export the edited PDF.');
    } finally {
      setIsExporting(false);
    }
  }, [pages, showToast]);

  // Keyboard shortcuts: Undo/Redo & Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditingInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !isEditingInput) {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      }
      if (e.key === 'Escape') {
        if (tool !== 'select') {
          setTool('select');
        } else {
          setSelectedBlockId(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRedo, handleUndo, tool]);

  // Focus text editor gently when user selects a block
  useEffect(() => {
    if (!selectedBlockId) return;
    const t = setTimeout(() => {
      const el = document.getElementById('block-text-input') as HTMLTextAreaElement | null;
      if (el && document.activeElement !== el) {
        el.focus({ preventScroll: true });
      }
    }, 30);
    return () => clearTimeout(t);
  }, [selectedBlockId]);

  if (!fileName || pages.length === 0) {
    return (
      <UploadScreen
        onSelectFile={handleOpenPdf}
        isLoading={isLoadingFile}
        error={errorBanner}
      />
    );
  }

  return (
    <div className="h-screen flex flex-col bg-[#f4f5f7] text-[#111827] overflow-hidden">
      <input
        ref={openInputRef}
        type="file"
        accept=".pdf,application/pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleOpenPdf(f);
          e.target.value = '';
        }}
      />

      {/* Minimal Top Bar */}
      <header className="h-14 px-5 border-b border-[#e2e5ea] bg-white flex items-center justify-between gap-6 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-[17px] font-bold tracking-tight text-[#111827] whitespace-nowrap shrink-0">
            ClarityPDF
          </span>
          <span className="text-[#d1d5db]" aria-hidden="true">
            /
          </span>
          <span className="text-sm font-medium text-[#374151] truncate max-w-[320px]" title={fileName}>
            {fileName}
          </span>
          <span className="hidden sm:inline text-xs text-[#9ca3af] whitespace-nowrap shrink-0 font-mono-tabular">
            · {pages.length} {pages.length === 1 ? 'page' : 'pages'}
          </span>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            onClick={() => openInputRef.current?.click()}
            className="h-9 px-3.5 rounded-lg border border-[#d8dde6] bg-white text-xs font-medium text-[#374151] hover:bg-[#f9fafb] flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            Open PDF
          </button>

          <button
            onClick={handleDownloadPdf}
            disabled={isExporting}
            className="h-9 px-4 rounded-lg bg-[#111827] text-white text-xs font-semibold hover:bg-[#1f2937] disabled:opacity-60 flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            {isExporting ? (
              <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            {totalEditedCount > 0 ? `Download PDF (${totalEditedCount})` : 'Download PDF'}
          </button>
        </div>
      </header>

      {/* Main Workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {/* Optional Thumbnail Rail (only shown for multi-page PDFs) */}
        {pages.length > 1 && (
          <nav
            aria-label="PDF pages"
            className="w-[104px] shrink-0 border-r border-[#e2e5ea] bg-white overflow-y-auto p-3 space-y-2.5 hidden sm:block"
          >
            {pages.map((p) => {
              const active = p.pageIndex === currentPageIndex;
              const pageEdits = p.blocks.filter(isBlockModified).length;
              return (
                <button
                  key={p.pageIndex}
                  onClick={() => void handleSelectPage(p.pageIndex)}
                  className="w-full group text-center block focus-visible:outline-none"
                >
                  <div
                    className={`rounded-md overflow-hidden border bg-[#f9fafb] aspect-[3/4] flex items-center justify-center transition-all ${
                      active
                        ? 'border-[#2563eb] ring-2 ring-[#2563eb]/20'
                        : 'border-[#e5e7eb] group-hover:border-[#9ca3af]'
                    }`}
                  >
                    {p.thumbnailUrl ? (
                      <img
                        src={p.thumbnailUrl}
                        alt={`Page ${p.pageIndex + 1}`}
                        className="w-full h-full object-contain bg-white"
                      />
                    ) : (
                      <span className="text-[11px] font-mono-tabular text-[#9ca3af]">
                        {p.pageIndex + 1}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex items-center justify-center gap-1 text-[11px] font-mono-tabular text-[#6b7280]">
                    <span className={active ? 'text-[#111827] font-semibold' : ''}>
                      {p.pageIndex + 1}
                    </span>
                    {pageEdits > 0 && (
                      <span className="text-[#2563eb]">· {pageEdits}</span>
                    )}
                  </div>
                </button>
              );
            })}
          </nav>
        )}

        {/* Central PDF Viewport */}
        <div ref={viewportWrapRef} className="flex-1 flex flex-col min-w-0 relative">
          {errorBanner && (
            <div className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-700 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span className="truncate">{errorBanner}</span>
              </div>
              <button
                onClick={() => setErrorBanner(null)}
                className="p-0.5 hover:bg-red-100 rounded"
                aria-label="Dismiss error"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {currentPage && (
            <PdfCanvasView
              pageState={currentPage}
              baseCanvas={currentBaseCanvas}
              zoom={zoom}
              selectedBlockId={selectedBlockId}
              tool={tool}
              compareOriginal={compareOriginal}
              isAnalyzingRegion={isAnalyzingRegion}
              onSelectBlock={setSelectedBlockId}
              onDrawRegionComplete={handleDrawRegionComplete}
              onSampleColor={handleSampleColor}
            />
          )}

          {/* Compact Floating Bottom Toolbar */}
          <div className="absolute bottom-5 left-1/2 -translate-x-1/2 flex items-center gap-1 px-2 py-1.5 rounded-xl bg-white/95 backdrop-blur border border-[#dce1e8] shadow-[0_8px_24px_-6px_rgba(15,23,42,0.16)] max-w-[95%]">
            {/* Page Nav */}
            {pages.length > 1 && (
              <>
                <button
                  onClick={() => void handleSelectPage(currentPageIndex - 1)}
                  disabled={currentPageIndex === 0}
                  title="Previous page"
                  className="w-8 h-8 rounded-lg flex items-center justify-center text-[#374151] hover:bg-[#f3f4f6] disabled:opacity-35"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="px-1.5 text-xs font-mono-tabular text-[#374151] whitespace-nowrap">
                  {currentPageIndex + 1} / {pages.length}
                </span>
                <button
                  onClick={() => void handleSelectPage(currentPageIndex + 1)}
                  disabled={currentPageIndex >= pages.length - 1}
                  title="Next page"
                  className="w-8 h-8 rounded-lg flex items-center justify-center text-[#374151] hover:bg-[#f3f4f6] disabled:opacity-35"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <div className="w-px h-5 bg-[#e5e7eb] mx-1" />
              </>
            )}

            {/* Zoom */}
            <button
              onClick={() => setZoom((z) => Number(Math.max(0.4, z - 0.15).toFixed(2)))}
              title="Zoom out"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-[#374151] hover:bg-[#f3f4f6]"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => currentPage && fitPageToViewport(currentPage.widthPt)}
              title="Fit page width"
              className="px-1.5 h-8 rounded-lg text-xs font-mono-tabular text-[#374151] hover:bg-[#f3f4f6] whitespace-nowrap"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              onClick={() => setZoom((z) => Number(Math.min(2.6, z + 0.15).toFixed(2)))}
              title="Zoom in"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-[#374151] hover:bg-[#f3f4f6]"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>

            <div className="w-px h-5 bg-[#e5e7eb] mx-1" />

            {/* Tools */}
            <button
              onClick={() => setTool('select')}
              title="Select & edit text"
              className={`h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tool === 'select'
                  ? 'bg-[#eef2ff] text-[#2563eb]'
                  : 'text-[#374151] hover:bg-[#f3f4f6]'
              }`}
            >
              <MousePointer2 className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Edit</span>
            </button>

            <button
              onClick={() => setTool((t) => (t === 'draw-ocr' ? 'select' : 'draw-ocr'))}
              title="Draw a tight box around any missed text, number, or photo area"
              className={`h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tool === 'draw-ocr'
                  ? 'bg-[#2563eb] text-white'
                  : 'text-[#374151] hover:bg-[#f3f4f6]'
              }`}
            >
              <Crop className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Select area</span>
            </button>

            <button
              onClick={() => void handleRunDeepDetect()}
              disabled={isAnalyzingPage}
              title="Scan the entire page to detect editable text, Arabic, English, and numbers"
              className={`h-8 px-3 rounded-lg flex items-center gap-1.5 text-xs font-medium disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors ${
                (currentPage?.blocks.length ?? 0) === 0
                  ? 'bg-[#111827] text-white hover:bg-[#1f2937]'
                  : 'text-[#374151] hover:bg-[#f3f4f6]'
              }`}
            >
              {isAnalyzingPage ? (
                <div className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
              ) : (
                <ScanText className="w-3.5 h-3.5" />
              )}
              <span>{isAnalyzingPage ? 'Scanning…' : 'Scan page'}</span>
            </button>

            <div className="w-px h-5 bg-[#e5e7eb] mx-1" />

            {/* Compare Original (hold to peek) */}
            <button
              onPointerDown={() => setCompareOriginal(true)}
              onPointerUp={() => setCompareOriginal(false)}
              onPointerLeave={() => setCompareOriginal(false)}
              disabled={totalEditedCount === 0}
              title="Hold to compare against the original PDF"
              className="h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-medium text-[#374151] hover:bg-[#f3f4f6] disabled:opacity-35 select-none whitespace-nowrap shrink-0"
            >
              <Eye className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Compare</span>
            </button>

            {/* Undo / Redo */}
            <button
              onClick={handleUndo}
              disabled={historyPast.length === 0}
              title="Undo"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-[#374151] hover:bg-[#f3f4f6] disabled:opacity-35"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={handleRedo}
              disabled={historyFuture.length === 0}
              title="Redo"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-[#374151] hover:bg-[#f3f4f6] disabled:opacity-35"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Active tool hint strip */}
          {tool !== 'select' && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded-lg bg-[#111827] text-white text-xs font-medium shadow-lg flex items-center gap-2">
              <span>
                {tool === 'draw-ocr'
                  ? 'Drag a box over any text, number, or blank area to edit'
                  : 'Click any letter on the page to sample its exact ink color'}
              </span>
              <button
                onClick={() => setTool('select')}
                className="text-white/70 hover:text-white underline text-[11px]"
              >
                Cancel
              </button>
            </div>
          )}

          {/* Subtle Toast */}
          {toastMsg && (
            <div className="absolute top-4 right-4 px-3.5 py-2 rounded-lg bg-[#111827] text-white text-xs font-medium shadow-lg flex items-center gap-2 pointer-events-none">
              <Check className="w-3.5 h-3.5 text-emerald-400" />
              <span>{toastMsg}</span>
            </div>
          )}
        </div>

        {/* Right Inspector Sidebar */}
        <InspectorPanel
          blocks={currentPage?.blocks ?? []}
          selectedBlock={selectedBlock}
          onSelectBlock={setSelectedBlockId}
          onUpdateBlock={handleUpdateBlock}
          onResetBlock={handleResetBlock}
          onDeleteBlock={handleDeleteBlock}
          eyedropperActive={tool === 'eyedropper'}
          onToggleEyedropper={() => setTool((t) => (t === 'eyedropper' ? 'select' : 'eyedropper'))}
          onRunDeepDetect={() => void handleRunDeepDetect()}
          isAnalyzing={isAnalyzingPage}
        />
      </div>
    </div>
  );
}
