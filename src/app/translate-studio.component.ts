import {
  Component,
  ChangeDetectionStrategy,
  inject,
  signal,
  computed,
  effect,
  Output,
  EventEmitter
} from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  LucideAngularModule,
  Layers,
  BookOpen,
  CheckCircle2,
  AlertTriangle,
  Download,
  FileCheck2,
  Play,
  RefreshCw,
  Plus,
  Trash2,
  Lock,
  Unlock,
  Eye,
  SplitSquareHorizontal,
  SlidersHorizontal,
  FileText,
  FileCode,
  Loader2,
  Maximize2,
  Minimize2,
  Sparkles,
  ScrollText,
  LayoutTemplate
} from 'lucide-angular';
import { TranslationState } from './translation.state';
import { LayoutAnalysisService } from './layout-analysis.service';
import { CitationStyleType, GlossaryEntry, IntegratedOutputMode, PageVerificationResult } from './pdf-layout.types';
import { ResultSectionComponent } from './result-section.component';
import { BlockUpdateEvent, LayoutEditorComponent } from './layout-editor.component';
import { PdfPageViewerComponent } from './pdf-page-viewer.component';

type StudioTab = 'source_pdf' | 'inventory' | 'glossary' | 'qa' | 'html' | 'handoff';
type QaCompareMode = 'side_by_side' | 'overlay' | 'editor' | 'blocks';

