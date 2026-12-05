import {
  Component,
  ChangeDetectionStrategy,
  Input,
  Output,
  EventEmitter,
  signal,
  computed,
  effect,
  untracked,
  ElementRef,
  viewChild,
  OnDestroy,
  HostListener
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  LucideAngularModule,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ZoomIn,
  ZoomOut,
  RotateCw,
  Loader2,
  Layers,
  LayoutList,
  LayoutGrid,
  Columns,
  AlertCircle,
  Maximize2,
  Download,
  Scissors,
  ScanSearch
} from 'lucide-angular';
import * as pdfjsLib from 'pdfjs-dist';

if (typeof window !== 'undefined' && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjsLib.version}/build/pdf.worker.min.mjs`;
}

export type PdfViewMode = 'single' | 'continuous' | 'grid';

export function clampPdfPage(page: number, totalPages: number): number {
  if (!Number.isFinite(totalPages) || totalPages <= 0) return 1;
  if (!Number.isFinite(page)) return 1;
  return Math.max(1, Math.min(Math.floor(totalPages), Math.floor(page)));
}

export function computeFitWidthScale(containerWidthPx: number, pageWidthAt1xPt: number): number {
  if (!Number.isFinite(containerWidthPx) || !Number.isFinite(pageWidthAt1xPt) || pageWidthAt1xPt <= 0) {
    return 1.0;
  }
  const usableWidth = Math.max(240, containerWidthPx - 48);
  const raw = usableWidth / (pageWidthAt1xPt * 1.35);
  return Math.max(0.45, Math.min(2.6, Math.round(raw * 100) / 100));
}

export function isPageWithinCropRange(pageNum: number, startPage: number, endPage: number): boolean {
  if (startPage <= 0 || endPage <= 0 || startPage > endPage) return false;
  return pageNum >= startPage && pageNum <= endPage;
}

@Component({
  selector: 'app-pdf-page-viewer',
  standalone: true,
  imports: [CommonModule, FormsModule, LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-col h-full w-full bg-slate-900 text-slate-100 overflow-hidden select-none">
      <!-- Top Control Toolbar -->
      <div class="px-3.5 py-2 bg-white text-slate-800 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <!-- Left: View Modes & Thumbnail Toggle -->
        <div class="flex items-center gap-2 min-w-0">
          @if (totalPages() > 0) {
            <button
              type="button"
              (click)="showThumbnails.set(!showThumbnails())"
              class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0"
              [class.bg-indigo-50]="showThumbnails()"
              [class.text-indigo-700]="showThumbnails()"
              [class.border-indigo-200]="showThumbnails()"
              [class.bg-white]="!showThumbnails()"
              [class.text-slate-700]="!showThumbnails()"
              [class.border-slate-200]="!showThumbnails()"
              [class.hover:bg-slate-50]="!showThumbnails()"
              title="Bật/tắt thanh thu nhỏ từng trang"
            >
              <lucide-icon [img]="Columns" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
              <span class="hidden sm:inline">Danh sách trang</span>
            </button>

            <div class="inline-flex items-center p-0.5 bg-slate-100 border border-slate-200 rounded-lg shrink-0" role="group" aria-label="Chế độ xem PDF">
              <button
                type="button"
                (click)="setViewMode('single')"
                class="px-2 py-1 rounded-md text-xs font-medium transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                [class.bg-white]="viewMode() === 'single'"
                [class.text-indigo-700]="viewMode() === 'single'"
                [class.shadow-xs]="viewMode() === 'single'"
                [class.text-slate-600]="viewMode() !== 'single'"
                title="Xem chi tiết từng trang một"
              >
                <lucide-icon [img]="Layers" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
                <span>Từng trang</span>
              </button>
              <button
                type="button"
                (click)="setViewMode('grid')"
                class="px-2 py-1 rounded-md text-xs font-medium transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                [class.bg-white]="viewMode() === 'grid'"
                [class.text-indigo-700]="viewMode() === 'grid'"
                [class.shadow-xs]="viewMode() === 'grid'"
                [class.text-slate-600]="viewMode() !== 'grid'"
                title="Xem dạng lưới tất cả các trang"
              >
                <lucide-icon [img]="LayoutGrid" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
                <span>Lưới trang</span>
              </button>
              <button
                type="button"
                (click)="setViewMode('continuous')"
                class="px-2 py-1 rounded-md text-xs font-medium transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                [class.bg-white]="viewMode() === 'continuous'"
                [class.text-indigo-700]="viewMode() === 'continuous'"
                [class.shadow-xs]="viewMode() === 'continuous'"
                [class.text-slate-600]="viewMode() !== 'continuous'"
                title="Cuộn liên tục qua các trang"
              >
                <lucide-icon [img]="LayoutList" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
                <span class="hidden md:inline">Cuộn dọc</span>
              </button>
            </div>
          } @else if (fileName) {
            <span class="text-xs font-medium text-slate-600 truncate max-w-[260px]">{{ fileName }}</span>
          }
        </div>

        <!-- Center: Page Navigation -->
        @if (totalPages() > 0) {
          <div class="flex items-center gap-1">
            <button
              type="button"
              [disabled]="currentPage() <= 1"
              (click)="goToPage(1)"
              class="p-1.5 rounded-md text-slate-600 hover:bg-slate-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
              title="Trang đầu"
              aria-label="Trang đầu"
            >
              <lucide-icon [img]="ChevronsLeft" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
            </button>
            <button
              type="button"
              [disabled]="currentPage() <= 1"
              (click)="prevPage()"
              class="p-1.5 rounded-md text-slate-700 hover:bg-slate-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
              title="Trang trước (Mũi tên trái)"
              aria-label="Trang trước"
            >
              <lucide-icon [img]="ChevronLeft" class="w-4 h-4" aria-hidden="true"></lucide-icon>
            </button>

            <div class="flex items-center gap-1.5 px-1 text-xs font-medium text-slate-700">
              <span>Trang</span>
              <input
                type="number"
                [ngModel]="currentPage()"
                (ngModelChange)="onPageInput($event)"
                min="1"
                [max]="totalPages()"
                aria-label="Số trang hiện tại"
                class="w-12 px-1.5 py-0.5 text-center bg-slate-50 border border-slate-300 rounded font-semibold text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500 text-xs"
              />
              <span class="text-slate-500 tabular-nums">/ {{ totalPages() }}</span>
            </div>

            <button
              type="button"
              [disabled]="currentPage() >= totalPages()"
              (click)="nextPage()"
              class="p-1.5 rounded-md text-slate-700 hover:bg-slate-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
              title="Trang sau (Mũi tên phải)"
              aria-label="Trang sau"
            >
              <lucide-icon [img]="ChevronRight" class="w-4 h-4" aria-hidden="true"></lucide-icon>
            </button>
            <button
              type="button"
              [disabled]="currentPage() >= totalPages()"
              (click)="goToPage(totalPages())"
              class="p-1.5 rounded-md text-slate-600 hover:bg-slate-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
              title="Trang cuối"
              aria-label="Trang cuối"
            >
              <lucide-icon [img]="ChevronsRight" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
            </button>
          </div>
        }

        <!-- Right: Zoom, Rotate, Range Actions & Expand -->
        @if (totalPages() > 0) {
          <div class="flex items-center gap-1.5 flex-wrap">
            @if (viewMode() !== 'grid') {
              <div class="flex items-center bg-slate-50 border border-slate-200 rounded-lg p-0.5">
                <button
                  type="button"
                  (click)="zoomOut()"
                  [disabled]="zoomScale() <= 0.45"
                  class="p-1 text-slate-600 hover:text-indigo-700 hover:bg-white rounded disabled:opacity-30 cursor-pointer"
                  title="Thu nhỏ"
                  aria-label="Thu nhỏ"
                >
                  <lucide-icon [img]="ZoomOut" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
                </button>
                <span class="px-1.5 font-mono text-[11px] font-semibold text-slate-700 min-w-[44px] text-center tabular-nums">
                  {{ Math.round(zoomScale() * 100) }}%
                </span>
                <button
                  type="button"
                  (click)="zoomIn()"
                  [disabled]="zoomScale() >= 2.8"
                  class="p-1 text-slate-600 hover:text-indigo-700 hover:bg-white rounded disabled:opacity-30 cursor-pointer"
                  title="Phóng to"
                  aria-label="Phóng to"
                >
                  <lucide-icon [img]="ZoomIn" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
                </button>
              </div>

              <button
                type="button"
                (click)="fitToWidth()"
                class="px-2 py-1 bg-white border border-slate-200 hover:bg-slate-50 rounded-md text-xs font-medium text-slate-700 cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-1"
                title="Tự động khớp vừa chiều ngang khung xem"
              >
                <lucide-icon [img]="ScanSearch" class="w-3.5 h-3.5 text-slate-500" aria-hidden="true"></lucide-icon>
                <span class="hidden lg:inline">Vừa khung</span>
              </button>

              <button
                type="button"
                (click)="rotateClockwise()"
                class="p-1.5 bg-white border border-slate-200 hover:bg-slate-50 hover:text-indigo-600 rounded-md text-slate-700 cursor-pointer shrink-0"
                title="Xoay 90° theo chiều kim đồng hồ"
                aria-label="Xoay 90 độ"
              >
                <lucide-icon [img]="RotateCw" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
              </button>
            }

            @if (showRangeActions && totalPages() > 1) {
              <div class="inline-flex items-center gap-1 pl-1.5 border-l border-slate-200">
                <button
                  type="button"
                  (click)="setRangeStart.emit(currentPage())"
                  class="px-2 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-md text-[11px] font-medium cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-1"
                  [title]="'Đặt trang ' + currentPage() + ' làm trang bắt đầu dịch'"
                >
                  <lucide-icon [img]="Scissors" class="w-3 h-3" aria-hidden="true"></lucide-icon>
                  <span>Từ tr.{{ currentPage() }}</span>
                </button>
                <button
                  type="button"
                  (click)="setRangeEnd.emit(currentPage())"
                  class="px-2 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-md text-[11px] font-medium cursor-pointer whitespace-nowrap shrink-0"
                  [title]="'Đặt trang ' + currentPage() + ' làm trang kết thúc dịch'"
                >
                  <span>Đến tr.{{ currentPage() }}</span>
                </button>
              </div>
            }

            @if (showDownloadButton) {
              <button
                type="button"
                (click)="downloadRequested.emit()"
                class="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1"
                title="Tải tệp PDF gốc"
              >
                <lucide-icon [img]="Download" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
                <span class="hidden xl:inline">Tải PDF</span>
              </button>
            }

            @if (embedded) {
              <button
                type="button"
                (click)="openFullscreenModal.emit(currentPage())"
                class="px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-white rounded-md text-xs font-medium cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1"
                title="Mở cửa sổ xem PDF toàn màn hình"
              >
                <lucide-icon [img]="Maximize2" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
                <span class="hidden sm:inline">Phóng lớn</span>
              </button>
            }
          </div>
        }
      </div>

      <!-- Main Body: Thumbnails Sidebar + Reading Canvas -->
      <div class="flex-1 min-h-0 flex relative overflow-hidden bg-slate-800">
        <!-- Thumbnails Sidebar (uses lightweight cached JPEG URLs to stay fast & crash-free on mobile) -->
        @if (showThumbnails() && totalPages() > 0 && viewMode() !== 'grid') {
          <aside
            #thumbContainer
            class="w-36 sm:w-44 bg-slate-900 border-r border-slate-700/80 overflow-y-auto p-2.5 flex flex-col gap-2.5 shrink-0"
            aria-label="Danh sách thu nhỏ các trang PDF"
          >
            <div class="px-1 text-[11px] font-medium text-slate-400 flex items-center justify-between tabular-nums">
              <span>{{ totalPages() }} trang</span>
              @if (hasActiveCropRange()) {
                <span class="text-indigo-300">Chọn {{ selectedStartPage }}–{{ selectedEndPage }}</span>
              }
            </div>
            @for (pageNum of pageNumbers(); track pageNum) {
              <button
                type="button"
                (click)="onThumbnailClick(pageNum)"
                [attr.data-thumb-page]="pageNum"
                class="w-full p-1.5 rounded-lg border transition-colors cursor-pointer flex flex-col items-center gap-1.5 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                [class.bg-slate-800]="currentPage() !== pageNum"
                [class.border-slate-700]="currentPage() !== pageNum"
                [class.hover:border-slate-500]="currentPage() !== pageNum"
                [class.bg-indigo-950]="currentPage() === pageNum"
                [class.border-indigo-400]="currentPage() === pageNum"
              >
                <div class="w-full aspect-[1/1.38] bg-white rounded overflow-hidden flex items-center justify-center relative">
                  @if (thumbnailUrl(pageNum); as thumbSrc) {
                    <img [src]="thumbSrc" [alt]="'Trang ' + pageNum" class="w-full h-full object-contain block" />
                  } @else {
                    <span class="text-[11px] font-medium text-slate-400 tabular-nums">{{ pageNum }}</span>
                  }
                </div>
                <div class="w-full flex items-center justify-between px-0.5 text-[11px] tabular-nums">
                  <span
                    class="font-medium"
                    [class.text-indigo-200]="currentPage() === pageNum"
                    [class.text-slate-300]="currentPage() !== pageNum"
                  >
                    Trang {{ pageNum }}
                  </span>
                  @if (hasActiveCropRange() && isInSelectedRange(pageNum)) {
                    <span class="text-[10px] text-emerald-300 font-medium">Đã chọn</span>
                  }
                </div>
              </button>
            }
          </aside>
        }

        <!-- Viewport Area -->
        <div
          #viewportContainer
          class="flex-1 min-w-0 min-h-0 overflow-auto p-4 sm:p-6 flex flex-col items-center relative bg-slate-800"
        >
          @if (isLoading()) {
            <div class="m-auto flex flex-col items-center justify-center text-slate-200 py-12">
              <lucide-icon [img]="Loader2" class="w-9 h-9 animate-spin text-indigo-400 mb-3" aria-hidden="true"></lucide-icon>
              <p class="text-sm font-medium">{{ loadingMessage() }}</p>
            </div>
          } @else if (error()) {
            <div class="m-auto p-6 bg-white text-slate-800 rounded-xl border border-slate-200 max-w-md text-center">
              <div class="w-11 h-11 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto mb-3">
                <lucide-icon [img]="AlertCircle" class="w-6 h-6" aria-hidden="true"></lucide-icon>
              </div>
              <h4 class="text-sm font-semibold text-slate-900 mb-1">Không thể hiển thị các trang PDF</h4>
              <p class="text-xs text-slate-600">{{ error() }}</p>
            </div>
          } @else if (totalPages() === 0) {
            <div class="m-auto text-center text-slate-400 text-sm py-12">
              Chưa có tệp PDF để hiển thị.
            </div>
          } @else if (viewMode() === 'single') {
            <!-- Single Page Reading Canvas -->
            <div class="my-auto flex flex-col items-center gap-3 max-w-full">
              <div
                class="relative bg-white shadow-2xl rounded border border-slate-700/60 overflow-hidden transition-transform duration-150 origin-center"
                [style.transform]="'rotate(' + rotation() + 'deg)'"
              >
                <canvas #singleCanvas class="block max-w-full h-auto"></canvas>
                @if (isPageRendering()) {
                  <div class="absolute inset-0 bg-white/40 flex items-center justify-center pointer-events-none">
                    <lucide-icon [img]="Loader2" class="w-6 h-6 animate-spin text-indigo-600" aria-hidden="true"></lucide-icon>
                  </div>
                }
              </div>

              <!-- Quick Floating Page Stepper below canvas -->
              @if (totalPages() > 1) {
                <div class="inline-flex items-center gap-3 px-3 py-1.5 rounded-lg bg-slate-900/90 border border-slate-700 text-xs text-slate-200">
                  <button
                    type="button"
                    [disabled]="currentPage() <= 1"
                    (click)="prevPage()"
                    class="px-2 py-0.5 rounded hover:bg-slate-800 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed inline-flex items-center gap-1"
                  >
                    <lucide-icon [img]="ChevronLeft" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
                    <span>Trang trước</span>
                  </button>
                  <span class="text-slate-400 tabular-nums">Trang {{ currentPage() }} / {{ totalPages() }}</span>
                  <button
                    type="button"
                    [disabled]="currentPage() >= totalPages()"
                    (click)="nextPage()"
                    class="px-2 py-0.5 rounded hover:bg-slate-800 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed inline-flex items-center gap-1"
                  >
                    <span>Trang sau</span>
                    <lucide-icon [img]="ChevronRight" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
                  </button>
                </div>
              }
            </div>
          } @else if (viewMode() === 'grid') {
            <!-- All Pages Visual Grid (lightweight cached JPEG previews) -->
            <div class="w-full max-w-6xl grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4 pb-8">
              @for (pageNum of pageNumbers(); track pageNum) {
                <button
                  type="button"
                  (click)="openPageFromGrid(pageNum)"
                  [attr.data-grid-page]="pageNum"
                  class="group bg-slate-900 border rounded-xl p-2.5 flex flex-col gap-2 text-left transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-indigo-400"
                  [class.border-indigo-400]="currentPage() === pageNum"
                  [class.border-slate-700]="currentPage() !== pageNum"
                  [class.hover:border-slate-500]="currentPage() !== pageNum"
                >
                  <div class="w-full aspect-[1/1.38] bg-white rounded-md overflow-hidden flex items-center justify-center relative">
                    @if (gridUrl(pageNum); as gridSrc) {
                      <img [src]="gridSrc" [alt]="'Trang ' + pageNum" class="w-full h-full object-contain block" />
                    } @else {
                      <div class="flex items-center justify-center text-xs font-medium text-slate-400 tabular-nums">
                        Trang {{ pageNum }}
                      </div>
                    }
                  </div>
                  <div class="flex items-center justify-between text-xs tabular-nums">
                    <span class="font-medium text-slate-200 group-hover:text-white">Trang {{ pageNum }}</span>
                    @if (hasActiveCropRange() && isInSelectedRange(pageNum)) {
                      <span class="text-[11px] text-emerald-300 font-medium">Trong vùng chọn</span>
                    }
                  </div>
                </button>
              }
            </div>
          } @else {
            <!-- Continuous Vertical Scroll -->
            <div class="flex flex-col items-center gap-6 w-full pb-8">
              @for (pageNum of pageNumbers(); track pageNum) {
                <div
                  [attr.data-continuous-page]="pageNum"
                  class="relative bg-white shadow-2xl rounded border border-slate-700/60 overflow-hidden flex flex-col items-center max-w-full"
                >
                  <div
                    class="transition-transform duration-150 origin-center"
                    [style.transform]="'rotate(' + rotation() + 'deg)'"
                  >
                    <canvas [id]="continuousCanvasId(pageNum)" class="block max-w-full h-auto"></canvas>
                  </div>
                  @if (!renderedContinuousPages().has(pageNum)) {
                    <div class="w-[560px] max-w-full h-[720px] flex flex-col items-center justify-center text-slate-400 gap-2">
                      <lucide-icon [img]="Loader2" class="w-6 h-6 animate-spin text-indigo-500" aria-hidden="true"></lucide-icon>
                      <span class="text-xs font-medium tabular-nums">Đang tải trang {{ pageNum }}...</span>
                    </div>
                  }
                  <div class="w-full px-3 py-1.5 bg-slate-100 border-t border-slate-200 flex items-center justify-between text-[11px] text-slate-600 font-medium tabular-nums">
                    <span>Trang {{ pageNum }} / {{ totalPages() }}</span>
                    @if (hasActiveCropRange() && isInSelectedRange(pageNum)) {
                      <span class="text-emerald-700">Trong phạm vi dịch</span>
                    }
                  </div>
                </div>
              }
            </div>
          }
        </div>
      </div>
    </div>
  `
})
export class PdfPageViewerComponent implements OnDestroy {
  readonly ChevronLeft = ChevronLeft;
  readonly ChevronRight = ChevronRight;
  readonly ChevronsLeft = ChevronsLeft;
  readonly ChevronsRight = ChevronsRight;
  readonly ZoomIn = ZoomIn;
  readonly ZoomOut = ZoomOut;
  readonly RotateCw = RotateCw;
  readonly Loader2 = Loader2;
  readonly Layers = Layers;
  readonly LayoutList = LayoutList;
  readonly LayoutGrid = LayoutGrid;
  readonly Columns = Columns;
  readonly AlertCircle = AlertCircle;
  readonly Maximize2 = Maximize2;
  readonly Download = Download;
  readonly Scissors = Scissors;
  readonly ScanSearch = ScanSearch;
  readonly Math = Math;

