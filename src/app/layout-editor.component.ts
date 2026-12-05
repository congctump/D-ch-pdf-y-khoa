import {
  Component,
  ChangeDetectionStrategy,
  ElementRef,
  ViewChild,
  computed,
  effect,
  input,
  output,
  signal
} from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  LucideAngularModule,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignJustify,
  Bold,
  Italic,
  Eye,
  EyeOff,
  RotateCcw,
  Sparkles,
  RefreshCw,
  Download,
  Move,
  Merge,
  Layers,
  ZoomIn,
  ZoomOut,
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Check,
  Columns2,
  PaintBucket,
  Type,
  CheckCircle2,
  AlertTriangle
} from 'lucide-angular';
import {
  BoundingBox,
  LayoutBlock,
  PageVerificationResult,
  RgbColor,
  TextAlignment
} from './pdf-layout.types';

export interface BlockUpdateEvent {
  blockId: string;
  patch: Partial<LayoutBlock>;
}

type DragMode = 'move' | 'e' | 's' | 'w' | 'n' | 'se';

interface DragSession {
  blockId: string;
  mode: DragMode;
  startClientX: number;
  startClientY: number;
  origBbox: BoundingBox;
  canvasWidthPx: number;
  canvasHeightPx: number;
  pageWidthPt: number;
  pageHeightPt: number;
}