@Component({
  selector: 'app-translate-studio',
  standalone: true,
  imports: [CommonModule, LucideAngularModule, ResultSectionComponent, LayoutEditorComponent, PdfPageViewerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="bg-white rounded-2xl ring-1 ring-slate-900/5 shadow-[0_8px_30px_rgb(0,0,0,0.04)] flex flex-col overflow-hidden"
      [class.fixed]="isFullscreen()"
      [class.inset-4]="isFullscreen()"
      [class.z-50]="isFullscreen()"
      [class.h-full]="!isFullscreen()"
    >
      <!-- Top Editorial Header -->
      <div class="px-5 py-4 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <span class="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-indigo-700">
              <lucide-icon [img]="Layers" class="w-4 h-4"></lucide-icon>
              @if (project()?.beautifyStrategy === 'clean_editorial') {
                <span>AI Tái cấu trúc PDF Sạch A4 · Chuẩn xuất bản</span>
              } @else if (project()?.beautifyStrategy === 'preserve_layout') {
                <span>AI Hoàn thiện PDF · Giữ hình &amp; sơ đồ gốc</span>
              } @else {
                <span>/translate · Y Khoa &amp; Khoa học + Dàn trang PDF</span>
              }
            </span>
            <span class="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-800">
              Bộ Y tế · WHO · ICD-10/11
            </span>
          </div>
          @if (project(); as proj) {
            <p class="text-xs text-slate-600 mt-1 truncate">
              <span class="font-medium text-slate-900">{{ proj.sourceFileName }}</span>
              <span class="mx-1.5 text-slate-300">·</span>
              <span class="tabular-nums">{{ proj.inventory.pageCount }} trang</span>
              <span class="mx-1.5 text-slate-300">·</span>
              <span class="tabular-nums">{{ proj.inventory.totalBlocks }} khối</span>
              <span class="mx-1.5 text-slate-300">·</span>
              <span class="tabular-nums">{{ proj.inventory.totalImages }} ảnh gốc</span>
              <span class="mx-1.5 text-slate-300">·</span>
              <span class="tabular-nums">{{ proj.inventory.totalLinks }} liên kết</span>
            </p>
          } @else {
            <p class="text-xs text-slate-500 mt-0.5">
              Khóa thuật ngữ Y Khoa/Sinh y, giữ 100% ảnh/sơ đồ/vector PDF gốc và xuất đồng thời PDF có text layer &amp; Bản đọc HTML.
            </p>
          }
        </div>

        <div class="flex items-center gap-2 shrink-0">
          @if (!project() && isPdfUploaded() && originalPdfFile()) {
            <div class="inline-flex items-center p-0.5 bg-slate-200/70 border border-slate-300/70 rounded-lg text-xs">
              <button
                type="button"
                (click)="preProjectView.set('overview')"
                class="px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap"
                [class.bg-white]="preProjectView() === 'overview'"
                [class.text-slate-900]="preProjectView() === 'overview'"
                [class.shadow-xs]="preProjectView() === 'overview'"
                [class.text-slate-600]="preProjectView() !== 'overview'"
              >
                Quy trình dịch
              </button>
              <button
                type="button"
                (click)="preProjectView.set('pdf_pages')"
                class="px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1"
                [class.bg-white]="preProjectView() === 'pdf_pages'"
                [class.text-indigo-700]="preProjectView() === 'pdf_pages'"
                [class.shadow-xs]="preProjectView() === 'pdf_pages'"
                [class.text-slate-600]="preProjectView() !== 'pdf_pages'"
              >
                <lucide-icon [img]="Eye" class="w-3.5 h-3.5"></lucide-icon>
                <span class="tabular-nums">Xem từng trang ({{ pdfTotalPages() }} tr.)</span>
              </button>
            </div>
          }
          @if (isProcessing()) {
            <div class="flex items-center gap-2 text-xs font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 px-3 py-1.5 rounded-lg">
              <lucide-icon [img]="Loader2" class="w-3.5 h-3.5 animate-spin"></lucide-icon>
              <span class="max-w-[220px] truncate">{{ progressMessage() }}</span>
              <span class="tabular-nums text-indigo-500">({{ formattedTime() }})</span>
            </div>
          }
          <button
            type="button"
            (click)="toggleFullscreen()"
            class="p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-200/60 rounded-lg transition-colors cursor-pointer"
            [title]="isFullscreen() ? 'Thu nhỏ' : 'Mở rộng toàn màn hình'"
          >
            <lucide-icon [img]="isFullscreen() ? Minimize2 : Maximize2" class="w-4 h-4"></lucide-icon>
          </button>
        </div>
      </div>

      <!-- Empty / Pre-Inventory State -->
      @if (!project()) {
        @if (preProjectView() === 'pdf_pages' && isPdfUploaded() && originalPdfFile()) {
          <div class="flex-1 min-h-[540px] flex flex-col">
            <app-pdf-page-viewer
              class="flex-1 min-h-0 block"
              [fileData]="originalPdfFile()"
              [fileName]="selectedFileName()"
              [initialPage]="pdfStartPage() || 1"
              [selectedStartPage]="pdfStartPage()"
              [selectedEndPage]="pdfEndPage()"
              [showRangeActions]="pdfTotalPages() > 1"
              [embedded]="true"
              [defaultShowThumbnails]="true"
              [enableKeyboardShortcuts]="false"
              (setRangeStart)="setRangeStart.emit($event)"
              (setRangeEnd)="setRangeEnd.emit($event)"
              (openFullscreenModal)="previewOriginalAtPage.emit($event)"
            ></app-pdf-page-viewer>
          </div>
        } @else {
        <div class="flex-1 p-6 md:p-8 overflow-y-auto flex flex-col justify-center">
          <div class="max-w-2xl mx-auto w-full space-y-6">
            <div class="border border-slate-200 rounded-xl p-5 bg-slate-50/50 space-y-3">
              <h3 class="text-base font-semibold text-slate-900">Quy trình tích hợp: Chuẩn Y Khoa &amp; Khoa học + Dàn trang PDF (/translate)</h3>
              <p class="text-sm text-slate-600 leading-relaxed">
                Hợp nhất chất lượng dịch thuật Y Dược chuyên sâu (chuẩn Bộ Y tế, WHO, ICD-10/11, bảo toàn chỉ số lâm sàng &amp; 100% ảnh/sơ đồ) với quy trình 7 bước <strong>/translate</strong>: lập Glossary khóa chung, dàn trang PDF giữ nguyên định dạng có text layer tìm kiếm được, và xuất song song <strong>Bản đọc HTML biên tập</strong>.
              </p>
              <ol class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs text-slate-700 pt-1">
                <li class="p-2.5 bg-white rounded-lg border border-slate-200/80"><strong class="text-slate-900">1. Kiểm kê nguồn:</strong> Trích span, bbox, font subset, ảnh minh họa &amp; Safe Zone.</li>
                <li class="p-2.5 bg-white rounded-lg border border-slate-200/80"><strong class="text-slate-900">2. Glossary Y Khoa:</strong> Khóa thuật ngữ Bộ Y tế/WHO &amp; ký hiệu lâm sàng dùng chung.</li>
                <li class="p-2.5 bg-white rounded-lg border border-slate-200/80"><strong class="text-slate-900">3. Dàn PDF giữ bố cục:</strong> Nhúng Noto TTF Unicode, bảo toàn ảnh/sơ đồ/vector &amp; badge.</li>
                <li class="p-2.5 bg-white rounded-lg border border-slate-200/80"><strong class="text-slate-900">4. Bản đọc HTML Y Khoa:</strong> Tái tạo HTML học thuật rõ nét, MathJax, Sans/Serif &amp; Reflow.</li>
              </ol>
            </div>

            <!-- Batch Settings & Start Inspection CTA -->
            <div class="border border-slate-200 rounded-xl p-5 bg-white space-y-4">
              <div class="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div class="text-sm font-semibold text-slate-900">Cấu hình đầu ra tích hợp &amp; chạy thử</div>
                  <div class="text-xs text-slate-500">Khuyến nghị xuất đồng thời PDF + HTML và thử 3–5 trang mẫu với tài liệu dài.</div>
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    (click)="setOutputMode('both')"
                    class="px-2.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors cursor-pointer"
                    [class.bg-emerald-600]="integratedOutputMode() === 'both'"
                    [class.text-white]="integratedOutputMode() === 'both'"
                    [class.border-emerald-600]="integratedOutputMode() === 'both'"
                    [class.bg-white]="integratedOutputMode() !== 'both'"
                    [class.text-slate-700]="integratedOutputMode() !== 'both'"
                    [class.border-slate-300]="integratedOutputMode() !== 'both'"
                  >
                    Cả 2: PDF + HTML
                  </button>
                  <button
                    type="button"
                    (click)="setOutputMode('pdf')"
                    class="px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer"
                    [class.bg-indigo-600]="integratedOutputMode() === 'pdf'"
                    [class.text-white]="integratedOutputMode() === 'pdf'"
                    [class.border-indigo-600]="integratedOutputMode() === 'pdf'"
                    [class.bg-white]="integratedOutputMode() !== 'pdf'"
                    [class.text-slate-700]="integratedOutputMode() !== 'pdf'"
                    [class.border-slate-300]="integratedOutputMode() !== 'pdf'"
                  >
                    Chỉ PDF
                  </button>
                  <button
                    type="button"
                    (click)="setOutputMode('html')"
                    class="px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer"
                    [class.bg-indigo-600]="integratedOutputMode() === 'html'"
                    [class.text-white]="integratedOutputMode() === 'html'"
                    [class.border-indigo-600]="integratedOutputMode() === 'html'"
                    [class.bg-white]="integratedOutputMode() !== 'html'"
                    [class.text-slate-700]="integratedOutputMode() !== 'html'"
                    [class.border-slate-300]="integratedOutputMode() !== 'html'"
                  >
                    Chỉ HTML Y Khoa
                  </button>
                </div>
              </div>

              <div class="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                <span class="text-xs text-slate-600">Phạm vi dàn trang PDF:</span>
                <div class="flex items-center gap-2">
                  <button
                    type="button"
                    (click)="setBatchMode('sample')"
                    class="px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer"
                    [class.bg-indigo-600]="batchMode() === 'sample'"
                    [class.text-white]="batchMode() === 'sample'"
                    [class.border-indigo-600]="batchMode() === 'sample'"
                    [class.bg-white]="batchMode() !== 'sample'"
                    [class.text-slate-700]="batchMode() !== 'sample'"
                    [class.border-slate-300]="batchMode() !== 'sample'"
                  >
                    Đợt 1: Trang mẫu
                  </button>
                  <button
                    type="button"
                    (click)="setBatchMode('full')"
                    class="px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer"
                    [class.bg-indigo-600]="batchMode() === 'full'"
                    [class.text-white]="batchMode() === 'full'"
                    [class.border-indigo-600]="batchMode() === 'full'"
                    [class.bg-white]="batchMode() !== 'full'"
                    [class.text-slate-700]="batchMode() !== 'full'"
                    [class.border-slate-300]="batchMode() !== 'full'"
                  >
                    Toàn bộ tài liệu
                  </button>
                </div>
              </div>

              @if (batchMode() === 'sample') {
                <div class="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
                  <span class="text-slate-600">Số trang mẫu đợt 1 (3–5 trang):</span>
                  <div class="flex items-center gap-1.5">
                    @for (n of [3, 4, 5]; track n) {
                      <button
                        type="button"
                        (click)="setSampleLimit(n)"
                        class="px-2.5 py-1 rounded border text-xs font-medium tabular-nums cursor-pointer transition-colors"
                        [class.bg-slate-900]="sampleLimit() === n"
                        [class.text-white]="sampleLimit() === n"
                        [class.border-slate-900]="sampleLimit() === n"
                        [class.bg-slate-50]="sampleLimit() !== n"
                        [class.text-slate-700]="sampleLimit() !== n"
                        [class.border-slate-200]="sampleLimit() !== n"
                      >
                        {{ n }} trang
                      </button>
                    }
                  </div>
                </div>
              }

              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  [disabled]="!canInspect()"
                  (click)="startInspection()"
                  class="w-full py-2.5 px-4 bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:cursor-not-allowed rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  @if (isProcessing()) {
                    <lucide-icon [img]="Loader2" class="w-4 h-4 animate-spin"></lucide-icon>
                    <span>Đang xử lý...</span>
                  } @else {
                    <lucide-icon [img]="Sparkles" class="w-4 h-4"></lucide-icon>
                    <span>{{ isPdfUploaded() ? 'Bước 1–2: Kiểm kê & Duyệt Glossary' : 'Tải PDF để bắt đầu' }}</span>
                  }
                </button>
                <button
                  type="button"
                  [disabled]="!canInspect()"
                  (click)="runUnifiedOneClick()"
                  class="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  @if (isProcessing()) {
                    <lucide-icon [img]="Loader2" class="w-4 h-4 animate-spin"></lucide-icon>
                    <span>{{ progressMessage() || 'Đang dịch...' }}</span>
                  } @else {
                    <lucide-icon [img]="Play" class="w-4 h-4"></lucide-icon>
                    <span>{{ isPdfUploaded() ? 'Chạy trọn bộ 1 chạm (PDF + HTML)' : 'Chưa có tệp PDF' }}</span>
                  }
                </button>
              </div>
            </div>
          </div>
        </div>
        }
      } @else {
        <!-- Active Project Navigation Tabs & Action Bar -->
        @let proj = project()!;
        <div class="px-5 py-2.5 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3">
          <nav class="flex items-center gap-1 overflow-x-auto" aria-label="Các bước quy trình dàn trang">
            @if (isPdfUploaded() && originalPdfFile()) {
              <button
                type="button"
                (click)="activeTab.set('source_pdf')"
                class="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                [class.bg-slate-900]="activeTab() === 'source_pdf'"
                [class.text-white]="activeTab() === 'source_pdf'"
                [class.text-slate-600]="activeTab() !== 'source_pdf'"
                [class.hover:bg-slate-100]="activeTab() !== 'source_pdf'"
              >
                <lucide-icon [img]="Eye" class="w-3.5 h-3.5"></lucide-icon>
                <span>PDF gốc</span>
              </button>
            }
            <button
              type="button"
              (click)="activeTab.set('inventory')"
              class="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              [class.bg-slate-900]="activeTab() === 'inventory'"
              [class.text-white]="activeTab() === 'inventory'"
              [class.text-slate-600]="activeTab() !== 'inventory'"
              [class.hover:bg-slate-100]="activeTab() !== 'inventory'"
            >
              <lucide-icon [img]="FileText" class="w-3.5 h-3.5"></lucide-icon>
              <span>1. Kiểm kê &amp; Style</span>
            </button>
            <button
              type="button"
              (click)="activeTab.set('glossary')"
              class="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              [class.bg-slate-900]="activeTab() === 'glossary'"
              [class.text-white]="activeTab() === 'glossary'"
              [class.text-slate-600]="activeTab() !== 'glossary'"
              [class.hover:bg-slate-100]="activeTab() !== 'glossary'"
            >
              <lucide-icon [img]="BookOpen" class="w-3.5 h-3.5"></lucide-icon>
              <span>2. Thuật ngữ ({{ proj.glossary.length }})</span>
            </button>
            <button
              type="button"
              (click)="activeTab.set('qa')"
              class="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              [class.bg-slate-900]="activeTab() === 'qa'"
              [class.text-white]="activeTab() === 'qa'"
              [class.text-slate-600]="activeTab() !== 'qa'"
              [class.hover:bg-slate-100]="activeTab() !== 'qa'"
            >
              <lucide-icon [img]="Eye" class="w-3.5 h-3.5"></lucide-icon>
              <span>3. QA PDF ({{ proj.pageResults.length }})</span>
            </button>
            <button
              type="button"
              (click)="activeTab.set('html')"
              class="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              [class.bg-slate-900]="activeTab() === 'html'"
              [class.text-white]="activeTab() === 'html'"
              [class.text-slate-600]="activeTab() !== 'html'"
              [class.hover:bg-slate-100]="activeTab() !== 'html'"
            >
              <lucide-icon [img]="FileCode" class="w-3.5 h-3.5"></lucide-icon>
              <span>4. HTML Y Khoa</span>
              @if (resultHtml()) {
                <span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
              }
            </button>
            <button
              type="button"
              (click)="openHandoffTab()"
              class="px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              [class.bg-slate-900]="activeTab() === 'handoff'"
              [class.text-white]="activeTab() === 'handoff'"
              [class.text-slate-600]="activeTab() !== 'handoff'"
              [class.hover:bg-slate-100]="activeTab() !== 'handoff'"
            >
              <lucide-icon [img]="ScrollText" class="w-3.5 h-3.5"></lucide-icon>
              <span>5. Bàn giao</span>
            </button>
          </nav>

          <!-- Primary Batch, Font Scale & Export Actions -->
          <div class="flex flex-wrap items-center gap-2 shrink-0">
            <!-- Font Scale Quick Selector -->
            <div class="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-0.5 bg-slate-50 text-xs" title="Tỉ lệ cỡ chữ tiếng Việt để chống tràn & lỗi">
              <span class="text-[11px] font-medium text-slate-500">Cỡ chữ:</span>
              @for (sc of [1.0, 0.95, 0.9, 0.85, 0.8]; track sc) {
                <button
                  type="button"
                  [disabled]="isProcessing()"
                  (click)="onSelectFontScale(sc)"
                  class="px-1.5 py-0.5 rounded text-[11px] font-semibold tabular-nums transition-colors cursor-pointer disabled:opacity-50"
                  [class.bg-indigo-600]="fontScale() === sc"
                  [class.text-white]="fontScale() === sc"
                  [class.text-slate-600]="fontScale() !== sc"
                  [class.hover:bg-slate-200]="fontScale() !== sc"
                >
                  {{ sc * 100 }}%
                </button>
              }
            </div>

            @if (proj.inventory.pageCount > sampleLimit()) {
              <div class="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-50 text-xs">
                <button
                  type="button"
                  [disabled]="isProcessing()"
                  (click)="setBatchMode('sample')"
                  class="px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer disabled:opacity-50"
                  [class.bg-white]="batchMode() === 'sample'"
                  [class.text-slate-900]="batchMode() === 'sample'"
                  [class.shadow-xs]="batchMode() === 'sample'"
                  [class.text-slate-500]="batchMode() !== 'sample'"
                >
                  Mẫu {{ sampleLimit() }} tr.
                </button>
                <button
                  type="button"
                  [disabled]="isProcessing()"
                  (click)="setBatchMode('full')"
                  class="px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer disabled:opacity-50"
                  [class.bg-white]="batchMode() === 'full'"
                  [class.text-slate-900]="batchMode() === 'full'"
                  [class.shadow-xs]="batchMode() === 'full'"
                  [class.text-slate-500]="batchMode() !== 'full'"
                >
                  Cả {{ proj.inventory.pageCount }} tr.
                </button>
              </div>
            }

            @if (proj.beautifyStrategy) {
              <button
                type="button"
                [disabled]="isProcessing()"
                (click)="aiBeautifyAllPdf('preserve_layout')"
                class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                title="AI hiệu đính câu chữ mượt mà, căn đều cột và giữ nguyên ảnh/sơ đồ PDF gốc"
              >
                <lucide-icon [img]="Sparkles" class="w-3.5 h-3.5"></lucide-icon>
                <span>AI Hoàn thiện PDF</span>
              </button>
              <button
                type="button"
                [disabled]="isProcessing()"
                (click)="aiBeautifyAllPdf('clean_editorial')"
                class="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                title="AI tái cấu trúc thành PDF A4 mới sạch sẽ 100%, bảng Booktabs tự lặp header & giữ nguyên ảnh"
              >
                <lucide-icon [img]="LayoutTemplate" class="w-3.5 h-3.5"></lucide-icon>
                <span>Xuất PDF Sạch A4</span>
              </button>
            } @else {
              <button
                type="button"
                [disabled]="isProcessing()"
                (click)="runTranslateAndTypeset()"
                class="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <lucide-icon [img]="Play" class="w-3.5 h-3.5"></lucide-icon>
                <span>
                  @if (proj.stage === 'verified') {
                    Dịch &amp; Dàn lại
                  } @else if (integratedOutputMode() === 'both') {
                    Dịch PDF + HTML
                  } @else if (integratedOutputMode() === 'html') {
                    Dựng HTML Y Khoa
                  } @else {
                    Dịch &amp; Dàn trang PDF
                  }
                </span>
              </button>
              @if (proj.stage === 'verified') {
                <button
                  type="button"
                  [disabled]="isProcessing()"
                  (click)="aiBeautifyAllPdf('preserve_layout')"
                  class="px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 disabled:opacity-50 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                  title="Dùng AI rà soát lại câu chữ, căn đều cột và hoàn thiện bố cục toàn bộ PDF"
                >
                  <lucide-icon [img]="Sparkles" class="w-3.5 h-3.5 text-amber-600"></lucide-icon>
                  <span>AI Hoàn thiện PDF</span>
                </button>
              }
            }

            @if (proj.outputPdfBytes) {
              <button
                type="button"
                (click)="downloadPdf()"
                class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <lucide-icon [img]="Download" class="w-3.5 h-3.5"></lucide-icon>
                <span>Tải PDF</span>
              </button>
            }
            @if (resultHtml()) {
              <button
                type="button"
                (click)="downloadHtml()"
                class="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <lucide-icon [img]="FileCode" class="w-3.5 h-3.5"></lucide-icon>
                <span>Tải HTML</span>
              </button>
            }
          </div>
        </div>

        <!-- Tab Body -->
        <div class="flex-1 overflow-y-auto p-5 space-y-6 bg-slate-50/40">

          <!-- TAB 0: SOURCE PDF PAGE-BY-PAGE VIEWER -->
          @if (activeTab() === 'source_pdf' && isPdfUploaded() && originalPdfFile()) {
            <div class="h-[620px] lg:h-[calc(100vh-14rem)] min-h-[540px] rounded-xl overflow-hidden border border-slate-200">
              <app-pdf-page-viewer
                class="block w-full h-full"
                [fileData]="originalPdfFile()"
                [fileName]="selectedFileName()"
                [initialPage]="pdfStartPage() || 1"
                [selectedStartPage]="pdfStartPage()"
                [selectedEndPage]="pdfEndPage()"
                [showRangeActions]="pdfTotalPages() > 1"
                [embedded]="true"
                [defaultShowThumbnails]="true"
                [enableKeyboardShortcuts]="false"
                (setRangeStart)="setRangeStart.emit($event)"
                (setRangeEnd)="setRangeEnd.emit($event)"
                (openFullscreenModal)="previewOriginalAtPage.emit($event)"
              ></app-pdf-page-viewer>
            </div>
          }

          <!-- TAB 1: INVENTORY & STYLE MAP -->
          @if (activeTab() === 'inventory') {
            <!-- Honest Font & Architecture Disclosure -->
            <div class="border border-amber-200 bg-amber-50/80 rounded-xl p-4 space-y-1.5">
              <div class="text-xs font-semibold text-amber-900 uppercase tracking-wide flex items-center gap-1.5">
                <lucide-icon [img]="AlertTriangle" class="w-4 h-4 text-amber-600"></lucide-icon>
                <span>Báo cáo minh bạch về Font nhúng &amp; Cấu trúc PDF</span>
              </div>
              <ul class="text-xs text-amber-950 space-y-1 list-disc pl-4">
                @for (note of proj.fontReportNotes; track note) {
                  <li>{{ note }}</li>
                }
              </ul>
            </div>

            <!-- Metadata Grid -->
            <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div class="bg-white border border-slate-200 rounded-xl p-3">
                <div class="text-[11px] uppercase tracking-wider text-slate-500">Tiêu đề PDF</div>
                <div class="text-xs font-semibold text-slate-900 mt-1 truncate" [title]="proj.inventory.metadata.title">{{ proj.inventory.metadata.title }}</div>
              </div>
              <div class="bg-white border border-slate-200 rounded-xl p-3">
                <div class="text-[11px] uppercase tracking-wider text-slate-500">Tác giả / Nguồn</div>
                <div class="text-xs font-semibold text-slate-900 mt-1 truncate">{{ proj.inventory.metadata.author }}</div>
              </div>
              <div class="bg-white border border-slate-200 rounded-xl p-3">
                <div class="text-[11px] uppercase tracking-wider text-slate-500">Span / Khối chữ</div>
                <div class="text-xs font-semibold text-slate-900 mt-1 tabular-nums">{{ proj.inventory.totalSpans }} span → {{ proj.inventory.totalBlocks }} khối</div>
              </div>
              <div class="bg-white border border-slate-200 rounded-xl p-3">
                <div class="text-[11px] uppercase tracking-wider text-slate-500">Tài nguyên giữ nguyên</div>
                <div class="text-xs font-semibold text-slate-900 mt-1 tabular-nums">{{ proj.inventory.totalImages }} ảnh · {{ proj.inventory.totalLinks }} link</div>
              </div>
            </div>

            <!-- Automated Layout Analysis: Bibliographic / Reference Sections -->
            @let analysis = proj.layoutAnalysis || layoutAnalysis();
            <div class="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div class="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                  <lucide-icon [img]="BookOpen" class="w-4 h-4 text-indigo-600"></lucide-icon>
                  <div>
                    <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-800">
                      Automated Layout Analysis · Tài liệu tham khảo (References / Bibliography)
                    </h3>
                    <p class="text-[11px] text-slate-500">
                      Tự động quét và đánh dấu danh mục trích dẫn để căn trái, tạo hanging indent và giữ nguyên DOI / PMID / tên tác giả.
                    </p>
                  </div>
                </div>
                <div class="flex items-center gap-2">
                  <label class="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg px-2.5 py-1 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      [checked]="enableBibliographyFormatting()"
                      (change)="onToggleBibliographyFormatting($event)"
                      class="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                    />
                    <span>Định dạng chuyên biệt</span>
                  </label>
                  <button
                    type="button"
                    (click)="onRescanLayout()"
                    [disabled]="isScanningLayout() || isProcessing()"
                    class="px-2.5 py-1 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <lucide-icon [img]="RefreshCw" class="w-3.5 h-3.5" [class.animate-spin]="isScanningLayout()"></lucide-icon>
                    <span>Quét lại</span>
                  </button>
                </div>
              </div>

              @if (analysis?.hasReferences) {
                <div class="p-4 space-y-3">
                  <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                    <div class="bg-emerald-50/70 border border-emerald-200 rounded-lg p-2.5">
                      <div class="text-[11px] text-emerald-700 font-medium">Số mục / Trích dẫn</div>
                      <div class="font-semibold text-emerald-950 mt-0.5 tabular-nums">
                        {{ analysis!.referenceSectionCount }} mục · {{ analysis!.referenceEntryCount }} trích dẫn
                      </div>
                    </div>
                    <div class="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                      <div class="text-[11px] text-slate-500 font-medium">Trang chứa mục tham khảo</div>
                      <div class="font-semibold text-slate-900 mt-0.5 tabular-nums">
                        Trang {{ analysis!.referencePages.join(', ') }}
                      </div>
                    </div>
                    <div class="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                      <div class="text-[11px] text-slate-500 font-medium">Định dạng trích dẫn nhận diện</div>
                      <div class="font-semibold text-indigo-800 mt-0.5 truncate" [title]="analysis!.detectedStyleLabel">
                        {{ analysis!.detectedStyleLabel }}
                      </div>
                    </div>
                  </div>

                  <div class="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                    @for (sec of analysis!.detectedSections; track sec.id) {
                      <div class="px-3.5 py-2.5 bg-white hover:bg-slate-50/60 space-y-1">
                        <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div class="font-semibold text-slate-900">
                            {{ sec.title }}
                            @if (sec.pageNum) {
                              <span class="text-slate-500 font-normal">· Trang {{ sec.pageNum }}</span>
                            }
                          </div>
                          <div class="text-[11px] text-indigo-700 font-medium tabular-nums">
                            {{ sec.entryCount }} mục · {{ formatBibStyle(sec.style) }}
                          </div>
                        </div>
                        @if (sec.sampleText) {
                          <p class="text-[11px] text-slate-600 font-mono truncate">{{ sec.sampleText }}</p>
                        }
                      </div>
                    }
                  </div>
                </div>
              } @else {
                <div class="px-4 py-3 text-xs text-slate-600">
                  Không phát hiện mục <em>References / Bibliography / Tài liệu tham khảo</em> trong phạm vi trang đã kiểm kê. Nếu PDF bị cắt trang, bạn có thể mở rộng dải trang hoặc bấm <strong>Quét lại</strong>.
                </div>
              }
            </div>

            <!-- Font Inventory Table -->
            <div class="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div class="px-4 py-3 border-b border-slate-200 bg-slate-50/60 flex items-center justify-between">
                <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-800">Kiểm kê Font nguồn &amp; Ánh xạ Font tiếng Việt (TTF)</h3>
                <span class="text-xs text-slate-500 tabular-nums">{{ proj.inventory.fontInventory.length }} font</span>
              </div>
              <div class="overflow-x-auto">
                <table class="w-full text-xs text-left">
                  <thead class="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th class="px-4 py-2.5 font-semibold">Font nguồn</th>
                      <th class="px-4 py-2.5 font-semibold">Trạng thái</th>
                      <th class="px-4 py-2.5 font-semibold">Phân loại</th>
                      <th class="px-4 py-2.5 font-semibold">Font đích nhúng</th>
                      <th class="px-4 py-2.5 font-semibold">Lý do &amp; Ghi chú</th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-slate-100">
                    @for (f of proj.inventory.fontInventory; track f.rawName) {
                      <tr class="hover:bg-slate-50/70">
                        <td class="px-4 py-2.5 font-mono text-[11px] text-slate-900">{{ f.cleanName }}</td>
                        <td class="px-4 py-2.5">
                          <span class="font-medium" [class.text-amber-700]="f.isSubset" [class.text-slate-700]="!f.isSubset">
                            {{ f.isSubset ? 'Subset' : 'Embedded' }}
                          </span>
                        </td>
                        <td class="px-4 py-2.5 text-slate-700">
                          {{ f.familyType }} {{ f.isBold ? '· Bold' : '' }} {{ f.isItalic ? '· Italic' : '' }}
                        </td>
                        <td class="px-4 py-2.5 font-medium text-indigo-700">{{ f.targetFontFamily }}</td>
                        <td class="px-4 py-2.5 text-slate-600">{{ f.fallbackReason }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            </div>

            <!-- Page Inventory & Safe Zone Table -->
            <div class="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div class="px-4 py-3 border-b border-slate-200 bg-slate-50/60">
                <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-800">Kiểm kê từng trang &amp; Vùng an toàn (Safe Zone &ge; 4%)</h3>
              </div>
              <div class="overflow-x-auto">
                <table class="w-full text-xs text-left">
                  <thead class="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th class="px-4 py-2.5 font-semibold">Trang</th>
                      <th class="px-4 py-2.5 font-semibold">Kích thước (pt)</th>
                      <th class="px-4 py-2.5 font-semibold">Safe Zone (X / Y)</th>
                      <th class="px-4 py-2.5 font-semibold">Khối / Span</th>
                      <th class="px-4 py-2.5 font-semibold">Ảnh / Link</th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-slate-100 tabular-nums">
                    @for (p of proj.inventory.pages; track p.pageNum) {
                      <tr class="hover:bg-slate-50/70">
                        <td class="px-4 py-2 font-semibold text-slate-900">Trang {{ p.pageNum }}</td>
                        <td class="px-4 py-2 text-slate-700">{{ p.width }} &times; {{ p.height }} pt</td>
                        <td class="px-4 py-2 text-slate-700">{{ p.safeZone.paddingPctX }}% / {{ p.safeZone.paddingPctY }}%</td>
                        <td class="px-4 py-2 text-slate-700">
                          {{ p.blockCount }} khối ({{ p.spanCount }} span)
                          @if (p.ocrBlockCount) {
                            <span class="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                              OCR +{{ p.ocrBlockCount }}
                            </span>
                          } @else if (p.needsOcr) {
                            <span class="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-50 text-amber-700 border border-amber-200">
                              Trang ảnh · tự OCR khi dịch
                            </span>
                          }
                        </td>
                        <td class="px-4 py-2 text-slate-700">{{ p.imageCount }} ảnh · {{ p.linkCount }} link</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            </div>

            <!-- Style Mapping Table -->
            <div class="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div class="px-4 py-3 border-b border-slate-200 bg-slate-50/60">
                <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-800">Bản đồ Style (Source Style &rarr; Target Style)</h3>
              </div>
              <div class="overflow-x-auto">
                <table class="w-full text-xs text-left">
                  <thead class="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th class="px-4 py-2.5 font-semibold">Vai trò</th>
                      <th class="px-4 py-2.5 font-semibold">Cỡ &amp; Giãn dòng</th>
                      <th class="px-4 py-2.5 font-semibold">Căn lề</th>
                      <th class="px-4 py-2.5 font-semibold">Màu</th>
                      <th class="px-4 py-2.5 font-semibold">Font đích</th>
                      <th class="px-4 py-2.5 font-semibold">Quy tắc</th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-slate-100">
                    @for (rule of proj.styleMap; track rule.id) {
                      <tr class="hover:bg-slate-50/70">
                        <td class="px-4 py-2 font-semibold text-slate-900">{{ rule.blockType }}</td>
                        <td class="px-4 py-2 tabular-nums text-slate-700">{{ rule.sourceSizePt }}pt ({{ rule.sourceLeadingPt }}pt) &rarr; {{ rule.targetSizePt }}pt ({{ rule.targetLeadingPt }}pt)</td>
                        <td class="px-4 py-2 font-medium text-slate-700">{{ rule.alignment }}</td>
                        <td class="px-4 py-2">
                          <span class="inline-flex items-center gap-1.5 font-mono text-[11px]">
                            <span class="w-3 h-3 rounded-sm border border-slate-300 inline-block" [style.background-color]="rule.colorHex"></span>
                            {{ rule.colorHex }}
                          </span>
                        </td>
                        <td class="px-4 py-2 text-indigo-700">{{ rule.targetFont }}</td>
                        <td class="px-4 py-2 text-slate-600">{{ rule.notes }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            </div>
          }

          <!-- TAB 2: GLOSSARY -->
          @if (activeTab() === 'glossary') {
            <div class="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
              <div class="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 class="text-sm font-semibold text-slate-900">Bước 2: Bảng thuật ngữ khóa (Glossary)</h3>
                  <p class="text-xs text-slate-500 mt-0.5">
                    Chỉnh sửa hoặc khóa cứng cách dịch/giữ tiếng Anh trước khi chạy bước dịch từng khối. Các nhãn <strong>in đậm</strong> như <code>**Individual tasks**</code> sẽ giữ nguyên dấu <code>**...**</code>.
                  </p>
                </div>
                <button
                  type="button"
                  (click)="downloadGlossary()"
                  class="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <lucide-icon [img]="Download" class="w-3.5 h-3.5"></lucide-icon>
                  <span>Xuất Glossary JSON</span>
                </button>
              </div>

              <!-- Add New Term Form -->
              <div class="grid grid-cols-1 md:grid-cols-12 gap-2 p-3 bg-slate-50 rounded-xl border border-slate-200/80 items-center">
                <input
                  type="text"
                  [value]="newTermEn()"
                  (input)="onNewTermEnInput($event)"
                  placeholder="Thuật ngữ gốc (EN)..."
                  class="md:col-span-3 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
                <input
                  type="text"
                  [value]="newTermVi()"
                  (input)="onNewTermViInput($event)"
                  placeholder="Dịch thống nhất (VI)..."
                  class="md:col-span-4 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
                <input
                  type="text"
                  [value]="newTermCategory()"
                  (input)="onNewTermCategoryInput($event)"
                  placeholder="Nhóm..."
                  class="md:col-span-2 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
                <label class="md:col-span-1 flex items-center gap-1 text-[11px] text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    [checked]="newTermKeepEn()"
                    (change)="onNewTermKeepEnChange($event)"
                    class="rounded text-indigo-600"
                  />
                  <span>Giữ EN</span>
                </label>
                <button
                  type="button"
                  (click)="addTerm()"
                  class="md:col-span-2 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg flex items-center justify-center gap-1 cursor-pointer transition-colors"
                >
                  <lucide-icon [img]="Plus" class="w-3.5 h-3.5"></lucide-icon>
                  <span>Thêm</span>
                </button>
              </div>

              <!-- Glossary Table -->
              <div class="overflow-x-auto border border-slate-200 rounded-xl">
                <table class="w-full text-xs text-left">
                  <thead class="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th class="px-3 py-2 font-semibold">Thuật ngữ gốc (EN)</th>
                      <th class="px-3 py-2 font-semibold">Quy ước Tiếng Việt</th>
                      <th class="px-3 py-2 font-semibold">Nhóm</th>
                      <th class="px-3 py-2 font-semibold text-center">Giữ EN</th>
                      <th class="px-3 py-2 font-semibold text-center">Khóa</th>
                      <th class="px-3 py-2 font-semibold text-right">Xóa</th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-slate-100">
                    @for (g of proj.glossary; track g.id) {
                      <tr class="hover:bg-slate-50/70">
                        <td class="px-3 py-2">
                          <input
                            type="text"
                            [value]="g.termEn"
                            (input)="onGlossaryFieldChange(g.id, 'termEn', $event)"
                            class="w-full px-2 py-1 text-xs font-medium text-slate-900 bg-transparent hover:bg-white focus:bg-white border border-transparent focus:border-indigo-400 rounded focus:outline-none"
                          />
                        </td>
                        <td class="px-3 py-2">
                          <input
                            type="text"
                            [value]="g.termVi"
                            [disabled]="g.keepEnglish"
                            (input)="onGlossaryFieldChange(g.id, 'termVi', $event)"
                            class="w-full px-2 py-1 text-xs text-slate-800 bg-transparent hover:bg-white focus:bg-white border border-transparent focus:border-indigo-400 rounded focus:outline-none disabled:opacity-40"
                          />
                        </td>
                        <td class="px-3 py-2 text-slate-600">{{ g.category }}</td>
                        <td class="px-3 py-2 text-center">
                          <input
                            type="checkbox"
                            [checked]="g.keepEnglish"
                            (change)="toggleGlossaryKeepEnglish(g)"
                            class="rounded text-indigo-600 cursor-pointer"
                          />
                        </td>
                        <td class="px-3 py-2 text-center">
                          <button
                            type="button"
                            (click)="toggleGlossaryLock(g)"
                            class="p-1 rounded hover:bg-slate-100 cursor-pointer"
                            [class.text-emerald-600]="g.locked"
                            [class.text-slate-400]="!g.locked"
                            [title]="g.locked ? 'Đã khóa' : 'Chưa khóa'"
                          >
                            <lucide-icon [img]="g.locked ? Lock : Unlock" class="w-3.5 h-3.5"></lucide-icon>
                          </button>
                        </td>
                        <td class="px-3 py-2 text-right">
                          <button
                            type="button"
                            (click)="removeTerm(g.id)"
                            class="p-1 text-slate-400 hover:text-rose-600 rounded hover:bg-rose-50 cursor-pointer"
                            title="Xóa thuật ngữ"
                          >
                            <lucide-icon [img]="Trash2" class="w-3.5 h-3.5"></lucide-icon>
                          </button>
                        </td>
                      </tr>
                    } @empty {
                      <tr>
                        <td colspan="6" class="px-4 py-6 text-center text-slate-500">
                          Chưa có thuật ngữ nào. Hãy thêm thủ công ở trên hoặc cấu hình API Key để tự động trích xuất.
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>

              <div class="flex justify-end pt-2">
                <button
                  type="button"
                  [disabled]="isProcessing()"
                  (click)="runTranslateAndTypeset()"
                  class="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white rounded-xl text-xs font-semibold flex items-center gap-2 cursor-pointer transition-colors"
                >
                  <lucide-icon [img]="Play" class="w-4 h-4"></lucide-icon>
                  <span>
                    {{ batchMode() === 'sample' ? 'Khóa thuật ngữ & Chạy đợt mẫu (' + sampleLimit() + ' trang)' : 'Khóa thuật ngữ & Dịch toàn bộ PDF' }}
                  </span>
                </button>
              </div>
            </div>
          }

          <!-- TAB 3: PAGE-BY-PAGE QA INSPECTOR & BLOCK EDITOR -->
          @if (activeTab() === 'qa') {
            @if (proj.pageResults.length === 0) {
              <div class="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
                <p class="text-sm font-medium text-slate-800">Chưa có trang đầu ra để kiểm định.</p>
                <p class="text-xs text-slate-500">Hãy hoàn tất Bảng thuật ngữ rồi nhấn <strong>Dịch &amp; Dàn trang PDF</strong> để render ảnh đối chiếu và xác minh text layer.</p>
                <button
                  type="button"
                  [disabled]="isProcessing()"
                  (click)="runTranslateAndTypeset()"
                  class="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <lucide-icon [img]="Play" class="w-3.5 h-3.5"></lucide-icon>
                  <span>Chạy Dịch &amp; Dàn trang ngay</span>
                </button>
              </div>
            } @else {
              <!-- Discrepancy & QA Status Summary -->
              <div class="border rounded-xl p-4 space-y-2"
                   [class.bg-emerald-50]="proj.qaPassed"
                   [class.border-emerald-200]="proj.qaPassed"
                   [class.bg-amber-50]="!proj.qaPassed"
                   [class.border-amber-200]="!proj.qaPassed">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex items-center gap-2 text-xs font-semibold"
                       [class.text-emerald-900]="proj.qaPassed"
                       [class.text-amber-900]="!proj.qaPassed">
                    <lucide-icon [img]="proj.qaPassed ? CheckCircle2 : AlertTriangle" class="w-4 h-4"></lucide-icon>
                    <span>
                      {{ proj.qaPassed ? 'Kiểm định tự động ĐẠT (0 lỗi tràn Safe Zone, Text Layer tìm kiếm hoạt động)' : 'Có cảnh báo tràn khung hoặc text layer — cần rà soát từng trang dưới đây' }}
                    </span>
                  </div>
                  @if (proj.batchMode === 'sample' && proj.processedUpToPage < proj.inventory.pageCount) {
                    <button
                      type="button"
                      [disabled]="isProcessing()"
                      (click)="approveSampleAndRunFull()"
                      class="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold cursor-pointer transition-colors"
                    >
                      Duyệt bản mẫu &amp; Chạy cả {{ proj.inventory.pageCount }} trang
                    </button>
                  }
                </div>
                @if (proj.discrepancyNotes.length > 0) {
                  <ul class="text-xs space-y-0.5 pl-5 list-disc"
                      [class.text-emerald-900]="proj.qaPassed"
                      [class.text-amber-900]="!proj.qaPassed">
                    @for (dn of proj.discrepancyNotes; track dn) {
                      <li>{{ dn }}</li>
                    }
                  </ul>
                }
              </div>

              <!-- Page Selector + Sub-view Switcher -->
              <div class="bg-white border border-slate-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="text-xs font-semibold text-slate-600 mr-1">Chọn trang:</span>
                  @for (res of proj.pageResults; track res.pageNum) {
                    <button
                      type="button"
                      (click)="selectedQaPage.set(res.pageNum)"
                      class="px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer tabular-nums flex items-center gap-1"
                      [class.bg-indigo-600]="selectedQaPage() === res.pageNum"
                      [class.text-white]="selectedQaPage() === res.pageNum"
                      [class.border-indigo-600]="selectedQaPage() === res.pageNum"
                      [class.bg-slate-50]="selectedQaPage() !== res.pageNum"
                      [class.text-slate-700]="selectedQaPage() !== res.pageNum"
                      [class.border-slate-200]="selectedQaPage() !== res.pageNum"
                    >
                      <span>Tr. {{ res.pageNum }}</span>
                      @if (!res.qaPassed) {
                        <span class="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
                      }
                    </button>
                  }
                </div>

                <div class="inline-flex flex-wrap rounded-lg border border-slate-200 p-0.5 bg-slate-50 text-xs">
                  <button
                    type="button"
                    (click)="qaCompareMode.set('side_by_side')"
                    class="px-2.5 py-1 rounded-md font-medium flex items-center gap-1 cursor-pointer"
                    [class.bg-white]="qaCompareMode() === 'side_by_side'"
                    [class.text-slate-900]="qaCompareMode() === 'side_by_side'"
                    [class.shadow-xs]="qaCompareMode() === 'side_by_side'"
                    [class.text-slate-500]="qaCompareMode() !== 'side_by_side'"
                  >
                    <lucide-icon [img]="SplitSquareHorizontal" class="w-3.5 h-3.5"></lucide-icon>
                    <span>Song song</span>
                  </button>
                  <button
                    type="button"
                    (click)="qaCompareMode.set('overlay')"
                    class="px-2.5 py-1 rounded-md font-medium flex items-center gap-1 cursor-pointer"
                    [class.bg-white]="qaCompareMode() === 'overlay'"
                    [class.text-slate-900]="qaCompareMode() === 'overlay'"
                    [class.shadow-xs]="qaCompareMode() === 'overlay'"
                    [class.text-slate-500]="qaCompareMode() !== 'overlay'"
                  >
                    <lucide-icon [img]="SlidersHorizontal" class="w-3.5 h-3.5"></lucide-icon>
                    <span>Chồng lớp (Overlay)</span>
                  </button>
                  <button
                    type="button"
                    (click)="qaCompareMode.set('editor')"
                    class="px-2.5 py-1 rounded-md font-semibold flex items-center gap-1 cursor-pointer"
                    [class.bg-indigo-600]="qaCompareMode() === 'editor'"
                    [class.text-white]="qaCompareMode() === 'editor'"
                    [class.shadow-xs]="qaCompareMode() === 'editor'"
                    [class.text-indigo-700]="qaCompareMode() !== 'editor'"
                  >
                    <lucide-icon [img]="LayoutTemplate" class="w-3.5 h-3.5"></lucide-icon>
                    <span>Chỉnh sửa Bố cục PDF</span>
                  </button>
                  <button
                    type="button"
                    (click)="qaCompareMode.set('blocks')"
                    class="px-2.5 py-1 rounded-md font-medium flex items-center gap-1 cursor-pointer"
                    [class.bg-white]="qaCompareMode() === 'blocks'"
                    [class.text-slate-900]="qaCompareMode() === 'blocks'"
                    [class.shadow-xs]="qaCompareMode() === 'blocks'"
                    [class.text-slate-500]="qaCompareMode() !== 'blocks'"
                  >
                    <lucide-icon [img]="FileCheck2" class="w-3.5 h-3.5"></lucide-icon>
                    <span>Text Layer &amp; Sửa khối</span>
                  </button>
                </div>
              </div>

              @if (currentQaPageResult(); as pageRes) {
                <!-- Page QA Telemetry Summary (Unboxed Editorial Line) -->
                <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 px-1">
                  <div class="flex flex-wrap items-center gap-3 tabular-nums">
                    <span><strong class="text-slate-900">Trang {{ pageRes.pageNum }}:</strong> {{ pageRes.pageWidth }} &times; {{ pageRes.pageHeight }} pt</span>
                    <span class="text-slate-300">|</span>
                    <span>Safe Zone: {{ pageRes.safeZone.paddingPctX }}% / {{ pageRes.safeZone.paddingPctY }}%</span>
                    <span class="text-slate-300">|</span>
                    <span>{{ pageRes.totalBlocks }} khối ({{ pageRes.adjustedBlocks }} chỉnh cỡ)</span>
                    <span class="text-slate-300">|</span>
                    <span [class.text-rose-600]="pageRes.overflowErrors.length > 0" [class.text-emerald-700]="pageRes.overflowErrors.length === 0" class="font-semibold">
                      {{ pageRes.overflowErrors.length }} lỗi tràn
                    </span>
                    <span class="text-slate-300">|</span>
                    <span class="font-semibold" [class.text-emerald-700]="pageRes.textLayerVerified" [class.text-rose-600]="!pageRes.textLayerVerified">
                      Text Layer: {{ pageRes.textLayerVerified ? pageRes.extractedCharCount + ' ký tự' : 'Không đọc được' }}
                    </span>
                  </div>
                  @if (qaCompareMode() !== 'editor') {
                    <div class="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        [disabled]="isProcessing()"
                        (click)="aiBeautifyAllPdf('preserve_layout')"
                        class="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                        title="AI biên tập lại toàn bộ các trang, chống tràn chữ và căn lề đều"
                      >
                        <lucide-icon [img]="Sparkles" class="w-3 h-3"></lucide-icon>
                        <span>AI Hoàn thiện toàn bộ</span>
                      </button>
                      <button
                        type="button"
                        [disabled]="isProcessing()"
                        (click)="aiBeautifyAllPdf('clean_editorial')"
                        class="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 disabled:opacity-50 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                        title="AI tái cấu trúc thành PDF A4 mới hoàn chỉnh 0 lỗi trình bày"
                      >
                        <lucide-icon [img]="LayoutTemplate" class="w-3 h-3 text-amber-700"></lucide-icon>
                        <span>Xuất PDF Sạch A4</span>
                      </button>
                      @if (proj.beautifyStrategy !== 'clean_editorial') {
                        <button
                          type="button"
                          [disabled]="isProcessing()"
                          (click)="onAutoBeautifyPage(pageRes.pageNum)"
                          class="px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 disabled:opacity-50 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <lucide-icon [img]="Sparkles" class="w-3 h-3 text-amber-600"></lucide-icon>
                          <span>Làm đẹp trang này</span>
                        </button>
                        <button
                          type="button"
                          (click)="qaCompareMode.set('editor')"
                          class="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <lucide-icon [img]="LayoutTemplate" class="w-3 h-3"></lucide-icon>
                          <span>Mở Trình sửa Bố cục PDF</span>
                        </button>
                      }
                      <button
                        type="button"
                        [disabled]="isProcessing()"
                        (click)="convertLayoutPdfToHtml()"
                        class="px-2.5 py-1 bg-teal-600 hover:bg-teal-700 text-white disabled:opacity-50 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                        title="Chuyển trực tiếp PDF đã dịch (và các chỉnh sửa bố cục) thành bản đọc HTML trình bày đẹp mắt"
                      >
                        <lucide-icon [img]="FileCode" class="w-3 h-3"></lucide-icon>
                        <span>Chuyển PDF → HTML đẹp</span>
                      </button>
                    </div>
                  }
                </div>

                @if (pageRes.overflowErrors.length > 0) {
                  <div class="bg-rose-50 border border-rose-200 rounded-xl p-3 text-xs text-rose-800 space-y-2">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <div class="font-semibold">Lỗi tràn Safe Zone cần xử lý trên Trang {{ pageRes.pageNum }}:</div>
                      <div class="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          [disabled]="isProcessing()"
                          (click)="shrinkAndRetypeset()"
                          class="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 text-white rounded-lg text-[11px] font-semibold cursor-pointer"
                        >
                          Thu nhỏ cỡ chữ &amp; Dàn lại
                        </button>
                        <button
                          type="button"
                          [disabled]="isProcessing()"
                          (click)="hidePageWatermarks(pageRes.pageNum)"
                          class="px-2.5 py-1 bg-slate-800 hover:bg-slate-900 disabled:bg-slate-300 text-white rounded-lg text-[11px] font-semibold cursor-pointer"
                        >
                          Ẩn watermark tự động
                        </button>
                        <button
                          type="button"
                          (click)="qaCompareMode.set('blocks')"
                          class="px-2.5 py-1 bg-rose-700 hover:bg-rose-800 text-white rounded-lg text-[11px] font-semibold cursor-pointer"
                        >
                          Mở sửa khối / Ẩn watermark
                        </button>
                      </div>
                    </div>
                    <ul class="list-disc pl-4">
                      @for (err of pageRes.overflowErrors; track err) {
                        <li>{{ err }}</li>
                      }
                    </ul>
                  </div>
                }

                @if (pageRes.badgeChecks.length > 0) {
                  <div class="bg-white border border-slate-200 rounded-xl p-3 text-xs space-y-1.5">
                    <div class="font-semibold text-slate-800">Kiểm tra căn tâm Badge / Capsule (Center Outline vs Target Text):</div>
                    <div class="flex flex-wrap gap-3">
                      @for (bc of pageRes.badgeChecks; track bc.blockId) {
                        <span class="text-slate-700 tabular-nums border border-slate-200 rounded-lg px-2.5 py-1 bg-slate-50">
                          <strong>{{ bc.text }}</strong>: lệch tâm {{ bc.centerDeltaPt }} pt
                        </span>
                      }
                    </div>
                  </div>
                }

                <!-- VIEW 1: SIDE BY SIDE -->
                @if (qaCompareMode() === 'side_by_side') {
                  <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div class="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
                      <div class="text-xs font-semibold text-slate-700 uppercase tracking-wider">Tham chiếu PDF Gốc (Trang {{ pageRes.pageNum }})</div>
                      <div class="border border-slate-200 rounded-lg overflow-hidden bg-slate-100">
                        <img [src]="pageRes.referenceImageUrl" alt="Trang gốc PDF" class="w-full h-auto block" />
                      </div>
                    </div>
                    <div class="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
                      <div class="text-xs font-semibold text-indigo-700 uppercase tracking-wider">Bản PDF Dịch Đầu Ra (Trang {{ pageRes.pageNum }})</div>
                      <div class="border border-slate-200 rounded-lg overflow-hidden bg-slate-100">
                        <img [src]="pageRes.outputImageUrl" alt="Trang PDF đầu ra sau dịch" class="w-full h-auto block" />
                      </div>
                    </div>
                  </div>
                }

                <!-- VIEW 2: OVERLAY COMPARISON -->
                @if (qaCompareMode() === 'overlay') {
                  <div class="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                    <div class="flex flex-wrap items-center justify-between gap-3">
                      <span class="text-xs font-semibold text-slate-800">Chồng lớp (0% = Bản gốc hoàn toàn · 100% = Bản dịch đầu ra)</span>
                      <div class="flex items-center gap-3 w-full sm:w-64">
                        <input
                          type="range"
                          min="0"
                          max="100"
                          [value]="overlayOpacity()"
                          (input)="onOverlaySlider($event)"
                          class="w-full accent-indigo-600 cursor-pointer"
                        />
                        <span class="text-xs font-semibold tabular-nums text-indigo-700 w-10 text-right">{{ overlayOpacity() }}%</span>
                      </div>
                    </div>
                    <div class="relative max-w-2xl mx-auto border border-slate-300 rounded-lg overflow-hidden bg-slate-100">
                      <img [src]="pageRes.referenceImageUrl" alt="Lớp nền PDF gốc" class="w-full h-auto block" />
                      <img
                        [src]="pageRes.outputImageUrl"
                        alt="Lớp phủ PDF đầu ra"
                        class="absolute inset-0 w-full h-full object-contain pointer-events-none"
                        [style.opacity]="overlayOpacity() / 100"
                      />
                    </div>
                  </div>
                }

                <!-- VIEW 2.5: VISUAL INTERACTIVE PDF LAYOUT EDITOR -->
                @if (qaCompareMode() === 'editor') {
                  <app-layout-editor
                    [pageResult]="pageRes"
                    [blocks]="currentPageBlocks()"
                    [isProcessing]="isProcessing()"
                    (updateBlock)="onUpdateLayoutBlock($event)"
                    (updateBlocks)="onUpdateLayoutBlocks($event)"
                    (mergeBlocks)="onMergeLayoutBlocks($event)"
                    (resetBlock)="onResetLayoutBlock($event)"
                    (toggleIgnoreBlock)="toggleIgnoreBlock($event)"
                    (retypeset)="retypeset()"
                    (autoBeautifyPage)="onAutoBeautifyPage($event)"
                    (downloadPdf)="downloadPdf()"
                  ></app-layout-editor>
                }

                <!-- VIEW 3: TEXT LAYER & BLOCK EDITOR -->
                @if (qaCompareMode() === 'blocks') {
                  <div class="space-y-4">
                    <div class="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
                      <div class="flex items-center justify-between">
                        <div class="text-xs font-semibold text-slate-800">Mẫu Text trích xuất từ PDF đầu ra (Xác nhận tìm kiếm &amp; sao chép được)</div>
                        <span class="text-xs font-medium text-emerald-700 tabular-nums">{{ pageRes.extractedCharCount }} ký tự</span>
                      </div>
                      <p class="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3 font-mono leading-relaxed select-text">
                        {{ pageRes.copiedTextSample || '(Trang không có văn bản)' }}
                      </p>
                    </div>

                    <div class="bg-white border border-slate-200 rounded-xl overflow-hidden">
                      <div class="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
                        <h4 class="text-xs font-semibold text-slate-800 uppercase tracking-wider">
                          Chỉnh sửa trực tiếp khối văn bản Trang {{ pageRes.pageNum }} (giữ dấu <code>**bold**</code> / <code>*italic*</code>)
                        </h4>
                        <div class="flex items-center gap-2">
                          <button
                            type="button"
                            [disabled]="isProcessing()"
                            (click)="hidePageWatermarks(pageRes.pageNum)"
                            class="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-900 disabled:bg-slate-300 text-white rounded-lg text-xs font-semibold cursor-pointer"
                          >
                            Ẩn watermark trang này
                          </button>
                          <button
                            type="button"
                            [disabled]="isProcessing()"
                            (click)="retypeset()"
                            class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                          >
                            <lucide-icon [img]="RefreshCw" class="w-3.5 h-3.5"></lucide-icon>
                            <span>Dàn lại PDF sau sửa</span>
                          </button>
                        </div>
                      </div>

                      <div class="divide-y divide-slate-200">
                        @for (b of currentPageBlocks(); track b.id) {
                          <div class="p-4 space-y-2 hover:bg-slate-50/50" [class.opacity-60]="b.ignored">
                            <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 tabular-nums">
                              <div class="flex items-center gap-2">
                                <span class="font-mono font-semibold text-slate-800">{{ b.id }}</span>
                                <span class="font-semibold text-indigo-700">{{ b.blockType }}</span>
                                <span>{{ b.targetFontFamily }} · {{ b.fontSize }}pt &rarr; {{ b.targetFontSize }}pt · leading {{ b.targetLeading }}pt · {{ b.alignment }}</span>
                              </div>
                              <div class="flex items-center gap-2">
                                <button
                                  type="button"
                                  (click)="toggleIgnoreBlock(b.id)"
                                  class="px-2 py-0.5 rounded border text-[11px] font-medium cursor-pointer transition-colors"
                                  [class.bg-slate-900]="b.ignored"
                                  [class.text-white]="b.ignored"
                                  [class.border-slate-900]="b.ignored"
                                  [class.bg-white]="!b.ignored"
                                  [class.text-slate-600]="!b.ignored"
                                  [class.border-slate-300]="!b.ignored"
                                >
                                  {{ b.ignored ? 'Đã ẩn khối (Watermark)' : 'Ẩn / Bỏ khối' }}
                                </button>
                                @if (b.ignored) {
                                  <span class="font-semibold text-slate-500">Bỏ qua</span>
                                } @else if (b.overflowStatus === 'overflow') {
                                  <span class="font-semibold text-rose-600">Tràn Safe Zone</span>
                                } @else if (b.overflowStatus === 'adjusted') {
                                  <span class="font-semibold text-amber-600">Đã thu nhẹ vừa khung</span>
                                } @else {
                                  <span class="font-semibold text-emerald-700">Đạt Safe Zone</span>
                                }
                              </div>
                            </div>
                            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                              <div class="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-2.5 leading-relaxed">
                                {{ b.sourceText }}
                              </div>
                              <textarea
                                rows="2"
                                [disabled]="!!b.ignored"
                                [value]="b.targetText"
                                (input)="onBlockTextChange(b.id, $event)"
                                class="w-full text-xs text-slate-900 bg-white border border-slate-300 rounded-lg p-2.5 leading-relaxed focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:bg-slate-100"
                              ></textarea>
                            </div>
                            @if (b.adjustments.length > 0) {
                              <div class="text-[11px] text-amber-700">{{ b.adjustments.join(' · ') }}</div>
                            }
                          </div>
                        }
                      </div>
                    </div>
                  </div>
                }
              }
            }
          }

          <!-- TAB 4: MEDICAL EDITORIAL HTML READER -->
          @if (activeTab() === 'html') {
            <div class="space-y-3 h-full flex flex-col">
              <div class="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
                <div class="text-xs text-slate-600">
                  <strong class="text-slate-900">Bản đọc HTML Chuẩn Y Khoa &amp; Khoa học</strong> — đồng bộ trực tiếp với <strong>{{ proj.glossary.length }} thuật ngữ đã khóa</strong> và ảnh trích xuất từ PDF gốc.
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    [disabled]="isProcessing()"
                    (click)="convertLayoutPdfToHtml()"
                    class="px-3 py-1.5 bg-teal-600 hover:bg-teal-700 text-white disabled:opacity-50 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                    title="Dựng HTML đẹp trực tiếp từ bố cục PDF đã dịch (giữ màu tiêu đề, khoảng cách 2 cột và chỉnh sửa của bạn)"
                  >
                    <lucide-icon [img]="FileCode" class="w-3.5 h-3.5"></lucide-icon>
                    <span>Chuyển PDF đã dịch → HTML đẹp</span>
                  </button>
                  <button
                    type="button"
                    [disabled]="isProcessing()"
                    (click)="regenerateHtml()"
                    class="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 disabled:opacity-50 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                  >
                    <lucide-icon [img]="RefreshCw" class="w-3.5 h-3.5"></lucide-icon>
                    <span>{{ resultHtml() ? 'Đồng bộ lại HTML theo Glossary' : 'Tạo Bản đọc HTML Y Khoa (AI)' }}</span>
                  </button>
                </div>
              </div>

              <div class="flex-1 h-[620px] lg:h-[calc(100vh-20rem)] min-h-[560px]">
                <app-result-section
                  class="block h-full"
                  [embeddedMode]="true"
                  [isFullscreen]="isHtmlFullscreen()"
                  [isProcessing]="isProcessing()"
                  [isReflowing]="isReflowing()"
                  [hasOriginalFile]="hasOriginalFile()"
                  [resultHtml]="resultHtml()"
                  [htmlContent]="resultHtml()"
                  [readingLayoutPreset]="readingLayoutPreset()"
                  [progressMessage]="progressMessage()"
                  [formattedTime]="formattedTime()"
                  [fileName]="effectiveFileName()"
                  (fileNameChange)="onFileNameChange($event)"
                  (downloadHtml)="downloadHtml()"
                  (downloadCleanPdf)="downloadCleanPdfFromHtml()"
                  (toggleFullscreen)="isHtmlFullscreen.set(!isHtmlFullscreen())"
                  (previewOriginal)="previewOriginal.emit()"
                  (reflowAndScale)="onReflowAndScale($event)"
                  (segmentParagraphs)="onSegmentParagraphs($event)"
                  (beautifyLayout)="onBeautifyLayout()"
                  (aiBeautifyLayout)="onAiBeautifyLayout()"
                  (layoutPresetChange)="onLayoutPresetChange($event)"
                ></app-result-section>
              </div>
            </div>
          }

          <!-- TAB 5: HANDOFF & PRODUCTION RUNBOOK -->
          @if (activeTab() === 'handoff') {
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div class="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <h3 class="text-sm font-semibold text-slate-900">Bước 7: Duyệt đợt mẫu &amp; Bàn giao sản phẩm tích hợp</h3>
                <p class="text-xs text-slate-600 leading-relaxed">
                  Xuất đồng thời <strong>PDF giữ nguyên định dạng gốc</strong> (ảnh, sơ đồ, vector, text layer chuẩn Unicode) và <strong>Bản đọc HTML Chuẩn Y Khoa</strong> dùng chung Bảng thuật ngữ khóa. Bản gốc luôn được giữ bất biến.
                </p>

                <div class="space-y-2">
                  @if (proj.batchMode === 'sample' && proj.processedUpToPage < proj.inventory.pageCount) {
                    <button
                      type="button"
                      [disabled]="isProcessing()"
                      (click)="approveSampleAndRunFull()"
                      class="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <lucide-icon [img]="CheckCircle2" class="w-4 h-4"></lucide-icon>
                      <span>Duyệt bản mẫu ({{ proj.processedUpToPage }} tr.) &amp; Nhân rộng toàn bộ {{ proj.inventory.pageCount }} trang</span>
                    </button>
                  }

                  <button
                    type="button"
                    [disabled]="!proj.outputPdfBytes"
                    (click)="downloadPdf()"
                    class="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-400 text-white rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <lucide-icon [img]="Download" class="w-4 h-4"></lucide-icon>
                    <span>{{ proj.beautifyStrategy === 'clean_editorial' ? 'Tải PDF Sạch A4 (.pdf chuẩn Unicode)' : 'Tải PDF giữ định dạng (.pdf có text layer)' }}</span>
                  </button>

                  <button
                    type="button"
                    [disabled]="isProcessing()"
                    (click)="aiBeautifyAllPdf('clean_editorial')"
                    class="w-full py-2.5 px-4 bg-amber-600 hover:bg-amber-700 disabled:bg-slate-200 disabled:text-slate-400 text-white rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                  >
                    <lucide-icon [img]="Sparkles" class="w-4 h-4"></lucide-icon>
                    <span>AI Tái cấu trúc thành PDF Sạch A4</span>
                  </button>

                  <button
                    type="button"
                    [disabled]="isProcessing() || proj.blocks.length === 0"
                    (click)="convertLayoutPdfToHtml()"
                    class="w-full py-2.5 px-4 bg-teal-600 hover:bg-teal-700 disabled:bg-slate-200 disabled:text-slate-400 text-white rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                  >
                    <lucide-icon [img]="FileCode" class="w-4 h-4"></lucide-icon>
                    <span>Chuyển PDF đã dịch sang HTML đẹp</span>
                  </button>

                  <button
                    type="button"
                    [disabled]="!resultHtml()"
                    (click)="downloadHtml()"
                    class="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 text-white rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <lucide-icon [img]="FileCode" class="w-4 h-4"></lucide-icon>
                    <span>Tải Bản đọc HTML Chuẩn Y Khoa (.html)</span>
                  </button>

                  <button
                    type="button"
                    (click)="downloadDossier()"
                    class="w-full py-2.5 px-4 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <lucide-icon [img]="FileCheck2" class="w-4 h-4"></lucide-icon>
                    <span>Tải Hồ sơ dự án, Font Fallback &amp; Checklist QA (.html)</span>
                  </button>

                  <button
                    type="button"
                    (click)="downloadGlossary()"
                    class="w-full py-2 px-4 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-xl text-xs font-medium flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <lucide-icon [img]="BookOpen" class="w-4 h-4"></lucide-icon>
                    <span>Tải Bảng thuật ngữ khóa (.json)</span>
                  </button>
                </div>
              </div>

              <div class="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h3 class="text-sm font-semibold text-slate-900">Tóm tắt sai khác &amp; Trạng thái bàn giao</h3>
                <ul class="text-xs text-slate-700 space-y-1.5 list-disc pl-4">
                  <li><strong>Trạng thái đợt xuất:</strong> {{ proj.batchMode === 'sample' ? 'Đợt mẫu (' + proj.processedUpToPage + '/' + proj.inventory.pageCount + ' trang)' : 'Toàn bộ (' + proj.processedUpToPage + '/' + proj.inventory.pageCount + ' trang)' }}</li>
                  @for (fn of proj.fontReportNotes; track fn) {
                    <li>{{ fn }}</li>
                  }
                  @for (dn of proj.discrepancyNotes; track dn) {
                    <li>{{ dn }}</li>
                  }
                </ul>
              </div>
            </div>

            <!-- Runbook Markdown Viewer -->
            <div class="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div class="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
                <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-800">Runbook triển khai chuẩn (references/production-runbook.md)</h3>
              </div>
              <pre class="p-4 text-xs text-slate-700 font-mono whitespace-pre-wrap leading-relaxed overflow-x-auto max-h-96 overflow-y-auto">{{ runbookContent() }}</pre>
            </div>
          }
        </div>
      }
    </section>
  `
})
export class TranslateStudioComponent {
  readonly Layers = Layers;
  readonly BookOpen = BookOpen;
  readonly CheckCircle2 = CheckCircle2;
  readonly AlertTriangle = AlertTriangle;
  readonly Download = Download;
  readonly FileCheck2 = FileCheck2;
  readonly Play = Play;
  readonly RefreshCw = RefreshCw;
  readonly Plus = Plus;
  readonly Trash2 = Trash2;
  readonly Lock = Lock;
  readonly LayoutTemplate = LayoutTemplate;
  readonly Unlock = Unlock;
  readonly Eye = Eye;
  readonly SplitSquareHorizontal = SplitSquareHorizontal;
  readonly SlidersHorizontal = SlidersHorizontal;
  readonly FileText = FileText;
  readonly FileCode = FileCode;
  readonly Loader2 = Loader2;
  readonly Maximize2 = Maximize2;
  readonly Minimize2 = Minimize2;
  readonly Sparkles = Sparkles;
  readonly ScrollText = ScrollText;

  @Output() previewOriginal = new EventEmitter<void>();
  @Output() previewOriginalAtPage = new EventEmitter<number>();
  @Output() setRangeStart = new EventEmitter<number>();
  @Output() setRangeEnd = new EventEmitter<number>();
  @Output() downloadHtmlRequested = new EventEmitter<void>();

  private translationState = inject(TranslationState);
  private layoutAnalysisService = inject(LayoutAnalysisService);

  project = this.translationState.layoutProject;
  layoutAnalysis = this.translationState.layoutAnalysis;
  isScanningLayout = this.translationState.isScanningLayout;
  enableBibliographyFormatting = this.translationState.enableBibliographyFormatting;
  integratedOutputMode = this.translationState.integratedOutputMode;
  resultHtml = this.translationState.resultHtml;
  isReflowing = this.translationState.isReflowing;
  readingLayoutPreset = this.translationState.readingLayoutPreset;
  hasOriginalFile = this.translationState.hasOriginalFile;
  effectiveFileName = this.translationState.effectiveFileName;
  isProcessing = this.translationState.isProcessing;
  progressMessage = this.translationState.progressMessage;
  formattedTime = this.translationState.formattedTime;
  isPdfUploaded = this.translationState.isPdfUploaded;
  hasFile = this.translationState.hasFile;
  selectedFile = this.translationState.selectedFile;
  rawOriginalFileBlob = this.translationState.rawOriginalFileBlob;
  pdfTotalPages = this.translationState.pdfTotalPages;
  pdfStartPage = this.translationState.pdfStartPage;
  pdfEndPage = this.translationState.pdfEndPage;
  originalPdfFile = computed<File | Blob | null>(() => {
    const f = this.selectedFile();
    if (f && f.size > 0 && f.type === 'application/pdf') return f;
    const raw = this.rawOriginalFileBlob();
    if (raw && this.isPdfUploaded()) return raw;
    return null;
  });
  selectedFileName = computed(() => this.selectedFile()?.name || 'tai_lieu_goc.pdf');
  batchMode = this.translationState.layoutBatchMode;
  sampleLimit = this.translationState.layoutSamplePageLimit;
  fontScale = this.translationState.layoutFontScale;
  fontScalePct = computed(() => Math.round(this.fontScale() * 100));

  preProjectView = signal<'overview' | 'pdf_pages'>('overview');
  activeTab = signal<StudioTab>('inventory');
  selectedQaPage = signal<number>(1);
  qaCompareMode = signal<QaCompareMode>('side_by_side');
  overlayOpacity = signal<number>(65);
  isFullscreen = signal<boolean>(false);
  isHtmlFullscreen = signal<boolean>(false);
  runbookContent = signal<string>('Đang tải tài liệu runbook...');
  private runbookLoaded = false;

  // New Glossary term inputs
  newTermEn = signal<string>('');
  newTermVi = signal<string>('');
  newTermCategory = signal<string>('Y Khoa / Khoa học');
  newTermKeepEn = signal<boolean>(false);

  canInspect = computed(() => this.hasFile() && this.isPdfUploaded() && !this.isProcessing());

  currentQaPageResult = computed<PageVerificationResult | null>(() => {
    const proj = this.project();
    if (!proj || !proj.pageResults.length) return null;
    const pNum = this.selectedQaPage();
    return proj.pageResults.find(p => p.pageNum === pNum) || proj.pageResults[0];
  });

  currentPageBlocks = computed(() => {
    const proj = this.project();
    if (!proj) return [];
    const pNum = this.selectedQaPage();
    return proj.blocks.filter(b => b.pageNum === pNum);
  });

  constructor() {
    effect(() => {
      const proj = this.project();
      if (proj && proj.stage === 'verified' && proj.pageResults.length > 0 && this.activeTab() === 'inventory') {
        this.activeTab.set('qa');
        this.selectedQaPage.set(proj.pageResults[0].pageNum);
      }
    });
  }

  toggleFullscreen() {
    this.isFullscreen.update(v => !v);
  }

  setOutputMode(mode: IntegratedOutputMode) {
    this.translationState.setIntegratedOutputMode(mode);
  }

  setBatchMode(mode: 'sample' | 'full') {
    this.translationState.layoutBatchMode.set(mode);
    this.translationState.layoutProject.update(p => p ? { ...p, batchMode: mode } : null);
  }

  setSampleLimit(n: number) {
    this.translationState.setSamplePageLimit(n);
  }

  onSelectFontScale(scale: number) {
    this.translationState.setLayoutFontScale(scale, true);
  }

  shrinkAndRetypeset() {
    const next = Math.max(0.65, Math.round((this.fontScale() - 0.05) * 100) / 100);
    this.translationState.setLayoutFontScale(next, true);
  }

  hidePageWatermarks(pageNum: number) {
    this.translationState.hideDownloadWatermarks(pageNum);
  }

  startInspection() {
    this.translationState.runLayoutInventoryAndGlossary();
  }

  onRescanLayout() {
    this.translationState.rescanLayoutAnalysis();
  }

  onToggleBibliographyFormatting(ev: Event) {
    const checked = (ev.target as HTMLInputElement).checked;
    this.translationState.setBibliographyFormattingEnabled(checked);
  }

  formatBibStyle(style: CitationStyleType): string {
    return this.layoutAnalysisService.formatStyleLabel(style);
  }

  async runUnifiedOneClick() {
    await this.translationState.runUnifiedOneClickTranslation();
    const outMode = this.integratedOutputMode();
    if (outMode === 'html' && this.resultHtml()) {
      this.activeTab.set('html');
    } else if (this.project()?.pageResults.length) {
      this.activeTab.set('qa');
      this.selectedQaPage.set(this.project()!.pageResults[0].pageNum);
    } else if (this.resultHtml()) {
      this.activeTab.set('html');
    }
  }

  async runTranslateAndTypeset() {
    await this.translationState.runLayoutTranslationAndTypeset();
    const outMode = this.integratedOutputMode();
    if (outMode === 'html' && this.resultHtml()) {
      this.activeTab.set('html');
    } else if (this.project()?.pageResults.length) {
      this.activeTab.set('qa');
      this.selectedQaPage.set(this.project()!.pageResults[0].pageNum);
    } else if (this.resultHtml()) {
      this.activeTab.set('html');
    }
  }

  async regenerateHtml() {
    await this.translationState.regenerateIntegratedHtml();
    if (this.resultHtml()) {
      this.activeTab.set('html');
    }
  }

  async convertLayoutPdfToHtml() {
    const ok = await this.translationState.convertLayoutProjectToHtml();
    if (ok && this.resultHtml()) {
      this.activeTab.set('html');
    }
  }

  async approveSampleAndRunFull() {
    await this.translationState.runLayoutTranslationAndTypeset('full');
    if (this.project()?.pageResults.length) {
      this.activeTab.set('qa');
    }
  }

  retypeset() {
    this.translationState.retypesetLayoutPdf();
  }

  downloadPdf() {
    this.translationState.downloadLayoutPdf();
  }

  downloadHtml() {
    this.downloadHtmlRequested.emit();
  }

  downloadCleanPdfFromHtml() {
    this.translationState.exportResultHtmlAsCleanPdf();
  }

  async aiBeautifyAllPdf(strategy: 'preserve_layout' | 'clean_editorial') {
    await this.translationState.aiBeautifyCurrentLayoutProject(strategy);
    if (this.project()?.pageResults.length) {
      this.activeTab.set('qa');
      this.selectedQaPage.set(this.project()!.pageResults[0].pageNum);
      if (strategy === 'clean_editorial' && this.qaCompareMode() === 'editor') {
        this.qaCompareMode.set('side_by_side');
      }
    }
  }

  onFileNameChange(newName: string) {
    this.translationState.updateCustomFileName(newName);
  }

  onReflowAndScale(bounds: { viewportWidth: number; viewportHeight: number }) {
    this.translationState.reflowAndScaleResultHtml(bounds.viewportWidth, bounds.viewportHeight);
  }

  onSegmentParagraphs(bounds: { viewportWidth: number; viewportHeight: number }) {
    this.translationState.segmentHtmlParagraphs(bounds.viewportWidth, bounds.viewportHeight);
  }

  onBeautifyLayout() {
    this.translationState.beautifyTranslatedHtml();
  }

  onAiBeautifyLayout() {
    this.translationState.aiBeautifyCurrentHtml();
  }

  onLayoutPresetChange(preset: 'editorial_sans' | 'editorial_serif') {
    this.translationState.applyEditorialLayoutPreset(preset);
  }

  downloadDossier() {
    this.translationState.downloadProjectDossier();
  }

  downloadGlossary() {
    this.translationState.downloadGlossaryJson();
  }

  onNewTermEnInput(ev: Event) {
    this.newTermEn.set((ev.target as HTMLInputElement).value);
  }

  onNewTermViInput(ev: Event) {
    this.newTermVi.set((ev.target as HTMLInputElement).value);
  }

  onNewTermCategoryInput(ev: Event) {
    this.newTermCategory.set((ev.target as HTMLInputElement).value);
  }

  onNewTermKeepEnChange(ev: Event) {
    this.newTermKeepEn.set((ev.target as HTMLInputElement).checked);
  }

  addTerm() {
    const en = this.newTermEn().trim();
    if (!en) return;
    const keepEn = this.newTermKeepEn();
    const vi = keepEn ? en : (this.newTermVi().trim() || en);
    this.translationState.addGlossaryEntry({
      termEn: en,
      termVi: vi,
      keepEnglish: keepEn,
      locked: true,
      category: this.newTermCategory().trim() || 'Thuật ngữ',
      notes: ''
    });
    this.newTermEn.set('');
    this.newTermVi.set('');
    this.newTermKeepEn.set(false);
  }

  onGlossaryFieldChange(id: string, field: 'termEn' | 'termVi', ev: Event) {
    const val = (ev.target as HTMLInputElement).value;
    this.translationState.updateGlossaryEntry(id, { [field]: val });
  }

  toggleGlossaryKeepEnglish(entry: GlossaryEntry) {
    this.translationState.updateGlossaryEntry(entry.id, {
      keepEnglish: !entry.keepEnglish,
      termVi: !entry.keepEnglish ? entry.termEn : entry.termVi
    });
  }

  toggleGlossaryLock(entry: GlossaryEntry) {
    this.translationState.updateGlossaryEntry(entry.id, { locked: !entry.locked });
  }

  removeTerm(id: string) {
    this.translationState.removeGlossaryEntry(id);
  }

  onOverlaySlider(ev: Event) {
    const val = Number((ev.target as HTMLInputElement).value);
    if (!Number.isNaN(val)) {
      this.overlayOpacity.set(val);
    }
  }

  onBlockTextChange(blockId: string, ev: Event) {
    const val = (ev.target as HTMLTextAreaElement).value;
    this.translationState.updateBlockTargetText(blockId, val);
  }

  toggleIgnoreBlock(blockId: string) {
    this.translationState.toggleIgnoreBlock(blockId);
  }

  onUpdateLayoutBlock(ev: BlockUpdateEvent) {
    this.translationState.updateLayoutBlock(ev.blockId, ev.patch);
  }

  onUpdateLayoutBlocks(events: BlockUpdateEvent[]) {
    this.translationState.updateLayoutBlocks(events);
  }

  onMergeLayoutBlocks(blockIds: string[]) {
    this.translationState.mergeLayoutBlocks(blockIds);
  }

  onResetLayoutBlock(blockId: string) {
    this.translationState.resetLayoutBlock(blockId);
  }

  onAutoBeautifyPage(pageNum: number) {
    this.translationState.autoBeautifyPdfPage(pageNum);
  }

  async openHandoffTab() {
    this.activeTab.set('handoff');
    if (!this.runbookLoaded) {
      this.runbookLoaded = true;
      try {
        const res = await fetch('/prompts/production_runbook.md');
        if (res.ok) {
          this.runbookContent.set(await res.text());
        } else {
          this.runbookContent.set('Không tìm thấy tệp /prompts/production_runbook.md.');
        }
      } catch {
        this.runbookContent.set('Không thể tải nội dung runbook.');
      }
    }
  }
}