  private readonly viewerUid = `pdfv_${Math.random().toString(36).slice(2, 9)}`;

  private fileDataSignal = signal<File | Blob | null>(null);
  @Input() set fileData(val: File | Blob | null) {
    if (val !== this.fileDataSignal()) {
      this.fileDataSignal.set(val);
    }
  }
  get fileData(): File | Blob | null {
    return this.fileDataSignal();
  }

  @Input() fileName = '';
  @Input() set initialPage(val: number) {
    const next = Number.isFinite(val) && val > 0 ? Math.floor(val) : 1;
    if (next !== this._initialPage) {
      this._initialPage = next;
      if (this.totalPages() > 0) {
        this.goToPage(this._initialPage);
      }
    }
  }
  get initialPage(): number {
    return this._initialPage;
  }
  private _initialPage = 1;

  @Input() selectedStartPage = 1;
  @Input() selectedEndPage = 1;
  @Input() showRangeActions = false;
  @Input() embedded = false;
  @Input() showDownloadButton = false;
  @Input() enableKeyboardShortcuts = true;
  @Input() set defaultShowThumbnails(val: boolean) {
    if (val !== this._defaultShowThumbnails) {
      this._defaultShowThumbnails = val;
      this.showThumbnails.set(val);
    }
  }
  private _defaultShowThumbnails = true;

