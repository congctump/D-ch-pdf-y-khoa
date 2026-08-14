import { Injectable, signal, computed, inject } from '@angular/core';
import { GeminiService } from './gemini.service';
import { ToastService } from './toast.service';
import { PdfService } from './pdf.service';
import { DbService } from './db.service';
import { StorageService, TranslatedDoc } from './storage.service';
import { PromptService } from './prompt.service';
import { ImageProcessorService, ExtractedImage } from './image-processor.service';

export type TranslationMode = 'zero_math' | 'zero_svg' | 'normal' | 'bilingual' | 'phase1' | 'phase2';

@Injectable({
  providedIn: 'root'
})
export class TranslationState {
  private geminiService = inject(GeminiService);
  private toastService = inject(ToastService);
  private pdfService = inject(PdfService);
  private dbService = inject(DbService);
  private storageService = inject(StorageService);
  private promptService = inject(PromptService);
  private imageProcessorService = inject(ImageProcessorService);

  readonly MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB
  readonly MAX_FILE_SIZE_HTML = 10 * 1024 * 1024; // 10MB
  readonly MAX_PDF_TOKENS = 120000; // Tăng giới hạn lên 120.000 tokens một lần dịch
  readonly MAX_HTML_TOKENS = 150000; // Tăng giới hạn lên 150.000 tokens một lần dịch

  selectedModel = signal<'gemini-3.6-flash-high' | 'gemini-pro-latest' | 'gemini-flash-latest'>('gemini-3.6-flash-high');
  selectedFile = signal<File | null>(null);
  fileBase64 = signal<string | null>(null);
  mimeType = signal<string>('');
  
  userApiKey = signal<string>(
    typeof localStorage !== 'undefined'
      ? (localStorage.getItem('sila_pdf_translator_user_api_key') ||
         localStorage.getItem('gemini_api_key') ||
         (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('sila_pdf_translator_user_api_key') : '') || '').trim()
      : ''
  );
  userBaseUrl = signal<string>(
    typeof localStorage !== 'undefined'
      ? (localStorage.getItem('sila_pdf_translator_user_base_url') ||
         (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('sila_pdf_translator_user_base_url') : '') || '').trim()
      : ''
  );
  userCustomModel = signal<string>(
    typeof localStorage !== 'undefined'
      ? (localStorage.getItem('sila_pdf_translator_user_custom_model') ||
         (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('sila_pdf_translator_user_custom_model') : '') || '').trim()
      : ''
  );
  openApiKeyModalRequested = signal<boolean>(false);
  mode = signal<TranslationMode>('zero_svg');
  useGoogleSearch = signal<boolean>(false);

  setApiKey(keyVal: string, baseUrlVal = '', customModelVal = '') {
    const trimmedKey = keyVal.trim();
    const trimmedBaseUrl = baseUrlVal.trim();
    const trimmedModel = customModelVal.trim();
    this.userApiKey.set(trimmedKey);
    this.userBaseUrl.set(trimmedBaseUrl);
    this.userCustomModel.set(trimmedModel);
    if (typeof localStorage !== 'undefined') {
      if (trimmedKey) {
        localStorage.setItem('sila_pdf_translator_user_api_key', trimmedKey);
        localStorage.setItem('gemini_api_key', trimmedKey);
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem('sila_pdf_translator_user_api_key', trimmedKey);
        }
      } else {
        localStorage.removeItem('sila_pdf_translator_user_api_key');
        localStorage.removeItem('gemini_api_key');
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.removeItem('sila_pdf_translator_user_api_key');
        }
      }