@Component({
  selector: 'app-layout-editor',
  imports: [CommonModule, LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(window:pointermove)': 'onWindowPointerMove($event)',
    '(window:pointerup)': 'onWindowPointerUp()'
  },
  template: `
    <div class="space-y-3">
      <!-- Top Visual Editor Toolbar -->
      <div class="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2">
          <!-- Background Layer Switch -->
          <div class="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-50 text-xs">
            <button
              type="button"
              (click)="bgSource.set('output')"
              class="px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors"
              [class.bg-white]="bgSource() === 'output'"
              [class.text-slate-900]="bgSource() === 'output'"
              [class.shadow-xs]="bgSource() === 'output'"
              [class.text-slate-500]="bgSource() !== 'output'"
            >
              Nền Bản dịch
            </button>
            <button
              type="button"
              (click)="bgSource.set('reference')"
              class="px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors"
              [class.bg-white]="bgSource() === 'reference'"
              [class.text-slate-900]="bgSource() === 'reference'"
              [class.shadow-xs]="bgSource() === 'reference'"
              [class.text-slate-500]="bgSource() !== 'reference'"
            >
              Nền Bản gốc
            </button>
          </div>

          <!-- Toggle Outlines -->
          <button
            type="button"
            (click)="showAllOutlines.set(!showAllOutlines())"
            class="px-2.5 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 cursor-pointer transition-colors"
            [class.bg-slate-900]="showAllOutlines()"
            [class.text-white]="showAllOutlines()"
            [class.border-slate-900]="showAllOutlines()"
            [class.bg-white]="!showAllOutlines()"
            [class.text-slate-700]="!showAllOutlines()"
            [class.border-slate-200]="!showAllOutlines()"
          >
            <lucide-icon [img]="Layers" class="w-3.5 h-3.5"></lucide-icon>
            <span>{{ showAllOutlines() ? 'Đang hiện khung khối' : 'Chỉ hiện khung chọn' }}</span>
          </button>

          <!-- Zoom Controls -->
          <div class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-xs">
            <button
              type="button"
              (click)="zoomOut()"
              [disabled]="zoomMode() === '75'"
              class="p-1 text-slate-600 hover:text-slate-900 disabled:opacity-40 cursor-pointer"
              title="Thu nhỏ"
            >
              <lucide-icon [img]="ZoomOut" class="w-3.5 h-3.5"></lucide-icon>
            </button>
            <button
              type="button"
              (click)="zoomMode.set('fit')"
              class="px-2 py-0.5 rounded font-medium tabular-nums cursor-pointer"
              [class.bg-white]="zoomMode() === 'fit'"
              [class.text-slate-900]="zoomMode() === 'fit'"
              [class.shadow-xs]="zoomMode() === 'fit'"
              [class.text-slate-600]="zoomMode() !== 'fit'"
            >
              {{ zoomLabel() }}
            </button>
            <button
              type="button"
              (click)="zoomIn()"
              [disabled]="zoomMode() === '150'"
              class="p-1 text-slate-600 hover:text-slate-900 disabled:opacity-40 cursor-pointer"
              title="Phóng to"
            >
              <lucide-icon [img]="ZoomIn" class="w-3.5 h-3.5"></lucide-icon>
            </button>
          </div>

          <!-- Multi-Select Actions -->
          @if (selectedIds().length >= 2) {
            <div class="flex items-center gap-1.5 pl-2 border-l border-slate-200">
              <button
                type="button"
                (click)="mergeSelected()"
                class="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <lucide-icon [img]="Merge" class="w-3.5 h-3.5"></lucide-icon>
                <span>Gộp {{ selectedIds().length }} khối</span>
              </button>
              <button
                type="button"
                (click)="alignSelectedLeft()"
                class="px-2.5 py-1.5 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer"
              >
                <lucide-icon [img]="AlignLeft" class="w-3.5 h-3.5"></lucide-icon>
                <span>Thẳng mép trái</span>
              </button>
            </div>
          }
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            [disabled]="isProcessing()"
            (click)="onAutoBeautifyPage()"
            class="px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 disabled:opacity-50 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
            title="Tự động căn thẳng cột, đồng bộ font và ẩn watermark trên trang này"
          >
            <lucide-icon [img]="Sparkles" class="w-3.5 h-3.5 text-amber-600"></lucide-icon>
            <span>Tự động làm đẹp trang {{ pageResult().pageNum }}</span>
          </button>
          <button
            type="button"
            [disabled]="isProcessing()"
            (click)="onRetypeset()"
            class="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <lucide-icon [img]="RefreshCw" class="w-3.5 h-3.5" [class.animate-spin]="isProcessing()"></lucide-icon>
            <span>{{ hasPendingEdits() ? 'Áp dụng & Dàn lại PDF*' : 'Áp dụng & Dàn lại PDF' }}</span>
          </button>
          <button
            type="button"
            [disabled]="isProcessing()"
            (click)="downloadPdf.emit()"
            class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <lucide-icon [img]="Download" class="w-3.5 h-3.5"></lucide-icon>
            <span>Tải PDF</span>
          </button>
        </div>
      </div>

      <!-- Main Split Workspace: Interactive Canvas + Property Inspector -->
      <div class="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_380px] gap-4 items-start">
        <!-- LEFT: VISUAL INTERACTIVE PAGE CANVAS -->
        <div class="bg-stone-100 border border-slate-200 rounded-xl p-4 overflow-auto max-h-[780px] flex flex-col items-center">
          <div class="w-full flex items-center justify-between text-[11px] text-slate-600 mb-2.5 px-1">
            <span>
              Kéo thả trực tiếp để dời khối · Kéo cạnh/góc để đổi kích thước · <kbd class="px-1 py-0.5 bg-white border border-slate-300 rounded font-mono">Shift+Click</kbd> chọn nhiều khối để gộp
            </span>
            <span class="tabular-nums font-medium text-slate-700">
              {{ blocks().length }} khối trên trang {{ pageResult().pageNum }}
            </span>
          </div>

          <div
            #canvasPageRef
            class="relative bg-white shadow-md ring-1 ring-slate-900/10 select-none shrink-0"
            [style.width]="canvasWidthStyle()"
            [style.maxWidth]="zoomMode() === 'fit' ? '760px' : 'none'"
          >
            <img
              [src]="bgSource() === 'output' ? pageResult().outputImageUrl : pageResult().referenceImageUrl"
              alt="Trang PDF chỉnh sửa bố cục"
              class="w-full h-auto block pointer-events-none select-none"
              draggable="false"
            />

            <!-- Safe Zone Margin Reference Frame -->
            <div
              class="absolute border border-dashed border-sky-400/55 pointer-events-none"
              [style.left.%]="safeZonePctLeft()"
              [style.top.%]="safeZonePctTop()"
              [style.width.%]="safeZonePctWidth()"
              [style.height.%]="safeZonePctHeight()"
            ></div>

            <!-- Interactive Block Overlays -->
            @for (b of blocks(); track b.id) {
              @let box = getEffectiveBox(b);
              @let isPrimary = selectedBlockId() === b.id;
              @let isMulti = isMultiSelected(b.id);
              @let isModified = Boolean(b.manualBox || b.manualTypography || b.manualColor || b.drawBoxBg);

              @if (showAllOutlines() || isPrimary || isMulti || b.overflowStatus === 'overflow') {
                <div
                  (pointerdown)="onBlockPointerDown($event, b, 'move')"
                  class="absolute transition-colors group"
                  [style.left.%]="toPctX(box.x)"
                  [style.top.%]="toPctY(box.topY)"
                  [style.width.%]="toPctX(box.width)"
                  [style.height.%]="toPctY(box.height)"
                  [class.z-30]="isPrimary"
                  [class.z-20]="!isPrimary && isMulti"
                  [class.z-10]="!isPrimary && !isMulti"
                  [class.cursor-move]="!b.ignored"
                  [class.cursor-pointer]="b.ignored"
                  [class.border-2]="isPrimary || isMulti"
                  [class.border]="!isPrimary && !isMulti"
                  [class.border-indigo-600]="isPrimary"
                  [class.bg-indigo-500/10]="isPrimary"
                  [class.border-emerald-600]="!isPrimary && isMulti"
                  [class.border-dashed]="(!isPrimary && isMulti) || b.ignored"
                  [class.bg-emerald-500/10]="!isPrimary && isMulti"
                  [class.border-rose-500/80]="!isPrimary && !isMulti && b.overflowStatus === 'overflow' && !b.ignored"
                  [class.bg-rose-500/10]="!isPrimary && !isMulti && b.overflowStatus === 'overflow' && !b.ignored"
                  [class.border-slate-400/60]="!isPrimary && !isMulti && b.ignored"
                  [class.bg-slate-400/20]="!isPrimary && !isMulti && b.ignored"
                  [class.border-amber-500/75]="!isPrimary && !isMulti && !b.ignored && b.overflowStatus !== 'overflow' && isModified"
                  [class.border-slate-400/45]="!isPrimary && !isMulti && !b.ignored && b.overflowStatus !== 'overflow' && !isModified"
                  [class.hover:border-indigo-500]="!isPrimary && !isMulti"
                  [class.hover:bg-indigo-500/5]="!isPrimary && !isMulti"
                >
                  <!-- Compact Top Tag on Selected Block -->
                  @if (isPrimary) {
                    <div class="absolute -top-5 left-0 px-1.5 py-0.5 rounded bg-indigo-600 text-white text-[10px] font-mono whitespace-nowrap pointer-events-none shadow-xs tabular-nums">
                      {{ b.id }} · {{ Math.round(box.x) }},{{ Math.round(box.topY) }} ({{ Math.round(box.width) }}×{{ Math.round(box.height) }}pt)
                    </div>

                    <!-- Resize Handles -->
                    <div
                      (pointerdown)="onBlockPointerDown($event, b, 'e')"
                      class="absolute top-1/2 -right-1.5 -translate-y-1/2 w-2.5 h-5 bg-white border-2 border-indigo-600 rounded-xs cursor-ew-resize"
                      title="Kéo thay đổi chiều rộng phải"
                    ></div>
                    <div
                      (pointerdown)="onBlockPointerDown($event, b, 'w')"
                      class="absolute top-1/2 -left-1.5 -translate-y-1/2 w-2.5 h-5 bg-white border-2 border-indigo-600 rounded-xs cursor-ew-resize"
                      title="Kéo thay đổi lề trái"
                    ></div>
                    <div
                      (pointerdown)="onBlockPointerDown($event, b, 's')"
                      class="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-5 h-2.5 bg-white border-2 border-indigo-600 rounded-xs cursor-ns-resize"
                      title="Kéo thay đổi chiều cao"
                    ></div>
                    <div
                      (pointerdown)="onBlockPointerDown($event, b, 'se')"
                      class="absolute -bottom-1.5 -right-1.5 w-3 h-3 bg-indigo-600 border border-white rounded-xs cursor-nwse-resize"
                      title="Kéo góc để đổi rộng & cao"
                    ></div>
                  }
                </div>
              }
            }
          </div>
        </div>

        <!-- RIGHT: PROPERTY & TYPOGRAPHY INSPECTOR -->
        <div class="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col max-h-[780px]">
          @if (selectedBlock(); as b) {
            @let box = getEffectiveBox(b);

            <!-- Inspector Header -->
            <div class="px-4 py-3 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between gap-2 shrink-0">
              <div class="min-w-0">
                <div class="flex items-center gap-2">
                  <span class="font-mono text-xs font-bold text-slate-900">{{ b.id }}</span>
                  <span class="text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 rounded">
                    {{ b.blockType }}
                  </span>
                  @if (b.ignored) {
                    <span class="text-[10px] font-semibold text-slate-600 bg-slate-200 px-1.5 py-0.5 rounded">Đang ẩn</span>
                  } @else if (b.overflowStatus === 'overflow') {
                    <span class="text-[10px] font-semibold text-rose-700 bg-rose-100 px-1.5 py-0.5 rounded">Tràn khung</span>
                  } @else if (b.manualBox || b.manualTypography) {
                    <span class="text-[10px] font-semibold text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded">Đã chỉnh tay</span>
                  }
                </div>
              </div>

              <div class="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  (click)="onToggleIgnore(b.id)"
                  class="p-1.5 rounded-lg border text-xs cursor-pointer transition-colors"
                  [class.bg-slate-900]="b.ignored"
                  [class.text-white]="b.ignored"
                  [class.border-slate-900]="b.ignored"
                  [class.bg-white]="!b.ignored"
                  [class.text-slate-600]="!b.ignored"
                  [class.border-slate-200]="!b.ignored"
                  [title]="b.ignored ? 'Hiện lại khối này' : 'Ẩn / Xóa khối này khỏi PDF'"
                >
                  <lucide-icon [img]="b.ignored ? Eye : EyeOff" class="w-3.5 h-3.5"></lucide-icon>
                </button>
                <button
                  type="button"
                  (click)="onResetBlock(b.id)"
                  class="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 hover:text-slate-900 text-xs cursor-pointer transition-colors"
                  title="Khôi phục vị trí & cỡ chữ mặc định của khối này"
                >
                  <lucide-icon [img]="RotateCcw" class="w-3.5 h-3.5"></lucide-icon>
                </button>
                <button
                  type="button"
                  (click)="clearSelection()"
                  class="px-2 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-600 cursor-pointer"
                  title="Xem danh sách tất cả khối"
                >
                  Danh sách
                </button>
              </div>
            </div>

            <!-- Inspector Body -->
            <div class="p-4 space-y-4 overflow-y-auto text-xs">
              <!-- Quick Merge & Next/Prev Navigation -->
              <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div class="flex items-center gap-1">
                  <button
                    type="button"
                    (click)="selectAdjacent(-1)"
                    [disabled]="selectedIndex() <= 0"
                    class="px-2 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-700 cursor-pointer"
                  >
                    &larr; Khối trước
                  </button>
                  <button
                    type="button"
                    (click)="selectAdjacent(1)"
                    [disabled]="selectedIndex() >= blocks().length - 1"
                    class="px-2 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-700 cursor-pointer"
                  >
                    Khối sau &rarr;
                  </button>
                </div>

                @if (nextNonIgnoredBlockId(); as nextId) {
                  <button
                    type="button"
                    (click)="mergeWithNext(b.id, nextId)"
                    class="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-semibold flex items-center gap-1 cursor-pointer"
                    title="Gộp khối này với khối ngay bên dưới thành một đoạn liên tục"
                  >
                    <lucide-icon [img]="Merge" class="w-3.5 h-3.5"></lucide-icon>
                    <span>Gộp khối dưới</span>
                  </button>
                }
              </div>

              <!-- 1. Text Content Editor -->
              <div class="space-y-1.5">
                <div class="flex items-center justify-between">
                  <span class="font-semibold text-slate-800">Nội dung tiếng Việt</span>
                  <div class="flex items-center gap-1">
                    <button
                      type="button"
                      (click)="wrapTextSelection('**')"
                      class="px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 font-bold text-slate-700 cursor-pointer"
                      title="In đậm đoạn đang bôi đen (**text**)"
                    >
                      B
                    </button>
                    <button
                      type="button"
                      (click)="wrapTextSelection('*')"
                      class="px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 italic font-serif text-slate-700 cursor-pointer"
                      title="In nghiêng đoạn đang bôi đen (*text*)"
                    >
                      I
                    </button>
                    <button
                      type="button"
                      (click)="cleanLineBreaks(b)"
                      class="px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] text-slate-600 cursor-pointer"
                      title="Gộp các dấu xuống dòng thừa thành đoạn văn liên tục"
                    >
                      Nối dòng
                    </button>
                  </div>
                </div>
                <textarea
                  #textAreaRef
                  rows="4"
                  [disabled]="!!b.ignored"
                  [value]="b.targetText"
                  (input)="onTextChange(b.id, $event)"
                  class="w-full text-xs text-slate-900 bg-white border border-slate-300 rounded-lg p-2.5 leading-relaxed focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 disabled:bg-slate-100"
                ></textarea>
                <details class="text-[11px] text-slate-500">
                  <summary class="cursor-pointer hover:text-slate-700 select-none">Xem văn bản gốc tiếng Anh</summary>
                  <p class="mt-1 p-2 rounded bg-slate-50 border border-slate-200 leading-relaxed">{{ b.sourceText }}</p>
                </details>
              </div>

              <!-- 2. Typography & Alignment -->
              <div class="space-y-2.5 pt-2 border-t border-slate-100">
                <div class="flex items-center justify-between">
                  <span class="font-semibold text-slate-800 flex items-center gap-1.5">
                    <lucide-icon [img]="Type" class="w-3.5 h-3.5 text-slate-500"></lucide-icon>
                    <span>Kiểu chữ &amp; Căn lề</span>
                  </span>
                  <span class="text-[11px] text-slate-400 tabular-nums">Gốc: {{ b.fontSize }}pt / {{ b.leading }}pt</span>
                </div>

                <!-- Font Family -->
                <div class="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    (click)="patchTypography(b, { targetFontFamily: 'NotoSans' })"
                    class="py-1.5 px-2 rounded-lg border text-center font-sans cursor-pointer transition-colors"
                    [class.bg-indigo-600]="b.targetFontFamily === 'NotoSans'"
                    [class.text-white]="b.targetFontFamily === 'NotoSans'"
                    [class.border-indigo-600]="b.targetFontFamily === 'NotoSans'"
                    [class.bg-white]="b.targetFontFamily !== 'NotoSans'"
                    [class.text-slate-700]="b.targetFontFamily !== 'NotoSans'"
                    [class.border-slate-200]="b.targetFontFamily !== 'NotoSans'"
                  >
                    Noto Sans
                  </button>
                  <button
                    type="button"
                    (click)="patchTypography(b, { targetFontFamily: 'NotoSerif' })"
                    class="py-1.5 px-2 rounded-lg border text-center font-serif cursor-pointer transition-colors"
                    [class.bg-indigo-600]="b.targetFontFamily === 'NotoSerif'"
                    [class.text-white]="b.targetFontFamily === 'NotoSerif'"
                    [class.border-indigo-600]="b.targetFontFamily === 'NotoSerif'"
                    [class.bg-white]="b.targetFontFamily !== 'NotoSerif'"
                    [class.text-slate-700]="b.targetFontFamily !== 'NotoSerif'"
                    [class.border-slate-200]="b.targetFontFamily !== 'NotoSerif'"
                  >
                    Noto Serif
                  </button>
                  <button
                    type="button"
                    (click)="patchTypography(b, { targetFontFamily: 'JetBrainsMono' })"
                    class="py-1.5 px-2 rounded-lg border text-center font-mono cursor-pointer transition-colors"
                    [class.bg-indigo-600]="b.targetFontFamily === 'JetBrainsMono'"
                    [class.text-white]="b.targetFontFamily === 'JetBrainsMono'"
                    [class.border-indigo-600]="b.targetFontFamily === 'JetBrainsMono'"
                    [class.bg-white]="b.targetFontFamily !== 'JetBrainsMono'"
                    [class.text-slate-700]="b.targetFontFamily !== 'JetBrainsMono'"
                    [class.border-slate-200]="b.targetFontFamily !== 'JetBrainsMono'"
                  >
                    Mono
                  </button>
                </div>

                <!-- Font Size & Leading -->
                <div class="grid grid-cols-2 gap-2.5">
                  <div class="space-y-1">
                    <span class="text-[11px] font-medium text-slate-600 block">Cỡ chữ (pt)</span>
                    <div class="flex items-center border border-slate-300 rounded-lg overflow-hidden bg-white">
                      <button
                        type="button"
                        (click)="stepFontSize(b, -0.5)"
                        class="px-2 py-1.5 bg-slate-50 hover:bg-slate-100 border-r border-slate-200 font-bold cursor-pointer"
                      >
                        -
                      </button>
                      <input
                        type="number"
                        aria-label="Cỡ chữ (pt)"
                        step="0.5"
                        min="3"
                        max="72"
                        [value]="b.targetFontSize"
                        (change)="onNumericFontSize(b, $event)"
                        class="w-full text-center py-1 tabular-nums font-semibold text-slate-900 focus:outline-none"
                      />
                      <button
                        type="button"
                        (click)="stepFontSize(b, 0.5)"
                        class="px-2 py-1.5 bg-slate-50 hover:bg-slate-100 border-l border-slate-200 font-bold cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  <div class="space-y-1">
                    <span class="text-[11px] font-medium text-slate-600 block">Giãn dòng (pt)</span>
                    <div class="flex items-center border border-slate-300 rounded-lg overflow-hidden bg-white">
                      <button
                        type="button"
                        (click)="stepLeading(b, -0.5)"
                        class="px-2 py-1.5 bg-slate-50 hover:bg-slate-100 border-r border-slate-200 font-bold cursor-pointer"
                      >
                        -
                      </button>
                      <input
                        type="number"
                        aria-label="Giãn dòng (pt)"
                        step="0.5"
                        min="3"
                        max="96"
                        [value]="b.targetLeading"
                        (change)="onNumericLeading(b, $event)"
                        class="w-full text-center py-1 tabular-nums font-semibold text-slate-900 focus:outline-none"
                      />
                      <button
                        type="button"
                        (click)="stepLeading(b, 0.5)"
                        class="px-2 py-1.5 bg-slate-50 hover:bg-slate-100 border-l border-slate-200 font-bold cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>
                </div>

                <!-- Alignment + Bold / Italic -->
                <div class="flex items-center justify-between gap-2">
                  <div class="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-50">
                    @for (al of alignments; track al) {
                      <button
                        type="button"
                        (click)="patchTypography(b, { alignment: al })"
                        class="p-1.5 rounded-md cursor-pointer transition-colors"
                        [class.bg-white]="b.alignment === al"
                        [class.text-indigo-700]="b.alignment === al"
                        [class.shadow-xs]="b.alignment === al"
                        [class.text-slate-500]="b.alignment !== al"
                        [title]="al"
                      >
                        @if (al === 'left') {
                          <lucide-icon [img]="AlignLeft" class="w-3.5 h-3.5"></lucide-icon>
                        } @else if (al === 'center') {
                          <lucide-icon [img]="AlignCenter" class="w-3.5 h-3.5"></lucide-icon>
                        } @else if (al === 'right') {
                          <lucide-icon [img]="AlignRight" class="w-3.5 h-3.5"></lucide-icon>
                        } @else {
                          <lucide-icon [img]="AlignJustify" class="w-3.5 h-3.5"></lucide-icon>
                        }
                      </button>
                    }
                  </div>

                  <div class="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-50 gap-0.5">
                    <button
                      type="button"
                      (click)="patchTypography(b, { isBold: !b.isBold })"
                      class="p-1.5 rounded-md cursor-pointer transition-colors"
                      [class.bg-slate-900]="b.isBold"
                      [class.text-white]="b.isBold"
                      [class.text-slate-600]="!b.isBold"
                      title="In đậm toàn khối"
                    >
                      <lucide-icon [img]="Bold" class="w-3.5 h-3.5"></lucide-icon>
                    </button>
                    <button
                      type="button"
                      (click)="patchTypography(b, { isItalic: !b.isItalic })"
                      class="p-1.5 rounded-md cursor-pointer transition-colors"
                      [class.bg-slate-900]="b.isItalic"
                      [class.text-white]="b.isItalic"
                      [class.text-slate-600]="!b.isItalic"
                      title="In nghiêng toàn khối"
                    >
                      <lucide-icon [img]="Italic" class="w-3.5 h-3.5"></lucide-icon>
                    </button>
                  </div>
                </div>
              </div>

              <!-- 3. Position & Frame Geometry -->
              <div class="space-y-2.5 pt-2 border-t border-slate-100">
                <div class="flex items-center justify-between">
                  <span class="font-semibold text-slate-800 flex items-center gap-1.5">
                    <lucide-icon [img]="Move" class="w-3.5 h-3.5 text-slate-500"></lucide-icon>
                    <span>Vị trí &amp; Khung hộp (pt)</span>
                  </span>
                  <button
                    type="button"
                    (click)="snapBoxToSafeZoneWidth(b)"
                    class="text-[11px] font-medium text-indigo-700 hover:text-indigo-900 cursor-pointer flex items-center gap-1"
                  >
                    <lucide-icon [img]="Columns2" class="w-3 h-3"></lucide-icon>
                    <span>Khớp rộng trang</span>
                  </button>
                </div>

                <div class="grid grid-cols-4 gap-1.5 tabular-nums">
                  <label class="space-y-0.5">
                    <span class="text-[10px] text-slate-500 block">X (trái)</span>
                    <input
                      type="number"
                      step="1"
                      [value]="round1(box.x)"
                      (change)="onBoxFieldChange(b, 'x', $event)"
                      class="w-full px-1.5 py-1 border border-slate-300 rounded text-center text-slate-900"
                    />
                  </label>
                  <label class="space-y-0.5">
                    <span class="text-[10px] text-slate-500 block">Y (trên)</span>
                    <input
                      type="number"
                      step="1"
                      [value]="round1(box.topY)"
                      (change)="onBoxFieldChange(b, 'topY', $event)"
                      class="w-full px-1.5 py-1 border border-slate-300 rounded text-center text-slate-900"
                    />
                  </label>
                  <label class="space-y-0.5">
                    <span class="text-[10px] text-slate-500 block">Rộng</span>
                    <input
                      type="number"
                      step="1"
                      min="14"
                      [value]="round1(box.width)"
                      (change)="onBoxFieldChange(b, 'width', $event)"
                      class="w-full px-1.5 py-1 border border-slate-300 rounded text-center text-slate-900"
                    />
                  </label>
                  <label class="space-y-0.5">
                    <span class="text-[10px] text-slate-500 block">Cao</span>
                    <input
                      type="number"
                      step="1"
                      min="6"
                      [value]="round1(box.height)"
                      (change)="onBoxFieldChange(b, 'height', $event)"
                      class="w-full px-1.5 py-1 border border-slate-300 rounded text-center text-slate-900"
                    />
                  </label>
                </div>

                <!-- Micro Nudge Pad -->
                <div class="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5">
                  <span class="text-[11px] text-slate-600">Dịch chuyển nhanh (2pt)</span>
                  <div class="flex items-center gap-1">
                    <button type="button" (click)="nudgeBox(b, -2, 0)" class="p-1 bg-white border border-slate-200 hover:bg-slate-100 rounded cursor-pointer" title="Sang trái 2pt">
                      <lucide-icon [img]="ArrowLeft" class="w-3 h-3"></lucide-icon>
                    </button>
                    <button type="button" (click)="nudgeBox(b, 0, -2)" class="p-1 bg-white border border-slate-200 hover:bg-slate-100 rounded cursor-pointer" title="Lên trên 2pt">
                      <lucide-icon [img]="ArrowUp" class="w-3 h-3"></lucide-icon>
                    </button>
                    <button type="button" (click)="nudgeBox(b, 0, 2)" class="p-1 bg-white border border-slate-200 hover:bg-slate-100 rounded cursor-pointer" title="Xuống dưới 2pt">
                      <lucide-icon [img]="ArrowDown" class="w-3 h-3"></lucide-icon>
                    </button>
                    <button type="button" (click)="nudgeBox(b, 2, 0)" class="p-1 bg-white border border-slate-200 hover:bg-slate-100 rounded cursor-pointer" title="Sang phải 2pt">
                      <lucide-icon [img]="ArrowRight" class="w-3 h-3"></lucide-icon>
                    </button>
                  </div>
                </div>
              </div>

              <!-- 4. Color & Box Fill -->
              <div class="space-y-2.5 pt-2 border-t border-slate-100">
                <div class="flex items-center justify-between">
                  <span class="font-semibold text-slate-800 flex items-center gap-1.5">
                    <lucide-icon [img]="PaintBucket" class="w-3.5 h-3.5 text-slate-500"></lucide-icon>
                    <span>Màu chữ &amp; Tô nền hộp</span>
                  </span>
                </div>

                <div class="flex items-center justify-between gap-2">
                  <label class="flex items-center gap-2 text-slate-700">
                    <span>Màu chữ</span>
                    <input
                      type="color"
                      [value]="rgbToHex(b.textColor)"
                      (input)="onColorChange(b, 'textColor', $event)"
                      class="w-7 h-6 p-0 border border-slate-300 rounded cursor-pointer"
                    />
                  </label>
                  <div class="flex items-center gap-1">
                    @for (hex of textSwatches; track hex) {
                      <button
                        type="button"
                        (click)="applyColorHex(b, 'textColor', hex)"
                        class="w-5 h-5 rounded-full border border-slate-300 cursor-pointer"
                        [style.backgroundColor]="hex"
                        [title]="hex"
                      ></button>
                    }
                  </div>
                </div>

                <div class="flex items-center justify-between gap-2">
                  <label class="inline-flex items-center gap-2 text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      [checked]="!!b.drawBoxBg"
                      (change)="onToggleDrawBg(b, $event)"
                      class="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>Tô nền hộp che vùng mới</span>
                  </label>
                  <div class="flex items-center gap-1.5">
                    <input
                      type="color"
                      [value]="rgbToHex(b.bgColor)"
                      (input)="onColorChange(b, 'bgColor', $event)"
                      class="w-7 h-6 p-0 border border-slate-300 rounded cursor-pointer"
                    />
                    @for (hex of bgSwatches; track hex) {
                      <button
                        type="button"
                        (click)="applyColorHex(b, 'bgColor', hex)"
                        class="w-5 h-5 rounded border border-slate-300 cursor-pointer"
                        [style.backgroundColor]="hex"
                        [title]="hex"
                      ></button>
                    }
                  </div>
                </div>
              </div>
            </div>
          } @else {
            <!-- No Block Selected: Page Block Directory -->
            <div class="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <div class="text-xs font-semibold text-slate-800">
                Chọn 1 khối trên trang hoặc trong danh sách ({{ blocks().length }})
              </div>
            </div>
            <div class="divide-y divide-slate-100 overflow-y-auto flex-1">
              @for (b of blocks(); track b.id) {
                <button
                  type="button"
                  (click)="selectSingle(b.id)"
                  class="w-full text-left px-4 py-2.5 hover:bg-indigo-50/50 transition-colors flex items-start justify-between gap-2 cursor-pointer"
                  [class.opacity-50]="b.ignored"
                >
                  <div class="min-w-0 space-y-0.5">
                    <div class="flex items-center gap-1.5 text-[11px]">
                      <span class="font-mono font-semibold text-slate-900">{{ b.id }}</span>
                      <span class="text-indigo-700 font-medium">{{ b.blockType }}</span>
                      <span class="text-slate-400 tabular-nums">{{ b.targetFontSize }}pt</span>
                    </div>
                    <p class="text-xs text-slate-700 truncate">{{ b.targetText || b.sourceText }}</p>
                  </div>
                  @if (b.ignored) {
                    <span class="text-[10px] text-slate-500 shrink-0">Ẩn</span>
                  } @else if (b.overflowStatus === 'overflow') {
                    <lucide-icon [img]="AlertTriangle" class="w-3.5 h-3.5 text-rose-500 shrink-0 mt-0.5"></lucide-icon>
                  } @else {
                    <lucide-icon [img]="CheckCircle2" class="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5"></lucide-icon>
                  }
                </button>
              }
            </div>
          }
        </div>
      </div>
    </div>
  `
})
export class LayoutEditorComponent {
  @ViewChild('canvasPageRef') canvasPageRef?: ElementRef<HTMLDivElement>;
  @ViewChild('textAreaRef') textAreaRef?: ElementRef<HTMLTextAreaElement>;