  @Output() currentPageChange = new EventEmitter<number>();
  @Output() totalPagesChange = new EventEmitter<number>();
  @Output() setRangeStart = new EventEmitter<number>();
  @Output() setRangeEnd = new EventEmitter<number>();
  @Output() downloadRequested = new EventEmitter<void>();
  @Output() openFullscreenModal = new EventEmitter<number>();

  singleCanvasRef = viewChild<ElementRef<HTMLCanvasElement>>('singleCanvas');
  viewportContainerRef = viewChild<ElementRef<HTMLDivElement>>('viewportContainer');
  thumbContainerRef = viewChild<ElementRef<HTMLDivElement>>('thumbContainer');

  pdfDoc = signal<pdfjsLib.PDFDocumentProxy | null>(null);
  totalPages = signal<number>(0);
  currentPage = signal<number>(1);
  zoomScale = signal<number>(1.0);
  rotation = signal<number>(0);
  viewMode = signal<PdfViewMode>('single');
  showThumbnails = signal<boolean>(true);
  isLoading = signal<boolean>(false);
  isPageRendering = signal<boolean>(false);
  loadingMessage = signal<string>('Đang đọc cấu trúc các trang PDF...');
  error = signal<string | null>(null);

  thumbnailUrls = signal<Record<number, string>>({});
  gridUrls = signal<Record<number, string>>({});
  renderedContinuousPages = signal<Set<number>>(new Set());

