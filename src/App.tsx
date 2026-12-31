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
  PanelLeft,
  PanelRight,
  Paintbrush,
  Pipette,
  Sparkles,
  Cpu,
} from 'lucide-react';
import type { BoundingBoxNorm, BrushStroke, EngineMode, PageState, TextBlock, TextStyle } from './types/pdf';
import {
  analyzePageWithAI,
  exportEditedPdf,
  extractNativeBlocks,
  getPageEditCount,
  isBlockModified,
  loadPdfFile,
  mergeScannedBlocksPreservingEdits,
  renderPageToCanvas,
  triggerPdfDownload,
  type LoadedPdfSession,
} from './lib/pdfEngine';
import { ensureFontLoaded } from './lib/fonts';
import { captureBeforeAfterCrops, sampleBlockPixels } from './lib/imageForensics';
import {
  canvasToPdfFile,
  detectNeedsScanEnhancement,
  enhanceAsCleanScan,
  isImageFile,
  loadImageToCanvas,
  type DocumentQuad,
  type ScanEnhanceMode,
} from './lib/documentScanner';
import {
  buildMemoryPromptPayload,
  clearAiMemory,
  loadAiMemory,
  recordManualEditLearning,
  recordUserInstruction,
  type AiMemoryState,
} from './lib/aiMemory';
import { analyzePageLocally } from './lib/localOcrEngine';
import { runLocalRuleEdit } from './lib/localCommandEngine';
import { UploadScreen } from './components/UploadScreen';
import { InspectorPanel } from './components/InspectorPanel';
import { AgentChatPanel, type AgentMessage } from './components/AgentChatPanel';
import { PdfCanvasView, type InteractionTool } from './components/PdfCanvasView';
import { ScanEnhanceModal } from './components/ScanEnhanceModal';
// === [TOKEN TRACKER START] Comment out to disable token tracking ===
import { TokenUsageMonitor } from './components/TokenUsageMonitor';
import {
  SHOW_TOKEN_USAGE_TRACKER,
  type TokenRequestKind,
  type TokenUsageEvent,
  type TokenUsageMetrics,
} from './lib/tokenUsage';
// === [TOKEN TRACKER END] ===
// === [LOCAL MODE FLAG] Set SHOW_LOCAL_MODE = false in src/lib/featureFlags.ts to hide local mode ===
import { SHOW_LOCAL_MODE } from './lib/featureFlags';

function clonePages(pages: PageState[]): PageState[] {
  return pages.map((p) => ({
    ...p,
    blocks: p.blocks.map((b) => ({
      ...b,
      box: { ...b.box },
      originalBox: b.originalBox ? { ...b.originalBox } : undefined,
      erasePad: b.erasePad ? { ...b.erasePad } : undefined,
      style: { ...b.style },
      originalStyle: { ...b.originalStyle },
    })),
    brushStrokes: p.brushStrokes
      ? p.brushStrokes.map((s) => ({
          ...s,
          points: s.points.map((pt) => ({ ...pt })),
        }))
      : [],
  }));
}

function stylesDiffer(
  a: TextStyle,
  aOx: number,
  aOy: number,
  b: TextStyle,
  bOx: number,
  bOy: number,
): boolean {
  return (
    a.fontFamily !== b.fontFamily ||
    Math.abs(a.fontSizePt - b.fontSizePt) >= 0.2 ||
    a.fontWeight !== b.fontWeight ||
    a.italic !== b.italic ||
    a.color.toLowerCase() !== b.color.toLowerCase() ||
    a.align !== b.align ||
    a.direction !== b.direction ||
    Math.abs(a.letterSpacingPt - b.letterSpacingPt) >= 0.08 ||
    Math.abs(a.rotationDeg - b.rotationDeg) >= 0.2 ||
    Math.abs(a.opacity - b.opacity) >= 0.02 ||
    Math.abs(a.blurPx - b.blurPx) >= 0.04 ||
    Math.abs(a.grainStrength - b.grainStrength) >= 0.05 ||
    Math.abs(aOx - bOx) >= 0.2 ||
    Math.abs(aOy - bOy) >= 0.2
  );
}