  pageResult = input.required<PageVerificationResult>();
  blocks = input.required<LayoutBlock[]>();
  isProcessing = input<boolean>(false);

  updateBlock = output<BlockUpdateEvent>();
  updateBlocks = output<BlockUpdateEvent[]>();
  mergeBlocks = output<string[]>();
  resetBlock = output<string>();
  toggleIgnoreBlock = output<string>();
  retypeset = output<void>();
  autoBeautifyPage = output<number>();
  downloadPdf = output<void>();

  // Icons
  readonly AlignLeft = AlignLeft;
  readonly AlignCenter = AlignCenter;
  readonly AlignRight = AlignRight;
  readonly AlignJustify = AlignJustify;
  readonly Bold = Bold;
  readonly Italic = Italic;
  readonly Eye = Eye;
  readonly EyeOff = EyeOff;
  readonly RotateCcw = RotateCcw;
  readonly Sparkles = Sparkles;
  readonly RefreshCw = RefreshCw;
  readonly Download = Download;
  readonly Move = Move;
  readonly Merge = Merge;
  readonly Layers = Layers;
  readonly ZoomIn = ZoomIn;
  readonly ZoomOut = ZoomOut;
  readonly ArrowUp = ArrowUp;
  readonly ArrowDown = ArrowDown;
  readonly ArrowLeft = ArrowLeft;
  readonly ArrowRight = ArrowRight;
  readonly Check = Check;
  readonly Columns2 = Columns2;
  readonly PaintBucket = PaintBucket;
  readonly Type = Type;
  readonly CheckCircle2 = CheckCircle2;
  readonly AlertTriangle = AlertTriangle;
  readonly Math = Math;
  readonly Boolean = Boolean;

