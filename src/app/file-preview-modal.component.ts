import { Component, ChangeDetectionStrategy, Input, Output, EventEmitter, signal, computed, effect, untracked, OnDestroy, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  LucideAngularModule,
  X,
  Download,
  ExternalLink,
  Maximize,
  Minimize,
  Loader2,
  FileText,
  FileCode,
  AlertCircle,
  Eye
} from 'lucide-angular';
import { PdfPageViewerComponent } from './pdf-page-viewer.component';

@Component({
  selector: 'app-file-preview-modal',
  standalone: true,
  imports: [CommonModule, LucideAngularModule, PdfPageViewerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/75 backdrop-blur-sm animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="preview-title"
      (click)="closeModal.emit()"
      (keyup.escape)="closeModal.emit()"
      tabindex="-1"
    >
      <div
        class="bg-white rounded-2xl shadow-2xl w-full max-w-6xl p-0 overflow-hidden flex flex-col transition-all"
        [class.h-[94vh]]="!isFullscreen()"
        [class.h-screen]="isFullscreen()"
        [class.max-w-none]="isFullscreen()"
        [class.rounded-none]="isFullscreen()"
        (click)="$event.stopPropagation()"
        (keyup.escape)="closeModal.emit()"
        tabindex="-1"
      >
        <!-- Header -->
        <div class="px-4 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3 shrink-0 select-none">
          <!-- Left: Title & File Metadata (unboxed typography) -->
          <div class="flex items-center gap-3 min-w-0 flex-1">
            <div
              class="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border"
              [class.bg-red-50]="isPdf()"
              [class.text-red-600]="isPdf()"
              [class.border-red-200]="isPdf()"
              [class.bg-blue-50]="!isPdf()"
              [class.text-blue-600]="!isPdf()"
              [class.border-blue-200]="!isPdf()"
            >
              @if (isPdf()) {
                <lucide-icon [img]="FileText" class="w-5 h-5" aria-hidden="true"></lucide-icon>
              } @else {
                <lucide-icon [img]="FileCode" class="w-5 h-5" aria-hidden="true"></lucide-icon>
              }
            </div>

            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 min-w-0">
                <h3 id="preview-title" class="text-sm sm:text-base font-semibold text-slate-900 truncate" [title]="fileName">
                  {{ fileName || 'Tệp tải lên' }}
                </h3>
              </div>
              <p class="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-1.5 tabular-nums">
                <span>{{ isPdf() ? 'Tài liệu PDF' : 'Tài liệu HTML' }}</span>
                @if (fileSize > 0) {
                  <span aria-hidden="true">·</span>
                  <span>{{ (fileSize / 1024 / 1024).toFixed(2) }} MB</span>
                }
                @if (isPdf() && totalPages() > 0) {
                  <span aria-hidden="true">·</span>
                  <span class="text-slate-700 font-medium">Trang {{ currentPage() }} / {{ totalPages() }}</span>
                }
                @if (cropInfo || cropRangeInfo) {
                  <span aria-hidden="true">·</span>
                  <span class="text-indigo-700 font-medium">Phạm vi dịch: {{ cropInfo || cropRangeInfo }}</span>
                }
              </p>
            </div>
          </div>

          <!-- Right: Actions -->
          <div class="flex items-center gap-1.5 sm:gap-2 shrink-0">
            @if (!isPdf()) {
              <div class="flex items-center bg-slate-200/80 p-0.5 rounded-lg border border-slate-300/60 mr-1 text-xs">
                <button
                  type="button"
                  (click)="htmlViewMode.set('render')"
                  class="px-2.5 py-1 rounded-md font-medium transition-all flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  [class.bg-white]="htmlViewMode() === 'render'"
                  [class.text-indigo-700]="htmlViewMode() === 'render'"
                  [class.shadow-xs]="htmlViewMode() === 'render'"
                  [class.text-slate-600]="htmlViewMode() !== 'render'"
                >
                  <lucide-icon [img]="Eye" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
                  <span>Giao diện</span>
                </button>
                <button
                  type="button"
                  (click)="htmlViewMode.set('code')"
                  class="px-2.5 py-1 rounded-md font-medium transition-all flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  [class.bg-white]="htmlViewMode() === 'code'"
                  [class.text-indigo-700]="htmlViewMode() === 'code'"
                  [class.shadow-xs]="htmlViewMode() === 'code'"
                  [class.text-slate-600]="htmlViewMode() !== 'code'"
                >
                  <lucide-icon [img]="FileCode" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
                  <span>Mã nguồn</span>
                </button>
              </div>
            }

            @if (blobUrl()) {
              <a
                [href]="blobUrl()"
                target="_blank"
                rel="noopener"
                class="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                title="Mở file trong tab trình duyệt mới"
              >
                <lucide-icon [img]="ExternalLink" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
                <span class="hidden sm:inline">Mở tab mới</span>
              </a>
            }

            <button
              type="button"
              (click)="downloadOriginal.emit()"
              class="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              title="Tải file gốc này xuống máy"
            >
              <lucide-icon [img]="Download" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
              <span class="hidden sm:inline">Tải về</span>
            </button>

            <button
              type="button"
              (click)="isFullscreen.set(!isFullscreen())"
              class="p-1.5 text-slate-600 hover:text-indigo-600 hover:bg-slate-200/60 rounded-lg transition-colors border border-slate-200 bg-white cursor-pointer"
              [title]="isFullscreen() ? 'Thu nhỏ' : 'Toàn màn hình'"
              [attr.aria-label]="isFullscreen() ? 'Thu nhỏ' : 'Toàn màn hình'"
            >
              <lucide-icon [img]="isFullscreen() ? Minimize : Maximize" class="w-4 h-4" aria-hidden="true"></lucide-icon>
            </button>

            <button
              type="button"
              (click)="closeModal.emit()"
              class="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer ml-0.5"
              aria-label="Đóng"
            >
              <lucide-icon [img]="X" class="w-5 h-5" aria-hidden="true"></lucide-icon>
            </button>
          </div>
        </div>

        <!-- Body -->
        <div class="flex-1 min-h-0 relative overflow-hidden flex flex-col">
          @if (isPdf()) {
            <app-pdf-page-viewer
              class="flex-1 min-h-0 block"
              [fileData]="fileSignal()"
              [fileName]="fileName"
              [initialPage]="initialPage"
              [selectedStartPage]="selectedStartPage"
              [selectedEndPage]="selectedEndPage"
              [showRangeActions]="showRangeActions"
              [defaultShowThumbnails]="true"
              [enableKeyboardShortcuts]="true"
              (currentPageChange)="currentPage.set($event)"
              (totalPagesChange)="totalPages.set($event)"
              (setRangeStart)="setRangeStart.emit($event)"
              (setRangeEnd)="setRangeEnd.emit($event)"
            ></app-pdf-page-viewer>
          } @else {
            <div class="flex-1 min-h-0 p-4 bg-slate-800/80 flex flex-col relative">
              @if (isLoadingHtml()) {
                <div class="m-auto flex flex-col items-center justify-center text-white">
                  <lucide-icon [img]="Loader2" class="w-9 h-9 animate-spin text-indigo-400 mb-3" aria-hidden="true"></lucide-icon>
                  <p class="text-sm font-medium">Đang nạp tài liệu HTML...</p>
                </div>
              } @else if (htmlError()) {
                <div class="p-6 bg-white rounded-xl max-w-md text-center m-auto">
                  <div class="w-11 h-11 rounded-full bg-red-100 text-red-600 flex items-center justify-center mx-auto mb-3">
                    <lucide-icon [img]="AlertCircle" class="w-6 h-6" aria-hidden="true"></lucide-icon>
                  </div>
                  <h4 class="text-base font-bold text-slate-900 mb-1">Không thể hiển thị xem trước</h4>
                  <p class="text-xs text-slate-600">{{ htmlError() }}</p>
                </div>
              } @else {
                <div class="w-full h-full bg-white rounded-xl overflow-hidden border border-slate-300 flex flex-col">
                  @if (htmlViewMode() === 'render') {
                    <iframe
                      class="w-full h-full border-0 bg-white"
                      sandbox="allow-scripts allow-same-origin"
                      title="Bản xem trước tệp HTML tải lên"
                      [srcdoc]="htmlContent()"
                    ></iframe>
                  } @else {
                    <div class="w-full h-full overflow-auto p-4 bg-slate-900 text-emerald-400 font-mono text-xs leading-relaxed">
                      <pre class="whitespace-pre-wrap break-all">{{ htmlContent() }}</pre>
                    </div>
                  }
                </div>
              }
            </div>
          }
        </div>

        <!-- Footer Shortcuts -->
        <div class="px-4 py-2 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between text-xs text-slate-500 select-none shrink-0">
          <div class="flex items-center gap-4">
            <span class="flex items-center gap-1">
              <kbd class="px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono text-[10px]">ESC</kbd> Đóng
            </span>
            @if (isPdf()) {
              <span class="hidden sm:inline-flex items-center gap-1">
                <kbd class="px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono text-[10px]">←</kbd>
                <kbd class="px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono text-[10px]">→</kbd> Chuyển trang
              </span>
            }
          </div>
          <div class="tabular-nums">
            @if (isPdf() && totalPages() > 0) {
              <span>Đang xem trang <b>{{ currentPage() }}</b> / {{ totalPages() }}</span>
            } @else if (!isPdf()) {
              <span>Độ dài mã HTML: <b>{{ htmlContent().length.toLocaleString() }}</b> ký tự</span>
            }
          </div>
        </div>
      </div>
    </div>
  `
})
export class FilePreviewModalComponent implements OnDestroy {
  readonly X = X;
  readonly Download = Download;
  readonly ExternalLink = ExternalLink;
  readonly Maximize = Maximize;
  readonly Minimize = Minimize;
  readonly Loader2 = Loader2;
  readonly FileText = FileText;
  readonly FileCode = FileCode;
  readonly AlertCircle = AlertCircle;
  readonly Eye = Eye;

  fileSignal = signal<File | Blob | null>(null);

  @Input() set file(val: File | Blob | null) {
    this.fileSignal.set(val);
  }
  get file(): File | Blob | null {
    return this.fileSignal();
  }

  @Input() set fileData(val: File | Blob | null) {
    this.fileSignal.set(val);
  }
  get fileData(): File | Blob | null {
    return this.fileSignal();
  }

  @Input() fileName = '';
  @Input() fileSize = 0;
  @Input() mimeType = 'application/pdf';
  @Input() cropInfo: string | null = null;
  @Input() cropRangeInfo: string | null = null;
  @Input() initialPage = 1;
  @Input() selectedStartPage = 1;
  @Input() selectedEndPage = 1;
  @Input() showRangeActions = false;

  @Output() closeModal = new EventEmitter<void>();
  @Output() downloadOriginal = new EventEmitter<void>();
  @Output() setRangeStart = new EventEmitter<number>();
  @Output() setRangeEnd = new EventEmitter<number>();

  isFullscreen = signal<boolean>(false);
  blobUrl = signal<string | null>(null);
  totalPages = signal<number>(0);
  currentPage = signal<number>(1);

  isLoadingHtml = signal<boolean>(false);
  htmlError = signal<string | null>(null);
  htmlContent = signal<string>('');
  htmlViewMode = signal<'render' | 'code'>('render');

  isPdf = computed(() => {
    return this.mimeType === 'application/pdf' || this.fileName.toLowerCase().endsWith('.pdf');
  });

  private activeObjectUrl: string | null = null;

  constructor() {
    effect(() => {
      const data = this.fileSignal();
      untracked(() => {
        if (data) {
          void this.prepareFile(data);
        } else {
          this.cleanupBlobUrl();
          this.htmlContent.set('');
        }
      });
    });
  }

  @HostListener('document:keydown.escape')
  onEscapeKey() {
    this.closeModal.emit();
  }

  ngOnDestroy() {
    this.cleanupBlobUrl();
  }

  private cleanupBlobUrl() {
    const currentUrl = this.activeObjectUrl;
    this.activeObjectUrl = null;
    this.blobUrl.set(null);
    if (currentUrl) {
      try {
        URL.revokeObjectURL(currentUrl);
      } catch {
        // ignore revoke error
      }
    }
  }

  private async prepareFile(data: File | Blob) {
    this.cleanupBlobUrl();
    try {
      const url = URL.createObjectURL(data);
      this.activeObjectUrl = url;
      this.blobUrl.set(url);
    } catch {
      this.activeObjectUrl = null;
      this.blobUrl.set(null);
    }

    if (!this.isPdf()) {
      this.isLoadingHtml.set(true);
      this.htmlError.set(null);
      try {
        const text = await data.text();
        this.htmlContent.set(text);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.htmlError.set(`Không thể mở tệp HTML: ${msg}`);
      } finally {
        this.isLoadingHtml.set(false);
      }
    }
  }
}