export default function App() {
  const openInputRef = useRef<HTMLInputElement>(null);
  const sessionRef = useRef<LoadedPdfSession | null>(null);
  const viewportWrapRef = useRef<HTMLDivElement>(null);
  const transformSnapshotRef = useRef<PageState[] | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);
  const scanTimedOutRef = useRef(false);
  const regionAbortRef = useRef<AbortController | null>(null);
  const regionTimedOutRef = useRef(false);
  const agentAbortRef = useRef<AbortController | null>(null);
  const agentTimedOutRef = useRef(false);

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
  const [pendingScanImage, setPendingScanImage] = useState<{
    fileName: string;
    canvas: HTMLCanvasElement;
    reasons: string[];
  } | null>(null);
  const [isApplyingScanEnhance, setIsApplyingScanEnhance] = useState(false);

  const [historyPast, setHistoryPast] = useState<PageState[][]>([]);
  const [historyFuture, setHistoryFuture] = useState<PageState[][]>([]);

  const [leftOpen, setLeftOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );
  const [rightOpen, setRightOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );
  const [agentMessages, setAgentMessages] = useState<AgentMessage[]>([]);
  const [isAgentBusy, setIsAgentBusy] = useState(false);
  const [agentBusyText, setAgentBusyText] = useState<string>('جارٍ المقارنة والمطابقة…');
  const [showCutMarginOutline, setShowCutMarginOutline] = useState(false);
  const [sidebarHoveredBlockId, setSidebarHoveredBlockId] = useState<string | null>(null);

  // Freehand background color brush ("drawer") tool state
  const [brushColor, setBrushColor] = useState('#ffffff');
  const [brushThickness, setBrushThickness] = useState(8);
  const [brushLayer, setBrushLayer] = useState<'below' | 'above'>('below');
  const [eyedropperTarget, setEyedropperTarget] = useState<'ink' | 'brush'>('ink');

  // Dual-engine mode: 'ai' (Gemini cloud) vs 'local' (100% client-side libraries, $0 cost)
  const [engineMode, setEngineMode] = useState<EngineMode>(() => {
    if (!SHOW_LOCAL_MODE) return 'ai';
    try {
      return localStorage.getItem('claritypdf_engine_mode_v1') === 'local' ? 'local' : 'ai';
    } catch {
      return 'ai';
    }
  });
  const [localScanProgress, setLocalScanProgress] = useState<number | null>(null);

  // Persistent AI editing memory (learns user preferences & AI->user corrections over time)
  const [aiMemory, setAiMemory] = useState<AiMemoryState>(() => loadAiMemory());
  const lastAiEditRef = useRef<
    Record<string, { style: TextStyle; offsetXPt: number; offsetYPt: number }>
  >({});
  const lastCommittedStyleRef = useRef<
    Record<string, { style: TextStyle; offsetXPt: number; offsetYPt: number }>
  >({});

  // === [TOKEN TRACKER START] Comment out to disable token tracking ===
  const [tokenEvents, setTokenEvents] = useState<TokenUsageEvent[]>([]);
  const recordTokenEvent = useCallback(
    (kind: TokenRequestKind, label: string, usage?: TokenUsageMetrics) => {
      if (!SHOW_TOKEN_USAGE_TRACKER || !usage) return;
      setTokenEvents((prev) => [
        ...prev.slice(-49),
        {
          id: `tok_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          kind,
          label,
          usage,
        },
      ]);
    },
    [],
  );
  // === [TOKEN TRACKER END] ===

  const openLeftPanel = useCallback(() => {
    setLeftOpen(true);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setRightOpen(false);
    }
  }, []);

  const openRightPanel = useCallback(() => {
    setRightOpen(true);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setLeftOpen(false);
    }
  }, []);

  // Preload key Arabic + Latin fonts quietly on mount for crisp immediate rendering
  useEffect(() => {
    void Promise.all([
      ensureFontLoaded('dm-sans', 400),
      ensureFontLoaded('dm-sans', 700),
      ensureFontLoaded('times-serif', 400),
      ensureFontLoaded('noto-sans-arabic', 400),
      ensureFontLoaded('noto-sans-arabic', 700),
      ensureFontLoaded('noto-naskh-arabic', 400),
      ensureFontLoaded('noto-naskh-arabic', 500),
      ensureFontLoaded('amiri', 400),
    ]);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr));
    }, 2800);
  }, []);

  const handleChangeEngineMode = useCallback(
    (mode: EngineMode) => {
      if (!SHOW_LOCAL_MODE && mode === 'local') return;
      setEngineMode(mode);
      setLocalScanProgress(null);
      try {
        localStorage.setItem('claritypdf_engine_mode_v1', mode);
      } catch {
        // Ignore storage errors
      }
      showToast(
        mode === 'local'
          ? 'تم التبديل إلى الوضع المحلي المجاني (بدون AI)'
          : 'تم التبديل إلى وضع الذكاء الاصطناعي (AI)',
      );
    },
    [showToast],
  );

  const currentPage = pages[currentPageIndex] ?? null;
  const currentBaseCanvas = sessionRef.current?.pageCanvases.get(currentPageIndex) ?? null;

  const selectedBlock = useMemo(() => {
    if (!currentPage || !selectedBlockId) return null;
    return currentPage.blocks.find((b) => b.id === selectedBlockId) ?? null;
  }, [currentPage, selectedBlockId]);

  const totalEditedCount = useMemo(
    () => pages.reduce((sum, p) => sum + getPageEditCount(p), 0),
    [pages],
  );

  const fitPageToViewport = useCallback(
    (pageWpt: number) => {
      const isDesktop = window.innerWidth >= 1024;
      const showThumbRail = window.innerWidth >= 640 && pages.length > 1;
      const sideW =
        (showThumbRail ? 104 : 0) +
        (isDesktop && leftOpen ? 300 : 0) +
        (isDesktop && rightOpen ? 292 : 0) +
        (isDesktop ? 72 : 24);
      const availW = window.innerWidth - sideW;
      if (availW > 180 && pageWpt > 0) {
        const ideal = availW / (pageWpt * 1.333);
        setZoom(Number(Math.max(0.25, Math.min(1.5, ideal)).toFixed(2)));
      }
    },
    [pages.length, leftOpen, rightOpen],
  );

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
      scanAbortRef.current?.abort();
      scanAbortRef.current = null;
      regionAbortRef.current?.abort();
      regionAbortRef.current = null;
      agentAbortRef.current?.abort();
      agentAbortRef.current = null;
      setIsAnalyzingPage(false);
      setIsAnalyzingRegion(false);
      setIsLoadingFile(true);
      setErrorBanner(null);
      setSelectedBlockId(null);
      setSidebarHoveredBlockId(null);
      setHistoryPast([]);
      setHistoryFuture([]);
      setAgentMessages([]);
      setIsAgentBusy(false);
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
        const isDesktop = window.innerWidth >= 1024;
        const showThumbRail = window.innerWidth >= 640 && session.pageCount > 1;
        const sideW =
          (showThumbRail ? 104 : 0) +
          (isDesktop && leftOpen ? 300 : 0) +
          (isDesktop && rightOpen ? 292 : 0) +
          (isDesktop ? 72 : 24);
        const availW = window.innerWidth - sideW;
        if (availW > 180 && first.widthPt > 0) {
          const ideal = availW / (first.widthPt * 1.333);
          setZoom(Number(Math.max(0.25, Math.min(1.35, ideal)).toFixed(2)));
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
            ? 'هذا الملف محمي بكلمة مرور. يرجى إزالة الحماية أولاً.'
            : 'تعذر فتح ملف PDF هذا. يرجى تجربة ملف آخر.',
        );
      } finally {
        setIsLoadingFile(false);
      }
    },
    [ensurePageRendered, leftOpen, rightOpen],
  );

  const handleSelectIncomingFile = useCallback(
    async (file: File) => {
      setErrorBanner(null);
      if (isImageFile(file)) {
        setIsLoadingFile(true);
        try {
          const canvas = await loadImageToCanvas(file, 2200);
          const scanCheck = detectNeedsScanEnhancement(canvas);
          if (scanCheck.needsScan) {
            setIsLoadingFile(false);
            setPendingScanImage({
              fileName: file.name,
              canvas,
              reasons: scanCheck.reasons,
            });
            return;
          }
          const pdfFile = await canvasToPdfFile(canvas, file.name);
          await handleOpenPdf(pdfFile);
          showToast('تم تحويل الصورة إلى PDF بنجاح');
        } catch (err: any) {
          setIsLoadingFile(false);
          setErrorBanner(err?.message || 'تعذر قراءة الصورة وتحويلها إلى PDF.');
        }
        return;
      }
      await handleOpenPdf(file);
    },
    [handleOpenPdf, showToast],
  );

  const handleConfirmEnhancedScan = useCallback(
    async (mode: ScanEnhanceMode, corners: DocumentQuad, workingCanvas: HTMLCanvasElement) => {
      if (!pendingScanImage) return;
      setIsApplyingScanEnhance(true);
      try {
        const enhanced = enhanceAsCleanScan(workingCanvas, mode, corners);
        const pdfFile = await canvasToPdfFile(enhanced, pendingScanImage.fileName);
        setPendingScanImage(null);
        await handleOpenPdf(pdfFile);
        showToast('تم تحسين الصورة وقصها وتحويلها إلى PDF');
      } catch (err: any) {
        setErrorBanner(err?.message || 'تعذر تحسين الصورة.');
      } finally {
        setIsApplyingScanEnhance(false);
      }
    },
    [handleOpenPdf, pendingScanImage, showToast],
  );

  const handleKeepOriginalScan = useCallback(async () => {
    if (!pendingScanImage) return;
    setIsApplyingScanEnhance(true);
    try {
      const pdfFile = await canvasToPdfFile(pendingScanImage.canvas, pendingScanImage.fileName);
      setPendingScanImage(null);
      await handleOpenPdf(pdfFile);
      showToast('تم تحويل الصورة الأصلية إلى PDF');
    } catch (err: any) {
      setErrorBanner(err?.message || 'تعذر تحويل الصورة إلى PDF.');
    } finally {
      setIsApplyingScanEnhance(false);
    }
  }, [handleOpenPdf, pendingScanImage, showToast]);

  // Render switched page immediately without starting a scan
  const handleSelectPage = useCallback(
    async (pageIdx: number) => {
      const session = sessionRef.current;
      if (!session || pageIdx < 0 || pageIdx >= session.pageCount) return;
      setCurrentPageIndex(pageIdx);
      setSelectedBlockId(null);
      setSidebarHoveredBlockId(null);
      setTool('select');

      const target = pages[pageIdx];
      if (!target || target.renderWidth === 0) {
        await ensurePageRendered(pageIdx, session);
      }
    },
    [pages, ensurePageRendered],
  );

  const handleCancelScan = useCallback(() => {
    let cancelled = false;
    if (scanAbortRef.current) {
      scanTimedOutRef.current = false;
      scanAbortRef.current.abort();
      scanAbortRef.current = null;
      cancelled = true;
    }
    if (regionAbortRef.current) {
      regionTimedOutRef.current = false;
      regionAbortRef.current.abort();
      regionAbortRef.current = null;
      cancelled = true;
    }
    setIsAnalyzingPage(false);
    setIsAnalyzingRegion(false);
    setLocalScanProgress(null);
    if (cancelled) {
      showToast('تم إلغاء المسح');
    }
  }, [showToast]);

  const handleRunDeepDetect = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || !currentPage) return;

    // Cancel any previous in-flight scan cleanly
    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;
    scanTimedOutRef.current = false;

    const timeoutMs = engineMode === 'local' ? 65000 : 26000;
    const timeoutId = window.setTimeout(() => {
      if (scanAbortRef.current === controller) {
        scanTimedOutRef.current = true;
        controller.abort();
      }
    }, timeoutMs);

    setIsAnalyzingPage(true);
    setLocalScanProgress(null);
    setErrorBanner(null);

    try {
      let canvas = session.pageCanvases.get(currentPageIndex);
      if (!canvas) {
        const rendered = await renderPageToCanvas(session, currentPageIndex);
        canvas = rendered.canvas;
      }
      if (controller.signal.aborted) return;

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
      if (controller.signal.aborted) return;

      if (!nativeRes.needsVisualOcr && nativeRes.blocks.length > 0) {
        // Digital PDF with clean embedded text — instant scan!
        nextBlocks = nativeRes.blocks;
      } else if (engineMode === 'local') {
        const result = await analyzePageLocally(
          canvas,
          currentPageIndex,
          currentPage.heightPt,
          undefined,
          controller.signal,
          (pct) => setLocalScanProgress(pct),
        );
        if (controller.signal.aborted) return;
        nextBlocks = result.blocks;
        isScannedOrPhoto = result.isScannedOrPhoto;
        estimatedBlur = result.estimatedBlur;
        estimatedGrain = result.estimatedGrain;
      } else {
        const result = await analyzePageWithAI(
          canvas,
          currentPageIndex,
          currentPage.heightPt,
          undefined,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        // === [TOKEN TRACKER START] ===
        recordTokenEvent('scan-page', `صفحة ${currentPageIndex + 1}`, result.tokenUsage);
        // === [TOKEN TRACKER END] ===
        nextBlocks = result.blocks;
        isScannedOrPhoto = result.isScannedOrPhoto;
        estimatedBlur = result.estimatedBlur;
        estimatedGrain = result.estimatedGrain;
      }

      const mergeStats = mergeScannedBlocksPreservingEdits(currentPage.blocks, nextBlocks);

      setHistoryPast((past) => [...past.slice(-24), clonePages(pages)]);
      setHistoryFuture([]);

      setPages((prev) =>
        prev.map((p) => {
          if (p.pageIndex !== currentPageIndex) return p;
          const merged = mergeScannedBlocksPreservingEdits(p.blocks, nextBlocks);
          return {
            ...p,
            blocks: merged.blocks,
            nativeExtracted: true,
            aiAnalyzed: nativeRes.needsVisualOcr || nativeRes.blocks.length === 0,
            isScannedOrPhoto,
            estimatedBlur,
            estimatedGrain,
          };
        }),
      );

      const usedLocalOcr = engineMode === 'local' && (nativeRes.needsVisualOcr || nativeRes.blocks.length === 0);
      const modeSuffix = usedLocalOcr ? ' (محلياً بدون AI)' : '';
      if (mergeStats.keptCount > 0) {
        showToast(
          `تمت إضافة ${mergeStats.addedCount} نص جديد مع الحفاظ على ${mergeStats.keptCount} تعديل${modeSuffix}`,
        );
      } else {
        showToast(`تم اكتشاف ${mergeStats.addedCount} نص قابل للتعديل${modeSuffix}`);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        if (scanTimedOutRef.current) {
          setErrorBanner('استغرق المسح وقتاً طويلاً وتوقف تلقائياً. جرّب تحديد منطقة أصغر.');
        }
        return;
      }
      setErrorBanner(err?.message || 'فشل مسح الصفحة.');
    } finally {
      window.clearTimeout(timeoutId);
      if (scanAbortRef.current === controller) {
        scanAbortRef.current = null;
        setIsAnalyzingPage(false);
        setLocalScanProgress(null);
      }
    }
  }, [currentPage, currentPageIndex, engineMode, pages, recordTokenEvent, showToast]);

  const handleDrawRegionComplete = useCallback(
    async (box: BoundingBoxNorm) => {
      const session = sessionRef.current;
      if (!session || !currentPage) return;
      const canvas = session.pageCanvases.get(currentPageIndex);
      if (!canvas) return;

      regionAbortRef.current?.abort();
      const controller = new AbortController();
      regionAbortRef.current = controller;
      regionTimedOutRef.current = false;
      const timeoutId = window.setTimeout(() => {
        if (regionAbortRef.current === controller) {
          regionTimedOutRef.current = true;
          controller.abort();
        }
      }, engineMode === 'local' ? 65000 : 24000);

      setTool('select');
      setIsAnalyzingRegion(true);
      setLocalScanProgress(null);
      setErrorBanner(null);

      try {
        const result =
          engineMode === 'local'
            ? await analyzePageLocally(
                canvas,
                currentPageIndex,
                currentPage.heightPt,
                box,
                controller.signal,
                (pct) => setLocalScanProgress(pct),
              )
            : await analyzePageWithAI(
                canvas,
                currentPageIndex,
                currentPage.heightPt,
                box,
                controller.signal,
              );
        if (controller.signal.aborted) return;
        // === [TOKEN TRACKER START] ===
        if (engineMode === 'ai') {
          recordTokenEvent(
            'scan-region',
            `منطقة (صفحة ${currentPageIndex + 1})`,
            (result as { tokenUsage?: TokenUsageMetrics }).tokenUsage,
          );
        }
        // === [TOKEN TRACKER END] ===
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
          showToast('تم استخراج المنطقة المحددة');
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
            originalBox: { ...box },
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
          showToast('تمت إضافة مساحة نصية');
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || controller.signal.aborted) {
          if (regionTimedOutRef.current) {
            setErrorBanner('استغرقت قراءة المنطقة وقتاً طويلاً. يرجى المحاولة مرة أخرى.');
          }
          return;
        }
        setErrorBanner(err?.message || 'تعذر قراءة النص داخل المربع المحدد.');
      } finally {
        window.clearTimeout(timeoutId);
        if (regionAbortRef.current === controller) {
          regionAbortRef.current = null;
          setIsAnalyzingRegion(false);
          setLocalScanProgress(null);
        }
      }
    },
    [currentPage, currentPageIndex, engineMode, pages, recordTokenEvent, showToast],
  );

  const handleUpdateBlock = useCallback(
    (id: string, updater: (b: TextBlock) => TextBlock, recordHistory = false) => {
      const currPage = pages.find((p) => p.pageIndex === currentPageIndex);
      const prevBlock = currPage?.blocks.find((b) => b.id === id) ?? null;

      if (recordHistory) {
        setHistoryPast((past) => [...past.slice(-24), clonePages(pages)]);
        setHistoryFuture([]);

        if (prevBlock) {
          const nextBlock = updater(prevBlock);
          const baseline = lastCommittedStyleRef.current[id] ?? {
            style: prevBlock.originalStyle,
            offsetXPt: 0,
            offsetYPt: 0,
          };
          const styleChanged = stylesDiffer(
            baseline.style,
            baseline.offsetXPt,
            baseline.offsetYPt,
            nextBlock.style,
            nextBlock.offsetXPt,
            nextBlock.offsetYPt,
          );
          if (styleChanged) {
            const aiSnap = lastAiEditRef.current[id] ?? null;
            setAiMemory((mem) => recordManualEditLearning(mem, nextBlock, aiSnap));
            lastCommittedStyleRef.current[id] = {
              style: { ...nextBlock.style },
              offsetXPt: nextBlock.offsetXPt,
              offsetYPt: nextBlock.offsetYPt,
            };
            // Clear pending AI snapshot once learned so subsequent manual tweaks compare cleanly
            if (aiSnap) delete lastAiEditRef.current[id];
          }
        }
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

  const handleAddBrushStroke = useCallback(
    (stroke: BrushStroke) => {
      setHistoryPast((past) => [...past.slice(-24), clonePages(pages)]);
      setHistoryFuture([]);
      setPages((prev) =>
        prev.map((p) =>
          p.pageIndex === currentPageIndex
            ? {
                ...p,
                brushStrokes: [...(p.brushStrokes ?? []), stroke],
              }
            : p,
        ),
      );
    },
    [currentPageIndex, pages],
  );

  const handleUndoBrushStroke = useCallback(() => {
    const curr = pages.find((p) => p.pageIndex === currentPageIndex);
    if (!curr?.brushStrokes || curr.brushStrokes.length === 0) return;
    setHistoryPast((past) => [...past.slice(-24), clonePages(pages)]);
    setHistoryFuture([]);
    setPages((prev) =>
      prev.map((p) =>
        p.pageIndex === currentPageIndex
          ? {
              ...p,
              brushStrokes: (p.brushStrokes ?? []).slice(0, -1),
            }
          : p,
      ),
    );
  }, [currentPageIndex, pages]);

  const handleClearBrushStrokes = useCallback(() => {
    const curr = pages.find((p) => p.pageIndex === currentPageIndex);
    if (!curr?.brushStrokes || curr.brushStrokes.length === 0) return;
    setHistoryPast((past) => [...past.slice(-24), clonePages(pages)]);
    setHistoryFuture([]);
    setPages((prev) =>
      prev.map((p) =>
        p.pageIndex === currentPageIndex ? { ...p, brushStrokes: [] } : p,
      ),
    );
  }, [currentPageIndex, pages]);

  const handleTransformStart = useCallback(() => {
    transformSnapshotRef.current = clonePages(pages);
  }, [pages]);

  const handleTransformEnd = useCallback((didChange: boolean) => {
    const snap = transformSnapshotRef.current;
    transformSnapshotRef.current = null;
    if (didChange && snap) {
      setHistoryPast((past) => [...past.slice(-24), snap]);
      setHistoryFuture([]);
    }
  }, []);

  const handleResetBlock = useCallback(
    (id: string) => {
      handleUpdateBlock(
        id,
        (b) => ({
          ...b,
          text: b.originalText,
          box: b.originalBox ? { ...b.originalBox } : b.box,
          offsetXPt: 0,
          offsetYPt: 0,
          erasePad: { top: 0, right: 0, bottom: 0, left: 0 },
          userRotated: false,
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
      if (eyedropperTarget === 'brush') {
        setBrushColor(hex);
        setTool('brush');
        showToast(`تم اختيار لون الفرشاة ${hex}`);
        return;
      }
      if (selectedBlockId) {
        handleUpdateBlock(
          selectedBlockId,
          (b) => ({ ...b, style: { ...b.style, color: hex } }),
          true,
        );
        showToast(`تم التقاط لون الحبر ${hex}`);
      }
      setTool('select');
    },
    [eyedropperTarget, handleUpdateBlock, selectedBlockId, showToast],
  );

  const handleDownloadPdf = useCallback(async () => {
    const session = sessionRef.current;
    if (!session) return;
    setIsExporting(true);
    setErrorBanner(null);

    try {
      const pdfBytes = await exportEditedPdf(session, pages);
      triggerPdfDownload(pdfBytes, session.fileName);
      showToast('تم تنزيل ملف PDF المعدّل');
    } catch (err: any) {
      setErrorBanner(err?.message || 'فشل تصدير ملف PDF المعدّل.');
    } finally {
      setIsExporting(false);
    }
  }, [pages, showToast]);

  const sendToAgent = useCallback(
    async ({
      message,
      audioBase64,
      audioMimeType,
      forceCompare = false,
    }: {
      message?: string;
      audioBase64?: string;
      audioMimeType?: string;
      forceCompare?: boolean;
    }) => {
      if (!currentPage || isAgentBusy) return;

      const isVoice = Boolean(audioBase64 && audioMimeType);
      const userMsgId = `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      setAgentMessages((prev) => [
        ...prev,
        {
          id: userMsgId,
          role: 'user',
          text: isVoice ? 'جارٍ تفريغ الرسالة الصوتية…' : (message ?? '').trim(),
          isVoice,
        },
      ]);
      const controller = new AbortController();
      agentAbortRef.current = controller;
      agentTimedOutRef.current = false;
      let timeoutId = window.setTimeout(() => {
        if (agentAbortRef.current === controller) {
          agentTimedOutRef.current = true;
          controller.abort();
        }
      }, engineMode === 'local' ? 65000 : 24000);

      setIsAgentBusy(true);
      setAgentBusyText(
        engineMode === 'local' ? 'جارٍ التنفيذ محلياً (بدون AI)…' : 'جارٍ المقارنة والمطابقة…',
      );

      let beforeThumb: string | undefined;
      let afterThumb: string | undefined;

      try {
        if (isVoice && engineMode === 'local') {
          setAgentMessages((prev) => [
            ...prev,
            {
              id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              role: 'assistant',
              text: 'التسجيل الصوتي يتطلب وضع الذكاء الاصطناعي (AI). في الوضع المحلي المجاني يمكنك كتابة أمرك أو استخدام المحرر اليدوي.',
              error: true,
            },
          ]);
          return;
        }

        // If user has NOT scanned the page AND has NO selected blocks in the All tab yet,
        // auto-scan the whole page first. If they already selected content in the All tab,
        // let the assistant look smartly inside those blocks first without overriding with a full scan.
        let activeBlocks: TextBlock[] = currentPage.blocks;
        const session = sessionRef.current;
        const hasFullPageScan = Boolean(currentPage.nativeExtracted || currentPage.aiAnalyzed);
        const isPartialSelection = !hasFullPageScan && activeBlocks.length > 0;
        if (!hasFullPageScan && activeBlocks.length === 0 && session) {
          setAgentBusyText(
            engineMode === 'local'
              ? 'جارٍ المسح المحلي (Tesseract) تلقائياً…'
              : 'جارٍ مسح الصفحة تلقائياً لتنفيذ طلبك…',
          );
          let canvas = session.pageCanvases.get(currentPageIndex);
          if (!canvas) {
            const rendered = await renderPageToCanvas(session, currentPageIndex);
            canvas = rendered.canvas;
          }
          if (controller.signal.aborted) return;

          const nativeRes = await extractNativeBlocks(
            session,
            currentPageIndex,
            canvas,
            currentPage.widthPt,
            currentPage.heightPt,
          );
          if (controller.signal.aborted) return;

          let scannedBlocks: TextBlock[] = [];
          let isScannedOrPhoto = false;
          let estimatedBlur = 0;
          let estimatedGrain = 0;

          if (!nativeRes.needsVisualOcr && nativeRes.blocks.length > 0) {
            scannedBlocks = nativeRes.blocks;
          } else if (engineMode === 'local') {
            const scanRes = await analyzePageLocally(
              canvas,
              currentPageIndex,
              currentPage.heightPt,
              undefined,
              controller.signal,
              (pct) => setAgentBusyText(`جارٍ المسح المحلي (Tesseract)… ${pct}%`),
            );
            if (controller.signal.aborted) return;
            scannedBlocks = scanRes.blocks;
            isScannedOrPhoto = scanRes.isScannedOrPhoto;
            estimatedBlur = scanRes.estimatedBlur;
            estimatedGrain = scanRes.estimatedGrain;
          } else {
            const scanRes = await analyzePageWithAI(
              canvas,
              currentPageIndex,
              currentPage.heightPt,
              undefined,
              controller.signal,
            );
            if (controller.signal.aborted) return;
            // === [TOKEN TRACKER START] ===
            recordTokenEvent('scan-page', `مسح تلقائي (ص ${currentPageIndex + 1})`, scanRes.tokenUsage);
            // === [TOKEN TRACKER END] ===
            scannedBlocks = scanRes.blocks;
            isScannedOrPhoto = scanRes.isScannedOrPhoto;
            estimatedBlur = scanRes.estimatedBlur;
            estimatedGrain = scanRes.estimatedGrain;
          }

          const mergedNow = mergeScannedBlocksPreservingEdits(activeBlocks, scannedBlocks);
          if (mergedNow.blocks.length === 0) {
            setAgentMessages((prev) => [
              ...prev,
              {
                id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                role: 'assistant',
                text: 'لم يتم العثور على نص قابل للقراءة في هذه الصفحة. جرّب أداة «تحديد منطقة» حول النص المطلوب ثم أعد الطلب.',
                error: true,
              },
            ]);
            return;
          }

          activeBlocks = mergedNow.blocks;
          setPages((prev) =>
            prev.map((p) => {
              if (p.pageIndex !== currentPageIndex) return p;
              const merged = mergeScannedBlocksPreservingEdits(p.blocks, scannedBlocks);
              return {
                ...p,
                blocks: merged.blocks,
                nativeExtracted: true,
                aiAnalyzed: nativeRes.needsVisualOcr || nativeRes.blocks.length === 0,
                isScannedOrPhoto,
                estimatedBlur,
                estimatedGrain,
              };
            }),
          );

          // Reset timeout window for the edit step itself
          window.clearTimeout(timeoutId);
          timeoutId = window.setTimeout(() => {
            if (agentAbortRef.current === controller) {
              agentTimedOutRef.current = true;
              controller.abort();
            }
          }, 22000);
          setAgentBusyText('جارٍ تنفيذ التعديل على الصفحة…');
        }

        const resolvedBaseCanvas =
          session?.pageCanvases.get(currentPageIndex) ?? currentBaseCanvas;

        const shouldCaptureCrops =
          Boolean(selectedBlock && resolvedBaseCanvas) &&
          (forceCompare || (selectedBlock ? isBlockModified(selectedBlock) : false));

        if (shouldCaptureCrops && selectedBlock && resolvedBaseCanvas) {
          const crops = captureBeforeAfterCrops(
            resolvedBaseCanvas,
            selectedBlock,
            currentPage.heightPt,
            currentPage.brushStrokes,
            currentPage.widthPt,
          );
          beforeThumb = crops.beforeDataUrl;
          afterThumb = crops.afterDataUrl;
        }

        const compactBlocks = activeBlocks.map((b) => ({
          id: b.id,
          text: b.text,
          originalText: b.originalText,
          box: {
            x: Number(b.box.x.toFixed(3)),
            y: Number(b.box.y.toFixed(3)),
            w: Number(b.box.w.toFixed(3)),
            h: Number(b.box.h.toFixed(3)),
          },
          style: {
            fontFamily: b.style.fontFamily,
            fontSizePt: b.style.fontSizePt,
            fontWeight: b.style.fontWeight,
            italic: b.style.italic,
            color: b.style.color,
            align: b.style.align,
            direction: b.style.direction,
            letterSpacingPt: b.style.letterSpacingPt,
            rotationDeg: b.style.rotationDeg,
            opacity: b.style.opacity,
            blurPx: b.style.blurPx,
            grainStrength: b.style.grainStrength,
          },
          offsetXPt: b.offsetXPt,
          offsetYPt: b.offsetYPt,
          fitMode: b.fitMode,
        }));

        const selectedPayload = selectedBlock
          ? compactBlocks.find((b) => b.id === selectedBlock.id) ?? null
          : null;

        const learnedProfile = buildMemoryPromptPayload(aiMemory, selectedBlock?.text);

        if (message && message.trim()) {
          setAiMemory((mem) => recordUserInstruction(mem, message, selectedBlock?.text));
        }

        let data: any = {};

        if (engineMode === 'local') {
          // 100% client-side library execution — ZERO AI API calls ($0 cost)
          data = runLocalRuleEdit({
            message: message || '',
            selectedBlock,
            pageBlocks: activeBlocks,
            baseCanvas: resolvedBaseCanvas,
            pageHeightPt: currentPage.heightPt,
            memory: aiMemory,
            isPartialSelection,
          });
        } else {
          const resp = await fetch('/api/agent-edit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              message,
              audioBase64,
              audioMimeType,
              selectedBlock: selectedPayload,
              pageBlocks: compactBlocks,
              beforeImageBase64: beforeThumb,
              afterImageBase64: afterThumb,
              learnedProfile,
              isPartialSelection,
            }),
          });

          data = await resp.json().catch(() => ({}));
          if (!resp.ok) {
            throw new Error(data?.error || 'فشل طلب المساعد الذكي.');
          }
          // === [TOKEN TRACKER START] ===
          recordTokenEvent(
            isVoice ? 'voice-edit' : 'agent-edit',
            (typeof data.transcript === 'string' && data.transcript.trim()) ||
              (message ?? '').trim().slice(0, 32) ||
              'تعديل بالمساعد',
            data.tokenUsage,
          );
          // === [TOKEN TRACKER END] ===
        }

        if (isVoice && typeof data.transcript === 'string' && data.transcript.trim()) {
          const transcriptText = data.transcript.trim();
          setAiMemory((mem) => recordUserInstruction(mem, transcriptText, selectedBlock?.text));
          setAgentMessages((prev) =>
            prev.map((m) => (m.id === userMsgId ? { ...m, text: transcriptText } : m)),
          );
        }

        // Normalize single or multi-block edits returned by the server
        const rawEdits: Array<{ targetBlockId: string; changes: Record<string, any> }> = Array.isArray(data.edits)
          ? data.edits.filter(
              (item: any) =>
                item &&
                typeof item.targetBlockId === 'string' &&
                activeBlocks.some((b) => b.id === item.targetBlockId) &&
                item.changes &&
                typeof item.changes === 'object' &&
                Object.keys(item.changes).length > 0,
            )
          : [];

        if (
          rawEdits.length === 0 &&
          typeof data.targetBlockId === 'string' &&
          activeBlocks.some((b) => b.id === data.targetBlockId) &&
          data.changes &&
          typeof data.changes === 'object' &&
          Object.keys(data.changes).length > 0
        ) {
          rawEdits.push({ targetBlockId: data.targetBlockId, changes: data.changes });
        }

        const revertTargetId: string | undefined =
          (typeof data.targetBlockId === 'string' &&
            activeBlocks.some((b) => b.id === data.targetBlockId) &&
            data.targetBlockId) ||
          (selectedBlock && activeBlocks.some((b) => b.id === selectedBlock.id) ? selectedBlock.id : undefined);

        let appliedSummary: string | undefined;

        if (data.revert && revertTargetId) {
          const targetBlock = activeBlocks.find((b) => b.id === revertTargetId);
          if (targetBlock) {
            setHistoryPast((past) => [...past.slice(-24), clonePages(pages)]);
            setHistoryFuture([]);
            setPages((prev) =>
              prev.map((p) =>
                p.pageIndex === currentPageIndex
                  ? {
                      ...p,
                      blocks: p.blocks.map((b) =>
                        b.id === revertTargetId
                          ? {
                              ...b,
                              text: b.originalText,
                              box: b.originalBox ? { ...b.originalBox } : b.box,
                              offsetXPt: 0,
                              offsetYPt: 0,
                              style: { ...b.originalStyle },
                              isCustomFit: false,
                              fitMode: 'auto',
                            }
                          : b,
                      ),
                    }
                  : p,
              ),
            );
            delete lastAiEditRef.current[revertTargetId];
            lastCommittedStyleRef.current[revertTargetId] = {
              style: { ...targetBlock.originalStyle },
              offsetXPt: 0,
              offsetYPt: 0,
            };
            appliedSummary = 'تمت استعادة الأصل';
            if (revertTargetId !== selectedBlockId) {
              setSelectedBlockId(revertTargetId);
            }
          }
        } else if (rawEdits.length > 0) {
          // Preload all referenced fonts before applying
          await Promise.all(
            rawEdits.map((ed) => {
              const tb = activeBlocks.find((b) => b.id === ed.targetBlockId);
              if (!tb) return Promise.resolve();
              const c = ed.changes;
              if (c.fontFamily !== undefined || c.fontWeight !== undefined || c.italic !== undefined) {
                return ensureFontLoaded(
                  typeof c.fontFamily === 'string' ? c.fontFamily : tb.style.fontFamily,
                  typeof c.fontWeight === 'number' ? c.fontWeight : tb.style.fontWeight,
                  typeof c.italic === 'boolean' ? c.italic : tb.style.italic,
                );
              }
              return Promise.resolve();
            }),
          );

          const editMap = new Map<string, { changes: Record<string, any>; nextStyle: TextStyle; ox: number; oy: number }>();
          const summaryParts: string[] = [];

          for (const ed of rawEdits) {
            const tb = activeBlocks.find((b) => b.id === ed.targetBlockId);
            if (!tb) continue;
            const c = ed.changes;
            const aiNextStyle: TextStyle = {
              ...tb.style,
              ...(c.fontFamily !== undefined ? { fontFamily: c.fontFamily } : {}),
              ...(c.fontSizePt !== undefined ? { fontSizePt: c.fontSizePt } : {}),
              ...(c.fontWeight !== undefined ? { fontWeight: c.fontWeight } : {}),
              ...(c.italic !== undefined ? { italic: c.italic } : {}),
              ...(c.color !== undefined ? { color: c.color } : {}),
              ...(c.align !== undefined ? { align: c.align } : {}),
              ...(c.direction !== undefined ? { direction: c.direction } : {}),
              ...(c.letterSpacingPt !== undefined ? { letterSpacingPt: c.letterSpacingPt } : {}),
              ...(c.rotationDeg !== undefined ? { rotationDeg: c.rotationDeg } : {}),
              ...(c.opacity !== undefined ? { opacity: c.opacity } : {}),
              ...(c.blurPx !== undefined ? { blurPx: c.blurPx } : {}),
              ...(c.grainStrength !== undefined ? { grainStrength: c.grainStrength } : {}),
            };
            const aiNextOx = c.offsetXPt !== undefined ? c.offsetXPt : tb.offsetXPt;
            const aiNextOy = c.offsetYPt !== undefined ? c.offsetYPt : tb.offsetYPt;

            editMap.set(ed.targetBlockId, { changes: c, nextStyle: aiNextStyle, ox: aiNextOx, oy: aiNextOy });
            lastAiEditRef.current[ed.targetBlockId] = {
              style: { ...aiNextStyle },
              offsetXPt: aiNextOx,
              offsetYPt: aiNextOy,
            };
            lastCommittedStyleRef.current[ed.targetBlockId] = {
              style: { ...aiNextStyle },
              offsetXPt: aiNextOx,
              offsetYPt: aiNextOy,
            };

            const parts: string[] = [];
            if (c.text !== undefined) parts.push(`النص: ${c.text}`);
            if (c.fontFamily !== undefined) parts.push(`الخط: ${c.fontFamily}`);
            if (c.fontWeight !== undefined) parts.push(`السُمك: ${c.fontWeight}`);
            if (c.fontSizePt !== undefined) parts.push(`الحجم: ${c.fontSizePt}pt`);
            if (c.color !== undefined) parts.push(`اللون: ${c.color}`);
            if (c.letterSpacingPt !== undefined) parts.push(`التباعد: ${c.letterSpacingPt}pt`);
            if (c.rotationDeg !== undefined) parts.push(`الميل: ${c.rotationDeg}°`);
            if (c.opacity !== undefined) parts.push(`الكثافة: ${Math.round(c.opacity * 100)}%`);
            if (c.blurPx !== undefined) parts.push(`النعومة: ${c.blurPx}px`);
            if (c.grainStrength !== undefined) parts.push(`الملمس: ${Math.round(c.grainStrength * 100)}%`);
            if (c.offsetXPt !== undefined || c.offsetYPt !== undefined) {
              parts.push(`الإزاحة: ${aiNextOx}, ${aiNextOy}pt`);
            }
            if (parts.length > 0) summaryParts.push(parts.join(' · '));
          }

          setHistoryPast((past) => [...past.slice(-24), clonePages(pages)]);
          setHistoryFuture([]);
          setPages((prev) =>
            prev.map((p) =>
              p.pageIndex === currentPageIndex
                ? {
                    ...p,
                    blocks: p.blocks.map((b) => {
                      const upd = editMap.get(b.id);
                      if (!upd) return b;
                      const c = upd.changes;
                      return {
                        ...b,
                        ...(c.text !== undefined ? { text: c.text } : {}),
                        ...(c.offsetXPt !== undefined ? { offsetXPt: c.offsetXPt } : {}),
                        ...(c.offsetYPt !== undefined ? { offsetYPt: c.offsetYPt } : {}),
                        ...(c.fitMode !== undefined ? { fitMode: c.fitMode } : {}),
                        isCustomFit: c.direction !== undefined ? true : b.isCustomFit,
                        style: upd.nextStyle,
                      };
                    }),
                  }
                : p,
            ),
          );

          if (summaryParts.length > 0) {
            appliedSummary = summaryParts.join('\n');
          }
          const firstEditedId = rawEdits[0].targetBlockId;
          if (firstEditedId !== selectedBlockId) {
            setSelectedBlockId(firstEditedId);
          }
        }

        setAgentMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            role: 'assistant',
            text: data.reply || (rawEdits.length > 0 ? 'تم تطبيق التعديل.' : 'لم يتم إجراء أي تعديل.'),
            beforeThumb,
            afterThumb,
            appliedSummary,
            tokenUsage: data.tokenUsage,
            error: data.applied === false && rawEdits.length === 0,
          },
        ]);
      } catch (err: any) {
        if (err?.name === 'AbortError' || controller.signal.aborted) {
          if (agentTimedOutRef.current) {
            setAgentMessages((prev) => [
              ...prev,
              {
                id: `e_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                role: 'assistant',
                text: 'استغرق الطلب وقتاً طويلاً وتوقف تلقائياً. يرجى المحاولة بطلب أقصر.',
                error: true,
              },
            ]);
          } else if (isVoice) {
            setAgentMessages((prev) =>
              prev.map((m) =>
                m.id === userMsgId && m.text === 'جارٍ تفريغ الرسالة الصوتية…'
                  ? { ...m, text: 'رسالة صوتية (ملغاة)' }
                  : m,
              ),
            );
          }
          return;
        }
        if (isVoice) {
          setAgentMessages((prev) =>
            prev.map((m) =>
              m.id === userMsgId && m.text === 'جارٍ تفريغ الرسالة الصوتية…'
                ? { ...m, text: 'رسالة صوتية' }
                : m,
            ),
          );
        }
        setAgentMessages((prev) => [
          ...prev,
          {
            id: `e_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            role: 'assistant',
            text: err?.message || 'تعذر تنفيذ التعديل. يرجى المحاولة مرة أخرى.',
            error: true,
          },
        ]);
      } finally {
        window.clearTimeout(timeoutId);
        if (agentAbortRef.current === controller) {
          agentAbortRef.current = null;
          setIsAgentBusy(false);
        }
      }
    },
    [aiMemory, currentBaseCanvas, currentPage, currentPageIndex, engineMode, isAgentBusy, pages, recordTokenEvent, selectedBlock, selectedBlockId],
  );

  const handleCancelAgent = useCallback(() => {
    if (agentAbortRef.current) {
      agentTimedOutRef.current = false;
      agentAbortRef.current.abort();
      agentAbortRef.current = null;
      setIsAgentBusy(false);
      showToast('تم إلغاء طلب المساعد');
    }
  }, [showToast]);

  const handleAutoMatch = useCallback(() => {
    void sendToAgent({
      message:
        'قارن صورتي قبل (الأصل) وبعد (التعديل الحالي) بدقة، وعدّل نوع الخط والسُمك والحجم ولون الحبر والكثافة والتباعد وزاوية الميل والنعومة والملمس والإزاحة ليتطابق التعديل مع المستند الأصلي بأقصى درجة ممكنة.',
      forceCompare: true,
    });
  }, [sendToAgent]);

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

  // Focus text editor gently when user selects a block (only when editor drawer is open on desktop)
  useEffect(() => {
    if (!selectedBlockId || !rightOpen) return;
    if (typeof window !== 'undefined' && window.innerWidth < 1024) return;
    const t = setTimeout(() => {
      const el = document.getElementById('block-text-input') as HTMLTextAreaElement | null;
      if (el && document.activeElement !== el) {
        el.focus({ preventScroll: true });
      }
    }, 30);
    return () => clearTimeout(t);
  }, [selectedBlockId, rightOpen]);

  if (!fileName || pages.length === 0) {
    return (
      <>
        <UploadScreen
          onSelectFile={handleSelectIncomingFile}
          isLoading={isLoadingFile}
          error={errorBanner}
          engineMode={engineMode}
          onChangeEngineMode={handleChangeEngineMode}
        />
        {pendingScanImage && (
          <ScanEnhanceModal
            sourceCanvas={pendingScanImage.canvas}
            fileName={pendingScanImage.fileName}
            reasons={pendingScanImage.reasons}
            isApplying={isApplyingScanEnhance}
            onConfirmEnhanced={(mode, corners, workingCanvas) =>
              void handleConfirmEnhancedScan(mode, corners, workingCanvas)
            }
            onKeepOriginal={() => void handleKeepOriginalScan()}
            onCancel={() => !isApplyingScanEnhance && setPendingScanImage(null)}
          />
        )}
      </>
    );
  }

  return (
    <div className="h-[100dvh] flex flex-col bg-[#f4f5f7] text-[#111827] overflow-hidden">
      <input
        ref={openInputRef}
        type="file"
        accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleSelectIncomingFile(f);
          e.target.value = '';
        }}
      />

      {/* Minimal Top Bar */}
      <header dir="rtl" className="h-12 sm:h-14 px-2.5 sm:px-4 border-b border-[#e2e5ea] bg-white flex items-center justify-between gap-2 sm:gap-4 shrink-0">
        <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
          {!rightOpen && (
            <button
              onClick={openRightPanel}
              title="إظهار المحرر اليدوي"
              aria-label="إظهار المحرر اليدوي"
              className="h-8 sm:h-9 px-2 sm:px-2.5 rounded-lg border border-[#d8dde6] bg-white text-xs font-medium text-[#374151] hover:bg-[#f9fafb] flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <PanelRight className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">المحرر</span>
            </button>
          )}
          <span dir="ltr" className="text-[15px] sm:text-[17px] font-bold tracking-tight text-[#111827] whitespace-nowrap shrink-0">
            ClarityPDF
          </span>
          <span className="text-[#d1d5db] hidden sm:inline" aria-hidden="true">
            /
          </span>
          <span
            dir="auto"
            className="hidden sm:inline text-sm font-medium text-[#374151] truncate max-w-[260px]"
            title={fileName}
          >
            {fileName}
          </span>
          <span className="hidden md:inline text-xs text-[#9ca3af] whitespace-nowrap shrink-0">
            · {pages.length} {pages.length === 1 ? 'صفحة' : pages.length <= 10 ? 'صفحات' : 'صفحة'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* === [LOCAL MODE SWITCH START] Comment out this block or set SHOW_LOCAL_MODE = false to hide Local Mode === */}
          {SHOW_LOCAL_MODE && (
            <div
              role="group"
              aria-label="وضع المحرك"
              className="inline-flex items-center p-0.5 rounded-lg bg-[#f3f4f6] border border-[#e5e7eb] shrink-0"
            >
              <button
                type="button"
                onClick={() => handleChangeEngineMode('ai')}
                title="الوضع الذكي بالذكاء الاصطناعي (AI)"
                className={`h-7 sm:h-8 px-1.5 sm:px-2.5 rounded-md text-[11px] sm:text-xs font-medium flex items-center gap-1 transition-all whitespace-nowrap ${
                  engineMode === 'ai'
                    ? 'bg-white text-[#111827] shadow-xs'
                    : 'text-[#6b7280] hover:text-[#111827]'
                }`}
              >
                <Sparkles className="w-3 h-3 text-[#2563eb]" />
                <span className="md:hidden">AI</span>
                <span className="hidden md:inline">ذكاء اصطناعي</span>
              </button>
              <button
                type="button"
                onClick={() => handleChangeEngineMode('local')}
                title="الوضع المحلي بالمكتبات فقط (بدون AI · تكلفة 0$)"
                className={`h-7 sm:h-8 px-1.5 sm:px-2.5 rounded-md text-[11px] sm:text-xs font-medium flex items-center gap-1 transition-all whitespace-nowrap ${
                  engineMode === 'local'
                    ? 'bg-white text-[#047857] shadow-xs'
                    : 'text-[#6b7280] hover:text-[#111827]'
                }`}
              >
                <Cpu className="w-3 h-3 text-[#059669]" />
                <span className="md:hidden">محلي 0$</span>
                <span className="hidden md:inline">بدون AI (0$)</span>
              </button>
            </div>
          )}
          {/* === [LOCAL MODE SWITCH END] === */}

          {/* === [TOKEN TRACKER START] Comment out this line to hide token usage UI === */}
          <TokenUsageMonitor events={tokenEvents} onClear={() => setTokenEvents([])} />
          {/* === [TOKEN TRACKER END] === */}

          <button
            onClick={() => openInputRef.current?.click()}
            title="فتح ملف PDF أو صورة"
            aria-label="فتح ملف PDF أو صورة"
            className="h-8 sm:h-9 px-2 sm:px-3 rounded-lg border border-[#d8dde6] bg-white text-xs font-medium text-[#374151] hover:bg-[#f9fafb] flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">PDF / صورة</span>
          </button>

          <button
            onClick={handleDownloadPdf}
            disabled={isExporting}
            className="h-8 sm:h-9 px-2.5 sm:px-3.5 rounded-lg bg-[#111827] text-white text-xs font-semibold hover:bg-[#1f2937] disabled:opacity-60 flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            {isExporting ? (
              <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span className="sm:hidden">
              {totalEditedCount > 0 ? `تنزيل (${totalEditedCount})` : 'تنزيل'}
            </span>
            <span className="hidden sm:inline">
              {totalEditedCount > 0 ? `تنزيل PDF (${totalEditedCount})` : 'تنزيل PDF'}
            </span>
          </button>

          {!leftOpen && (
            <button
              onClick={openLeftPanel}
              title={engineMode === 'local' ? 'إظهار المساعد المحلي' : 'إظهار المساعد الذكي'}
              aria-label={engineMode === 'local' ? 'إظهار المساعد المحلي' : 'إظهار المساعد الذكي'}
              className="h-8 sm:h-9 px-2 sm:px-2.5 rounded-lg border border-[#d8dde6] bg-white text-xs font-medium text-[#374151] hover:bg-[#f9fafb] flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <PanelLeft className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">المساعد</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Workspace (physical LTR ordering keeps AI Assistant on the left & Manual Editor on the right) */}
      <div dir="ltr" className="flex-1 flex min-h-0 overflow-hidden relative">
        {/* Collapsible Left AI Assistant Chat Panel (overlay drawer on < lg, docked sidebar on >= lg) */}
        {leftOpen && (
          <>
            <div
              className="fixed inset-0 z-30 bg-black/35 lg:hidden"
              onClick={() => setLeftOpen(false)}
              aria-hidden="true"
            />
            <div className="fixed inset-y-0 left-0 z-40 flex lg:static lg:z-auto">
              <AgentChatPanel
                messages={agentMessages}
                selectedBlock={selectedBlock}
                isBusy={isAgentBusy}
                busyText={agentBusyText}
                hasScannedBlocks={(currentPage?.blocks.length ?? 0) > 0}
                engineMode={engineMode}
                onChangeEngineMode={handleChangeEngineMode}
                memory={aiMemory}
                onClearMemory={() => {
                  setAiMemory(clearAiMemory());
                  lastAiEditRef.current = {};
                  showToast('تم مسح ذاكرة التعلّم');
                }}
                onSendText={(text) => void sendToAgent({ message: text })}
                onSendVoice={(audioBase64, audioMimeType) =>
                  void sendToAgent({ audioBase64, audioMimeType })
                }
                onAutoMatch={handleAutoMatch}
                onCancelBusy={handleCancelAgent}
                onCollapse={() => setLeftOpen(false)}
              />
            </div>
          </>
        )}

        {/* Optional Thumbnail Rail (only shown for multi-page PDFs) */}
        {pages.length > 1 && (
          <nav
            dir="rtl"
            aria-label="صفحات PDF"
            className="w-[104px] shrink-0 border-r border-[#e2e5ea] bg-white overflow-y-auto p-3 space-y-2.5 hidden sm:block"
          >
            {pages.map((p) => {
              const active = p.pageIndex === currentPageIndex;
              const pageEdits = getPageEditCount(p);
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
                        alt={`صفحة ${p.pageIndex + 1}`}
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
            <div dir="rtl" className="mx-3 sm:mx-4 mt-3 flex items-center justify-between gap-2 sm:gap-3 rounded-lg border border-red-200 bg-red-50 px-3 sm:px-3.5 py-2 text-xs text-red-700 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span className="line-clamp-2 sm:truncate">{errorBanner}</span>
              </div>
              <button
                onClick={() => setErrorBanner(null)}
                className="p-0.5 hover:bg-red-100 rounded shrink-0"
                aria-label="إغلاق التنبيه"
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
              externalHoveredBlockId={sidebarHoveredBlockId}
              tool={tool}
              compareOriginal={compareOriginal}
              isAnalyzingRegion={isAnalyzingRegion}
              showCutMarginOutline={showCutMarginOutline}
              brushColor={brushColor}
              brushThickness={brushThickness}
              brushLayer={brushLayer}
              onAddBrushStroke={handleAddBrushStroke}
              onSelectBlock={(id) => {
                setSelectedBlockId(id);
                setSidebarHoveredBlockId(null);
                if (id && currentPage) {
                  const blk = currentPage.blocks.find((b) => b.id === id);
                  if (blk && !lastCommittedStyleRef.current[id]) {
                    lastCommittedStyleRef.current[id] = {
                      style: { ...blk.style },
                      offsetXPt: blk.offsetXPt,
                      offsetYPt: blk.offsetYPt,
                    };
                  }
                }
              }}
              onUpdateBlock={handleUpdateBlock}
              onTransformStart={handleTransformStart}
              onTransformEnd={handleTransformEnd}
              onDrawRegionComplete={handleDrawRegionComplete}
              onSampleColor={handleSampleColor}
            />
          )}

          {/* Mobile contextual action bar when a text box is selected and drawers are closed */}
          {selectedBlock && !leftOpen && !rightOpen && (
            <div
              dir="rtl"
              className="lg:hidden absolute bottom-[calc(max(12px,env(safe-area-inset-bottom))+58px)] left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#111827] text-white shadow-lg max-w-[calc(100%-16px)]"
            >
              <span className="text-[11px] text-white/80 truncate max-w-[110px]">
                {selectedBlock.text || 'نص فارغ'}
              </span>
              <span className="w-px h-4 bg-white/20 shrink-0" />
              <button
                onClick={openRightPanel}
                className="h-7 px-2.5 rounded-lg bg-white/15 hover:bg-white/25 text-[11px] font-medium whitespace-nowrap shrink-0"
              >
                تعديل النص
              </button>
              <button
                onClick={openLeftPanel}
                className="h-7 px-2.5 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] text-[11px] font-medium whitespace-nowrap shrink-0"
              >
                المساعد
              </button>
              <button
                onClick={() => setSelectedBlockId(null)}
                aria-label="إلغاء التحديد"
                className="w-6 h-6 rounded-md flex items-center justify-center text-white/70 hover:text-white shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Compact Floating Bottom Toolbar */}
          <div
            dir="rtl"
            className="absolute bottom-[max(12px,env(safe-area-inset-bottom))] sm:bottom-5 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1 px-1.5 sm:px-2 py-1.5 rounded-xl bg-white/95 backdrop-blur border border-[#dce1e8] shadow-[0_8px_24px_-6px_rgba(15,23,42,0.16)] max-w-[calc(100%-16px)] overflow-x-auto no-scrollbar"
          >
            {/* Page Nav */}
            {pages.length > 1 && (
              <>
                <button
                  onClick={() => void handleSelectPage(currentPageIndex - 1)}
                  disabled={currentPageIndex === 0}
                  title="الصفحة السابقة"
                  className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[#374151] hover:bg-[#f3f4f6] disabled:opacity-35 shrink-0"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <span dir="ltr" className="px-1.5 text-xs font-mono-tabular text-[#374151] whitespace-nowrap shrink-0">
                  {currentPageIndex + 1} / {pages.length}
                </span>
                <button
                  onClick={() => void handleSelectPage(currentPageIndex + 1)}
                  disabled={currentPageIndex >= pages.length - 1}
                  title="الصفحة التالية"
                  className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[#374151] hover:bg-[#f3f4f6] disabled:opacity-35 shrink-0"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <div className="w-px h-5 bg-[#e5e7eb] mx-1 shrink-0" />
              </>
            )}

            {/* Zoom */}
            <button
              onClick={() => setZoom((z) => Number(Math.max(0.25, z - 0.15).toFixed(2)))}
              title="تصغير"
              className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[#374151] hover:bg-[#f3f4f6] shrink-0"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => currentPage && fitPageToViewport(currentPage.widthPt)}
              title="ملاءمة عرض الصفحة"
              className="px-1.5 h-9 sm:h-8 rounded-lg text-xs font-mono-tabular text-[#374151] hover:bg-[#f3f4f6] whitespace-nowrap shrink-0"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              onClick={() => setZoom((z) => Number(Math.min(2.6, z + 0.15).toFixed(2)))}
              title="تكبير"
              className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[#374151] hover:bg-[#f3f4f6] shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>

            <div className="w-px h-5 bg-[#e5e7eb] mx-1 shrink-0" />

            {/* Tools */}
            <button
              onClick={() => setTool('select')}
              title="تحديد وتعديل النص"
              className={`h-9 sm:h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tool === 'select'
                  ? 'bg-[#eef2ff] text-[#2563eb]'
                  : 'text-[#374151] hover:bg-[#f3f4f6]'
              }`}
            >
              <MousePointer2 className="w-3.5 h-3.5" />
              <span className="hidden md:inline">تحرير</span>
            </button>

            <button
              onClick={() => setTool((t) => (t === 'draw-ocr' ? 'select' : 'draw-ocr'))}
              title="ارسم مربعاً محكماً حول أي نص أو رقم أو منطقة فاتت المسح"
              className={`h-9 sm:h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tool === 'draw-ocr'
                  ? 'bg-[#2563eb] text-white'
                  : 'text-[#374151] hover:bg-[#f3f4f6]'
              }`}
            >
              <Crop className="w-3.5 h-3.5" />
              <span className="hidden md:inline">تحديد منطقة</span>
            </button>

            <button
              onClick={() => setTool((t) => (t === 'brush' ? 'select' : 'brush'))}
              title="فرشاة لون الخلفية للرسم الحر (2 إلى 20 بكسل)"
              className={`h-9 sm:h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tool === 'brush'
                  ? 'bg-[#2563eb] text-white'
                  : 'text-[#374151] hover:bg-[#f3f4f6]'
              }`}
            >
              <Paintbrush className="w-3.5 h-3.5" />
              <span className="hidden md:inline">فرشاة</span>
            </button>

            {isAnalyzingPage ? (
              <button
                type="button"
                onClick={handleCancelScan}
                title="إلغاء مسح الصفحة"
                className="h-9 sm:h-8 px-3 rounded-lg bg-red-600 text-white hover:bg-red-700 flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
              >
                <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin" />
                <span>إلغاء المسح</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleRunDeepDetect()}
                title="مسح الصفحة كاملة مع الحفاظ على جميع تعديلاتك السابقة"
                className={`h-9 sm:h-8 px-3 rounded-lg flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  (currentPage?.blocks.length ?? 0) === 0
                    ? 'bg-[#111827] text-white hover:bg-[#1f2937]'
                    : 'text-[#374151] hover:bg-[#f3f4f6]'
                }`}
              >
                <ScanText className="w-3.5 h-3.5" />
                <span>مسح الصفحة</span>
              </button>
            )}

            <div className="w-px h-5 bg-[#e5e7eb] mx-1 shrink-0" />

            {/* Compare Original (hold to peek) */}
            <button
              onPointerDown={() => setCompareOriginal(true)}
              onPointerUp={() => setCompareOriginal(false)}
              onPointerLeave={() => setCompareOriginal(false)}
              onPointerCancel={() => setCompareOriginal(false)}
              disabled={totalEditedCount === 0}
              title="اضغط مطولاً للمقارنة مع الملف الأصلي"
              className="h-9 sm:h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-medium text-[#374151] hover:bg-[#f3f4f6] disabled:opacity-35 select-none whitespace-nowrap shrink-0"
            >
              <Eye className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">مقارنة</span>
            </button>

            {/* Undo / Redo */}
            <button
              onClick={handleUndo}
              disabled={historyPast.length === 0}
              title="تراجع"
              className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[#374151] hover:bg-[#f3f4f6] disabled:opacity-35 shrink-0"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={handleRedo}
              disabled={historyFuture.length === 0}
              title="إعادة"
              className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[#374151] hover:bg-[#f3f4f6] disabled:opacity-35 shrink-0"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Active tool hint strip / Floating Brush Control Bar */}
          {tool === 'brush' ? (
            <div
              dir="rtl"
              className="absolute top-3 sm:top-4 left-1/2 -translate-x-1/2 z-20 px-3 py-2 rounded-xl bg-white/95 backdrop-blur border border-[#d8dde6] shadow-lg flex flex-wrap items-center justify-center gap-2 max-w-[calc(100%-16px)]"
            >
              <input
                type="color"
                value={brushColor}
                onChange={(e) => setBrushColor(e.target.value)}
                title="اختر لون الفرشاة"
                className="w-7 h-7 rounded-md border border-[#d1d5db] p-0.5 bg-white cursor-pointer shrink-0"
              />
              {selectedBlock?.bgColorHint && (
                <button
                  type="button"
                  onClick={() => setBrushColor(selectedBlock.bgColorHint)}
                  title="لون خلفية النص المحدد"
                  style={{ backgroundColor: selectedBlock.bgColorHint }}
                  className="w-6 h-6 rounded border border-[#d1d5db] shrink-0"
                />
              )}
              <button
                type="button"
                onClick={() => {
                  setEyedropperTarget('brush');
                  setTool('eyedropper');
                }}
                title="التقاط لون من الصفحة"
                className="h-7 px-2 rounded-md border border-[#d1d5db] bg-white text-[11px] font-medium text-[#374151] hover:bg-[#f3f4f6] flex items-center gap-1 shrink-0"
              >
                <Pipette className="w-3 h-3" />
                التقاط
              </button>
              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  aria-hidden="true"
                  style={{
                    width: brushThickness,
                    height: brushThickness,
                    backgroundColor: brushColor,
                  }}
                  className="inline-block rounded-full border border-[#9ca3af] shrink-0"
                />
                <input
                  type="range"
                  min={2}
                  max={20}
                  step={1}
                  value={brushThickness}
                  onChange={(e) => setBrushThickness(Number(e.target.value))}
                  aria-label="سُمك الفرشاة"
                  className="w-20 sm:w-24 accent-[#2563eb]"
                />
                <span dir="ltr" className="text-[11px] font-mono-tabular text-[#374151] w-8 text-center">
                  {brushThickness}px
                </span>
              </div>
              <button
                type="button"
                onClick={() => setBrushLayer((l) => (l === 'below' ? 'above' : 'below'))}
                className="h-7 px-2 rounded-md border border-[#e5e7eb] bg-[#f9fafb] text-[11px] font-medium text-[#374151] hover:bg-[#f3f4f6] whitespace-nowrap shrink-0"
              >
                {brushLayer === 'below' ? 'خلف النص' : 'فوق النص'}
              </button>
              {(currentPage?.brushStrokes?.length ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={handleUndoBrushStroke}
                  title="تراجع عن آخر ضربة"
                  className="h-7 w-7 rounded-md border border-[#e5e7eb] text-[#374151] hover:bg-[#f3f4f6] flex items-center justify-center shrink-0"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setTool('select')}
                className="h-7 px-2.5 rounded-md bg-[#111827] text-white text-[11px] font-semibold hover:bg-[#1f2937] shrink-0"
              >
                تم
              </button>
            </div>
          ) : (
            tool !== 'select' && (
              <div dir="rtl" className="absolute top-3 sm:top-4 left-1/2 -translate-x-1/2 z-20 px-3.5 py-1.5 rounded-lg bg-[#111827] text-white text-xs font-medium shadow-lg flex items-center justify-center gap-2 max-w-[calc(100%-24px)] text-center sm:whitespace-nowrap">
                <span>
                  {tool === 'draw-ocr'
                    ? 'اسحب مربعاً فوق أي نص أو رقم أو مساحة فارغة للتعديل'
                    : eyedropperTarget === 'brush'
                      ? 'انقر على أي مكان في الصفحة لالتقاط لون الفرشاة'
                      : 'انقر على أي حرف في الصفحة لالتقاط لون الحبر المطابق'}
                </span>
                <button
                  onClick={() => setTool(eyedropperTarget === 'brush' && tool === 'eyedropper' ? 'brush' : 'select')}
                  className="text-white/70 hover:text-white underline text-[11px] shrink-0"
                >
                  إلغاء
                </button>
              </div>
            )
          )}

          {/* Active Scan Cancel Banner */}
          {(isAnalyzingPage || isAnalyzingRegion) && tool !== 'brush' && (
            <div
              dir="rtl"
              className="absolute top-3 sm:top-4 left-1/2 -translate-x-1/2 z-20 px-3.5 py-2 rounded-xl bg-[#111827] text-white text-xs font-medium shadow-lg flex items-center gap-2.5 max-w-[calc(100%-24px)]"
            >
              <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin shrink-0" />
              <span className="whitespace-nowrap">
                {engineMode === 'local'
                  ? localScanProgress !== null
                    ? `جارٍ المسح المحلي (بدون AI)… ${localScanProgress}%`
                    : isAnalyzingPage
                      ? 'جارٍ المسح المحلي (بدون AI)…'
                      : 'جارٍ استخراج المنطقة محلياً…'
                  : isAnalyzingPage
                    ? 'جارٍ مسح الصفحة…'
                    : 'جارٍ استخراج المنطقة…'}
              </span>
              <button
                type="button"
                onClick={handleCancelScan}
                className="px-2 py-0.5 rounded-md bg-red-500/90 hover:bg-red-500 text-white text-[11px] font-semibold shrink-0 transition-colors"
              >
                إلغاء المسح
              </button>
            </div>
          )}

          {/* Subtle Toast */}
          {toastMsg && (
            <div dir="rtl" className="absolute top-3 right-3 sm:top-4 sm:right-4 z-20 px-3.5 py-2 rounded-lg bg-[#111827] text-white text-xs font-medium shadow-lg flex items-center gap-2 pointer-events-none max-w-[calc(100%-24px)]">
              <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span className="truncate">{toastMsg}</span>
            </div>
          )}
        </div>

        {/* Collapsible Right Manual Inspector Sidebar (overlay drawer on < lg, docked sidebar on >= lg) */}
        {rightOpen && (
          <>
            <div
              className="fixed inset-0 z-30 bg-black/35 lg:hidden"
              onClick={() => setRightOpen(false)}
              aria-hidden="true"
            />
            <div className="fixed inset-y-0 right-0 z-40 flex lg:static lg:z-auto">
              <InspectorPanel
                blocks={currentPage?.blocks ?? []}
                selectedBlock={selectedBlock}
                hoveredBlockId={sidebarHoveredBlockId}
                onSelectBlock={(id) => {
                  setSidebarHoveredBlockId(null);
                  setSelectedBlockId(id);
                }}
                onHoverBlock={setSidebarHoveredBlockId}
                onUpdateBlock={handleUpdateBlock}
                onResetBlock={handleResetBlock}
                onDeleteBlock={handleDeleteBlock}
                eyedropperActive={tool === 'eyedropper' && eyedropperTarget === 'ink'}
                onToggleEyedropper={() => {
                  if (tool === 'eyedropper' && eyedropperTarget === 'ink') {
                    setTool('select');
                  } else {
                    setEyedropperTarget('ink');
                    setTool('eyedropper');
                  }
                }}
                brushActive={tool === 'brush'}
                brushColor={brushColor}
                brushThickness={brushThickness}
                brushLayer={brushLayer}
                brushStrokeCount={currentPage?.brushStrokes?.length ?? 0}
                brushEyedropperActive={tool === 'eyedropper' && eyedropperTarget === 'brush'}
                onToggleBrush={() => setTool((t) => (t === 'brush' ? 'select' : 'brush'))}
                onChangeBrushColor={setBrushColor}
                onChangeBrushThickness={(px) => setBrushThickness(Math.max(2, Math.min(20, px)))}
                onChangeBrushLayer={setBrushLayer}
                onToggleBrushEyedropper={() => {
                  if (tool === 'eyedropper' && eyedropperTarget === 'brush') {
                    setTool('brush');
                  } else {
                    setEyedropperTarget('brush');
                    setTool('eyedropper');
                  }
                }}
                onUndoBrushStroke={handleUndoBrushStroke}
                onClearBrushStrokes={handleClearBrushStrokes}
                onRunDeepDetect={() => void handleRunDeepDetect()}
                onCancelScan={handleCancelScan}
                isAnalyzing={isAnalyzingPage}
                onCollapse={() => setRightOpen(false)}
                onCutMarginHoverChange={setShowCutMarginOutline}
              />
            </div>
          </>
        )}
      </div>

      {pendingScanImage && (
        <ScanEnhanceModal
          sourceCanvas={pendingScanImage.canvas}
          fileName={pendingScanImage.fileName}
          reasons={pendingScanImage.reasons}
          isApplying={isApplyingScanEnhance}
          onConfirmEnhanced={(mode, corners, workingCanvas) =>
            void handleConfirmEnhancedScan(mode, corners, workingCanvas)
          }
          onKeepOriginal={() => void handleKeepOriginalScan()}
          onCancel={() => !isApplyingScanEnhance && setPendingScanImage(null)}
        />
      )}
    </div>
  );
}