  readonly alignments: TextAlignment[] = ['left', 'center', 'right', 'justify'];
  readonly textSwatches = ['#111827', '#1E3A8A', '#991B1B', '#065F46', '#FFFFFF'];
  readonly bgSwatches = ['#FFFFFF', '#F8FAFC', '#FEF3C7', '#EFF6FF', '#1E293B'];

  bgSource = signal<'output' | 'reference'>('output');
  showAllOutlines = signal<boolean>(true);
  zoomMode = signal<'fit' | '75' | '100' | '125' | '150'>('fit');
  selectedBlockId = signal<string | null>(null);
  selectedIds = signal<string[]>([]);
  hasPendingEdits = signal<boolean>(false);

  private dragSession: DragSession | null = null;
  dragPreviewBox = signal<{ blockId: string; bbox: BoundingBox } | null>(null);

  selectedIndex = computed(() => {
    const id = this.selectedBlockId();
    if (!id) return -1;
    return this.blocks().findIndex(b => b.id === id);
  });

  selectedBlock = computed<LayoutBlock | null>(() => {
    const id = this.selectedBlockId();
    if (!id) return null;
    return this.blocks().find(b => b.id === id) ?? null;
  });

  nextNonIgnoredBlockId = computed<string | null>(() => {
    const list = this.blocks();
    const idx = this.selectedIndex();
    if (idx < 0) return null;
    for (let i = idx + 1; i < list.length; i++) {
      if (!list[i].ignored) return list[i].id;
    }
    return null;
  });