      if (trimmedBaseUrl) {
        localStorage.setItem('sila_pdf_translator_user_base_url', trimmedBaseUrl);
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem('sila_pdf_translator_user_base_url', trimmedBaseUrl);
        }
      } else {
        localStorage.removeItem('sila_pdf_translator_user_base_url');
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.removeItem('sila_pdf_translator_user_base_url');
        }
      }

      if (trimmedModel) {
        localStorage.setItem('sila_pdf_translator_user_custom_model', trimmedModel);
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem('sila_pdf_translator_user_custom_model', trimmedModel);
        }
      } else {
        localStorage.removeItem('sila_pdf_translator_user_custom_model');
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.removeItem('sila_pdf_translator_user_custom_model');
        }
      }
    }
  }
  
  isProcessing = signal<boolean>(false);
  progressMessage = signal<string>('');
  error = signal<string | null>(null);
  
  resultHtml = signal<string | null>(null);
  tokenCount = signal<number>(0);
  isCountingTokens = signal<boolean>(false);
  
  pdfTotalPages = signal<number>(0);
  pdfStartPage = signal<number>(1);
  pdfEndPage = signal<number>(1);
  croppedFile = signal<File | null>(null);
  pdfHash = signal<string | null>(null);
  htmlExtractedImages = signal<ExtractedImage[]>([]);
  
  elapsedTime = signal<number>(0);
  isLoadedFromHistory = signal<boolean>(false);
  activeHistoryItemId = signal<number | null>(null);
  historyItems = signal<TranslatedDoc[]>([]);
  rawOriginalFileBlob = signal<Blob | null>(null);
  customFileName = signal<string>('');

  effectiveFileName = computed(() => {
    const custom = this.customFileName().trim();
    if (custom) {
      return custom.endsWith('.html') ? custom : `${custom}.html`;
    }
    const file = this.selectedFile();
    const rawName = file?.name ? file.name.replace(/\.[^/.]+$/, "") : 'document';
    const safeName = rawName.replace(/[/\\?%*:|"<>]/g, '_');
    const suffix = this.mode() === 'phase1' 
      ? '_converted' 
      : (this.mode() === 'bilingual' ? '_bilingual_translated' : '_translated');
    let modelLabel = '';
    if (this.selectedModel() === 'gemini-3.6-flash-high') {
      modelLabel = 'Gemini_3.6_Flash_High';
    } else if (this.selectedModel() === 'gemini-pro-latest') {
      modelLabel = 'Gemini_Pro';
    } else if (this.selectedModel() === 'gemini-flash-latest') {
      modelLabel = 'Gemini_Flash';
    }
    return `${safeName}_${modelLabel}${suffix}.html`;
  });

  isPdfUploaded = computed(() => this.mimeType() === 'application/pdf');
  isHtmlUploaded = computed(() => this.mimeType() === 'text/html');
  currentMaxTokens = computed(() => this.mimeType() === 'text/html' ? this.MAX_HTML_TOKENS : this.MAX_PDF_TOKENS);
  hasFile = computed(() => this.selectedFile() !== null);
  hasOriginalFile = computed(() => {
    const file = this.selectedFile();
    if (file && file.size > 0) return true;
    return !!this.rawOriginalFileBlob();
  });
  canProcess = computed(() => this.hasFile() && !this.isProcessing() && !this.isCountingTokens() && this.tokenCount() <= this.currentMaxTokens());
  tokenPercentage = computed(() => Math.min((this.tokenCount() / this.currentMaxTokens()) * 100, 100));
  isTwoPhaseMode = computed(() => this.mode() === 'phase1' || this.mode() === 'phase2');
  
  formattedTime = computed(() => {
    const totalSeconds = this.elapsedTime();
    const m = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
    const s = (totalSeconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  });

  private timerInterval: ReturnType<typeof setInterval> | undefined;

  showToast(type: 'error' | 'info' | 'success', message: string) {
    this.toastService.show(type, message);
  }

  async handlePdfFile(file: File) {
    if (file.type !== 'application/pdf') {
      this.showToast('error', 'Vui lòng tải lên tệp PDF.');
      this.resetFileState();
      return;
    }
    
    if (file.size > this.MAX_FILE_SIZE) {
      this.showToast('error', 'Lỗi: Tệp tải lên vượt quá giới hạn 50MB.');
      this.resetFileState();
      return;
    }

    this.resetPartialState(file);
    this.isCountingTokens.set(true);

    try {
      const pages = await this.pdfService.getPageCount(file);
      this.pdfTotalPages.set(pages);
      this.pdfStartPage.set(1);
      this.pdfEndPage.set(pages);
      await this.processPdfCrop();
    } catch (e) {
      console.error('Error reading PDF:', e);
      this.showToast('error', 'Lỗi khi đọc file PDF.');
      this.isCountingTokens.set(false);
    }
  }

  async processPdfCrop() {
    this.isCountingTokens.set(true);
    this.pdfHash.set(null);
    try {
      const file = this.selectedFile();
      if (!file) return;

      const start = Math.max(1, this.pdfStartPage());
      const end = Math.min(this.pdfTotalPages(), this.pdfEndPage());

      if (start > end) {
        this.showToast('error', 'Trang bắt đầu không được lớn hơn trang kết thúc.');
        this.isCountingTokens.set(false);
        return;
      }

      const result = await this.pdfService.cropPdf(file, start, end, this.pdfTotalPages());
      this.croppedFile.set(result.croppedFile);
      this.fileBase64.set(result.fileBase64);
      
      // Accurately count PDF tokens based on actual page content & layout
      try {
        const tokens = await this.pdfService.countPdfTokens(result.croppedFile);
        this.tokenCount.set(tokens);
        const maxTokens = this.currentMaxTokens();
        if (tokens > maxTokens) {
          this.showToast('info', `Lưu ý: Nội dung ước tính ${tokens.toLocaleString()} tokens (giới hạn ${maxTokens.toLocaleString()} tokens). Nếu file quá lớn có thể cần cắt bớt trang.`);
        }
      } catch {
        await this.checkTokenLimit(result.fileBase64, file.type);
      } finally {
        this.isCountingTokens.set(false);
      }

      // Extract images from the cropped PDF
      try {
        const hash = await this.pdfService.hashFile(result.croppedFile);
        this.pdfHash.set(hash);
        const extractedImages = await this.pdfService.extractImagesFromPDF(result.croppedFile);
        
        // Save images to IndexedDB
        await this.dbService.clearImagesByPdf(hash);
        for (const img of extractedImages) {
           await this.dbService.saveImage(img.id, hash, img.dataUrl);
        }
      } catch (err) {
        console.warn('Lỗi khi trích xuất hình ảnh từ PDF:', err);
      }
    } catch (error) {
      console.error('Error cropping PDF:', error);
      this.showToast('error', 'Lỗi khi cắt PDF.');
      this.isCountingTokens.set(false);
    }
  }

  handleHtmlFile(file: File) {
    this.resetPartialState(file);

    const reader = new FileReader();
    reader.onload = async () => {
      const textContent = reader.result as string;
      const { cleanHtml, extractedImages } = this.imageProcessorService.extractImagesFromHtml(textContent);
      
      const encoder = new TextEncoder();
      const byteLength = encoder.encode(cleanHtml).length;
      
      if (byteLength > this.MAX_FILE_SIZE_HTML) {
        this.showToast('error', 'Lỗi: Tệp HTML (sau khi tách ảnh) vượt quá giới hạn 10MB.');
        this.resetFileState();
        return;
      }
      
      this.htmlExtractedImages.set(extractedImages);
      // store the clean base64 html
      const cleanBase64 = btoa(unescape(encodeURIComponent(cleanHtml)));
      this.fileBase64.set(cleanBase64);
      
      const estimatedTokens = Math.max(1, Math.ceil(cleanHtml.length / 3.8));
      this.tokenCount.set(estimatedTokens);
      this.isCountingTokens.set(false);
    };
    reader.readAsText(file);
  }

  private readFileAsBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = reader.result as string;
        const base64 = res.includes(',') ? res.split(',')[1] : res;
        resolve(base64);
      };
      reader.onerror = (err) => reject(err);
      reader.readAsDataURL(file);
    });
  }

  private resetFileState() {
    this.selectedFile.set(null);
    this.fileBase64.set(null);
    this.rawOriginalFileBlob.set(null);
  }

  private resetPartialState(file: File) {
    this.error.set(null);
    this.selectedFile.set(file);
    this.mimeType.set(file.type);
    this.resultHtml.set(null);
    this.croppedFile.set(null);
    this.pdfTotalPages.set(0);
    this.rawOriginalFileBlob.set(file);
  }

  private async checkTokenLimit(base64String: string, mimeType: string) {
    this.isCountingTokens.set(true);
    try {
      const tokens = await this.geminiService.countTokens(base64String, mimeType);
      this.tokenCount.set(tokens);
      const maxTokens = this.currentMaxTokens();
      if (tokens > maxTokens) {
        this.showToast('info', `Lưu ý: Nội dung ước tính ${tokens.toLocaleString()} tokens (giới hạn ${maxTokens.toLocaleString()} tokens). Nếu file quá lớn có thể cần cắt bớt trang.`);
      }
    } catch (e: unknown) {
      console.warn('Could not count tokens accurately:', e);
      const rawBytes = (base64String.length * 3) / 4;
      const approxTokens = Math.max(1, Math.ceil(rawBytes / 4));
      this.tokenCount.set(approxTokens);
    } finally {
      this.isCountingTokens.set(false);
    }
  }

  async loadPrompt(filename: string): Promise<string> {
    return this.promptService.loadPrompt(filename);
  }

  async processFile() {
    if (!this.canProcess() || !this.fileBase64()) return;

    if (!this.userApiKey() || this.userApiKey().trim() === '') {
      this.showToast('error', 'Vui lòng nhập API Key Gemini cá nhân trước khi dịch.');
      this.openApiKeyModalRequested.set(true);
      return;
    }

    this.isProcessing.set(true);
    this.error.set(null);
    this.resultHtml.set(null);
    this.elapsedTime.set(0);
    
    this.timerInterval = setInterval(() => {
      this.elapsedTime.update(v => v + 1);
    }, 1000);

    try {
      const base64 = this.fileBase64()!;
      const mime = this.mimeType();
      const currentMode = this.mode();
      
      let extractedImages: ExtractedImage[] = [];
      if (this.pdfHash()) {
        try {
          extractedImages = await this.dbService.getImagesByPdf(this.pdfHash()!);
        } catch (e) {
          console.warn('Không thể lấy ảnh từ DB', e);
        }
      }

      if (currentMode === 'zero_math') {
        this.progressMessage.set('Dịch file PDF sang tiếng Việt (Tài liệu khoa học xã hội)...');
        const [instruction, prompt] = await Promise.all([
          this.loadPrompt('system_instructions_zero_math.md'),
          this.loadPrompt('prompt_zero_math.md')
        ]);
        const result = await this.geminiService.translate(base64, mime, prompt, instruction, this.useGoogleSearch(), this.selectedModel(), extractedImages);
        const rawHtml = this.imageProcessorService.extractHtml(result);
        this.resultHtml.set(this.imageProcessorService.postProcessHtml(rawHtml, extractedImages));
      }
      else if (currentMode === 'zero_svg') {
        this.progressMessage.set('Dịch file PDF sang tiếng Việt (Tài liệu khoa học nói chung)...');
        const [instruction, prompt] = await Promise.all([
          this.loadPrompt('system_instructions_zero_svg.md'),
          this.loadPrompt('prompt_zero_svg.md')
        ]);
        const result = await this.geminiService.translate(base64, mime, prompt, instruction, this.useGoogleSearch(), this.selectedModel(), extractedImages);
        const rawHtml = this.imageProcessorService.extractHtml(result);
        this.resultHtml.set(this.imageProcessorService.postProcessHtml(rawHtml, extractedImages));
      }
      else if (currentMode === 'normal') {
        this.progressMessage.set('Dịch file PDF sang tiếng Việt (Tài liệu toán chuyên ngành)...');
        const [instruction, prompt] = await Promise.all([
          this.loadPrompt('system_instructions.md'),
          this.loadPrompt('prompt.md')
        ]);
        const result = await this.geminiService.translate(base64, mime, prompt, instruction, this.useGoogleSearch(), this.selectedModel(), extractedImages);
        const rawHtml = this.imageProcessorService.extractHtml(result);
        this.resultHtml.set(this.imageProcessorService.postProcessHtml(rawHtml, extractedImages));
      }
      else if (currentMode === 'bilingual') {
        this.progressMessage.set('Dịch file sang định dạng Song ngữ Anh - Việt (Bilingual)...');
        const [instruction, prompt] = await Promise.all([
          this.loadPrompt('system_instructions_bilingual.md'),
          this.loadPrompt('prompt_bilingual.md')
        ]);
        const result = await this.geminiService.translate(base64, mime, prompt, instruction, this.useGoogleSearch(), this.selectedModel(), extractedImages);
        const rawHtml = this.imageProcessorService.extractHtml(result);
        this.resultHtml.set(this.imageProcessorService.postProcessHtml(rawHtml, extractedImages));
      }
      else if (currentMode === 'phase1') {
        this.progressMessage.set('Chuyển định dạng PDF sang HTML (English / Giữ nguyên nội dung)...');
        const [instruction, prompt] = await Promise.all([
          this.loadPrompt('system_instructions_phase_1.md'),
          this.loadPrompt('prompt_phase_1.md')
        ]);
        const result = await this.geminiService.translate(base64, mime, prompt, instruction, false, this.selectedModel(), extractedImages);
        const rawHtml = this.imageProcessorService.extractHtml(result);
        this.resultHtml.set(this.imageProcessorService.postProcessHtml(rawHtml, extractedImages));
      }
      else if (currentMode === 'phase2') {
        if (this.selectedFile()?.type !== 'text/html') {
           throw new Error("Phase 2 cần đầu vào là định dạng HTML. Hãy tải file HTML lên.");
        }
        
        this.progressMessage.set('Dịch file HTML sang Tiếng Việt...');
        const [instruction, prompt] = await Promise.all([
          this.loadPrompt('system_instructions_phase_2.md'),
          this.loadPrompt('prompt_phase_2.md')
        ]);
        
        const htmlContent = base64;
        const result = await this.geminiService.translateHtml(htmlContent, prompt, instruction, this.useGoogleSearch(), this.selectedModel(), this.htmlExtractedImages());
        const rawHtml = this.imageProcessorService.extractHtml(result);
        this.resultHtml.set(this.imageProcessorService.postProcessHtml(rawHtml, this.htmlExtractedImages()));
      }

      this.progressMessage.set('Done!');
      if (currentMode === 'phase1') {
        this.showToast('success', 'Quá trình chuyển đổi tài liệu hoàn tất!');
      } else {
        this.showToast('success', 'Quá trình dịch tài liệu hoàn tất!');
      }

      await this.saveToHistory();
      
    } catch (e: unknown) {
      const parsedError = this.geminiService.parseGeminiError(e);
      
      if (parsedError.includes('429') || parsedError.toLowerCase().includes('quota')) {
        this.showToast('error', 'Lỗi: API Key của bạn đã vượt quá giới hạn (Quota exceeded). Vui lòng thử lại sau hoặc sử dụng Key khác.');
      } 
      else if (parsedError.includes('503') || parsedError.toLowerCase().includes('overloaded')) {
        this.showToast('error', 'Lỗi: Máy chủ AI hiện đang bận (Overloaded). Vui lòng thử lại sau.');
      }
      else if (parsedError.toLowerCase().includes('safety') || parsedError.toLowerCase().includes('blocked')) {
        this.showToast('error', 'Lỗi: Tài liệu bị từ chối do vi phạm chính sách an toàn của Google.');
      }
      else if (parsedError.includes('JSON.parse: unexpected character')) {
        this.showToast('error', 'Lỗi: Máy chủ nhận quá nhiều yêu cầu hoặc phản hồi lỗi. Vui lòng thử lại sau vài giây.');
      }
      else {
        this.showToast('error', `Lỗi: ${parsedError}`);
      }
    } finally {
      this.isProcessing.set(false);
      if (this.timerInterval) {
        clearInterval(this.timerInterval);
      }
    }
  }

  async updateCustomFileName(newName: string) {
    let trimmed = newName.trim();
    if (!trimmed) return;
    if (!trimmed.toLowerCase().endsWith('.html')) {
      trimmed = `${trimmed}.html`;
    }
    this.customFileName.set(trimmed);

    const activeId = this.activeHistoryItemId();
    if (activeId) {
      const all = await this.storageService.getAll();
      const currentDoc = all.find(item => item.id === activeId);
      if (currentDoc) {
        currentDoc.customFileName = trimmed;
        await this.storageService.update(currentDoc);
        await this.fetchHistory();
      }
    } else if (this.resultHtml()) {
      await this.saveToHistory();
    }
    this.showToast('success', 'Đã lưu tên tệp HTML thành công.');
  }

  private async saveToHistory() {
    const file = this.selectedFile();
    const content = this.resultHtml();
    const currentMode = this.mode();
    if (file && content) {
      let vietnameseTitle = file.name;
      const h1Match = content.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      if (h1Match) {
        vietnameseTitle = h1Match[1].replace(/<[^>]*>/g, '').trim();
      } else {
        const h2Match = content.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
        if (h2Match) {
          vietnameseTitle = h2Match[1].replace(/<[^>]*>/g, '').trim();
        }
      }
      
      if (!vietnameseTitle || vietnameseTitle.length === 0) {
        vietnameseTitle = file.name;
      } else if (vietnameseTitle.length > 100) {
        vietnameseTitle = vietnameseTitle.substring(0, 97) + '...';
      }

      let fileBlobToSave: Blob | undefined = this.rawOriginalFileBlob() || undefined;
      if (!fileBlobToSave && file && file.size > 0) {
        fileBlobToSave = file;
      }

      const newId = await this.storageService.saveTranslation({
        originalFileName: file?.name || 'tai_lieu_goc',
        customFileName: this.customFileName() || undefined,
        vietnameseTitle: vietnameseTitle,
        mode: currentMode,
        model: this.selectedModel(),
        timestamp: Date.now(),
        content: content,
        pdfHash: this.pdfHash() || undefined,
        originalFileBlob: fileBlobToSave,
        originalFileMimeType: this.mimeType() || undefined
      }).catch(err => {
        console.error('Lỗi khi lưu lịch sử:', err);
        return undefined;
      });

      if (newId) {
        this.activeHistoryItemId.set(newId);
        this.isLoadedFromHistory.set(true);
        await this.fetchHistory();
      }
    }
  }

  cancelTimer() {
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
    }
  }

  resetSession() {
    this.cancelTimer();
    this.selectedFile.set(null);
    this.isLoadedFromHistory.set(false);
    this.activeHistoryItemId.set(null);
    this.selectedModel.set('gemini-3.6-flash-high');
    this.fileBase64.set(null);
    this.rawOriginalFileBlob.set(null);
    this.customFileName.set('');
    this.mimeType.set('');
    this.resultHtml.set(null);
    this.error.set(null);
    this.tokenCount.set(0);
    this.progressMessage.set('');
    this.elapsedTime.set(0);
  }

  async fetchHistory() {
    try {
      const items = await this.storageService.getAll();
      this.historyItems.set(items);
    } catch (err) {
      console.error('Không thể tải lịch sử:', err);
      this.showToast('error', 'Không thể đọc dữ liệu lịch sử dịch.');
    }
  }

  async deleteHistoryItem(id: number) {
    try {
      const itemToDelete = this.historyItems().find(item => item.id === id);
      if (itemToDelete && itemToDelete.pdfHash) {
        try {
          await this.dbService.clearImagesByPdf(itemToDelete.pdfHash);
        } catch (err) {
          console.error('Lỗi khi xóa ảnh của tài liệu:', err);
        }
      }
      await this.storageService.delete(id);
      await this.fetchHistory();
      this.showToast('success', 'Đã xóa bản dịch khỏi lịch sử thành công.');
    } catch (err) {
      console.error('Không thể xóa item:', err);
      this.showToast('error', 'Không thể xóa bản dịch khỏi lịch sử.');
    }
  }

  restoreFromHistory(doc: TranslatedDoc) {
    const isHtml = doc.mode === 'phase2';
    const mime = doc.originalFileMimeType || (isHtml ? 'text/html' : 'application/pdf');
    const dummyFile = new File([], doc.originalFileName, { type: mime });
    
    this.selectedFile.set(dummyFile);
    this.isLoadedFromHistory.set(true);
    this.activeHistoryItemId.set(doc.id || null);
    this.customFileName.set(doc.customFileName || '');
    this.mimeType.set(dummyFile.type);
    this.resultHtml.set(doc.content);
    this.mode.set(doc.mode as TranslationMode);
    this.rawOriginalFileBlob.set(doc.originalFileBlob || null);
    
    if (doc.model === 'gemini-3.6-flash-high' || doc.model === 'gemini-pro-latest' || doc.model === 'gemini-flash-latest') {
      this.selectedModel.set(doc.model as 'gemini-3.6-flash-high' | 'gemini-pro-latest' | 'gemini-flash-latest');
    }
    
    this.tokenCount.set(0);
    this.error.set(null);
    this.progressMessage.set('Đã khôi phục từ lịch sử');
  }

  downloadOriginalFile() {
    const file = this.selectedFile();
    const blob = this.rawOriginalFileBlob();
    const fileName = file?.name || 'tai_lieu_goc.pdf';

    let targetBlob: Blob | null = null;

    if (file && file.size > 0) {
      targetBlob = file;
    } else if (blob) {
      targetBlob = blob;
    }

    if (targetBlob) {
      try {
        const url = URL.createObjectURL(targetBlob);
        const a = document.createElement('a');
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener';
        a.download = fileName.replace(/[/\\?%*:|"<>]/g, '_');
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          if (document.body.contains(a)) {
            document.body.removeChild(a);
          }
          URL.revokeObjectURL(url);
        }, 10000);
      } catch (err) {
        console.error('Lỗi khi tải tệp gốc:', err);
        this.showToast('error', 'Lỗi khi chuẩn bị tệp gốc để tải xuống.');
      }
    } else {
      this.showToast('error', 'Không tìm thấy file gốc để tải về.');
    }
  }
}