  pageNumbers = computed(() => {
    const total = this.totalPages();
    return Array.from({ length: total }, (_, i) => i + 1);
  });

  private loadGeneration = 0;
  private activePdfProxy: pdfjsLib.PDFDocumentProxy | null = null;
  private singleRenderTask: pdfjsLib.RenderTask | null = null;
  private auxRenderTasks = new Map<string, pdfjsLib.RenderTask>();
  private thumbObserver: IntersectionObserver | null = null;
  private viewportObserver: IntersectionObserver | null = null;
  private previewQueuePromise: Promise<void> = Promise.resolve();

  constructor() {
    // Effect 1: Load PDF only when fileDataSignal changes (untracked body prevents pdfDoc loop!)
    effect(() => {
      const data = this.fileDataSignal();
      untracked(() => {
        if (data) {
          void this.loadPdf(data);
        } else {
          this.loadGeneration++;
          this.disconnectObservers();
          this.cancelAllRenderTasks();
          this.disposeDoc();
          this.totalPages.set(0);
          this.currentPage.set(1);
          this.thumbnailUrls.set({});
          this.gridUrls.set({});
          this.renderedContinuousPages.set(new Set());
          this.error.set(null);
          this.isLoading.set(false);
        }
      });
    });

    // Effect 2A: Render Single Page when doc, currentPage, zoomScale, or mode === 'single' changes
    effect(() => {
      const doc = this.pdfDoc();
      const pageNum = this.currentPage();
      const scale = this.zoomScale();
      const mode = this.viewMode();
      const singleRef = this.singleCanvasRef();

      if (!doc || mode !== 'single' || !singleRef) return;
      untracked(() => {
        queueMicrotask(() => void this.renderSinglePage(doc, pageNum, scale));
      });
    });

    // Effect 2B: Observe Continuous / Grid viewports (does NOT track currentPage so scrolling won't wipe rendered pages!)
    effect(() => {
      const doc = this.pdfDoc();
      const scale = this.zoomScale();
      const mode = this.viewMode();
      const viewportEl = this.viewportContainerRef()?.nativeElement;

      if (!doc || !viewportEl || mode === 'single') return;
      untracked(() => {
        if (mode === 'continuous') {
          this.renderedContinuousPages.set(new Set());
          queueMicrotask(() => this.observeContinuousPages(doc, scale));
        } else if (mode === 'grid') {
          queueMicrotask(() => this.observeGridPages(doc));
        }
      });
    });

    // Effect 2C: Observe Thumbnail sidebar (does NOT track currentPage!)
    effect(() => {
      const doc = this.pdfDoc();
      const thumbsVisible = this.showThumbnails();
      const mode = this.viewMode();
      const thumbEl = this.thumbContainerRef()?.nativeElement;

      if (!doc || !thumbsVisible || mode === 'grid' || !thumbEl) return;
      untracked(() => {
        queueMicrotask(() => this.observeThumbnails(doc));
      });
    });
  }