  zoomLabel = computed(() => {
    const z = this.zoomMode();
    return z === 'fit' ? 'Vừa khung' : `${z}%`;
  });

  canvasWidthStyle = computed(() => {
    const z = this.zoomMode();
    if (z === 'fit') return '100%';
    const scale = Number(z) / 100;
    const basePx = Math.round(this.pageResult().pageWidth * 1.25 * scale);
    return `${basePx}px`;
  });

  safeZonePctLeft = computed(() => (this.pageResult().safeZone.left / Math.max(1, this.pageResult().pageWidth)) * 100);
  safeZonePctTop = computed(() => (this.pageResult().safeZone.top / Math.max(1, this.pageResult().pageHeight)) * 100);
  safeZonePctWidth = computed(() => {
    const sz = this.pageResult().safeZone;
    return ((sz.right - sz.left) / Math.max(1, this.pageResult().pageWidth)) * 100;
  });
  safeZonePctHeight = computed(() => {
    const sz = this.pageResult().safeZone;
    return ((sz.bottom - sz.top) / Math.max(1, this.pageResult().pageHeight)) * 100;
  });

  constructor() {
    // Keep selection valid when switching pages
    effect(() => {
      const list = this.blocks();
      const curId = this.selectedBlockId();
      if (curId && !list.some(b => b.id === curId)) {
        this.selectedBlockId.set(list[0]?.id ?? null);
        this.selectedIds.set(list[0] ? [list[0].id] : []);
      }
    });
  }

