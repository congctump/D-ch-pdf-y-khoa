import { Component, ChangeDetectionStrategy, signal, inject, input, output, ElementRef, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LucideAngularModule, Search, Loader2, X, ExternalLink, Layers } from 'lucide-angular';
import { GeminiService } from './gemini.service';
import { ToastService } from './toast.service';

@Component({
  selector: 'app-search-bar',
  standalone: true,
  imports: [CommonModule, FormsModule, LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="relative w-full md:w-96 lg:w-[500px]">
      <div class="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
        @if (isSearching()) {
          <lucide-icon [img]="Loader2" class="w-4 h-4 text-indigo-500 animate-spin" aria-hidden="true"></lucide-icon>
        } @else if (showCommandMenu()) {
          <lucide-icon [img]="Layers" class="w-4 h-4 text-indigo-600" aria-hidden="true"></lucide-icon>
        } @else {
          <lucide-icon [img]="Search" class="w-4 h-4 text-slate-400" aria-hidden="true"></lucide-icon>
        }
      </div>
      <input 
        type="text" 
        #searchInput
        [disabled]="isSearching() || isProcessing()"
        (input)="onInputChange(searchInput.value)"
        (keydown.enter)="onEnter(searchInput)"
        (keydown.escape)="closeAll(searchInput)"
        aria-label="Tìm kiếm tài liệu trên Google Scholar hoặc gõ lệnh /translate"
        role="combobox"
        [attr.aria-expanded]="(translatedQuery() || showCommandMenu()) ? 'true' : 'false'"
        aria-controls="search-results"
        class="block w-full pl-10 pr-3 py-2 border border-slate-300 rounded-full leading-5 bg-slate-50 placeholder-slate-400 focus:outline-none focus:bg-white focus:ring-1 focus:ring-indigo-500/50 focus:border-indigo-500 sm:text-sm transition-colors disabled:opacity-60 disabled:cursor-not-allowed" 
        placeholder="Gõ /translate để dàn trang PDF, hoặc nhập từ khóa Scholar..."
      >
      
      <span class="sr-only" aria-live="polite">
        {{ isSearching() ? 'Đang dịch từ khóa...' : (translatedQuery() ? 'Đã dịch xong, nhấn Tab để mở kết quả trên Google Scholar' : '') }}
      </span>

      <!-- Slash Command Menu -->
      @if (showCommandMenu()) {
        <div id="command-results" class="absolute top-full right-0 mt-2 w-full bg-white rounded-xl shadow-lg border border-indigo-200 overflow-hidden z-50">
          <div class="px-3 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
            <span class="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Lệnh kỹ năng hệ thống</span>
            <span class="text-[11px] text-slate-400">Nhấn Enter để kích hoạt</span>
          </div>
          <button
            type="button"
            (click)="triggerTranslateCommand(searchInput)"
            class="w-full text-left px-4 py-3 hover:bg-indigo-50 flex items-start gap-3 transition-colors cursor-pointer"
          >
            <div class="p-2 rounded-lg bg-indigo-100 text-indigo-700 shrink-0 mt-0.5">
              <lucide-icon [img]="Layers" class="w-4 h-4"></lucide-icon>
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <span class="font-mono text-xs font-bold text-indigo-700">/translate</span>
                <span class="text-xs font-semibold text-slate-900">Y Khoa &amp; Khoa học + Dàn trang PDF</span>
              </div>
              <p class="text-xs text-slate-600 mt-0.5">
                Khóa Glossary chuẩn Bộ Y tế/WHO, giữ 100% ảnh/sơ đồ/vector gốc, xuất đồng thời PDF có text layer &amp; Bản đọc HTML.
              </p>
            </div>
          </button>
        </div>
      }

      <!-- Search Results Dropdown -->
      @if (translatedQuery()) {
        <div id="search-results" class="absolute top-full right-0 mt-2 w-full bg-white rounded-xl shadow-lg border border-slate-200 overflow-hidden z-50 animate-in slide-in-from-top-2 fade-in duration-200">
          <div class="p-4">
            <div class="flex justify-between items-start mb-2">
              <span class="text-xs font-semibold text-slate-500 uppercase tracking-wider">Từ khóa tiếng Anh:</span>
              <button (click)="closeSearch()" aria-label="Đóng kết quả tìm kiếm" class="text-slate-400 hover:text-slate-600 transition-colors focus:outline-none focus:ring-2 focus:ring-slate-400 rounded-md p-0.5 cursor-pointer">
                <lucide-icon [img]="XIcon" class="w-4 h-4" aria-hidden="true"></lucide-icon>
              </button>
            </div>
            <p class="text-slate-900 font-medium mb-4 break-words">{{ translatedQuery() }}</p>
            <a 
              [href]="'https://scholar.google.com/scholar?q=' + translatedQuery()" 
              target="_blank" 
              rel="noopener noreferrer"
              class="w-full py-2 px-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium flex items-center justify-center gap-2 transition-colors shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 cursor-pointer"
            >
              <span>Mở Google Scholar</span>
              <lucide-icon [img]="ExternalLink" class="w-4 h-4" aria-hidden="true"></lucide-icon>
            </a>
          </div>
        </div>
      }
    </div>
  `
})
export class SearchBarComponent {
  readonly Search = Search;
  readonly Loader2 = Loader2;
  readonly XIcon = X;
  readonly ExternalLink = ExternalLink;
  readonly Layers = Layers;

  @ViewChild('searchInput') searchInputRef?: ElementRef<HTMLInputElement>;

  private geminiService = inject(GeminiService);
  private toastService = inject(ToastService);

  isSearching = signal<boolean>(false);
  isProcessing = input<boolean>(false);
  activateTranslateSkill = output<void>();
  translatedQuery = signal<string>('');
  searchQuery = signal<string>('');
  showCommandMenu = signal<boolean>(false);

  onInputChange(value: string) {
    const trimmed = value.trim().toLowerCase();
    if (trimmed.startsWith('/')) {
      this.translatedQuery.set('');
      this.showCommandMenu.set('/translate'.startsWith(trimmed) || trimmed.startsWith('/translate'));
    } else {
      this.showCommandMenu.set(false);
    }
  }

  onEnter(inputEl: HTMLInputElement) {
    const val = inputEl.value.trim();
    const lower = val.toLowerCase();
    if (lower === '/translate' || (this.showCommandMenu() && lower.startsWith('/'))) {
      this.triggerTranslateCommand(inputEl);
      return;
    }
    this.onSearch(val);
  }

  triggerTranslateCommand(inputEl?: HTMLInputElement) {
    this.showCommandMenu.set(false);
    this.translatedQuery.set('');
    this.searchQuery.set('');
    if (inputEl) {
      inputEl.value = '';
    }
    this.activateTranslateSkill.emit();
  }

  closeAll(inputEl?: HTMLInputElement) {
    this.showCommandMenu.set(false);
    this.closeSearch();
    if (inputEl && inputEl.value.trim().startsWith('/')) {
      inputEl.value = '';
    }
  }

  async onSearch(query: string) {
    if (!query.trim() || this.isSearching()) return;

    this.searchQuery.set(query);
    this.isSearching.set(true);
    this.translatedQuery.set('');

    try {
      const result = await this.geminiService.translateSearchQuery(query);
      this.translatedQuery.set(result);
    } catch (e: unknown) {
      const parsedError = this.geminiService.parseGeminiError(e);

      if (parsedError.includes('429') || parsedError.toLowerCase().includes('quota')) {
        this.toastService.show('error', 'Lỗi: API Key của bạn đã vượt quá giới hạn (Quota exceeded). Vui lòng thử lại sau hoặc sử dụng Key khác.');
      } 
      else if (parsedError.includes('503') || parsedError.toLowerCase().includes('overloaded')) {
        this.toastService.show('error', 'Lỗi: Máy chủ AI hiện đang bận (Overloaded). Vui lòng thử lại sau.');
      }
      else if (parsedError.toLowerCase().includes('safety') || parsedError.toLowerCase().includes('blocked')) {
        this.toastService.show('error', 'Lỗi: Yêu cầu dịch từ khóa bị từ chối do vi phạm chính sách an toàn của Google.');
      }
      else if (parsedError.includes('JSON.parse: unexpected character')) {
        this.toastService.show('error', 'Lỗi: Máy chủ nhận quá nhiều yêu cầu hoặc phản hồi lỗi. Vui lòng thử lại sau vài giây.');
      }
      else {
        this.toastService.show('error', `Lỗi dịch từ khóa: ${parsedError}`);
      }
    } finally {
      this.isSearching.set(false);
    }
  }

  closeSearch() {
    this.translatedQuery.set('');
    this.searchQuery.set('');
  }
}