  ngOnDestroy() {
    this.loadGeneration++;
    this.disconnectObservers();
    this.cancelAllRenderTasks();
    this.disposeDoc();
  }

  @HostListener('document:keydown', ['$event'])
  onDocumentKeydown(event: KeyboardEvent) {
    if (!this.enableKeyboardShortcuts || this.totalPages() <= 0) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target) {
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
        return;
      }
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.prevPage();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.nextPage();
    }
  }

  thumbnailUrl(pageNum: number): string | undefined {
    return this.thumbnailUrls()[pageNum];
  }

  gridUrl(pageNum: number): string | undefined {
    return this.gridUrls()[pageNum];
  }

  continuousCanvasId(pageNum: number): string {
    return `${this.viewerUid}_cont_${pageNum}`;
  }

  hasActiveCropRange(): boolean {
    return (
      this.totalPages() > 1 &&
      this.selectedStartPage >= 1 &&
      this.selectedEndPage >= this.selectedStartPage &&
      (this.selectedStartPage > 1 || this.selectedEndPage < this.totalPages())
    );
  }

  isInSelectedRange(pageNum: number): boolean {
    return isPageWithinCropRange(pageNum, this.selectedStartPage, this.selectedEndPage);
  }

  setViewMode(mode: PdfViewMode) {
    this.viewMode.set(mode);
  }

  prevPage() {
    if (this.currentPage() > 1) {
      this.goToPage(this.currentPage() - 1);
    }
  }

  nextPage() {
    if (this.currentPage() < this.totalPages()) {
      this.goToPage(this.currentPage() + 1);
    }
  }

  onPageInput(val: number) {
    if (!val || Number.isNaN(Number(val))) return;
    this.goToPage(Number(val));
  }

  goToPage(pageNum: number) {
    const valid = clampPdfPage(pageNum, this.totalPages());
    this.currentPage.set(valid);
    this.currentPageChange.emit(valid);
    if (this.viewMode() === 'continuous') {
      this.scrollContinuousPageIntoView(valid);
    }
    this.scrollActiveThumbnailIntoView(valid);
  }

  onThumbnailClick(pageNum: number) {
    if (this.viewMode() === 'grid') {
      this.viewMode.set('single');
    }
    this.goToPage(pageNum);
  }

  openPageFromGrid(pageNum: number) {
    this.viewMode.set('single');
    this.goToPage(pageNum);
  }

  zoomIn() {
    this.zoomScale.update(s => Math.min(2.8, Math.round((s + 0.15) * 100) / 100));
  }

  zoomOut() {
    this.zoomScale.update(s => Math.max(0.45, Math.round((s - 0.15) * 100) / 100));
  }

  async fitToWidth() {
    const doc = this.pdfDoc();
    const container = this.viewportContainerRef()?.nativeElement;
    if (!doc || !container) {
      this.zoomScale.set(1.0);
      return;
    }
    try {
      const page = await doc.getPage(this.currentPage());
      const baseVp = page.getViewport({ scale: 1.0 });
      const fitScale = computeFitWidthScale(container.clientWidth, baseVp.width);
      this.zoomScale.set(fitScale);
    } catch {
      this.zoomScale.set(1.0);
    }
  }

  rotateClockwise() {
    this.rotation.update(r => (r + 90) % 360);
  }

  private cancelAllRenderTasks() {
    if (this.singleRenderTask) {
      try {
        this.singleRenderTask.cancel();
      } catch {
        // ignore cancel error
      }
      this.singleRenderTask = null;
    }
    for (const task of this.auxRenderTasks.values()) {
      try {
        task.cancel();
      } catch {
        // ignore cancel error
      }
    }
    this.auxRenderTasks.clear();
  }

  private disconnectObservers() {
    if (this.thumbObserver) {
      this.thumbObserver.disconnect();
      this.thumbObserver = null;
    }
    if (this.viewportObserver) {
      this.viewportObserver.disconnect();
      this.viewportObserver = null;
    }
  }

  private disposeDoc() {
    const existing = this.activePdfProxy;
    this.activePdfProxy = null;
    this.pdfDoc.set(null);
    if (existing) {
      try {
        const destroyable = existing as unknown as { destroy?: () => Promise<void> | void };
        void destroyable.destroy?.();
      } catch {
        // ignore cleanup error
      }
    }
  }

  private async loadPdf(fileData: File | Blob) {
    const gen = ++this.loadGeneration;
    this.disconnectObservers();
    this.cancelAllRenderTasks();
    this.disposeDoc();

    this.isLoading.set(true);
    this.error.set(null);
    this.thumbnailUrls.set({});
    this.gridUrls.set({});
    this.renderedContinuousPages.set(new Set());
    this.loadingMessage.set('Đang phân tích cấu trúc các trang PDF...');

    try {
      const buffer = await fileData.arrayBuffer();
      if (gen !== this.loadGeneration) return;

      const loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(buffer),
        useSystemFonts: true
      });

      const doc = await loadingTask.promise;
      if (gen !== this.loadGeneration) {
        const destroyable = doc as unknown as { destroy?: () => Promise<void> | void };
        void destroyable.destroy?.();
        return;
      }

      this.activePdfProxy = doc;
      this.pdfDoc.set(doc);
      this.totalPages.set(doc.numPages);
      this.totalPagesChange.emit(doc.numPages);
      const start = clampPdfPage(this._initialPage, doc.numPages);
      this.currentPage.set(start);
      this.currentPageChange.emit(start);
      this.isLoading.set(false);
    } catch (err: unknown) {
      if (gen !== this.loadGeneration) return;
      console.warn('Lỗi tải PDF để xem từng trang:', err);
      const msg = err instanceof Error ? err.message : String(err);
      this.error.set(`Không thể đọc tệp PDF: ${msg}`);
      this.totalPages.set(0);
      this.isLoading.set(false);
    }
  }

  private computeSafeCanvasDimensions(viewportWidth: number, viewportHeight: number, maxPixelSide = 2200) {
    const rawDpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    const maxScaleForCap = Math.min(
      maxPixelSide / Math.max(1, viewportWidth),
      maxPixelSide / Math.max(1, viewportHeight)
    );
    const effectiveDpr = Math.max(0.75, Math.min(rawDpr, maxScaleForCap));
    return {
      dpr: effectiveDpr,
      pixelWidth: Math.max(1, Math.floor(viewportWidth * effectiveDpr)),
      pixelHeight: Math.max(1, Math.floor(viewportHeight * effectiveDpr))
    };
  }

  private async renderSinglePage(doc: pdfjsLib.PDFDocumentProxy, pageNum: number, scale: number) {
    const canvasRef = this.singleCanvasRef();
    if (!canvasRef) return;

    if (this.singleRenderTask) {
      try {
        this.singleRenderTask.cancel();
      } catch {
        // ignore cancel error
      }
      this.singleRenderTask = null;
    }

    const gen = this.loadGeneration;
    this.isPageRendering.set(true);

    try {
      const page = await doc.getPage(pageNum);
      if (gen !== this.loadGeneration || this.currentPage() !== pageNum || this.viewMode() !== 'single') {
        return;
      }

      const canvas = canvasRef.nativeElement;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const viewport = page.getViewport({ scale: scale * 1.35 });
      const { dpr, pixelWidth, pixelHeight } = this.computeSafeCanvasDimensions(viewport.width, viewport.height);

      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      canvas.style.width = `${Math.round(viewport.width)}px`;
      canvas.style.height = `${Math.round(viewport.height)}px`;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, viewport.width, viewport.height);

      const task = page.render({
        canvasContext: ctx,
        viewport,
        canvas
      });
      this.singleRenderTask = task;
      await task.promise;
    } catch (err: unknown) {
      const errName = err instanceof Error ? err.name : '';
      if (errName !== 'RenderingCancelledException') {
        console.warn(`Lỗi render trang ${pageNum}:`, err);
      }
    } finally {
      if (gen === this.loadGeneration) {
        this.isPageRendering.set(false);
      }
    }
  }

  private enqueuePreviewImageRender(
    doc: pdfjsLib.PDFDocumentProxy,
    pageNum: number,
    targetScale: number,
    kind: 'thumb' | 'grid',
    gen: number
  ) {
    this.previewQueuePromise = this.previewQueuePromise
      .then(async () => {
        if (gen !== this.loadGeneration || typeof document === 'undefined') return;
        const alreadyMap = kind === 'thumb' ? this.thumbnailUrls() : this.gridUrls();
        if (alreadyMap[pageNum]) return;

        const page = await doc.getPage(pageNum);
        if (gen !== this.loadGeneration) return;

        const viewport = page.getViewport({ scale: targetScale });
        const scratch = document.createElement('canvas');
        scratch.width = Math.max(1, Math.floor(viewport.width));
        scratch.height = Math.max(1, Math.floor(viewport.height));
        const ctx = scratch.getContext('2d');
        if (!ctx) return;

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, scratch.width, scratch.height);

        await page.render({
          canvasContext: ctx,
          viewport,
          canvas: scratch
        }).promise;

        if (gen !== this.loadGeneration) {
          scratch.width = 0;
          scratch.height = 0;
          return;
        }

        const dataUrl = scratch.toDataURL('image/jpeg', 0.82);
        // Immediately release WebKit / browser GPU canvas backing buffer
        scratch.width = 0;
        scratch.height = 0;

        if (kind === 'thumb') {
          this.thumbnailUrls.update(prev => (prev[pageNum] ? prev : { ...prev, [pageNum]: dataUrl }));
        } else {
          this.gridUrls.update(prev => (prev[pageNum] ? prev : { ...prev, [pageNum]: dataUrl }));
        }
      })
      .catch(err => {
        const errName = err instanceof Error ? err.name : '';
        if (errName !== 'RenderingCancelledException') {
          console.warn(`Lỗi render ${kind} trang ${pageNum}:`, err);
        }
      });
  }

  private observeThumbnails(doc: pdfjsLib.PDFDocumentProxy) {
    const root = this.thumbContainerRef()?.nativeElement;
    if (!root) return;

    if (this.thumbObserver) {
      this.thumbObserver.disconnect();
      this.thumbObserver = null;
    }

    const gen = this.loadGeneration;
    if (typeof IntersectionObserver === 'undefined') {
      const maxInitial = Math.min(doc.numPages, 24);
      for (let p = 1; p <= maxInitial; p++) {
        this.enqueuePreviewImageRender(doc, p, 0.28, 'thumb', gen);
      }
      return;
    }

    this.thumbObserver = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const pageAttr = (entry.target as HTMLElement).getAttribute('data-thumb-page');
          const p = pageAttr ? Number(pageAttr) : 0;
          if (p >= 1 && !this.thumbnailUrls()[p]) {
            this.enqueuePreviewImageRender(doc, p, 0.28, 'thumb', gen);
          }
        }
      },
      { root, rootMargin: '200px 0px' }
    );

    const buttons = root.querySelectorAll('[data-thumb-page]');
    buttons.forEach(el => this.thumbObserver?.observe(el));
  }

  private observeGridPages(doc: pdfjsLib.PDFDocumentProxy) {
    const root = this.viewportContainerRef()?.nativeElement;
    if (!root) return;

    if (this.viewportObserver) {
      this.viewportObserver.disconnect();
      this.viewportObserver = null;
    }

    const gen = this.loadGeneration;
    if (typeof IntersectionObserver === 'undefined') {
      const maxInitial = Math.min(doc.numPages, 24);
      for (let p = 1; p <= maxInitial; p++) {
        this.enqueuePreviewImageRender(doc, p, 0.44, 'grid', gen);
      }
      return;
    }

    this.viewportObserver = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const pageAttr = (entry.target as HTMLElement).getAttribute('data-grid-page');
          const p = pageAttr ? Number(pageAttr) : 0;
          if (p >= 1 && !this.gridUrls()[p]) {
            this.enqueuePreviewImageRender(doc, p, 0.44, 'grid', gen);
          }
        }
      },
      { root, rootMargin: '240px 0px' }
    );

    const items = root.querySelectorAll('[data-grid-page]');
    items.forEach(el => this.viewportObserver?.observe(el));
  }

  private observeContinuousPages(doc: pdfjsLib.PDFDocumentProxy, scale: number) {
    const root = this.viewportContainerRef()?.nativeElement;
    if (!root) return;

    if (this.viewportObserver) {
      this.viewportObserver.disconnect();
      this.viewportObserver = null;
    }

    if (typeof IntersectionObserver === 'undefined') {
      const maxInitial = Math.min(doc.numPages, 12);
      for (let p = 1; p <= maxInitial; p++) {
        void this.renderContinuousCanvas(doc, p, scale);
      }
      return;
    }

    this.viewportObserver = new IntersectionObserver(
      entries => {
        let bestVisiblePage: number | null = null;
        let bestRatio = 0;

        for (const entry of entries) {
          const pageAttr = (entry.target as HTMLElement).getAttribute('data-continuous-page');
          const p = pageAttr ? Number(pageAttr) : 0;
          if (p < 1) continue;

          if (entry.isIntersecting) {
            if (!this.renderedContinuousPages().has(p)) {
              void this.renderContinuousCanvas(doc, p, scale);
            }
            if (entry.intersectionRatio > bestRatio) {
              bestRatio = entry.intersectionRatio;
              bestVisiblePage = p;
            }
          }
        }

        if (bestVisiblePage !== null && bestVisiblePage !== this.currentPage()) {
          this.currentPage.set(bestVisiblePage);
          this.currentPageChange.emit(bestVisiblePage);
        }
      },
      { root, rootMargin: '280px 0px', threshold: [0.1, 0.5] }
    );

    const items = root.querySelectorAll('[data-continuous-page]');
    items.forEach(el => this.viewportObserver?.observe(el));
  }

  private async renderContinuousCanvas(doc: pdfjsLib.PDFDocumentProxy, pageNum: number, scale: number) {
    const canvasId = this.continuousCanvasId(pageNum);
    const canvas = typeof document !== 'undefined' ? (document.getElementById(canvasId) as HTMLCanvasElement | null) : null;
    if (!canvas) return;

    const existingTask = this.auxRenderTasks.get(canvasId);
    if (existingTask) {
      try {
        existingTask.cancel();
      } catch {
        // ignore cancel error
      }
      this.auxRenderTasks.delete(canvasId);
    }

    const gen = this.loadGeneration;
    try {
      const page = await doc.getPage(pageNum);
      if (gen !== this.loadGeneration || this.viewMode() !== 'continuous') return;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const viewport = page.getViewport({ scale: scale * 1.25 });
      const { dpr, pixelWidth, pixelHeight } = this.computeSafeCanvasDimensions(viewport.width, viewport.height, 2000);

      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      canvas.style.width = `${Math.round(viewport.width)}px`;
      canvas.style.height = `${Math.round(viewport.height)}px`;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, viewport.width, viewport.height);

      const task = page.render({
        canvasContext: ctx,
        viewport,
        canvas
      });
      this.auxRenderTasks.set(canvasId, task);
      await task.promise;
      this.auxRenderTasks.delete(canvasId);

      if (gen !== this.loadGeneration) return;
      this.renderedContinuousPages.update(prev => {
        const next = new Set(prev);
        next.add(pageNum);
        return next;
      });
    } catch (err: unknown) {
      this.auxRenderTasks.delete(canvasId);
      const errName = err instanceof Error ? err.name : '';
      if (errName !== 'RenderingCancelledException') {
        console.warn(`Lỗi render continuous trang ${pageNum}:`, err);
      }
    }
  }

  private scrollContinuousPageIntoView(pageNum: number) {
    const root = this.viewportContainerRef()?.nativeElement;
    if (!root) return;
    const el = root.querySelector(`[data-continuous-page="${pageNum}"]`) as HTMLElement | null;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  private scrollActiveThumbnailIntoView(pageNum: number) {
    const root = this.thumbContainerRef()?.nativeElement;
    if (!root) return;
    const el = root.querySelector(`[data-thumb-page="${pageNum}"]`) as HTMLElement | null;
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }
}