  zoomOut() {
    const order: ('fit' | '75' | '100' | '125' | '150')[] = ['75', '100', '125', '150'];
    const cur = this.zoomMode();
    if (cur === 'fit') {
      this.zoomMode.set('75');
      return;
    }
    const idx = order.indexOf(cur);
    if (idx > 0) this.zoomMode.set(order[idx - 1]);
  }

  zoomIn() {
    const order: ('fit' | '75' | '100' | '125' | '150')[] = ['75', '100', '125', '150'];
    const cur = this.zoomMode();
    if (cur === 'fit') {
      this.zoomMode.set('125');
      return;
    }
    const idx = order.indexOf(cur);
    if (idx >= 0 && idx < order.length - 1) this.zoomMode.set(order[idx + 1]);
  }

  toPctX(pt: number): number {
    return (pt / Math.max(1, this.pageResult().pageWidth)) * 100;
  }

  toPctY(pt: number): number {
    return (pt / Math.max(1, this.pageResult().pageHeight)) * 100;
  }

  round1(n: number): number {
    return Math.round(n * 10) / 10;
  }

  getEffectiveBox(b: LayoutBlock): BoundingBox {
    const preview = this.dragPreviewBox();
    if (preview && preview.blockId === b.id) {
      return preview.bbox;
    }
    return b.bbox;
  }

