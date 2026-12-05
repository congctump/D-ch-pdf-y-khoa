import { Component, ChangeDetectionStrategy, Input, Output, EventEmitter, ElementRef, viewChild, effect, signal, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { LucideAngularModule, Download, Maximize, Minimize, Loader2, Clock, FileText, Pencil, FileCode, Eye, ExternalLink, Copy, Check, SlidersHorizontal, PanelLeftClose, PanelLeftOpen, Sparkles, Pilcrow, WandSparkles } from 'lucide-angular';
import { ToastService } from './toast.service';
import { PdfPageViewerComponent } from './pdf-page-viewer.component';

@Component({
  selector: 'app-result-section',
  standalone: true,
  imports: [CommonModule, LucideAngularModule, PdfPageViewerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="bg-white ring-1 ring-slate-900/5 shadow-[0_8px_30px_rgb(0,0,0,0.04)] flex flex-col overflow-hidden transition-all duration-300"
             [class.fixed]="isFullscreen" [class.inset-0]="isFullscreen" [class.z-50]="isFullscreen" [class.rounded-none]="isFullscreen"
             [class.relative]="!isFullscreen" [class.rounded-2xl]="!isFullscreen && !embeddedMode" [class.rounded-xl]="!isFullscreen && embeddedMode" [class.h-full]="!isFullscreen" [class.min-h-[600px]]="!isFullscreen && !embeddedMode" [class.min-h-[540px]]="!isFullscreen && embeddedMode" [class.lg:min-h-0]="!isFullscreen">
      
      <!-- Result Header -->
      <div class="px-4 py-3 border-b border-slate-200/80 bg-white/95 backdrop-blur-md flex flex-wrap items-center justify-between gap-2.5 shrink-0 z-10 sticky top-0">
        <div class="flex items-center gap-2 min-w-0 flex-1">
          @if (!embeddedMode) {
            <button
              (click)="toggleSidebar.emit()"
              type="button"
              class="hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
              [title]="isSidebarCollapsed ? 'Hiện cột tải lên & cấu hình' : 'Thu gọn cột trái để đọc rộng hơn'"
            >
              <lucide-icon [img]="isSidebarCollapsed ? PanelLeftOpenIcon : PanelLeftCloseIcon" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
              <span>{{ isSidebarCollapsed ? 'Hiện bảng điều khiển' : 'Đọc rộng' }}</span>
            </button>
          }

          @if (resultHtml) {
            <!-- File Name Input -->
            <div class="flex items-center gap-2 min-w-0 flex-1 max-w-xs bg-slate-50 hover:bg-slate-100/80 focus-within:bg-white focus-within:ring-2 focus-within:ring-indigo-500/50 border border-slate-200/80 rounded-lg px-2.5 py-1.5 transition-all">
              <lucide-icon [img]="FileCodeIcon" class="w-4 h-4 text-indigo-600 shrink-0" aria-hidden="true"></lucide-icon>
              <input 
                #nameInput
                type="text" 
                [value]="fileName" 
                (blur)="onSaveName(nameInput.value)"
                (keydown.enter)="onSaveName(nameInput.value); nameInput.blur()"
                placeholder="Nhập tên tệp HTML..."
                class="bg-transparent border-0 outline-none text-xs font-mono text-slate-900 font-semibold truncate w-full focus:ring-0 p-0"
                title="Bấm để đổi tên file HTML"
              />
              <button 
                type="button" 
                (click)="onSaveName(nameInput.value)" 
                class="text-slate-400 hover:text-indigo-600 p-0.5 hover:bg-indigo-50 rounded transition-colors cursor-pointer shrink-0" 
                title="Lưu tên file mới">
                <lucide-icon [img]="PencilIcon" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
              </button>
            </div>
          } @else if (isPdfUploaded && originalPdfFile) {
            <div class="flex items-center gap-2 min-w-0">
              <h2 class="text-sm font-semibold text-slate-900 tracking-tight truncate">
                Xem từng trang file PDF tải lên
              </h2>
              @if (pdfTotalPages > 0) {
                <span class="text-xs text-slate-500 tabular-nums whitespace-nowrap">· {{ pdfTotalPages }} trang</span>
              }
            </div>
          } @else {
            <h2 class="text-sm font-semibold text-slate-900 tracking-tight truncate">Bản xem trước tài liệu dịch</h2>
          }
        </div>
        
        @if (resultHtml) {
          <div class="flex flex-wrap items-center gap-1.5 shrink-0">
            @if (isPdfUploaded && originalPdfFile) {
              <div class="inline-flex items-center p-0.5 bg-slate-100 border border-slate-200 rounded-lg shrink-0" role="group" aria-label="Chuyển giữa HTML dịch và PDF gốc">
                <button
                  type="button"
                  (click)="workspaceView.set('html')"
                  class="px-2 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  [class.bg-white]="workspaceView() === 'html'"
                  [class.text-slate-900]="workspaceView() === 'html'"
                  [class.shadow-xs]="workspaceView() === 'html'"
                  [class.text-slate-600]="workspaceView() !== 'html'"
                >
                  Bản đọc HTML
                </button>
                <button
                  type="button"
                  (click)="workspaceView.set('pdf_pages')"
                  class="px-2 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  [class.bg-white]="workspaceView() === 'pdf_pages'"
                  [class.text-indigo-700]="workspaceView() === 'pdf_pages'"
                  [class.shadow-xs]="workspaceView() === 'pdf_pages'"
                  [class.text-slate-600]="workspaceView() !== 'pdf_pages'"
                >
                  PDF từng trang
                </button>
              </div>
            }
            <!-- Reading Layout Preset Segmented Control -->
            <div class="inline-flex items-center p-0.5 bg-slate-100 border border-slate-200 rounded-lg shrink-0" role="group" aria-label="Kiểu trình bày văn bản">
              <button
                type="button"
                (click)="layoutPresetChange.emit('editorial_sans')"
                class="px-2 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
                [class.bg-white]="readingLayoutPreset === 'editorial_sans'"
                [class.text-slate-900]="readingLayoutPreset === 'editorial_sans'"
                [class.shadow-xs]="readingLayoutPreset === 'editorial_sans'"
                [class.text-slate-600]="readingLayoutPreset !== 'editorial_sans'"
                title="Kiểu chữ Sans hiện đại, dễ quét nhanh"
              >
                Sans
              </button>
              <button
                type="button"
                (click)="layoutPresetChange.emit('editorial_serif')"
                class="px-2 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
                [class.bg-white]="readingLayoutPreset === 'editorial_serif'"
                [class.text-slate-900]="readingLayoutPreset === 'editorial_serif'"
                [class.shadow-xs]="readingLayoutPreset === 'editorial_serif'"
                [class.text-slate-600]="readingLayoutPreset !== 'editorial_serif'"
                title="Kiểu chữ Sách / Học thuật Serif (Lora)"
              >
                Sách Serif
              </button>
            </div>

            @if (hasOriginalFile) {
              <button (click)="previewOriginal.emit()" type="button" class="px-2.5 py-1.5 bg-slate-100 text-slate-700 hover:bg-slate-200 hover:text-indigo-700 border border-slate-200 rounded-lg transition-colors inline-flex items-center gap-1.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer whitespace-nowrap shrink-0" title="Xem lại tài liệu gốc đã tải lên">
                <lucide-icon [img]="EyeIcon" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
                <span class="hidden sm:inline">File gốc</span>
              </button>
            }
            <button
              (click)="aiBeautifyLayout.emit()"
              [disabled]="isReflowing || isProcessing"
              type="button"
              class="px-2.5 py-1.5 bg-indigo-600 text-white hover:bg-indigo-700 border border-indigo-600 rounded-lg transition-colors inline-flex items-center gap-1.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              title="Vận dụng AI phân tích và tái cấu trúc lại toàn bộ bố cục HTML cho đẹp và rõ ràng nhất (thẻ tóm tắt, 2 cột thoáng, bảng biểu, tiêu đề và đoạn văn)"
            >
              <lucide-icon [img]="WandSparklesIcon" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
              <span>AI Bố cục lại</span>
            </button>
            <button
              (click)="beautifyLayout.emit()"
              [disabled]="isReflowing || isProcessing"
              type="button"
              class="px-2.5 py-1.5 bg-slate-900 text-white hover:bg-slate-800 border border-slate-900 rounded-lg transition-colors inline-flex items-center gap-1.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-slate-500 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              title="Làm mới & trang trí lại file dịch theo chuẩn xuất bản (bảng, hình ảnh, mục lục, chế độ đọc)"
            >
              <lucide-icon [img]="SparklesIcon" class="w-3.5 h-3.5 text-amber-300" aria-hidden="true"></lucide-icon>
              <span>Trang trí lại</span>
            </button>
            <button
              (click)="triggerSegmentParagraphs()"
              [disabled]="isReflowing || isProcessing"
              type="button"
              class="px-2.5 py-1.5 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 hover:border-emerald-300 border border-emerald-200 rounded-lg transition-colors inline-flex items-center gap-1.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              title="Phân tích cấu trúc câu & cuối dòng để tự động tách đoạn văn mạch lạc, dễ đọc"
            >
              <lucide-icon [img]="PilcrowIcon" class="w-3.5 h-3.5 text-emerald-700" aria-hidden="true"></lucide-icon>
              <span>Tách đoạn</span>
            </button>
            <button
              (click)="triggerReflowAndScale()"
              [disabled]="isReflowing || isProcessing"
              type="button"
              class="px-2.5 py-1.5 bg-amber-50 text-amber-800 hover:bg-amber-100 hover:border-amber-300 border border-amber-200 rounded-lg transition-colors inline-flex items-center gap-1.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-amber-500 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              title="Quét bố cục HTML và tự động điều chỉnh padding, cỡ chữ các khối để không vượt ranh giới trang"
            >
              @if (isReflowing) {
                <lucide-icon [img]="Loader2Icon" class="w-3.5 h-3.5 animate-spin text-amber-700" aria-hidden="true"></lucide-icon>
              } @else {
                <lucide-icon [img]="SlidersHorizontalIcon" class="w-3.5 h-3.5 text-amber-700" aria-hidden="true"></lucide-icon>
              }
              <span>Reflow &amp; Scale</span>
            </button>
            <button (click)="openInNewTab()" type="button" class="px-2.5 py-1.5 bg-white text-slate-700 hover:bg-indigo-50 hover:text-indigo-600 hover:border-indigo-200 border border-slate-200 rounded-lg transition-colors inline-flex items-center gap-1.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer whitespace-nowrap shrink-0" title="Mở trang đọc toàn màn hình trong tab mới">
              <lucide-icon [img]="ExternalLinkIcon" class="w-3.5 h-3.5 text-indigo-600" aria-hidden="true"></lucide-icon>
              <span class="hidden md:inline">Mở tab mới</span>
            </button>
            <button (click)="copyHtmlContent()" type="button" class="px-2.5 py-1.5 bg-white text-slate-700 hover:bg-indigo-50 hover:text-indigo-600 hover:border-indigo-200 border border-slate-200 rounded-lg transition-colors inline-flex items-center gap-1.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer whitespace-nowrap shrink-0" title="Sao chép toàn bộ mã nguồn HTML">
              @if (isCopied()) {
                <lucide-icon [img]="CheckIcon" class="w-3.5 h-3.5 text-emerald-600" aria-hidden="true"></lucide-icon>
                <span class="text-emerald-700 font-semibold">Đã chép!</span>
              } @else {
                <lucide-icon [img]="CopyIcon" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
                <span class="hidden md:inline">Chép HTML</span>
              }
            </button>
            <button (click)="downloadCleanPdf.emit()" [disabled]="isReflowing || isProcessing" type="button" class="px-3 py-1.5 bg-emerald-600 text-white hover:bg-emerald-700 border border-emerald-600 rounded-lg transition-colors inline-flex items-center gap-1.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0" title="Xuất bố cục hiện tại thành file PDF chuẩn A4 sắc nét, giữ nguyên hình ảnh và bảng biểu">
              <lucide-icon [img]="FileTextIcon" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
              <span>Tải PDF đẹp</span>
            </button>
            <button (click)="downloadHtml.emit()" class="px-3 py-1.5 bg-indigo-600 text-white hover:bg-indigo-700 border border-indigo-600 rounded-lg transition-colors inline-flex items-center gap-1.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer whitespace-nowrap shrink-0" title="Tải về file HTML">
              <lucide-icon [img]="DownloadIcon" class="w-3.5 h-3.5" aria-hidden="true"></lucide-icon>
              <span>Tải HTML</span>
            </button>

            <button (click)="toggleFullscreen.emit()" class="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer shrink-0" [title]="isFullscreen ? 'Thu nhỏ' : 'Toàn màn hình'" [attr.aria-label]="isFullscreen ? 'Thu nhỏ' : 'Toàn màn hình'">
              @if (isFullscreen) {
                <lucide-icon [img]="MinimizeIcon" class="w-4 h-4" aria-hidden="true"></lucide-icon>
              } @else {
                <lucide-icon [img]="MaximizeIcon" class="w-4 h-4" aria-hidden="true"></lucide-icon>
              }
            </button>
          </div>
        }
      </div>

      <!-- Result Content -->
      <div class="flex-1 relative bg-slate-100/70 overflow-hidden">
        @if (isProcessing) {
          <div class="absolute inset-0 bg-white z-20 flex flex-col">
            <!-- Overlay with spinner -->
            <div class="absolute inset-0 flex flex-col items-center justify-center bg-white/50 backdrop-blur-xs z-20">
              <lucide-icon [img]="Loader2Icon" class="w-10 h-10 text-indigo-600 animate-spin mb-4" aria-hidden="true"></lucide-icon>
              <p class="text-slate-900 font-medium">{{ progressMessage }}</p>
              <div class="mt-3 px-4 py-1.5 bg-white border border-slate-200 rounded-full shadow-sm flex items-center gap-2 text-indigo-600 font-mono font-medium text-sm tabular-nums">
                <lucide-icon [img]="ClockIcon" class="w-4 h-4" aria-hidden="true"></lucide-icon>
                {{ formattedTime }}
              </div>
              <p class="text-slate-500 text-sm mt-4 max-w-md text-center">Thời gian thao tác sẽ cần từ 2 cho đến khoảng 5 phút, tùy thuộc vào độ dài và mức độ phức tạp của nội dung.</p>
            </div>
            <!-- Skeleton UI -->
            <div class="p-8 space-y-8 animate-pulse">
              <div class="h-8 bg-slate-200 rounded-lg w-3/4"></div>
              <div class="space-y-4">
                <div class="h-4 bg-slate-200 rounded w-full"></div>
                <div class="h-4 bg-slate-200 rounded w-full"></div>
                <div class="h-4 bg-slate-200 rounded w-5/6"></div>
              </div>
              <div class="space-y-4 pt-4">
                <div class="h-4 bg-slate-200 rounded w-full"></div>
                <div class="h-4 bg-slate-200 rounded w-4/5"></div>
              </div>
              <div class="h-40 bg-slate-100 rounded-xl border border-slate-100 mt-8"></div>
            </div>
          </div>
        }

        @if (!resultHtml && !isProcessing && isPdfUploaded && originalPdfFile) {
          <div class="w-full h-full">
            <app-pdf-page-viewer
              class="block w-full h-full"
              [fileData]="originalPdfFile"
              [fileName]="originalFileName"
              [initialPage]="pdfStartPage || 1"
              [selectedStartPage]="pdfStartPage"
              [selectedEndPage]="pdfEndPage"
              [showRangeActions]="pdfTotalPages > 1"
              [embedded]="true"
              [defaultShowThumbnails]="true"
              [enableKeyboardShortcuts]="false"
              (setRangeStart)="setRangeStart.emit($event)"
              (setRangeEnd)="setRangeEnd.emit($event)"
              (openFullscreenModal)="previewOriginalAtPage.emit($event)"
            ></app-pdf-page-viewer>
          </div>
        } @else if (!resultHtml && !isProcessing) {
          <div class="absolute inset-0 flex flex-col items-center justify-center p-8 text-center bg-white">
            <div class="w-20 h-20 bg-slate-100 rounded-2xl flex items-center justify-center mb-5 border border-slate-200">
              <lucide-icon [img]="FileTextIcon" class="w-10 h-10 text-slate-400" aria-hidden="true"></lucide-icon>
            </div>
            <h3 class="text-base font-semibold text-slate-800 mb-2">Không gian đọc tài liệu HTML</h3>
            <p class="text-sm text-slate-500 max-w-md leading-relaxed">Tải lên tệp PDF để xem trực tiếp từng trang tại đây, sau đó dịch hoặc chuyển đổi sang HTML với bố cục biên tập rõ ràng.</p>
          </div>
        }

        @if (resultHtml && workspaceView() === 'pdf_pages' && isPdfUploaded && originalPdfFile && !isProcessing) {
          <div class="w-full h-full">
            <app-pdf-page-viewer
              class="block w-full h-full"
              [fileData]="originalPdfFile"
              [fileName]="originalFileName"
              [initialPage]="pdfStartPage || 1"
              [selectedStartPage]="pdfStartPage"
              [selectedEndPage]="pdfEndPage"
              [showRangeActions]="pdfTotalPages > 1"
              [embedded]="true"
              [defaultShowThumbnails]="true"
              [enableKeyboardShortcuts]="false"
              (setRangeStart)="setRangeStart.emit($event)"
              (setRangeEnd)="setRangeEnd.emit($event)"
              (openFullscreenModal)="previewOriginalAtPage.emit($event)"
            ></app-pdf-page-viewer>
          </div>
        } @else if (resultHtml) {
          <div class="w-full h-full">
            <iframe #previewIframe id="preview-iframe" class="w-full h-full border-0 bg-white" sandbox="allow-scripts" title="Bản xem trước tài liệu đã dịch" [srcdoc]="resultHtml"></iframe>
          </div>
        }
      </div>
    </section>
  `
})
export class ResultSectionComponent {
  readonly DownloadIcon = Download;
  readonly MaximizeIcon = Maximize;
  readonly MinimizeIcon = Minimize;
  readonly Loader2Icon = Loader2;
  readonly ClockIcon = Clock;
  readonly FileTextIcon = FileText;
  readonly PencilIcon = Pencil;
  readonly FileCodeIcon = FileCode;
  readonly EyeIcon = Eye;
  readonly ExternalLinkIcon = ExternalLink;
  readonly CopyIcon = Copy;
  readonly CheckIcon = Check;
  readonly SlidersHorizontalIcon = SlidersHorizontal;
  readonly PanelLeftCloseIcon = PanelLeftClose;
  readonly PanelLeftOpenIcon = PanelLeftOpen;
  readonly SparklesIcon = Sparkles;
  readonly PilcrowIcon = Pilcrow;
  readonly WandSparklesIcon = WandSparkles;

  private toastService = inject(ToastService);
  isCopied = signal(false);
  workspaceView = signal<'html' | 'pdf_pages'>('html');

  @Input() isFullscreen = false;
  @Input() embeddedMode = false;
  @Input() isSidebarCollapsed = false;
  @Input() isProcessing = false;
  @Input() isReflowing = false;
  @Input() hasOriginalFile = false;
  @Input() isPdfUploaded = false;
  @Input() originalPdfFile: File | Blob | null = null;
  @Input() originalFileName = '';
  @Input() pdfStartPage = 1;
  @Input() pdfEndPage = 1;
  @Input() pdfTotalPages = 0;
  @Input() resultHtml: string | null = null;
  @Input() readingLayoutPreset: 'editorial_sans' | 'editorial_serif' = 'editorial_sans';
  @Input() progressMessage = '';
  @Input() formattedTime = '';
  @Input() fileName = '';

  @Output() downloadHtml = new EventEmitter<void>();
  @Output() downloadCleanPdf = new EventEmitter<void>();
  @Output() toggleFullscreen = new EventEmitter<void>();
  @Output() toggleSidebar = new EventEmitter<void>();
  @Output() fileNameChange = new EventEmitter<string>();
  @Output() previewOriginal = new EventEmitter<void>();
  @Output() previewOriginalAtPage = new EventEmitter<number>();
  @Output() setRangeStart = new EventEmitter<number>();
  @Output() setRangeEnd = new EventEmitter<number>();
  @Output() reflowAndScale = new EventEmitter<{ viewportWidth: number; viewportHeight: number }>();
  @Output() segmentParagraphs = new EventEmitter<{ viewportWidth: number; viewportHeight: number }>();
  @Output() beautifyLayout = new EventEmitter<void>();
  @Output() aiBeautifyLayout = new EventEmitter<void>();
  @Output() layoutPresetChange = new EventEmitter<'editorial_sans' | 'editorial_serif'>();

  triggerReflowAndScale() {
    const iframeEl = this.previewIframe()?.nativeElement;
    const viewportWidth = iframeEl?.clientWidth && iframeEl.clientWidth > 200 ? iframeEl.clientWidth : 940;
    const viewportHeight = iframeEl?.clientHeight && iframeEl.clientHeight > 200 ? iframeEl.clientHeight : 1120;
    this.reflowAndScale.emit({ viewportWidth, viewportHeight });
  }

  triggerSegmentParagraphs() {
    const iframeEl = this.previewIframe()?.nativeElement;
    const viewportWidth = iframeEl?.clientWidth && iframeEl.clientWidth > 200 ? iframeEl.clientWidth : 940;
    const viewportHeight = iframeEl?.clientHeight && iframeEl.clientHeight > 200 ? iframeEl.clientHeight : 1120;
    this.segmentParagraphs.emit({ viewportWidth, viewportHeight });
  }

  onSaveName(val: string) {
    if (val && val.trim() !== this.fileName.trim()) {
      this.fileNameChange.emit(val.trim());
    }
  }

  async copyHtmlContent() {
    if (!this.resultHtml) return;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(this.resultHtml);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = this.resultHtml;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      this.isCopied.set(true);
      this.toastService.show('success', 'Đã sao chép toàn bộ mã nguồn HTML vào bộ nhớ tạm!');
      setTimeout(() => this.isCopied.set(false), 3000);
    } catch {
      this.toastService.show('error', 'Không thể sao chép mã nguồn HTML.');
    }
  }

  openInNewTab() {
    if (!this.resultHtml) return;
    try {
      const blob = new Blob([this.resultHtml], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const tab = window.open(url, '_blank');
      if (!tab) {
        this.toastService.show('info', 'Trình duyệt đã chặn pop-up. Vui lòng cho phép mở tab mới.');
      }
    } catch {
      this.toastService.show('error', 'Không thể mở tab mới.');
    }
  }

  previewIframe = viewChild<ElementRef<HTMLIFrameElement>>('previewIframe');

  private htmlSignal = signal<string | null>(null);

  @Input({ required: true })
  set htmlContent(val: string | null) {
    const prev = this.htmlSignal();
    this.htmlSignal.set(val);
    if (val && val !== prev) {
      this.workspaceView.set('html');
    }
  }

  constructor() {
    effect(() => {
      const html = this.htmlSignal();
      const iframe = this.previewIframe();
      const view = this.workspaceView();
      
      if (html && view === 'html' && iframe?.nativeElement) {
         setTimeout(() => {
           if (iframe?.nativeElement) {
             iframe.nativeElement.srcdoc = html;
           }
         }, 50);
      }
    });
  }
}