  isMultiSelected(id: string): boolean {
    return this.selectedIds().includes(id);
  }

  selectSingle(id: string) {
    this.selectedBlockId.set(id);
    this.selectedIds.set([id]);
  }

  clearSelection() {
    this.selectedBlockId.set(null);
    this.selectedIds.set([]);
  }

  selectAdjacent(delta: number) {
    const list = this.blocks();
    const idx = this.selectedIndex();
    if (idx < 0) return;
    const nextIdx = Math.max(0, Math.min(list.length - 1, idx + delta));
    const next = list[nextIdx];
    if (next) this.selectSingle(next.id);
  }

  onBlockPointerDown(ev: PointerEvent, block: LayoutBlock, mode: DragMode) {
    ev.stopPropagation();
    ev.preventDefault();

    if (mode === 'move' && ev.shiftKey) {
      this.selectedIds.update(ids => {
        if (ids.includes(block.id)) {
          const next = ids.filter(x => x !== block.id);
          if (this.selectedBlockId() === block.id) {
            this.selectedBlockId.set(next[0] ?? null);
          }
          return next;
        }
        this.selectedBlockId.set(block.id);
        return [...ids, block.id];
      });
      return;
    }

    this.selectedBlockId.set(block.id);
    if (!this.selectedIds().includes(block.id) || mode === 'move') {
      this.selectedIds.set([block.id]);
    }

    if (block.ignored && mode === 'move') return;

    const canvasEl = this.canvasPageRef?.nativeElement;
    if (!canvasEl) return;
    const rect = canvasEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    this.dragSession = {
      blockId: block.id,
      mode,
      startClientX: ev.clientX,
      startClientY: ev.clientY,
      origBbox: { ...block.bbox },
      canvasWidthPx: rect.width,
      canvasHeightPx: rect.height,
      pageWidthPt: this.pageResult().pageWidth,
      pageHeightPt: this.pageResult().pageHeight
    };
    this.dragPreviewBox.set({ blockId: block.id, bbox: { ...block.bbox } });
  }

  onWindowPointerMove(ev: PointerEvent) {
    if (!this.dragSession) return;
    const s = this.dragSession;
    const dxPt = ((ev.clientX - s.startClientX) / s.canvasWidthPx) * s.pageWidthPt;
    const dyPt = ((ev.clientY - s.startClientY) / s.canvasHeightPx) * s.pageHeightPt;

    let x = s.origBbox.x;
    let topY = s.origBbox.topY;
    let width = s.origBbox.width;
    let height = s.origBbox.height;

    if (s.mode === 'move') {
      x = Math.max(0, Math.min(s.pageWidthPt - width, s.origBbox.x + dxPt));
      topY = Math.max(0, Math.min(s.pageHeightPt - height, s.origBbox.topY + dyPt));
    } else if (s.mode === 'e') {
      width = Math.max(14, Math.min(s.pageWidthPt - x, s.origBbox.width + dxPt));
    } else if (s.mode === 'w') {
      const right = s.origBbox.x + s.origBbox.width;
      const nextX = Math.max(0, Math.min(right - 14, s.origBbox.x + dxPt));
      x = nextX;
      width = right - nextX;
    } else if (s.mode === 's') {
      height = Math.max(6, Math.min(s.pageHeightPt - topY, s.origBbox.height + dyPt));
    } else if (s.mode === 'se') {
      width = Math.max(14, Math.min(s.pageWidthPt - x, s.origBbox.width + dxPt));
      height = Math.max(6, Math.min(s.pageHeightPt - topY, s.origBbox.height + dyPt));
    }

    const nextBox: BoundingBox = {
      x: this.round1(x),
      topY: this.round1(topY),
      y: this.round1(s.pageHeightPt - (topY + height)),
      width: this.round1(width),
      height: this.round1(height)
    };
    this.dragPreviewBox.set({ blockId: s.blockId, bbox: nextBox });
  }

  onWindowPointerUp() {
    if (!this.dragSession) return;
    const s = this.dragSession;
    const preview = this.dragPreviewBox();
    this.dragSession = null;
    this.dragPreviewBox.set(null);

    if (!preview || preview.blockId !== s.blockId) return;
    const moved =
      Math.abs(preview.bbox.x - s.origBbox.x) > 0.3 ||
      Math.abs(preview.bbox.topY - s.origBbox.topY) > 0.3 ||
      Math.abs(preview.bbox.width - s.origBbox.width) > 0.3 ||
      Math.abs(preview.bbox.height - s.origBbox.height) > 0.3;

    if (moved) {
      this.hasPendingEdits.set(true);
      this.updateBlock.emit({
        blockId: s.blockId,
        patch: {
          bbox: preview.bbox,
          manualBox: true
        }
      });
    }
  }

  onTextChange(blockId: string, ev: Event) {
    const val = (ev.target as HTMLTextAreaElement).value;
    this.hasPendingEdits.set(true);
    this.updateBlock.emit({ blockId, patch: { targetText: val } });
  }

  wrapTextSelection(marker: '**' | '*') {
    const b = this.selectedBlock();
    const ta = this.textAreaRef?.nativeElement;
    if (!b || !ta) return;
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? 0;
    const val = ta.value;
    if (end <= start) return;
    const next = val.slice(0, start) + marker + val.slice(start, end) + marker + val.slice(end);
    this.hasPendingEdits.set(true);
    this.updateBlock.emit({ blockId: b.id, patch: { targetText: next } });
  }

  cleanLineBreaks(b: LayoutBlock) {
    const cleaned = (b.targetText || '')
      .replace(/\s*\n+\s*/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    this.hasPendingEdits.set(true);
    this.updateBlock.emit({ blockId: b.id, patch: { targetText: cleaned } });
  }

  patchTypography(b: LayoutBlock, patch: Partial<LayoutBlock>) {
    this.hasPendingEdits.set(true);
    this.updateBlock.emit({
      blockId: b.id,
      patch: { ...patch, manualTypography: true }
    });
  }

  stepFontSize(b: LayoutBlock, delta: number) {
    const nextSize = Math.max(3, Math.min(72, this.round1(b.targetFontSize + delta)));
    const ratio = b.targetLeading / Math.max(1, b.targetFontSize);
    const nextLeading = Math.max(nextSize, this.round1(nextSize * ratio));
    this.patchTypography(b, { targetFontSize: nextSize, targetLeading: nextLeading });
  }

  onNumericFontSize(b: LayoutBlock, ev: Event) {
    const val = Number((ev.target as HTMLInputElement).value);
    if (Number.isNaN(val)) return;
    const nextSize = Math.max(3, Math.min(72, this.round1(val)));
    const ratio = b.targetLeading / Math.max(1, b.targetFontSize);
    const nextLeading = Math.max(nextSize, this.round1(nextSize * ratio));
    this.patchTypography(b, { targetFontSize: nextSize, targetLeading: nextLeading });
  }

  stepLeading(b: LayoutBlock, delta: number) {
    const nextLeading = Math.max(b.targetFontSize, Math.min(96, this.round1(b.targetLeading + delta)));
    this.patchTypography(b, { targetLeading: nextLeading });
  }

  onNumericLeading(b: LayoutBlock, ev: Event) {
    const val = Number((ev.target as HTMLInputElement).value);
    if (Number.isNaN(val)) return;
    const nextLeading = Math.max(b.targetFontSize, Math.min(96, this.round1(val)));
    this.patchTypography(b, { targetLeading: nextLeading });
  }

  onBoxFieldChange(b: LayoutBlock, field: 'x' | 'topY' | 'width' | 'height', ev: Event) {
    const val = Number((ev.target as HTMLInputElement).value);
    if (Number.isNaN(val)) return;
    const pageW = this.pageResult().pageWidth;
    const pageH = this.pageResult().pageHeight;
    const next = { ...b.bbox };
    if (field === 'x') next.x = Math.max(0, Math.min(pageW - next.width, this.round1(val)));
    if (field === 'topY') next.topY = Math.max(0, Math.min(pageH - next.height, this.round1(val)));
    if (field === 'width') next.width = Math.max(14, Math.min(pageW - next.x, this.round1(val)));
    if (field === 'height') next.height = Math.max(6, Math.min(pageH - next.topY, this.round1(val)));
    next.y = this.round1(pageH - (next.topY + next.height));
    this.hasPendingEdits.set(true);
    this.updateBlock.emit({ blockId: b.id, patch: { bbox: next, manualBox: true } });
  }

  nudgeBox(b: LayoutBlock, dx: number, dy: number) {
    const pageW = this.pageResult().pageWidth;
    const pageH = this.pageResult().pageHeight;
    const nextX = Math.max(0, Math.min(pageW - b.bbox.width, this.round1(b.bbox.x + dx)));
    const nextTopY = Math.max(0, Math.min(pageH - b.bbox.height, this.round1(b.bbox.topY + dy)));
    const next: BoundingBox = {
      ...b.bbox,
      x: nextX,
      topY: nextTopY,
      y: this.round1(pageH - (nextTopY + b.bbox.height))
    };
    this.hasPendingEdits.set(true);
    this.updateBlock.emit({ blockId: b.id, patch: { bbox: next, manualBox: true } });
  }

  snapBoxToSafeZoneWidth(b: LayoutBlock) {
    const sz = this.pageResult().safeZone;
    const pageH = this.pageResult().pageHeight;
    const next: BoundingBox = {
      ...b.bbox,
      x: this.round1(sz.left),
      width: this.round1(Math.max(24, sz.right - sz.left)),
      y: this.round1(pageH - (b.bbox.topY + b.bbox.height))
    };
    this.hasPendingEdits.set(true);
    this.updateBlock.emit({ blockId: b.id, patch: { bbox: next, manualBox: true } });
  }

  alignSelectedLeft() {
    const ids = this.selectedIds();
    const list = this.blocks().filter(b => ids.includes(b.id));
    if (list.length < 2) return;
    const targetX = this.round1(Math.min(...list.map(b => b.bbox.x)));
    const pageW = this.pageResult().pageWidth;
    const updates: BlockUpdateEvent[] = list.map(b => {
      const nextW = Math.min(b.bbox.width, Math.max(14, pageW - targetX));
      return {
        blockId: b.id,
        patch: {
          bbox: { ...b.bbox, x: targetX, width: this.round1(nextW) },
          manualBox: true
        }
      };
    });
    this.hasPendingEdits.set(true);
    this.updateBlocks.emit(updates);
  }

  mergeSelected() {
    const ids = this.selectedIds();
    if (ids.length < 2) return;
    this.hasPendingEdits.set(true);
    this.mergeBlocks.emit(ids);
    this.selectedIds.set([ids[0]]);
    this.selectedBlockId.set(ids[0]);
  }

  mergeWithNext(currentId: string, nextId: string) {
    this.hasPendingEdits.set(true);
    this.mergeBlocks.emit([currentId, nextId]);
    this.selectedBlockId.set(currentId);
    this.selectedIds.set([currentId]);
  }

  onToggleIgnore(blockId: string) {
    this.hasPendingEdits.set(true);
    this.toggleIgnoreBlock.emit(blockId);
  }

  onResetBlock(blockId: string) {
    this.hasPendingEdits.set(true);
    this.resetBlock.emit(blockId);
  }

  onToggleDrawBg(b: LayoutBlock, ev: Event) {
    const checked = (ev.target as HTMLInputElement).checked;
    this.hasPendingEdits.set(true);
    this.updateBlock.emit({ blockId: b.id, patch: { drawBoxBg: checked, manualColor: true } });
  }

  onColorChange(b: LayoutBlock, field: 'textColor' | 'bgColor', ev: Event) {
    const hex = (ev.target as HTMLInputElement).value;
    this.applyColorHex(b, field, hex);
  }

  applyColorHex(b: LayoutBlock, field: 'textColor' | 'bgColor', hex: string) {
    const rgb = this.hexToRgb(hex);
    this.hasPendingEdits.set(true);
    if (field === 'bgColor') {
      this.updateBlock.emit({ blockId: b.id, patch: { bgColor: rgb, drawBoxBg: true, manualColor: true } });
    } else {
      this.updateBlock.emit({ blockId: b.id, patch: { textColor: rgb, manualColor: true } });
    }
  }

  rgbToHex(c: RgbColor): string {
    const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
    return `#${toHex(c.r)}${toHex(c.g)}${toHex(c.b)}`;
  }

  private hexToRgb(hex: string): RgbColor {
    const clean = hex.replace('#', '');
    if (clean.length !== 6) return { r: 0, g: 0, b: 0 };
    return {
      r: parseInt(clean.slice(0, 2), 16) / 255,
      g: parseInt(clean.slice(2, 4), 16) / 255,
      b: parseInt(clean.slice(4, 6), 16) / 255
    };
  }

  onAutoBeautifyPage() {
    this.hasPendingEdits.set(false);
    this.autoBeautifyPage.emit(this.pageResult().pageNum);
  }

  onRetypeset() {
    this.hasPendingEdits.set(false);
    this.retypeset.emit();
  }
}
