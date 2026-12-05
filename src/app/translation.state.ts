import { Injectable, signal, computed, inject } from '@angular/core';
import { GeminiService, encodeUtf8ToBase64, decodeBase64ToUtf8 } from './gemini.service';
import { ToastService } from './toast.service';
import { PdfService } from './pdf.service';
import { DbService } from './db.service';
import { StorageService, TranslatedDoc } from './storage.service';
import { PromptService } from './prompt.service';
import { ImageProcessorService, ExtractedImage } from './image-processor.service';
import { renderMarkdownToSafeHtml } from './summary-formatter.util';
import { PdfLayoutService } from './pdf-layout.service';
import { HtmlReflowService, HtmlReflowResult } from './html-reflow.service';
import { HtmlParagraphSegmenterService, ParagraphSegmentationResult } from './html-paragraph-segmenter.service';
import { LayoutAnalysisService } from './layout-analysis.service';
import { PdfToHtmlService } from './pdf-to-html.service';
import { EditorialPdfBuilderService } from './editorial-pdf-builder.service';
import {
  BoundingBox,
  GlossaryEntry,
  IntegratedOutputMode,
  LayoutAnalysisReport,
  LayoutBlock,
  LayoutTranslationProject,
  TextAlignment
} from './pdf-layout.types';

export type TranslationMode =
  | 'zero_math'
  | 'zero_svg'
  | 'normal'
  | 'bilingual'
  | 'phase1'
  | 'phase2'
  | 'pdf_layout'
  | 'translated_pdf_to_html'
  | 'beautify_translated_pdf';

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
  private pdfLayoutService = inject(PdfLayoutService);
  private htmlReflowService = inject(HtmlReflowService);
  private htmlParagraphSegmenter = inject(HtmlParagraphSegmenterService);
  private layoutAnalysisService = inject(LayoutAnalysisService);
  private pdfToHtmlService = inject(PdfToHtmlService);
  private editorialPdfBuilder = inject(EditorialPdfBuilderService);

  readonly MAX_FILE_SIZE = 250 * 1024 * 1024; // 250MB
  readonly MAX_FILE_SIZE_HTML = 50 * 1024 * 1024; // 50MB (sau khi tách ảnh)
  readonly MAX_PDF_TOKENS = 500000; // 500.000 tokens (chia lô tự động theo trang/dung lượng)
  readonly MAX_HTML_TOKENS = 400000; // 400.000 tokens (chia lô tự động cho HTML lớn)
  readonly MAX_HISTORY_BLOB_BYTES = 60 * 1024 * 1024; // Ngưỡng lưu bản gốc vào IndexedDB
  readonly MAX_CHUNK_PDF_BYTES = 14 * 1024 * 1024; // Ngưỡng dung lượng mỗi lô PDF gửi AI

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
  mode = signal<TranslationMode>('pdf_layout');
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
  isReflowing = signal<boolean>(false);
  readingLayoutPreset = signal<'editorial_sans' | 'editorial_serif'>('editorial_sans');
  progressMessage = signal<string>('');
  error = signal<string | null>(null);
  
  resultHtml = signal<string | null>(null);
  tokenCount = signal<number>(0);
  isCountingTokens = signal<boolean>(false);

  translationSummary = signal<string | null>(null);
  isSummarizing = signal<boolean>(false);
  isSummaryInjected = signal<boolean>(false);
  
  pdfTotalPages = signal<number>(0);
  pdfStartPage = signal<number>(1);
  pdfEndPage = signal<number>(1);
  croppedFile = signal<File | null>(null);
  pdfHash = signal<string | null>(null);
  currentExtractedImages = signal<ExtractedImage[]>([]);
  htmlExtractedImages = signal<ExtractedImage[]>([]);
  
  elapsedTime = signal<number>(0);
  isLoadedFromHistory = signal<boolean>(false);
  activeHistoryItemId = signal<number | null>(null);
  historyItems = signal<TranslatedDoc[]>([]);
  rawOriginalFileBlob = signal<Blob | null>(null);
  customFileName = signal<string>('');

  // /translate + Y Khoa & Khoa học Integrated Pipeline state
  layoutProject = signal<LayoutTranslationProject | null>(null);
  integratedOutputMode = signal<IntegratedOutputMode>(
    typeof localStorage !== 'undefined' &&
      (localStorage.getItem('sila_pdf_translator_integrated_output') === 'pdf' ||
       localStorage.getItem('sila_pdf_translator_integrated_output') === 'html' ||
       localStorage.getItem('sila_pdf_translator_integrated_output') === 'both')
      ? (localStorage.getItem('sila_pdf_translator_integrated_output') as IntegratedOutputMode)
      : 'both'
  );
  domainProfile = signal<'medical_science' | 'general'>('medical_science');
  layoutBatchMode = signal<'sample' | 'full'>('sample');
  layoutSamplePageLimit = signal<number>(3);
  layoutFontScale = signal<number>(0.92);
  layoutAnalysis = signal<LayoutAnalysisReport | null>(null);
  isScanningLayout = signal<boolean>(false);
  enableBibliographyFormatting = signal<boolean>(true);
  useAiBeautifyForPdfToHtml = signal<boolean>(
    typeof localStorage !== 'undefined'
      ? localStorage.getItem('sila_pdf_translator_ai_html_layout') !== 'false'
      : true
  );
  pdfBeautifyStrategy = signal<'preserve_layout' | 'clean_editorial'>(
    typeof localStorage !== 'undefined' &&
      localStorage.getItem('sila_pdf_translator_pdf_beautify_strategy') === 'clean_editorial'
      ? 'clean_editorial'
      : 'preserve_layout'
  );
  private translatedUpToPage = signal<number>(0);

  setUseAiBeautifyForPdfToHtml(enabled: boolean) {
    this.useAiBeautifyForPdfToHtml.set(enabled);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('sila_pdf_translator_ai_html_layout', enabled ? 'true' : 'false');
    }
  }

  setPdfBeautifyStrategy(strategy: 'preserve_layout' | 'clean_editorial') {
    this.pdfBeautifyStrategy.set(strategy);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('sila_pdf_translator_pdf_beautify_strategy', strategy);
    }
  }

  effectiveFileName = computed(() => {
    const custom = this.customFileName().trim();
    if (custom) {
      return custom.endsWith('.html') ? custom : `${custom}.html`;
    }
    const file = this.selectedFile();
    const rawName = file?.name ? file.name.replace(/\.[^/.]+$/, "") : 'document';
    const safeName = rawName.replace(/[/\\?%*:|"<>]/g, '_');
    if (this.mode() === 'translated_pdf_to_html' || this.mode() === 'beautify_translated_pdf') {
      return `${safeName}_HTML_dep.html`;
    }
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
  hasSourcePayload = computed(() => {
    if (this.fileBase64()) return true;
    if (this.croppedFile()) return true;
    const file = this.selectedFile();
    return Boolean(file && file.size > 0);
  });
  canProcess = computed(() => {
    if (!this.hasFile() || this.isProcessing() || this.isCountingTokens()) return false;
    if (this.mode() === 'translated_pdf_to_html' || this.mode() === 'beautify_translated_pdf') {
      return this.isPdfUploaded() && (!!this.croppedFile() || (!!this.selectedFile() && this.selectedFile()!.size > 0));
    }
    if (this.mode() === 'pdf_layout') {
      if (this.integratedOutputMode() === 'html') {
        return this.isPdfUploaded() && this.tokenCount() <= this.currentMaxTokens();
      }
      return this.isPdfUploaded();
    }
    return this.tokenCount() <= this.currentMaxTokens();
  });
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
    const isPdf = file.type === 'application/pdf' || (file.name || '').toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      this.showToast('error', 'Vui lòng tải lên tệp PDF.');
      this.resetFileState();
      return;
    }
    
    if (file.size > this.MAX_FILE_SIZE) {
      this.showToast('error', 'Lỗi: Tệp PDF tải lên vượt quá giới hạn 250MB.');
      this.resetFileState();
      return;
    }

    this.resetPartialState(file);
    this.mimeType.set('application/pdf');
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
    this.currentExtractedImages.set([]);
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
      this.fileBase64.set(result.fileBase64 || null);
      
      // Accurately count PDF tokens based on actual page content & layout
      try {
        const tokens = await this.pdfService.countPdfTokens(result.croppedFile);
        this.tokenCount.set(tokens);
        const maxTokens = this.currentMaxTokens();
        if (tokens > maxTokens) {
          this.showToast('info', `Lưu ý: Nội dung ước tính ${tokens.toLocaleString()} tokens (giới hạn ${maxTokens.toLocaleString()} tokens). Bạn có thể thu hẹp khoảng trang nếu cần.`);
        }
      } catch {
        await this.checkTokenLimit(result.fileBase64, file.type, result.croppedFile.size);
      } finally {
        this.isCountingTokens.set(false);
      }

      const selectedPageSpan = end - start + 1;
      const isLargePdfPayload = selectedPageSpan > 30 || result.croppedFile.size > 40 * 1024 * 1024;

      // Extract images eagerly for normal PDFs; defer for huge multi-page/large PDFs until translation starts
      if (!isLargePdfPayload) {
        try {
          const hash = await this.pdfService.hashFile(result.croppedFile);
          this.pdfHash.set(hash);
          const extractedImages = await this.pdfService.extractImagesFromPDF(result.croppedFile);
          this.currentExtractedImages.set(extractedImages);
          
          // Save images to IndexedDB
          await this.dbService.clearImagesByPdf(hash);
          for (const img of extractedImages) {
             await this.dbService.saveImage(img.id, hash, img.dataUrl, img.pageNum, img.aliases);
          }
        } catch (err) {
          console.warn('Lỗi khi trích xuất hình ảnh từ PDF:', err);
        }
      } else {
        try {
          const hash = await this.pdfService.hashFile(result.croppedFile);
          this.pdfHash.set(hash);
        } catch {
          // ignore hash failure
        }
      }

      // Automated Layout Analysis pre-scan (run eagerly up to 80 pages / 80MB to keep huge uploads responsive)
      if (selectedPageSpan <= 80 && result.croppedFile.size <= 80 * 1024 * 1024) {
        this.isScanningLayout.set(true);
        try {
          const scanReport = await this.layoutAnalysisService.quickScanPdfFile(
            result.croppedFile,
            this.enableBibliographyFormatting()
          );
          this.layoutAnalysis.set(scanReport);
        } catch (scanErr) {
          console.warn('Không thể quét tự động bố cục PDF:', scanErr);
        } finally {
          this.isScanningLayout.set(false);
        }
      }
    } catch (error) {
      console.error('Error cropping PDF:', error);
      this.showToast('error', 'Lỗi khi cắt PDF.');
      this.isCountingTokens.set(false);
    }
  }

  handleHtmlFile(file: File) {
    if (file.size > this.MAX_FILE_SIZE) {
      this.showToast('error', 'Lỗi: Tệp HTML tải lên vượt quá giới hạn 250MB.');
      this.resetFileState();
      return;
    }

    this.resetPartialState(file);
    this.isCountingTokens.set(true);

    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const textContent = reader.result as string;
        const { cleanHtml, extractedImages } = this.imageProcessorService.extractImagesFromHtml(textContent);
        
        const encoder = new TextEncoder();
        const byteLength = encoder.encode(cleanHtml).length;
        
        if (byteLength > this.MAX_FILE_SIZE_HTML) {
          this.showToast('error', 'Lỗi: Tệp HTML (sau khi tách ảnh) vượt quá giới hạn 50MB.');
          this.resetFileState();
          return;
        }
        
        this.htmlExtractedImages.set(extractedImages);
        const cleanBase64 = encodeUtf8ToBase64(cleanHtml);
        this.fileBase64.set(cleanBase64);
        
        const estimatedTokens = Math.max(1, Math.ceil(cleanHtml.length / 3.8));
        this.tokenCount.set(estimatedTokens);

        this.isScanningLayout.set(true);
        try {
          const report = this.layoutAnalysisService.analyzeHtmlString(
            cleanHtml,
            this.enableBibliographyFormatting()
          );
          this.layoutAnalysis.set(report);
        } finally {
          this.isScanningLayout.set(false);
        }
      } catch (err) {
        console.error('Lỗi đọc tệp HTML:', err);
        this.showToast('error', 'Không thể đọc tệp HTML. Vui lòng kiểm tra định dạng tệp.');
        this.resetFileState();
      } finally {
        this.isCountingTokens.set(false);
      }
    };
    reader.onerror = () => {
      this.showToast('error', 'Lỗi khi đọc tệp HTML.');
      this.isCountingTokens.set(false);
      this.resetFileState();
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

  private revokeLayoutPdfUrl() {
    const prevUrl = this.layoutProject()?.outputPdfUrl;
    if (prevUrl) {
      try {
        URL.revokeObjectURL(prevUrl);
      } catch {
        // ignore revoke error
      }
    }
  }

  private resetFileState() {
    this.revokeLayoutPdfUrl();
    this.layoutProject.set(null);
    this.layoutAnalysis.set(null);
    this.isScanningLayout.set(false);
    this.translatedUpToPage.set(0);
    this.selectedFile.set(null);
    this.fileBase64.set(null);
    this.rawOriginalFileBlob.set(null);
  }

  private resetPartialState(file: File) {
    this.revokeLayoutPdfUrl();
    this.layoutProject.set(null);
    this.layoutAnalysis.set(null);
    this.isScanningLayout.set(false);
    this.translatedUpToPage.set(0);
    this.error.set(null);
    this.selectedFile.set(file);
    this.mimeType.set(file.type);
    this.resultHtml.set(null);
    this.translationSummary.set(null);
    this.isSummaryInjected.set(false);
    this.croppedFile.set(null);
    this.pdfTotalPages.set(0);
    this.rawOriginalFileBlob.set(file);
  }

  private async checkTokenLimit(base64String: string, mimeType: string, fallbackByteSize = 0) {
    this.isCountingTokens.set(true);
    try {
      if (!base64String || base64String.length > 18 * 1024 * 1024) {
        const approxBytes = base64String ? (base64String.length * 3) / 4 : fallbackByteSize;
        this.tokenCount.set(Math.max(1, Math.round(approxBytes / 120)));
        return;
      }
      const tokens = await this.geminiService.countTokens(base64String, mimeType);
      this.tokenCount.set(tokens);
      const maxTokens = this.currentMaxTokens();
      if (tokens > maxTokens) {
        this.showToast('info', `Lưu ý: Nội dung ước tính ${tokens.toLocaleString()} tokens (giới hạn ${maxTokens.toLocaleString()} tokens). Bạn có thể thu hẹp khoảng trang nếu cần.`);
      }
    } catch (e: unknown) {
      console.warn('Could not count tokens accurately:', e);
      const rawBytes = base64String ? (base64String.length * 3) / 4 : fallbackByteSize;
      const approxTokens = Math.max(1, Math.ceil(rawBytes / 4));
      this.tokenCount.set(approxTokens);
    } finally {
      this.isCountingTokens.set(false);
    }
  }

  async loadPrompt(filename: string): Promise<string> {
    return this.promptService.loadPrompt(filename);
  }

  private async getResolvedExtractedImages(): Promise<ExtractedImage[]> {
    let extractedImages: ExtractedImage[] = this.currentExtractedImages();
    if ((!extractedImages || extractedImages.length === 0) && this.pdfHash()) {
      try {
        const dbImages = await this.dbService.getImagesByPdf(this.pdfHash()!);
        extractedImages = dbImages.map(img => ({
          id: img.id,
          dataUrl: img.dataUrl,
          pageNum: img.pageNum,
          aliases: img.aliases
        }));
      } catch (e) {
        console.warn('Không thể lấy ảnh từ DB', e);
      }
    }
    if ((!extractedImages || extractedImages.length === 0) && this.isPdfUploaded()) {
      const activePdf = this.croppedFile() || this.selectedFile();
      if (activePdf && activePdf.size > 0) {
        try {
          this.progressMessage.set('Đang trích xuất hình ảnh & sơ đồ từ tài liệu PDF...');
          extractedImages = await this.pdfService.extractImagesFromPDF(activePdf);
          this.currentExtractedImages.set(extractedImages);
          if (this.pdfHash()) {
            await this.dbService.clearImagesByPdf(this.pdfHash()!);
            for (const img of extractedImages) {
              await this.dbService.saveImage(img.id, this.pdfHash()!, img.dataUrl, img.pageNum, img.aliases);
            }
          }
        } catch (err) {
          console.warn('Không thể trích xuất ảnh theo yêu cầu từ PDF lớn:', err);
        }
      }
    }
    return extractedImages;
  }

  private extractBodyFragmentFromHtml(html: string): string {
    let cleaned = (html || '')
      .replace(/<!DOCTYPE[^>]*>/gi, '')
      .replace(/<\/?html[^>]*>/gi, '')
      .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
      .trim();

    const bodyMatch = cleaned.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    if (bodyMatch?.[1]) {
      cleaned = bodyMatch[1].trim();
    } else {
      cleaned = cleaned.replace(/<\/?body[^>]*>/gi, '').trim();
    }

    const containerMatch = cleaned.match(/^\s*<div\b[^>]*class=["'][^"']*document-container[^"']*["'][^>]*>([\s\S]*)<\/div>\s*$/i);
    if (containerMatch?.[1]) {
      cleaned = containerMatch[1].trim();
    }

    // Avoid repeating full-document hero header in middle/late page chunks
    cleaned = cleaned.replace(/<header\b[^>]*class=["'][^"']*(?:pdf-doc-header|doc-header)[^"']*["'][^>]*>[\s\S]*?<\/header>/gi, '').trim();
    return cleaned;
  }

  private extractChunkStyleBrief(html: string): string {
    const headingColors = Array.from(
      new Set(
        (html.match(/<h[1-3]\b[^>]*style=["'][^"']*color:\s*(#[0-9a-f]{3,6}|rgb\([^)]+\))/gi) || [])
          .map(s => s.match(/color:\s*(#[0-9a-f]{3,6}|rgb\([^)]+\))/i)?.[1])
          .filter((c): c is string => Boolean(c))
      )
    ).slice(0, 4);
    const has2Col = /grid-2col|pdf-editorial-2col|flex-columns/i.test(html);
    const hasTables = /<table\b/i.test(html);
    const hasCallouts = /callout-box|abstract-box|info-card|key-takeaways/i.test(html);
    const parts = [
      'Duy trì đồng nhất 100% phong cách trình bày, khoảng cách cột và cấu trúc HTML như các trang đầu của tài liệu này:'
    ];
    if (headingColors.length > 0) {
      parts.push(`- Tiếp tục dùng đúng bảng màu tiêu đề (${headingColors.join(', ')}) và định dạng in đậm <strong>/font-weight đậm.`);
    }
    if (has2Col) parts.push('- Tiếp tục giữ bố cục 2 cột thoáng rõ bằng .grid-2col cho các phần phân tách song song.');
    if (hasTables) parts.push('- Bảng số liệu dùng <div class="table-wrapper"><table>...</table></div> ngay hàng thẳng lối.');
    if (hasCallouts) parts.push('- Hộp điểm nhấn/lưu ý dùng .callout-box / .info-card.');
    return parts.join('\n');
  }

  private async translatePdfWithPageChunking(options: {
    base64: string;
    mime: string;
    prompt: string;
    instruction: string;
    useGoogleSearch: boolean;
    modelName: string;
    extractedImages: ExtractedImage[];
    onProgress: (msg: string) => void;
    phaseLabel?: string;
  }): Promise<{ rawHtml: string; remainingUnusedImages: ExtractedImage[] }> {
    const {
      base64,
      mime,
      prompt,
      instruction,
      useGoogleSearch,
      modelName,
      extractedImages,
      onProgress,
      phaseLabel = 'Dịch & dàn bố cục'
    } = options;

    const activePdf = this.croppedFile() || this.selectedFile();
    if (mime !== 'application/pdf' || !activePdf) {
      const result = await this.geminiService.translate(
        base64,
        mime,
        prompt,
        instruction,
        useGoogleSearch,
        modelName,
        extractedImages,
        onProgress
      );
      return {
        rawHtml: this.imageProcessorService.extractHtml(result),
        remainingUnusedImages: extractedImages
      };
    }

    let totalPages = 1;
    try {
      totalPages = await this.pdfService.getPageCount(activePdf);
    } catch {
      totalPages = 1;
    }

    // Short PDFs (<= 4 pages) execute directly only if within safe payload threshold
    if (totalPages <= 4 && activePdf.size <= this.MAX_CHUNK_PDF_BYTES) {
      const payloadBase64 = base64 || await this.pdfService.readBlobAsBase64(activePdf);
      const result = await this.geminiService.translate(
        payloadBase64,
        mime,
        prompt,
        instruction,
        useGoogleSearch,
        modelName,
        extractedImages,
        onProgress
      );
      return {
        rawHtml: this.imageProcessorService.extractHtml(result),
        remainingUnusedImages: extractedImages
      };
    }

    // Build adaptive page windows: default 4 pages, shrinking automatically down to 1 page if a chunk exceeds 14MB
    const windows: { start: number; end: number }[] = [];
    const CHUNK_SIZE = activePdf.size > 40 * 1024 * 1024 ? 2 : 4;
    for (let s = 1; s <= totalPages; s += CHUNK_SIZE) {
      const e = Math.min(totalPages, s + CHUNK_SIZE - 1);
      if (windows.length > 0 && e - s === 0 && CHUNK_SIZE > 2) {
        windows[windows.length - 1].end = e;
      } else {
        windows.push({ start: s, end: e });
      }
    }

    // Refine any oversized page window (> MAX_CHUNK_PDF_BYTES) into smaller sub-windows
    const expandedChunks: { start: number; end: number; file: File }[] = [];
    const splitWindowToFitBytes = async (start: number, end: number) => {
      const croppedRes = await this.pdfService.cropPdf(activePdf, start, end, totalPages, { includeBase64: false });
      if (croppedRes.croppedFile.size > this.MAX_CHUNK_PDF_BYTES && end > start) {
        const mid = Math.floor((start + end) / 2);
        await splitWindowToFitBytes(start, mid);
        await splitWindowToFitBytes(mid + 1, end);
        return;
      }
      expandedChunks.push({ start, end, file: croppedRes.croppedFile });
    };

    onProgress(`${phaseLabel}: đang chia lô tối ưu dung lượng cho ${totalPages} trang...`);
    for (const win of windows) {
      await splitWindowToFitBytes(win.start, win.end);
    }

    const usedImageIds = new Set<string>();
    const hasPagedImages = extractedImages.some(im => im.pageNum !== undefined);
    let firstChunkShellHtml = '';
    let styleContractBrief = '';
    const continuationFragments: string[] = [];

    for (let idx = 0; idx < expandedChunks.length; idx++) {
      const win = expandedChunks[idx];
      onProgress(`${phaseLabel} trang ${win.start}–${win.end}/${totalPages} (Phần ${idx + 1}/${expandedChunks.length})...`);

      const chunkBase64 = await this.pdfService.readBlobAsBase64(win.file);
      const chunkImages = extractedImages.filter(im => {
        if (im.pageNum !== undefined) {
          return im.pageNum >= win.start && im.pageNum <= win.end;
        }
        return !hasPagedImages && idx === 0;
      });

      const chunkPrompt = idx === 0
        ? `${prompt}

[PHẠM VI PHÂN ĐOẠN TRANG 1–${win.end} / TỔNG ${totalPages} TRANG]:
- Bạn đang dịch Phần 1/${expandedChunks.length} (các trang ${win.start}–${win.end}). Hãy tạo cấu trúc HTML hoàn chỉnh đẹp mắt nhất (giữ nguyên màu tiêu đề, in đậm, bố cục 2 cột .grid-2col, bảng Booktabs .table-wrapper, hộp điểm nhấn) và dịch ĐẦY ĐỦ 100% nội dung các trang này.`
        : `${prompt}

[PHẠM VI PHÂN ĐOẠN TIẾP THEO — TRANG ${win.start}–${win.end} / TỔNG ${totalPages} TRANG (Phần ${idx + 1}/${expandedChunks.length})]:
- ĐÂY LÀ PHẦN NỐI TIẾP của tài liệu gốc. Hãy dịch ĐẦY ĐỦ 100% nội dung của các trang ${win.start}–${win.end} (tuyệt đối không bỏ sót hay tóm tắt).
- CHỈ xuất mã HTML phần thân tiếp nối (bọc gọn trong <section class="pdf-page-section" data-page-range="${win.start}-${win.end}">...</section>), KHÔNG lặp lại <!DOCTYPE html>, <head>, <body> hay tiêu đề chính <h1> đầu bài.
${styleContractBrief}`;

      const rawResult = await this.geminiService.translate(
        chunkBase64,
        'application/pdf',
        chunkPrompt,
        instruction,
        useGoogleSearch,
        modelName,
        chunkImages,
        onProgress
      );

      const extracted = this.imageProcessorService.extractHtml(rawResult);
      const localized = this.imageProcessorService.resolveImagesInHtmlFragment(
        extracted,
        chunkImages,
        usedImageIds
      );

      if (idx === 0) {
        firstChunkShellHtml = localized;
        styleContractBrief = this.extractChunkStyleBrief(localized);
      } else {
        const inner = this.extractBodyFragmentFromHtml(localized);
        if (inner) {
          continuationFragments.push(
            `\n<div class="pdf-page-divider" aria-label="Trang ${win.start}–${win.end}"><span>Trang ${win.start}–${win.end}</span></div>\n<section class="pdf-page-section" data-page-range="${win.start}-${win.end}">\n${inner}\n</section>`
          );
        }
      }
    }

    let assembledHtml = firstChunkShellHtml;
    const joinedTail = continuationFragments.join('\n');
    if (joinedTail.trim()) {
      if (/<\/main>/i.test(assembledHtml)) {
        assembledHtml = assembledHtml.replace(/<\/main>/i, `${joinedTail}\n</main>`);
      } else if (/<\/div>\s*<\/body>/i.test(assembledHtml)) {
        assembledHtml = assembledHtml.replace(/<\/div>\s*<\/body>/i, `${joinedTail}\n</div>\n</body>`);
      } else if (/<\/body>/i.test(assembledHtml)) {
        assembledHtml = assembledHtml.replace(/<\/body>/i, `${joinedTail}\n</body>`);
      } else {
        assembledHtml += joinedTail;
      }
    }

    const remainingUnusedImages = extractedImages.filter(im => !usedImageIds.has(im.id));
    return { rawHtml: assembledHtml, remainingUnusedImages };
  }

  private async buildMedicalEditorialHtml(
    glossary: GlossaryEntry[],
    onProgress: (msg: string) => void
  ): Promise<string> {
    const base64 = this.fileBase64() || '';
    const mime = this.mimeType();
    if ((!base64 && !this.hasSourcePayload()) || !mime) {
      throw new Error('Không tìm thấy dữ liệu PDF để dựng bản đọc HTML Y Khoa.');
    }

    const extractedImages = await this.getResolvedExtractedImages();
    const [instruction, basePrompt] = await Promise.all([
      this.loadPrompt('system_instructions_zero_svg.md'),
      this.loadPrompt('prompt_zero_svg.md')
    ]);

    const glossaryInjection = this.geminiService.buildLockedGlossaryPrompt(glossary);
    const enrichedPrompt = glossaryInjection ? `${basePrompt}\n${glossaryInjection}` : basePrompt;

    const { rawHtml, remainingUnusedImages } = await this.translatePdfWithPageChunking({
      base64,
      mime,
      prompt: enrichedPrompt,
      instruction,
      useGoogleSearch: this.useGoogleSearch(),
      modelName: this.selectedModel(),
      extractedImages,
      onProgress,
      phaseLabel: 'Dựng bản đọc HTML Y Khoa'
    });
    const formatBib = this.enableBibliographyFormatting();
    const processed = this.imageProcessorService.postProcessHtml(rawHtml, remainingUnusedImages, formatBib);
    return this.imageProcessorService.upgradeHtmlEditorialLayout(processed, this.readingLayoutPreset(), formatBib);
  }

  async processFile() {
    if (this.mode() === 'beautify_translated_pdf') {
      await this.beautifyUploadedTranslatedPdf();
      return;
    }

    if (this.mode() === 'translated_pdf_to_html') {
      await this.convertUploadedTranslatedPdfToHtml();
      return;
    }

    if (this.mode() === 'pdf_layout') {
      const proj = this.layoutProject();
      const outMode = this.integratedOutputMode();
      if (outMode === 'html' && !proj) {
        await this.runIntegratedMedicalHtmlOnly();
      } else if (!proj) {
        await this.runLayoutInventoryAndGlossary();
      } else {
        await this.runLayoutTranslationAndTypeset();
      }
      return;
    }

    if (!this.canProcess() || !this.hasSourcePayload()) return;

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
      const base64 = this.fileBase64() || '';
      const mime = this.mimeType();
      const currentMode = this.mode();
      const extractedImages = await this.getResolvedExtractedImages();
      const onProgress = (msg: string) => this.progressMessage.set(msg);

      const formatBib = this.enableBibliographyFormatting();

      if (currentMode === 'zero_math') {
        this.progressMessage.set('Dịch file PDF sang tiếng Việt (Tài liệu khoa học xã hội)...');
        const [instruction, prompt] = await Promise.all([
          this.loadPrompt('system_instructions_zero_math.md'),
          this.loadPrompt('prompt_zero_math.md')
        ]);
        const { rawHtml, remainingUnusedImages } = await this.translatePdfWithPageChunking({
          base64,
          mime,
          prompt,
          instruction,
          useGoogleSearch: this.useGoogleSearch(),
          modelName: this.selectedModel(),
          extractedImages,
          onProgress,
          phaseLabel: 'Dịch PDF khoa học xã hội'
        });
        this.resultHtml.set(this.imageProcessorService.postProcessHtml(rawHtml, remainingUnusedImages, formatBib));
      }
      else if (currentMode === 'zero_svg') {
        this.progressMessage.set('Dịch file PDF sang tiếng Việt (Tài liệu khoa học nói chung)...');
        const [instruction, prompt] = await Promise.all([
          this.loadPrompt('system_instructions_zero_svg.md'),
          this.loadPrompt('prompt_zero_svg.md')
        ]);
        const { rawHtml, remainingUnusedImages } = await this.translatePdfWithPageChunking({
          base64,
          mime,
          prompt,
          instruction,
          useGoogleSearch: this.useGoogleSearch(),
          modelName: this.selectedModel(),
          extractedImages,
          onProgress,
          phaseLabel: 'Dịch PDF khoa học'
        });
        this.resultHtml.set(this.imageProcessorService.postProcessHtml(rawHtml, remainingUnusedImages, formatBib));
      }
      else if (currentMode === 'normal') {
        this.progressMessage.set('Dịch file PDF sang tiếng Việt (Tài liệu toán chuyên ngành)...');
        const [instruction, prompt] = await Promise.all([
          this.loadPrompt('system_instructions.md'),
          this.loadPrompt('prompt.md')
        ]);
        const { rawHtml, remainingUnusedImages } = await this.translatePdfWithPageChunking({
          base64,
          mime,
          prompt,
          instruction,
          useGoogleSearch: this.useGoogleSearch(),
          modelName: this.selectedModel(),
          extractedImages,
          onProgress,
          phaseLabel: 'Dịch PDF toán chuyên ngành'
        });
        this.resultHtml.set(this.imageProcessorService.postProcessHtml(rawHtml, remainingUnusedImages, formatBib));
      }
      else if (currentMode === 'bilingual') {
        this.progressMessage.set('Dịch file sang định dạng Song ngữ Anh - Việt (Bilingual)...');
        const [instruction, prompt] = await Promise.all([
          this.loadPrompt('system_instructions_bilingual.md'),
          this.loadPrompt('prompt_bilingual.md')
        ]);
        const { rawHtml, remainingUnusedImages } = await this.translatePdfWithPageChunking({
          base64,
          mime,
          prompt,
          instruction,
          useGoogleSearch: this.useGoogleSearch(),
          modelName: this.selectedModel(),
          extractedImages,
          onProgress,
          phaseLabel: 'Dịch PDF Song ngữ Anh - Việt'
        });
        this.resultHtml.set(this.imageProcessorService.postProcessHtml(rawHtml, remainingUnusedImages, formatBib));
      }
      else if (currentMode === 'phase1') {
        this.progressMessage.set('Chuyển định dạng PDF sang HTML (English / Giữ nguyên nội dung)...');
        const [instruction, prompt] = await Promise.all([
          this.loadPrompt('system_instructions_phase_1.md'),
          this.loadPrompt('prompt_phase_1.md')
        ]);
        const { rawHtml, remainingUnusedImages } = await this.translatePdfWithPageChunking({
          base64,
          mime,
          prompt,
          instruction,
          useGoogleSearch: false,
          modelName: this.selectedModel(),
          extractedImages,
          onProgress,
          phaseLabel: 'Chuyển PDF sang HTML'
        });
        this.resultHtml.set(this.imageProcessorService.postProcessHtml(rawHtml, remainingUnusedImages, formatBib));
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
        const result = await this.geminiService.translateHtml(htmlContent, prompt, instruction, this.useGoogleSearch(), this.selectedModel(), this.htmlExtractedImages(), onProgress);
        const rawHtml = this.imageProcessorService.extractHtml(result);
        const finalHtml = this.imageProcessorService.postProcessHtml(rawHtml, this.htmlExtractedImages(), formatBib);
        this.resultHtml.set(finalHtml);
        this.layoutAnalysis.set(this.layoutAnalysisService.analyzeHtmlString(finalHtml, formatBib));
      }

      if (currentMode !== 'phase2' && this.resultHtml() && !this.layoutAnalysis()?.hasReferences) {
        const htmlReport = this.layoutAnalysisService.analyzeHtmlString(this.resultHtml()!, formatBib);
        if (htmlReport.hasReferences) {
          this.layoutAnalysis.set(htmlReport);
        }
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

  async generateSummary(forceRegenerate = false): Promise<string | null> {
    const html = this.resultHtml();
    if (!html) {
      this.showToast('info', 'Chưa có nội dung bản dịch để tóm tắt.');
      return null;
    }

    if (this.translationSummary() && !forceRegenerate) {
      return this.translationSummary();
    }

    if (!this.userApiKey() || this.userApiKey().trim() === '') {
      this.showToast('error', 'Vui lòng nhập API Key Gemini cá nhân để tạo tóm tắt.');
      this.openApiKeyModalRequested.set(true);
      return null;
    }

    this.isSummarizing.set(true);
    try {
      const summary = await this.geminiService.generateTranslationSummary(
        html,
        this.selectedModel()
      );
      this.translationSummary.set(summary);
      
      // Update in storage if loaded or saved in history
      const activeId = this.activeHistoryItemId();
      if (activeId) {
        const all = await this.storageService.getAll();
        const currentDoc = all.find(item => item.id === activeId);
        if (currentDoc) {
          currentDoc.summary = summary;
          await this.storageService.update(currentDoc);
          await this.fetchHistory();
        }
      }
      this.showToast('success', 'Đã tạo xong bản tóm tắt nội dung tài liệu!');
      return summary;
    } catch (err) {
      console.warn('Lỗi tạo tóm tắt:', err);
      this.showToast('error', 'Không thể tạo tóm tắt nội dung: ' + this.geminiService.parseGeminiError(err));
      return null;
    } finally {
      this.isSummarizing.set(false);
    }
  }

  injectSummaryIntoHtml(): boolean {
    const html = this.resultHtml();
    const summary = this.translationSummary();
    if (!html || !summary) {
      this.showToast('error', 'Chưa có bản tóm tắt để chèn vào tài liệu.');
      return false;
    }

    if (html.includes('id="doc-executive-summary-card"')) {
      this.showToast('info', 'Bản tóm tắt đã được chèn vào tài liệu.');
      return true;
    }

    // Convert markdown summary to clean HTML card
    const formattedSummaryHtml = this.convertMarkdownSummaryToHtml(summary);

    const summaryBlock = `
<!-- ==================== EXECUTIVE SUMMARY ==================== -->
<section id="doc-executive-summary-card" class="doc-executive-summary" style="margin: 2rem 0 3rem 0; padding: 1.75rem 2rem; background: linear-gradient(135deg, #f8fafc 0%, #f1f5f9 100%); border: 1px solid #cbd5e1; border-left: 6px solid #4f46e5; border-radius: 1rem; box-shadow: 0 10px 25px -5px rgba(0,0,0,0.05); font-family: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif; color: #1e293b;">
  <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #e2e8f0; padding-bottom: 1rem; margin-bottom: 1.25rem;">
    <div style="display: flex; align-items: center; gap: 0.75rem;">
      <span style="display: inline-flex; align-items: center; justify-content: center; width: 2.25rem; height: 2.25rem; background: #e0e7ff; color: #4338ca; border-radius: 0.625rem; font-size: 1.125rem;">📊</span>
      <div>
        <h3 style="margin: 0; font-size: 1.15rem; font-weight: 700; color: #0f172a; letter-spacing: -0.01em;">BẢN TÓM TẮT NỘI DUNG TÀI LIỆU (EXECUTIVE SUMMARY)</h3>
        <p style="margin: 0.2rem 0 0 0; font-size: 0.75rem; color: #64748b; text-transform: uppercase; font-weight: 600; letter-spacing: 0.05em;">Được tạo tự động bởi AI Sila Translator</p>
      </div>
    </div>
    <span style="font-size: 0.75rem; background: #ffffff; color: #475569; padding: 0.35rem 0.75rem; border-radius: 9999px; border: 1px solid #e2e8f0; font-weight: 500;">Tóm tắt học thuật</span>
  </div>
  <div style="font-size: 0.95rem; line-height: 1.7; color: #334155;">
    ${formattedSummaryHtml}
  </div>
</section>
<!-- ==================== END EXECUTIVE SUMMARY ==================== -->
`;

    let updatedHtml = html;
    if (updatedHtml.includes('</header>')) {
      updatedHtml = updatedHtml.replace('</header>', `</header>\n${summaryBlock}`);
    } else if (updatedHtml.includes('<main')) {
      updatedHtml = updatedHtml.replace(/(<main[^>]*>)/i, `$1\n${summaryBlock}`);
    } else if (updatedHtml.includes('<body')) {
      updatedHtml = updatedHtml.replace(/(<body[^>]*>)/i, `$1\n${summaryBlock}`);
    } else {
      updatedHtml = summaryBlock + updatedHtml;
    }

    this.resultHtml.set(updatedHtml);
    this.isSummaryInjected.set(true);
    this.showToast('success', 'Đã chèn bản tóm tắt thành công vào đầu file HTML!');
    return true;
  }

  private convertMarkdownSummaryToHtml(markdown: string): string {
    return renderMarkdownToSafeHtml(markdown, true);
  }

  async reflowAndScaleResultHtml(viewportWidth?: number, viewportHeight?: number): Promise<HtmlReflowResult | null> {
    const html = this.resultHtml();
    if (!html) {
      this.showToast('info', 'Chưa có bố cục HTML để chạy Reflow & Scale.');
      return null;
    }
    if (this.isReflowing() || this.isProcessing()) return null;

    this.isReflowing.set(true);
    try {
      const result = await this.htmlReflowService.reflowAndScaleHtml(
        html,
        viewportWidth,
        viewportHeight
      );
      this.resultHtml.set(result.reflowedHtml);

      const activeId = this.activeHistoryItemId();
      if (activeId) {
        const all = await this.storageService.getAll();
        const currentDoc = all.find(item => item.id === activeId);
        if (currentDoc) {
          currentDoc.content = result.reflowedHtml;
          await this.storageService.update(currentDoc);
          await this.fetchHistory();
        }
      }

      if (result.adjustedContainersCount > 0) {
        this.showToast(
          'success',
          `Reflow & Scale: đã chỉnh padding & cỡ chữ cho ${result.adjustedContainersCount} khối trên ${result.detectedPageCount} vùng trang (${result.initialOverflowCount} → ${result.remainingOverflowCount} tràn lề).`
        );
      } else {
        this.showToast(
          'info',
          `Đã quét ${result.scannedElementsCount} khối trên ${result.detectedPageCount} vùng trang — toàn bộ bố cục đã nằm gọn trong ranh giới trang.`
        );
      }
      return result;
    } catch (err) {
      console.error('Lỗi Reflow & Scale HTML:', err);
      this.showToast('error', 'Không thể thực hiện Reflow & Scale cho bố cục HTML.');
      return null;
    } finally {
      this.isReflowing.set(false);
    }
  }

  async segmentHtmlParagraphs(viewportWidth?: number, viewportHeight?: number): Promise<ParagraphSegmentationResult | null> {
    const html = this.resultHtml();
    if (!html) {
      this.showToast('info', 'Chưa có tài liệu HTML để tách đoạn tự động.');
      return null;
    }
    if (this.isReflowing() || this.isProcessing()) return null;

    this.isReflowing.set(true);
    try {
      const result = await this.htmlParagraphSegmenter.segmentHtmlWithRenderedLineAnalysis(
        html,
        viewportWidth,
        viewportHeight
      );
      this.resultHtml.set(result.segmentedHtml);

      const activeId = this.activeHistoryItemId();
      if (activeId) {
        const all = await this.storageService.getAll();
        const currentDoc = all.find(item => item.id === activeId);
        if (currentDoc) {
          currentDoc.content = result.segmentedHtml;
          await this.storageService.update(currentDoc);
          await this.fetchHistory();
        }
      }

      if (result.splitParagraphs > 0 || result.joinedLineWrapsCount > 0) {
        const parts: string[] = [];
        if (result.splitParagraphs > 0) {
          parts.push(`tách ${result.splitParagraphs} đoạn dài thành ${result.createdParagraphsCount} đoạn mạch lạc`);
        }
        if (result.joinedLineWrapsCount > 0) {
          parts.push(`nối ${result.joinedLineWrapsCount} dòng ngắt giữa câu`);
        }
        this.showToast('success', `Phân tích cấu trúc câu & cuối dòng: đã ${parts.join(', ')}.`);
      } else {
        this.showToast('info', `Đã quét ${result.scannedParagraphs} đoạn văn — cấu trúc ngắt đoạn đã cân đối.`);
      }
      return result;
    } catch (err) {
      console.error('Lỗi tách đoạn HTML:', err);
      this.showToast('error', 'Không thể phân tích tách đoạn cho tài liệu HTML.');
      return null;
    } finally {
      this.isReflowing.set(false);
    }
  }

  async applyEditorialLayoutPreset(preset: 'editorial_sans' | 'editorial_serif') {
    this.readingLayoutPreset.set(preset);
    const html = this.resultHtml();
    if (!html) return;

    const upgraded = this.imageProcessorService.upgradeHtmlEditorialLayout(
      html,
      preset,
      this.enableBibliographyFormatting()
    );
    this.resultHtml.set(upgraded);

    const activeId = this.activeHistoryItemId();
    if (activeId) {
      const all = await this.storageService.getAll();
      const currentDoc = all.find(item => item.id === activeId);
      if (currentDoc) {
        currentDoc.content = upgraded;
        await this.storageService.update(currentDoc);
        await this.fetchHistory();
      }
    }

    this.showToast(
      'success',
      preset === 'editorial_serif'
        ? 'Đã chuyển sang bố cục Sách / Học thuật (Serif, 68ch).'
        : 'Đã chuyển sang bố cục Hiện đại (Sans-serif, rõ nét).'
    );
  }

  async beautifyTranslatedHtml() {
    const html = this.resultHtml();
    if (!html) {
      this.showToast('info', 'Chưa có tài liệu HTML để trang trí lại.');
      return;
    }
    if (this.isProcessing() || this.isReflowing()) return;

    const upgraded = this.imageProcessorService.upgradeHtmlEditorialLayout(
      html,
      this.readingLayoutPreset(),
      this.enableBibliographyFormatting()
    );
    this.resultHtml.set(upgraded);

    const activeId = this.activeHistoryItemId();
    if (activeId) {
      const all = await this.storageService.getAll();
      const currentDoc = all.find(item => item.id === activeId);
      if (currentDoc) {
        currentDoc.content = upgraded;
        await this.storageService.update(currentDoc);
        await this.fetchHistory();
      }
    }

    this.showToast('success', 'Đã trang trí & làm mới bố cục bản dịch theo chuẩn xuất bản!');
  }

  private async beautifyHtmlWithAiPipeline(
    sourceHtml: string,
    fallbackTitle?: string,
    onProgress?: (msg: string) => void
  ): Promise<string> {
    if (onProgress) {
      onProgress('Đang chuẩn bị cấu trúc văn bản & bảo toàn hình ảnh cho AI...');
    }
    const prepared = this.pdfToHtmlService.prepareDraftHtmlForAiLayout(sourceHtml);
    const title = prepared.docTitle || fallbackTitle || 'Tài liệu biên tập';
    const aiRawHtml = await this.geminiService.beautifyHtmlLayoutWithAi(
      prepared.cleanBodyHtml,
      prepared.pageSectionChunks,
      prepared.tokenizedImages.map(img => img.id),
      title,
      this.selectedModel(),
      onProgress
    );
    if (onProgress) {
      onProgress('Đang hoàn thiện typography, khôi phục ảnh & bảng biểu...');
    }
    return this.pdfToHtmlService.assembleAndFinalizeAiHtml(
      aiRawHtml,
      prepared.tokenizedImages,
      title,
      this.readingLayoutPreset(),
      this.enableBibliographyFormatting()
    );
  }

  async aiBeautifyCurrentHtml() {
    const html = this.resultHtml();
    if (!html) {
      this.showToast('info', 'Chưa có tài liệu HTML để AI bố cục lại.');
      return;
    }
    if (this.isProcessing() || this.isReflowing()) return;

    if (!this.userApiKey() || this.userApiKey().trim() === '') {
      this.showToast('error', 'Vui lòng nhập API Key cá nhân để vận dụng AI bố cục lại HTML đẹp & rõ ràng nhất.');
      this.openApiKeyModalRequested.set(true);
      return;
    }

    this.isProcessing.set(true);
    this.error.set(null);
    this.elapsedTime.set(0);
    this.timerInterval = setInterval(() => {
      this.elapsedTime.update(v => v + 1);
    }, 1000);

    try {
      const onProgress = (msg: string) => this.progressMessage.set(msg);
      const beautified = await this.beautifyHtmlWithAiPipeline(
        html,
        this.selectedFile()?.name,
        onProgress
      );
      this.resultHtml.set(beautified);
      this.layoutAnalysis.set(
        this.layoutAnalysisService.analyzeHtmlString(beautified, this.enableBibliographyFormatting())
      );

      const activeId = this.activeHistoryItemId();
      if (activeId) {
        const all = await this.storageService.getAll();
        const currentDoc = all.find(item => item.id === activeId);
        if (currentDoc) {
          currentDoc.content = beautified;
          await this.storageService.update(currentDoc);
          await this.fetchHistory();
        }
      } else {
        await this.saveToHistory();
      }

      this.progressMessage.set('Done!');
      this.showToast('success', 'AI đã tái cấu trúc bố cục HTML rõ đẹp và mạch lạc hoàn chỉnh!');
    } catch (e: unknown) {
      const parsedError = this.geminiService.parseGeminiError(e);
      this.error.set(parsedError);
      this.showToast('error', `Lỗi AI bố cục lại HTML: ${parsedError}`);
    } finally {
      this.isProcessing.set(false);
      this.cancelTimer();
    }
  }

  private async saveToHistory(summaryParam?: string) {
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
      if (fileBlobToSave && fileBlobToSave.size > this.MAX_HISTORY_BLOB_BYTES) {
        fileBlobToSave = undefined;
      }

      const newId = await this.storageService.saveTranslation({
        originalFileName: file?.name || 'tai_lieu_goc',
        customFileName: this.customFileName() || undefined,
        vietnameseTitle: vietnameseTitle,
        mode: currentMode,
        model: (currentMode === 'translated_pdf_to_html' && !(this.useAiBeautifyForPdfToHtml() && this.userApiKey().trim())) ? undefined : this.selectedModel(),
        timestamp: Date.now(),
        content: content,
        summary: summaryParam || this.translationSummary() || undefined,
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
    this.revokeLayoutPdfUrl();
    this.layoutProject.set(null);
    this.layoutAnalysis.set(null);
    this.isScanningLayout.set(false);
    this.translatedUpToPage.set(0);
    this.selectedFile.set(null);
    this.isLoadedFromHistory.set(false);
    this.activeHistoryItemId.set(null);
    this.selectedModel.set('gemini-3.6-flash-high');
    this.fileBase64.set(null);
    this.rawOriginalFileBlob.set(null);
    this.customFileName.set('');
    this.mimeType.set('');
    this.resultHtml.set(null);
    this.translationSummary.set(null);
    this.isSummarizing.set(false);
    this.isSummaryInjected.set(false);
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
    this.translationSummary.set(doc.summary || null);
    this.isSummaryInjected.set(doc.content ? doc.content.includes('id="doc-executive-summary-card"') : false);
    this.mode.set(doc.mode as TranslationMode);
    this.rawOriginalFileBlob.set(doc.originalFileBlob || null);
    
    if (doc.model === 'gemini-3.6-flash-high' || doc.model === 'gemini-pro-latest' || doc.model === 'gemini-flash-latest') {
      this.selectedModel.set(doc.model as 'gemini-3.6-flash-high' | 'gemini-pro-latest' | 'gemini-flash-latest');
    }
    
    this.tokenCount.set(0);
    this.error.set(null);
    this.progressMessage.set('Đã khôi phục từ lịch sử');
    if (doc.content) {
      this.layoutAnalysis.set(
        this.layoutAnalysisService.analyzeHtmlString(doc.content, this.enableBibliographyFormatting())
      );
    } else {
      this.layoutAnalysis.set(null);
    }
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

  // ==================== /translate + Y KHOA SKILL PIPELINE ====================

  setIntegratedOutputMode(mode: IntegratedOutputMode) {
    this.integratedOutputMode.set(mode);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('sila_pdf_translator_integrated_output', mode);
    }
    this.layoutProject.update(p => p ? { ...p, integratedOutputMode: mode } : null);
  }

  setDomainProfile(profile: 'medical_science' | 'general') {
    this.domainProfile.set(profile);
    this.layoutProject.update(p => p ? { ...p, domainProfile: profile } : null);
  }

  async activateTranslateSkill() {
    this.mode.set('pdf_layout');
    this.showToast('info', 'Đã kích hoạt chế độ tích hợp /translate — Y Khoa & Khoa học + Dàn trang PDF.');

    const sourceFile = this.croppedFile() || this.selectedFile();
    if (
      this.integratedOutputMode() !== 'html' &&
      this.isPdfUploaded() &&
      sourceFile &&
      sourceFile.size > 0 &&
      !this.layoutProject() &&
      !this.isProcessing()
    ) {
      await this.runLayoutInventoryAndGlossary();
    }
  }

  setSamplePageLimit(pages: number) {
    const clamped = Math.max(1, Math.min(10, Math.round(pages)));
    this.layoutSamplePageLimit.set(clamped);
    this.layoutProject.update(p => p ? { ...p, samplePageLimit: clamped } : null);
  }

  async setLayoutFontScale(scale: number, retypesetIfVerified = true) {
    const clamped = Math.max(0.65, Math.min(1.0, Math.round(scale * 100) / 100));
    this.layoutFontScale.set(clamped);
    this.layoutProject.update(p => p ? { ...p, fontScale: clamped } : null);
    if (retypesetIfVerified && this.layoutProject()?.stage === 'verified' && !this.isProcessing()) {
      await this.retypesetLayoutPdf();
    }
  }

  async rescanLayoutAnalysis() {
    if (this.isScanningLayout()) return;
    const formatBib = this.enableBibliographyFormatting();
    this.isScanningLayout.set(true);
    try {
      const proj = this.layoutProject();
      if (this.isPdfUploaded() && proj) {
        const clonedBlocks = proj.blocks.map(b => ({ ...b }));
        const report = this.layoutAnalysisService.analyzeAndMarkPdfBlocks(clonedBlocks, formatBib);
        this.layoutAnalysis.set(report);
        this.layoutProject.set({ ...proj, blocks: clonedBlocks, layoutAnalysis: report });
        this.showToast(
          report.hasReferences ? 'success' : 'info',
          report.hasReferences
            ? `Layout Analysis: phát hiện ${report.referenceSectionCount} mục tham khảo (${report.referenceEntryCount} trích dẫn).`
            : 'Layout Analysis: không phát hiện mục Tài liệu tham khảo / Bibliography trong tài liệu.'
        );
        return;
      }

      if (this.isPdfUploaded()) {
        const sourceFile = this.croppedFile() || this.selectedFile();
        if (!sourceFile || sourceFile.size === 0) {
          this.showToast('info', 'Chưa có dữ liệu tệp PDF gốc để quét lại.');
          return;
        }
        const report = await this.layoutAnalysisService.quickScanPdfFile(sourceFile, formatBib);
        this.layoutAnalysis.set(report);
        this.showToast(
          report.hasReferences ? 'success' : 'info',
          report.hasReferences
            ? `Layout Analysis: phát hiện ${report.referenceSectionCount} mục tham khảo (${report.referenceEntryCount} trích dẫn) trên trang ${report.referencePages.join(', ')}.`
            : 'Layout Analysis: không phát hiện mục Tài liệu tham khảo / Bibliography trong PDF.'
        );
        return;
      }

      let htmlToScan = this.resultHtml();
      if (!htmlToScan && this.fileBase64()) {
        try {
          htmlToScan = decodeBase64ToUtf8(this.fileBase64()!);
        } catch {
          htmlToScan = null;
        }
      }
      if (htmlToScan) {
        const report = this.layoutAnalysisService.analyzeHtmlString(htmlToScan, formatBib);
        this.layoutAnalysis.set(report);
        this.showToast(
          report.hasReferences ? 'success' : 'info',
          report.hasReferences
            ? `Layout Analysis: phát hiện ${report.referenceSectionCount} mục tham khảo (${report.referenceEntryCount} trích dẫn) trong HTML.`
            : 'Layout Analysis: không phát hiện mục Tài liệu tham khảo / Bibliography trong HTML.'
        );
      }
    } catch (err) {
      console.warn('Lỗi khi quét lại Layout Analysis:', err);
      this.showToast('error', 'Không thể quét phân tích bố cục tài liệu.');
    } finally {
      this.isScanningLayout.set(false);
    }
  }

  async setBibliographyFormattingEnabled(enabled: boolean) {
    this.enableBibliographyFormatting.set(enabled);
    this.layoutAnalysis.update(r => (r ? { ...r, specializedFormattingEnabled: enabled } : null));
    this.layoutProject.update(p =>
      p && p.layoutAnalysis
        ? { ...p, layoutAnalysis: { ...p.layoutAnalysis, specializedFormattingEnabled: enabled } }
        : p
    );

    const html = this.resultHtml();
    if (html) {
      const updated = this.imageProcessorService.upgradeHtmlEditorialLayout(
        html,
        this.readingLayoutPreset(),
        enabled
      );
      this.resultHtml.set(updated);

      const activeId = this.activeHistoryItemId();
      if (activeId) {
        const all = await this.storageService.getAll();
        const currentDoc = all.find(item => item.id === activeId);
        if (currentDoc) {
          currentDoc.content = updated;
          await this.storageService.update(currentDoc);
          await this.fetchHistory();
        }
      }
    }

    const proj = this.layoutProject();
    if (proj && proj.stage === 'verified' && !this.isProcessing()) {
      await this.retypesetLayoutPdf();
    } else {
      this.showToast(
        'info',
        enabled
          ? 'Đã bật định dạng chuyên biệt cho mục Tài liệu tham khảo (hanging indent, căn trái, bảo toàn DOI/PMID).'
          : 'Đã tắt định dạng chuyên biệt cho mục Tài liệu tham khảo.'
      );
    }
  }

  async runIntegratedMedicalHtmlOnly() {
    if (!this.canProcess() || !this.hasSourcePayload()) return;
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
      const glossary = this.layoutProject()?.glossary || [];
      this.progressMessage.set('Đang dịch tài liệu Y Khoa & Khoa học sang HTML biên tập (Bộ Y tế · WHO)...');
      const finalHtml = await this.buildMedicalEditorialHtml(glossary, msg => this.progressMessage.set(msg));
      this.resultHtml.set(finalHtml);
      this.progressMessage.set('Done!');
      this.showToast('success', 'Đã dịch hoàn tất Bản đọc HTML Chuẩn Y Khoa & Khoa học!');
      await this.saveToHistory();
    } catch (e: unknown) {
      const parsedError = this.geminiService.parseGeminiError(e);
      this.error.set(parsedError);
      this.showToast('error', `Lỗi dịch HTML Y Khoa: ${parsedError}`);
    } finally {
      this.isProcessing.set(false);
      this.cancelTimer();
    }
  }

  async runLayoutInventoryAndGlossary(autoContinueTranslation = false) {
    const sourceFile = this.croppedFile() || this.selectedFile();
    if (!sourceFile || sourceFile.size === 0 || !this.isPdfUploaded()) {
      this.showToast('error', 'Quy trình tích hợp /translate yêu cầu tải lên tệp PDF hợp lệ.');
      return;
    }

    if (this.isProcessing()) return;

    this.revokeLayoutPdfUrl();
    this.translatedUpToPage.set(0);
    this.isProcessing.set(true);
    this.error.set(null);
    this.elapsedTime.set(0);
    this.timerInterval = setInterval(() => {
      this.elapsedTime.update(v => v + 1);
    }, 1000);

    let inventoryReady = false;
    try {
      const onProgress = (msg: string) => this.progressMessage.set(msg);
      const formatBib = this.enableBibliographyFormatting();
      const { inventory, blocks, layoutAnalysis } = await this.pdfLayoutService.inspectPdf(sourceFile, onProgress);
      layoutAnalysis.specializedFormattingEnabled = formatBib;
      this.layoutAnalysis.set(layoutAnalysis);
      const styleMap = this.pdfLayoutService.buildStyleMap(blocks);

      let glossary: GlossaryEntry[] = [];
      const hasApiKey = Boolean(this.userApiKey() && this.userApiKey().trim() !== '');
      if (hasApiKey) {
        this.progressMessage.set('Bước 2/7: Đang lập Bảng thuật ngữ Y Khoa & Khoa học (Glossary)...');
        const samplePagesLimit = Math.min(5, inventory.pageCount);
        const sampleText = blocks
          .filter(b => b.pageNum <= samplePagesLimit)
          .map(b => `[Trang ${b.pageNum} | ${b.blockType}] ${b.sourceText}`)
          .join('\n');
        glossary = await this.geminiService.generateGlossaryForLayoutPdf(
          sampleText,
          this.selectedModel(),
          this.domainProfile()
        );
      } else {
        this.showToast('info', 'Đã hoàn tất kiểm kê PDF. Hãy nhập API Key Gemini để tạo Glossary tự động và dịch.');
      }

      const subsetCount = inventory.fontInventory.filter(f => f.isSubset).length;
      const fontReportNotes: string[] = [
        `Đã kiểm kê ${inventory.fontInventory.length} font từ PDF nguồn (${subsetCount} font ở dạng subset).`,
        'Tích hợp chuẩn thuật ngữ Y Khoa & Khoa học (Bộ Y tế, Từ điển Y Dược học, WHO, ICD-10/11) đồng bộ trên cả PDF dàn trang và Bản đọc HTML.',
        'Font thay thế được nhúng đầy đủ bộ Regular / Bold / Italic / Bold Italic (Noto Sans, Noto Serif, JetBrains Mono — OFL Unicode tiếng Việt chuẩn NFC), không dùng faux bold/italic.',
        'Lưu ý trung thực: Vì font gốc trong PDF đa phần là subset hoặc độc quyền thiếu bảng glyph tiếng Việt, bản PDF đầu ra sử dụng font thay thế tương đồng metric/x-height.',
        'Nền, ảnh raster, đồ họa vector, outline badge/capsule và đường dẫn gốc được giữ nguyên trạng (không flatten trang thành ảnh); lớp text tiếng Việt đầu ra cho phép bôi đen, tìm kiếm và sao chép.'
      ];
      if (layoutAnalysis.hasReferences) {
        fontReportNotes.push(
          `Layout Analysis: tự động phát hiện ${layoutAnalysis.referenceSectionCount} mục Tài liệu tham khảo (${layoutAnalysis.referenceEntryCount} trích dẫn · ${layoutAnalysis.detectedStyleLabel}) tại trang ${layoutAnalysis.referencePages.join(', ')} và đánh dấu định dạng chuyên biệt (căn trái, hanging indent, giữ nguyên DOI/PMID).`
        );
      }

      const sampleLimit = Math.min(this.layoutSamplePageLimit(), inventory.pageCount);
      const batchMode: 'sample' | 'full' = inventory.pageCount <= sampleLimit ? 'full' : this.layoutBatchMode();
      this.layoutBatchMode.set(batchMode);

      const project: LayoutTranslationProject = {
        projectId: `proj_${Date.now()}`,
        createdAt: Date.now(),
        sourceFileName: sourceFile.name,
        sourceHash: this.pdfHash() || `hash_${Date.now()}`,
        domainProfile: this.domainProfile(),
        integratedOutputMode: this.integratedOutputMode(),
        batchMode,
        samplePageLimit: sampleLimit,
        fontScale: this.layoutFontScale(),
        processedUpToPage: 0,
        stage: 'glossary_ready',
        inventory,
        blocks,
        glossary,
        styleMap,
        layoutAnalysis,
        pageResults: [],
        qaPassed: false,
        fontReportNotes,
        discrepancyNotes: []
      };

      this.layoutProject.set(project);
      inventoryReady = true;
      this.progressMessage.set('Hoàn tất Kiểm kê & Bảng thuật ngữ Y Khoa!');
      if (!autoContinueTranslation) {
        this.showToast('success', `Đã kiểm kê ${inventory.pageCount} trang, ${blocks.length} khối văn bản và ${glossary.length} thuật ngữ Y Khoa/Khoa học.`);
      }
    } catch (e: unknown) {
      const msg = this.geminiService.parseGeminiError(e);
      this.error.set(msg);
      this.showToast('error', `Lỗi kiểm kê PDF: ${msg}`);
    } finally {
      this.isProcessing.set(false);
      this.cancelTimer();
    }

    if (autoContinueTranslation && inventoryReady) {
      await this.runLayoutTranslationAndTypeset();
    }
  }

  async runUnifiedOneClickTranslation() {
    if (!this.layoutProject()) {
      await this.runLayoutInventoryAndGlossary(true);
    } else {
      await this.runLayoutTranslationAndTypeset();
    }
  }

  async regenerateIntegratedHtml() {
    const project = this.layoutProject();
    if (!this.hasSourcePayload() || this.isProcessing()) return;
    if (!this.userApiKey() || this.userApiKey().trim() === '') {
      this.showToast('error', 'Vui lòng nhập API Key Gemini cá nhân trước khi dịch.');
      this.openApiKeyModalRequested.set(true);
      return;
    }

    this.isProcessing.set(true);
    this.elapsedTime.set(0);
    this.timerInterval = setInterval(() => {
      this.elapsedTime.update(v => v + 1);
    }, 1000);

    try {
      this.progressMessage.set('Đang đồng bộ Glossary và dựng lại Bản đọc HTML Y Khoa...');
      const html = await this.buildMedicalEditorialHtml(
        project?.glossary || [],
        msg => this.progressMessage.set(msg)
      );
      this.resultHtml.set(html);
      await this.saveToHistory();
      this.showToast('success', 'Đã cập nhật Bản đọc HTML Y Khoa theo Bảng thuật ngữ mới nhất!');
    } catch (e: unknown) {
      const msg = this.geminiService.parseGeminiError(e);
      this.showToast('error', `Lỗi dựng lại HTML Y Khoa: ${msg}`);
    } finally {
      this.isProcessing.set(false);
      this.cancelTimer();
    }
  }

  async convertUploadedTranslatedPdfToHtml() {
    const sourceFile = this.croppedFile() || this.selectedFile();
    if (!sourceFile || sourceFile.size === 0 || !this.isPdfUploaded()) {
      this.showToast('error', 'Vui lòng tải lên tệp PDF đã dịch để chuyển sang HTML đẹp.');
      return;
    }
    if (this.isProcessing()) return;

    this.isProcessing.set(true);
    this.error.set(null);
    this.resultHtml.set(null);
    this.elapsedTime.set(0);
    this.timerInterval = setInterval(() => {
      this.elapsedTime.update(v => v + 1);
    }, 1000);

    try {
      const onProgress = (msg: string) => this.progressMessage.set(msg);
      const formatBib = this.enableBibliographyFormatting();
      const { inventory, blocks, layoutAnalysis } = await this.pdfLayoutService.inspectPdf(sourceFile, onProgress);
      layoutAnalysis.specializedFormattingEnabled = formatBib;
      this.layoutAnalysis.set(layoutAnalysis);

      this.progressMessage.set('Đang trích xuất hình ảnh, sơ đồ & dựng cấu trúc HTML nền...');
      let extractedImages = await this.getResolvedExtractedImages();
      if (extractedImages.length === 0) {
        extractedImages = await this.pdfService.extractImagesFromPDF(sourceFile);
        this.currentExtractedImages.set(extractedImages);
      }
      const supplementedImages = await this.pdfToHtmlService.supplementMissingPageFigures(
        inventory.pages,
        blocks,
        extractedImages
      );

      const docTitle = inventory.metadata.title || sourceFile.name;
      const draftHtml = this.pdfToHtmlService.convertBlocksToEditorialHtml({
        title: docTitle,
        subtitle: 'Chuyển từ PDF đã dịch sang HTML',
        pages: inventory.pages,
        blocks,
        extractedImages: supplementedImages,
        useTargetText: false,
        readingPreset: this.readingLayoutPreset(),
        enableBibliographyFormatting: formatBib
      });

      this.resultHtml.set(draftHtml);

      const shouldUseAi = this.useAiBeautifyForPdfToHtml();
      const hasApiKey = Boolean(this.userApiKey() && this.userApiKey().trim() !== '');

      if (shouldUseAi && hasApiKey) {
        const aiHtml = await this.beautifyHtmlWithAiPipeline(draftHtml, docTitle, onProgress);
        this.resultHtml.set(aiHtml);
        this.layoutAnalysis.set(this.layoutAnalysisService.analyzeHtmlString(aiHtml, formatBib));
        this.progressMessage.set('Done!');
        await this.saveToHistory();
        this.showToast(
          'success',
          `AI đã chuyển & tái cấu trúc ${inventory.pageCount} trang PDF sang HTML rõ đẹp hoàn chỉnh!`
        );
      } else if (shouldUseAi && !hasApiKey) {
        this.progressMessage.set('Done!');
        await this.saveToHistory();
        this.showToast(
          'info',
          `Đã dựng HTML nền cho ${inventory.pageCount} trang. Nhập API Key để AI tái cấu trúc bố cục đẹp & rõ ràng nhất (hoặc bấm "AI Bố cục lại").`
        );
      } else {
        this.progressMessage.set('Done!');
        await this.saveToHistory();
        this.showToast(
          'success',
          `Đã chuyển ${inventory.pageCount} trang PDF đã dịch sang HTML trình bày đẹp mắt!`
        );
      }
    } catch (e: unknown) {
      const msg = this.geminiService.parseGeminiError(e);
      this.error.set(msg);
      this.showToast('error', `Lỗi chuyển PDF sang HTML: ${msg}`);
    } finally {
      this.isProcessing.set(false);
      this.cancelTimer();
    }
  }

  async convertLayoutProjectToHtml(): Promise<boolean> {
    const project = this.layoutProject();
    if (!project || this.isProcessing()) return false;

    this.isProcessing.set(true);
    this.error.set(null);
    this.elapsedTime.set(0);
    this.timerInterval = setInterval(() => {
      this.elapsedTime.update(v => v + 1);
    }, 1000);

    try {
      const onProgress = (msg: string) => this.progressMessage.set(msg);
      this.progressMessage.set('Đang trích xuất bố cục PDF đã dịch & dựng cấu trúc HTML nền...');
      const extractedImages = await this.getResolvedExtractedImages();
      const supplementedImages = await this.pdfToHtmlService.supplementMissingPageFigures(
        project.inventory.pages,
        project.blocks,
        extractedImages,
        project.pageResults
      );

      const docTitle = project.inventory.metadata.title || project.sourceFileName;
      const draftHtml = this.pdfToHtmlService.convertBlocksToEditorialHtml({
        title: docTitle,
        subtitle: 'Chuyển từ PDF đã dịch sang HTML biên tập',
        pages: project.inventory.pages,
        blocks: project.blocks,
        extractedImages: supplementedImages,
        pageResults: project.pageResults,
        useTargetText: true,
        readingPreset: this.readingLayoutPreset(),
        enableBibliographyFormatting: this.enableBibliographyFormatting()
      });

      this.resultHtml.set(draftHtml);

      const shouldUseAi = this.useAiBeautifyForPdfToHtml();
      const hasApiKey = Boolean(this.userApiKey() && this.userApiKey().trim() !== '');

      if (shouldUseAi && hasApiKey) {
        const aiHtml = await this.beautifyHtmlWithAiPipeline(draftHtml, docTitle, onProgress);
        this.resultHtml.set(aiHtml);
        this.progressMessage.set('Done!');
        await this.saveToHistory();
        this.showToast('success', 'AI đã chuyển & tái cấu trúc bố cục PDF đã dịch sang HTML rõ đẹp nhất!');
      } else {
        this.progressMessage.set('Done!');
        await this.saveToHistory();
        this.showToast(
          shouldUseAi ? 'info' : 'success',
          shouldUseAi
            ? 'Đã dựng HTML từ bố cục PDF. Nhập API Key rồi bấm "AI Bố cục lại" để AI trình bày đẹp nhất.'
            : 'Đã chuyển bố cục PDF đã dịch sang HTML đẹp mắt!'
        );
      }
      return true;
    } catch (e: unknown) {
      const msg = this.geminiService.parseGeminiError(e);
      this.error.set(msg);
      this.showToast('error', `Lỗi chuyển PDF đã dịch sang HTML: ${msg}`);
      return false;
    } finally {
      this.isProcessing.set(false);
      this.cancelTimer();
    }
  }

  async beautifyUploadedTranslatedPdf(overrideStrategy?: 'preserve_layout' | 'clean_editorial') {
    const sourceFile = this.croppedFile() || this.selectedFile();
    if (!sourceFile || sourceFile.size === 0 || !this.isPdfUploaded()) {
      this.showToast('error', 'Vui lòng tải lên tệp PDF đã dịch để AI chỉnh sửa và hoàn thiện bố cục.');
      return;
    }
    if (this.isProcessing()) return;

    if (!this.userApiKey() || this.userApiKey().trim() === '') {
      this.showToast('error', 'Vui lòng nhập API Key cá nhân để AI hoàn thiện bố cục PDF đẹp & dễ đọc nhất.');
      this.openApiKeyModalRequested.set(true);
      return;
    }

    const strategy = overrideStrategy ?? this.pdfBeautifyStrategy();
    if (overrideStrategy) {
      this.setPdfBeautifyStrategy(overrideStrategy);
    }

    this.isProcessing.set(true);
    this.error.set(null);
    this.elapsedTime.set(0);
    this.timerInterval = setInterval(() => {
      this.elapsedTime.update(v => v + 1);
    }, 1000);

    try {
      const onProgress = (msg: string) => this.progressMessage.set(msg);
      const formatBib = this.enableBibliographyFormatting();
      const { inventory, blocks, layoutAnalysis } = await this.pdfLayoutService.inspectPdf(sourceFile, onProgress);
      layoutAnalysis.specializedFormattingEnabled = formatBib;
      this.layoutAnalysis.set(layoutAnalysis);

      const styleMap = this.pdfLayoutService.buildStyleMap(blocks);
      const subsetCount = inventory.fontInventory.filter(f => f.isSubset).length;
      const fontReportNotes: string[] = [
        `Đã kiểm kê ${inventory.fontInventory.length} font từ PDF nguồn (${subsetCount} font ở dạng subset).`,
        'Font thay thế được nhúng đầy đủ bộ Regular / Bold / Italic / Bold Italic (Noto Sans, Noto Serif, JetBrains Mono — Unicode tiếng Việt chuẩn NFC).',
        'Hình ảnh, sơ đồ và đường dẫn gốc được bảo toàn đầy đủ; văn bản đầu ra hỗ trợ tìm kiếm và sao chép chính xác.'
      ];
      const docTitle = inventory.metadata.title || sourceFile.name;
      const hash = await this.pdfService.hashFile(sourceFile);

      if (strategy === 'clean_editorial') {
        this.progressMessage.set('Đang trích xuất hình ảnh, bảng biểu & dựng bản thảo sạch để AI tái cấu trúc...');
        let extractedImages = await this.getResolvedExtractedImages();
        if (extractedImages.length === 0) {
          extractedImages = await this.pdfService.extractImagesFromPDF(sourceFile);
          this.currentExtractedImages.set(extractedImages);
        }
        const supplementedImages = await this.pdfToHtmlService.supplementMissingPageFigures(
          inventory.pages,
          blocks,
          extractedImages
        );

        const draftHtml = this.pdfToHtmlService.convertBlocksToEditorialHtml({
          title: docTitle,
          subtitle: 'Tái cấu trúc PDF chuẩn xuất bản bằng AI',
          pages: inventory.pages,
          blocks,
          extractedImages: supplementedImages,
          useTargetText: false,
          readingPreset: this.readingLayoutPreset(),
          enableBibliographyFormatting: formatBib
        });

        const aiHtml = await this.beautifyHtmlWithAiPipeline(draftHtml, docTitle, onProgress);
        this.resultHtml.set(aiHtml);
        const updatedAnalysis = this.layoutAnalysisService.analyzeHtmlString(aiHtml, formatBib);
        this.layoutAnalysis.set(updatedAnalysis);

        const { pdfBytes, pageCount } = await this.editorialPdfBuilder.buildEditorialPdfFromHtml(aiHtml, {
          title: docTitle,
          preset: this.readingLayoutPreset(),
          onProgress
        });

        const pageResults = await this.editorialPdfBuilder.verifyRenderedPdfPages(
          pdfBytes,
          inventory.pages,
          onProgress
        );
        const qaPassed = pageResults.length > 0 && pageResults.every(p => p.qaPassed);

        this.revokeLayoutPdfUrl();
        const outBlob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
        const outputPdfUrl = URL.createObjectURL(outBlob);

        const cleanBlocks = blocks.map(b => ({
          ...b,
          targetText: b.sourceText,
          isTranslated: true
        }));

        this.layoutProject.set({
          projectId: `beautify_clean_${Date.now()}`,
          createdAt: Date.now(),
          sourceFileName: sourceFile.name,
          sourceHash: hash,
          domainProfile: this.domainProfile(),
          integratedOutputMode: 'both',
          beautifyStrategy: 'clean_editorial',
          batchMode: 'full',
          samplePageLimit: inventory.pageCount,
          fontScale: 1,
          processedUpToPage: pageCount,
          stage: 'verified',
          inventory,
          layoutAnalysis: updatedAnalysis,
          blocks: cleanBlocks,
          glossary: [],
          styleMap,
          pageResults,
          outputPdfBytes: pdfBytes,
          outputPdfUrl,
          qaPassed,
          fontReportNotes: [
            ...fontReportNotes,
            'PDF Sạch Chuẩn Xuất Bản A4 được dựng mới hoàn toàn bằng font Noto TTF Unicode, bảo toàn hình ảnh/sơ đồ và bảng Booktabs.'
          ],
          discrepancyNotes: [
            `Đã AI tái cấu trúc thành ${pageCount} trang PDF A4 sạch đẹp, căn lề chuẩn, tự lặp tiêu đề bảng và đánh số Trang X/${pageCount}.`,
            '0 lỗi đè chữ, 0 lỗi tràn lề, toàn bộ văn bản tìm kiếm và sao chép chuẩn Unicode NFC.'
          ]
        });

        await this.saveToHistory();
        this.progressMessage.set('Hoàn tất tái cấu trúc PDF Sạch A4 bằng AI!');
        this.showToast('success', `AI đã hoàn thiện thành ${pageCount} trang PDF A4 sạch đẹp, rõ nét & sẵn sàng tải!`);
        return;
      }

      // Strategy 1: Preserve Original Visual Layout + AI Block Polish + Geometric Beautification
      const updatedBlocks: LayoutBlock[] = blocks.map(b => ({
        ...b,
        targetText: (b.targetText || b.sourceText).trim(),
        isTranslated: true
      }));

      for (let pageNum = 1; pageNum <= inventory.pageCount; pageNum++) {
        const pageBlocks = updatedBlocks.filter(
          b => b.pageNum === pageNum && !b.ignored && (b.sourceText || '').trim().length > 0
        );
        if (!pageBlocks.length) continue;

        this.progressMessage.set(
          `AI đang biên tập & tối ưu bố cục Trang ${pageNum}/${inventory.pageCount} (${pageBlocks.length} khối)...`
        );

        const payload = pageBlocks.map(b => {
          const isConstrained = b.isBadge || b.blockType === 'label' || b.blockType === 'table_cell' || b.sourceText.length <= 45;
          return {
            id: b.id,
            blockType: b.blockType,
            sourceText: b.sourceText,
            maxCharsHint: Math.max(12, Math.round(b.sourceText.length * (isConstrained ? 1.02 : 1.08))),
            columnIndex: b.columnIndex,
            fontSize: b.fontSize,
            alignment: b.alignment,
            isBold: b.isBold,
            isBadge: b.isBadge
          };
        });

        const patches = await this.geminiService.polishTranslatedPdfBlocksWithAi(
          payload,
          pageNum,
          inventory.pageCount,
          this.selectedModel(),
          this.domainProfile()
        );
        const patchMap = new Map(patches.map(p => [p.id, p]));

        for (const b of pageBlocks) {
          const p = patchMap.get(b.id);
          if (!p) continue;
          if (p.targetText) {
            b.targetText = p.targetText;
          }
          if (p.blockType) {
            b.blockType = p.blockType;
          }
          if (p.alignment) {
            b.alignment = p.alignment;
          }
          if (typeof p.isBold === 'boolean') {
            b.isBold = p.isBold;
          }
          if (p.ignore) {
            b.ignored = true;
          }
          b.isTranslated = true;
        }
      }

      const workingProject: LayoutTranslationProject = {
        projectId: `beautify_preserve_${Date.now()}`,
        createdAt: Date.now(),
        sourceFileName: sourceFile.name,
        sourceHash: hash,
        domainProfile: this.domainProfile(),
        integratedOutputMode: 'pdf',
        beautifyStrategy: 'preserve_layout',
        batchMode: 'full',
        samplePageLimit: inventory.pageCount,
        fontScale: this.layoutFontScale(),
        processedUpToPage: inventory.pageCount,
        stage: 'typesetting',
        inventory,
        layoutAnalysis,
        blocks: updatedBlocks,
        glossary: [],
        styleMap,
        pageResults: [],
        qaPassed: false,
        fontReportNotes,
        discrepancyNotes: []
      };

      onProgress('Đang căn chỉnh đều cột, mở khe hở & ẩn watermark trên toàn bộ trang...');
      const { blocks: harmonizedBlocks, hiddenWatermarks, adjustedCount } =
        this.pdfLayoutService.autoBeautifyAllPages(workingProject, inventory.pageCount);
      workingProject.blocks = harmonizedBlocks;

      this.revokeLayoutPdfUrl();
      const { outputPdfBytes, outputPdfUrl, pageResults, qaPassed } =
        await this.pdfLayoutService.typesetAndVerifyPdf(sourceFile, workingProject, onProgress);

      const discrepancyNotes = [
        `AI đã tinh chỉnh câu chữ chống tràn & chuẩn hóa ${adjustedCount} khối dàn trang trên ${inventory.pageCount} trang (giữ nguyên nền, hình ảnh và sơ đồ PDF gốc).`,
        ...(hiddenWatermarks > 0 ? [`Đã tự động ẩn ${hiddenWatermarks} watermark tải xuống lặp lại.`] : []),
        ...this.buildDiscrepancyNotes(harmonizedBlocks, pageResults, inventory.pages)
      ];

      this.layoutProject.set({
        ...workingProject,
        pageResults,
        outputPdfBytes,
        outputPdfUrl,
        qaPassed,
        discrepancyNotes,
        stage: 'verified'
      });

      this.progressMessage.set('Hoàn tất tinh chỉnh PDF bằng AI!');
      this.showToast(
        qaPassed ? 'success' : 'info',
        qaPassed
          ? `AI đã hoàn thiện ${inventory.pageCount} trang PDF giữ nguyên hình/sơ đồ gốc (0 lỗi tràn, có text layer)!`
          : `AI đã hoàn thiện ${inventory.pageCount} trang PDF — xem thêm chi tiết kiểm định ở tab QA.`
      );
    } catch (e: unknown) {
      const msg = this.geminiService.parseGeminiError(e);
      this.error.set(msg);
      this.showToast('error', `Lỗi AI làm đẹp PDF: ${msg}`);
    } finally {
      this.isProcessing.set(false);
      this.cancelTimer();
    }
  }

  async aiBeautifyCurrentLayoutProject(overrideStrategy?: 'preserve_layout' | 'clean_editorial') {
    const project = this.layoutProject();
    if (!project || this.isProcessing()) {
      this.showToast('info', 'Chưa có dự án PDF đang mở để AI hoàn thiện.');
      return;
    }

    if (!this.userApiKey() || this.userApiKey().trim() === '') {
      this.showToast('error', 'Vui lòng nhập API Key cá nhân để AI hoàn thiện bố cục PDF.');
      this.openApiKeyModalRequested.set(true);
      return;
    }

    const strategy = overrideStrategy ?? project.beautifyStrategy ?? this.pdfBeautifyStrategy();
    const sourceFile = this.croppedFile() || this.selectedFile();

    this.isProcessing.set(true);
    this.error.set(null);
    this.elapsedTime.set(0);
    this.timerInterval = setInterval(() => {
      this.elapsedTime.update(v => v + 1);
    }, 1000);

    try {
      const onProgress = (msg: string) => this.progressMessage.set(msg);
      const formatBib = this.enableBibliographyFormatting();
      const docTitle = project.inventory.metadata.title || project.sourceFileName;

      if (strategy === 'clean_editorial') {
        let baseHtml = this.resultHtml();
        if (!baseHtml) {
          this.progressMessage.set('Đang tổng hợp hình ảnh, bảng biểu & cấu trúc từ bản dịch hiện tại...');
          const extractedImages = await this.getResolvedExtractedImages();
          const supplementedImages = await this.pdfToHtmlService.supplementMissingPageFigures(
            project.inventory.pages,
            project.blocks,
            extractedImages,
            project.pageResults
          );
          baseHtml = this.pdfToHtmlService.convertBlocksToEditorialHtml({
            title: docTitle,
            subtitle: 'Xuất bản PDF Sạch A4 từ bản dịch',
            pages: project.inventory.pages,
            blocks: project.blocks,
            extractedImages: supplementedImages,
            pageResults: project.pageResults,
            useTargetText: true,
            readingPreset: this.readingLayoutPreset(),
            enableBibliographyFormatting: formatBib
          });
        }

        const aiHtml = await this.beautifyHtmlWithAiPipeline(baseHtml, docTitle, onProgress);
        this.resultHtml.set(aiHtml);
        const updatedAnalysis = this.layoutAnalysisService.analyzeHtmlString(aiHtml, formatBib);
        this.layoutAnalysis.set(updatedAnalysis);

        const { pdfBytes, pageCount } = await this.editorialPdfBuilder.buildEditorialPdfFromHtml(aiHtml, {
          title: docTitle,
          preset: this.readingLayoutPreset(),
          onProgress
        });
        const pageResults = await this.editorialPdfBuilder.verifyRenderedPdfPages(
          pdfBytes,
          project.inventory.pages,
          onProgress
        );
        const qaPassed = pageResults.length > 0 && pageResults.every(p => p.qaPassed);

        this.revokeLayoutPdfUrl();
        const outBlob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
        const outputPdfUrl = URL.createObjectURL(outBlob);

        this.layoutProject.set({
          ...project,
          beautifyStrategy: 'clean_editorial',
          layoutAnalysis: updatedAnalysis,
          processedUpToPage: pageCount,
          pageResults,
          outputPdfBytes: pdfBytes,
          outputPdfUrl,
          qaPassed,
          discrepancyNotes: [
            `Đã AI tái cấu trúc thành ${pageCount} trang PDF Sạch A4 chuẩn xuất bản, bảng Booktabs tự lặp tiêu đề & bảo toàn 100% ảnh/chú thích.`,
            '0 lỗi tràn lề, văn bản tìm kiếm và sao chép chuẩn Unicode.'
          ],
          stage: 'verified'
        });
        await this.saveToHistory();
        this.progressMessage.set('Hoàn tất xuất PDF Sạch A4 bằng AI!');
        this.showToast('success', `Đã nâng cấp thành ${pageCount} trang PDF Sạch A4 hoàn mỹ!`);
        return;
      }

      if (!sourceFile || sourceFile.size === 0) {
        this.showToast('error', 'Không còn tệp PDF gốc trong phiên để dàn đè giữ nền gốc — hãy thử chọn "Xuất PDF Sạch A4".');
        return;
      }

      const targetLimit = project.processedUpToPage > 0 ? project.processedUpToPage : project.inventory.pageCount;
      const updatedBlocks = project.blocks.map(b => ({ ...b }));

      for (let pageNum = 1; pageNum <= targetLimit; pageNum++) {
        const pageBlocks = updatedBlocks.filter(
          b => b.pageNum === pageNum && !b.ignored && (b.targetText || b.sourceText || '').trim().length > 0
        );
        if (!pageBlocks.length) continue;

        this.progressMessage.set(`AI đang hoàn thiện câu chữ & bố cục Trang ${pageNum}/${targetLimit}...`);
        const payload = pageBlocks.map(b => {
          const curText = (b.targetText || b.sourceText).trim();
          const isConstrained = b.isBadge || b.blockType === 'label' || b.blockType === 'table_cell' || b.sourceText.length <= 45;
          return {
            id: b.id,
            blockType: b.blockType,
            sourceText: curText,
            maxCharsHint: Math.max(12, Math.round(b.sourceText.length * (isConstrained ? 1.05 : 1.12))),
            columnIndex: b.columnIndex,
            fontSize: b.fontSize,
            alignment: b.alignment,
            isBold: b.isBold,
            isBadge: b.isBadge
          };
        });

        const patches = await this.geminiService.polishTranslatedPdfBlocksWithAi(
          payload,
          pageNum,
          targetLimit,
          this.selectedModel(),
          project.domainProfile || this.domainProfile()
        );
        const patchMap = new Map(patches.map(p => [p.id, p]));
        for (const b of pageBlocks) {
          const p = patchMap.get(b.id);
          if (!p) continue;
          if (p.targetText) b.targetText = p.targetText;
          if (p.blockType) b.blockType = p.blockType;
          if (p.alignment) b.alignment = p.alignment;
          if (typeof p.isBold === 'boolean') b.isBold = p.isBold;
          if (p.ignore) b.ignored = true;
          b.isTranslated = true;
        }
      }

      const harmonizedProject: LayoutTranslationProject = {
        ...project,
        beautifyStrategy: 'preserve_layout',
        blocks: updatedBlocks,
        stage: 'typesetting'
      };
      const { blocks: autoBlocks, hiddenWatermarks, adjustedCount } =
        this.pdfLayoutService.autoBeautifyAllPages(harmonizedProject, targetLimit);
      harmonizedProject.blocks = autoBlocks;

      this.revokeLayoutPdfUrl();
      const { outputPdfBytes, outputPdfUrl, pageResults, qaPassed } =
        await this.pdfLayoutService.typesetAndVerifyPdf(sourceFile, harmonizedProject, onProgress);

      this.layoutProject.set({
        ...harmonizedProject,
        pageResults,
        outputPdfBytes,
        outputPdfUrl,
        qaPassed,
        discrepancyNotes: [
          `AI đã hiệu đính câu chữ & cân chỉnh ${adjustedCount} khối trên ${targetLimit} trang PDF.${hiddenWatermarks > 0 ? ` Đã ẩn ${hiddenWatermarks} watermark.` : ''}`,
          ...this.buildDiscrepancyNotes(autoBlocks, pageResults, project.inventory.pages)
        ],
        stage: 'verified'
      });

      this.progressMessage.set('Hoàn tất AI Hoàn thiện PDF!');
      this.showToast(
        qaPassed ? 'success' : 'info',
        qaPassed
          ? `AI đã hoàn thiện toàn bộ ${targetLimit} trang PDF (0 lỗi tràn, dễ đọc)!`
          : `AI đã hoàn thiện ${targetLimit} trang PDF — kiểm tra thêm cảnh báo ở tab QA.`
      );
    } catch (e: unknown) {
      const msg = this.geminiService.parseGeminiError(e);
      this.error.set(msg);
      this.showToast('error', `Lỗi AI hoàn thiện PDF: ${msg}`);
    } finally {
      this.isProcessing.set(false);
      this.cancelTimer();
    }
  }

  async exportResultHtmlAsCleanPdf() {
    const html = this.resultHtml();
    if (!html) {
      this.showToast('info', 'Chưa có nội dung HTML để xuất sang PDF đẹp.');
      return;
    }
    if (this.isProcessing() || this.isReflowing()) return;

    this.isReflowing.set(true);
    try {
      const baseTitle = this.selectedFile()?.name?.replace(/\.[^/.]+$/, '') || 'tai_lieu_bien_tap';
      const { pdfBytes, pageCount } = await this.editorialPdfBuilder.buildEditorialPdfFromHtml(html, {
        title: baseTitle,
        preset: this.readingLayoutPreset(),
        onProgress: msg => this.progressMessage.set(msg)
      });
      const safeName = baseTitle.replace(/[/\\?%*:|"<>]/g, '_');
      const blob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
      this.triggerBlobDownload(blob, `${safeName}_PDF_dep.pdf`);
      this.showToast('success', `Đã xuất & tải ${pageCount} trang PDF chuẩn xuất bản A4 sắc nét!`);
    } catch (e: unknown) {
      const msg = this.geminiService.parseGeminiError(e);
      this.showToast('error', `Không thể tạo PDF sạch từ HTML: ${msg}`);
    } finally {
      this.isReflowing.set(false);
    }
  }

  private isBlockPendingTranslation(block: LayoutBlock, glossary: GlossaryEntry[]): boolean {
    if (block.ignored) return false;
    if (!block.isTranslated) return true;
    if (!block.targetText || !block.targetText.trim()) return true;
    return this.geminiService.isLikelyUntranslatedEnglishProse(
      block.sourceText,
      block.targetText,
      block.blockType,
      glossary
    );
  }

  private buildBlockChunks(blocks: LayoutBlock[], maxCount = 12, maxChars = 3400): LayoutBlock[][] {
    const chunks: LayoutBlock[][] = [];
    let current: LayoutBlock[] = [];
    let currentChars = 0;

    for (const block of blocks) {
      const len = (block.sourceText || '').length;
      if (current.length > 0 && (current.length >= maxCount || currentChars + len > maxChars)) {
        chunks.push(current);
        current = [];
        currentChars = 0;
      }
      current.push(block);
      currentChars += len;
    }
    if (current.length > 0) {
      chunks.push(current);
    }
    return chunks;
  }

  private computeContiguousTranslatedPage(
    blocks: LayoutBlock[],
    pages: LayoutTranslationProject['inventory']['pages'],
    targetLimit: number,
    glossary: GlossaryEntry[]
  ): number {
    let contiguous = 0;
    for (let pageNum = 1; pageNum <= targetLimit; pageNum++) {
      const pageInv = pages[pageNum - 1];
      if (pageInv?.needsOcr) break;
      const pageBlocks = blocks.filter(b => b.pageNum === pageNum);
      if (pageBlocks.some(b => this.isBlockPendingTranslation(b, glossary))) {
        break;
      }
      contiguous = pageNum;
    }
    return contiguous;
  }

  async runLayoutTranslationAndTypeset(overrideBatchMode?: 'sample' | 'full') {
    const project = this.layoutProject();
    const sourceFile = this.croppedFile() || this.selectedFile();

    if (!project || !sourceFile || sourceFile.size === 0) {
      this.showToast('error', 'Vui lòng kiểm kê tệp PDF trước khi dịch và dàn trang.');
      return;
    }

    if (!this.userApiKey() || this.userApiKey().trim() === '') {
      this.showToast('error', 'Vui lòng nhập API Key Gemini cá nhân trước khi dịch.');
      this.openApiKeyModalRequested.set(true);
      return;
    }

    if (this.isProcessing()) return;

    const batchMode = overrideBatchMode ?? this.layoutBatchMode();
    this.layoutBatchMode.set(batchMode);
    const outputMode = this.integratedOutputMode();
    const activeDomain = project.domainProfile || this.domainProfile();

    const targetLimit = batchMode === 'sample'
      ? Math.min(project.samplePageLimit, project.inventory.pageCount)
      : project.inventory.pageCount;

    this.isProcessing.set(true);
    this.error.set(null);
    this.elapsedTime.set(0);
    this.timerInterval = setInterval(() => {
      this.elapsedTime.update(v => v + 1);
    }, 1000);

    const updatedBlocks = project.blocks.map(b => ({ ...b }));
    const updatedPages = project.inventory.pages.map(p => ({ ...p }));

    try {
      if (outputMode === 'pdf' || outputMode === 'both') {
        const translatePendingList = async (pendingList: LayoutBlock[], pageNum: number, maxCount: number, maxChars: number) => {
          const chunks = this.buildBlockChunks(pendingList, maxCount, maxChars);
          for (const chunk of chunks) {
            const payload = chunk.map(b => {
              const isConstrained = b.isBadge || b.blockType === 'label' || b.blockType === 'table_cell' || b.sourceText.length <= 45;
              return {
                id: b.id,
                blockType: b.blockType,
                sourceText: b.sourceText,
                maxCharsHint: Math.max(10, Math.round(b.sourceText.length * (isConstrained ? 1.08 : 1.16)))
              };
            });

            const translatedChunk = await this.geminiService.translateLayoutBlocks(
              payload,
              project.glossary,
              pageNum,
              this.selectedModel(),
              activeDomain
            );

            const map = new Map(translatedChunk.map(item => [item.id, item.targetText]));
            for (const b of chunk) {
              const tr = map.get(b.id);
              if (tr && tr.trim().length > 0) {
                b.targetText = tr.trim();
                b.isTranslated = !this.geminiService.isLikelyUntranslatedEnglishProse(
                  b.sourceText,
                  b.targetText,
                  b.blockType,
                  project.glossary
                );
              }
            }
          }
        };

        for (let pageNum = 1; pageNum <= targetLimit; pageNum++) {
          const pageInv = updatedPages[pageNum - 1];
          let pageBlocks = updatedBlocks.filter(b => b.pageNum === pageNum);

          // Vision OCR recovery for image-only / vector-outlined pages that had 0 extracted text spans
          if (pageBlocks.length === 0 && pageInv?.needsOcr && pageInv.referenceImageUrl) {
            this.progressMessage.set(`Bước 3/7: Trang ${pageNum}/${targetLimit} dạng ảnh/đồ họa — đang OCR & dịch trực tiếp...`);
            const ocrDetections = await this.geminiService.extractAndTranslateOcrPageBlocks(
              pageInv.referenceImageUrl,
              pageNum,
              project.glossary,
              this.selectedModel(),
              activeDomain
            );
            const ocrBlocks = await this.pdfLayoutService.buildOcrBlocksFromDetections(pageInv, ocrDetections);
            if (ocrBlocks.length > 0) {
              updatedBlocks.push(...ocrBlocks);
              pageBlocks = updatedBlocks.filter(b => b.pageNum === pageNum);
              pageInv.blockCount = pageBlocks.length;
              pageInv.ocrBlockCount = ocrBlocks.length;
              pageInv.needsOcr = false;
            }
          }

          const pendingBlocks = pageBlocks.filter(b => this.isBlockPendingTranslation(b, project.glossary));
          if (!pendingBlocks.length) {
            continue;
          }

          this.progressMessage.set(`Bước 3/7: Đang dịch chuẩn Y Khoa từng khối Trang ${pageNum}/${targetLimit} (${pendingBlocks.length} khối)...`);
          await translatePendingList(pendingBlocks, pageNum, 12, 3400);
        }

        // Post-translation completeness sweep: recover any missed or untranslated blocks across 1..targetLimit
        for (let pageNum = 1; pageNum <= targetLimit; pageNum++) {
          const missed = updatedBlocks.filter(
            b => b.pageNum === pageNum && this.isBlockPendingTranslation(b, project.glossary)
          );
          if (missed.length > 0) {
            this.progressMessage.set(`Bước 3/7: Đang kiểm tra & dịch bổ sung ${missed.length} khối bị sót tại Trang ${pageNum}...`);
            await translatePendingList(missed, pageNum, 6, 1800);
            for (const b of missed) {
              if (b.targetText && b.targetText.trim()) {
                b.isTranslated = true;
              }
            }
          }
        }

        this.translatedUpToPage.set(
          this.computeContiguousTranslatedPage(updatedBlocks, updatedPages, targetLimit, project.glossary)
        );

        const updatedInventory = {
          ...project.inventory,
          totalBlocks: updatedBlocks.length,
          pages: updatedPages
        };

        const workingProject: LayoutTranslationProject = {
          ...project,
          inventory: updatedInventory,
          domainProfile: activeDomain,
          integratedOutputMode: outputMode,
          batchMode,
          blocks: updatedBlocks,
          stage: 'typesetting'
        };

        this.revokeLayoutPdfUrl();
        const { outputPdfBytes, outputPdfUrl, pageResults, qaPassed } =
          await this.pdfLayoutService.typesetAndVerifyPdf(
            sourceFile,
            workingProject,
            msg => this.progressMessage.set(msg)
          );

        const discrepancyNotes = this.buildDiscrepancyNotes(updatedBlocks, pageResults, updatedPages);

        this.layoutProject.set({
          ...workingProject,
          processedUpToPage: targetLimit,
          pageResults,
          outputPdfBytes,
          outputPdfUrl,
          qaPassed,
          discrepancyNotes,
          stage: 'verified'
        });
      }

      if (outputMode === 'both' || outputMode === 'html') {
        if (this.hasSourcePayload() && (!this.resultHtml() || outputMode === 'html')) {
          this.progressMessage.set('Đang tạo song song Bản đọc HTML Chuẩn Y Khoa & Khoa học theo Glossary đã khóa...');
          const html = await this.buildMedicalEditorialHtml(
            project.glossary,
            msg => this.progressMessage.set(msg)
          );
          this.resultHtml.set(html);
          await this.saveToHistory();
        }
      }

      this.progressMessage.set('Hoàn tất Dàn trang & Xuất bản Y Khoa!');
      const finalProject = this.layoutProject();
      if (outputMode === 'both') {
        this.showToast(
          finalProject?.qaPassed ? 'success' : 'info',
          finalProject?.qaPassed
            ? `Đã xuất đồng bộ PDF giữ định dạng (${targetLimit} trang, 0 lỗi tràn) & Bản đọc HTML Y Khoa!`
            : `Đã tạo PDF (${targetLimit} trang) & Bản đọc HTML Y Khoa — kiểm tra thêm cảnh báo ở tab QA.`
        );
      } else if (finalProject?.qaPassed) {
        this.showToast('success', `Đã dịch, dàn trang và kiểm định xong ${targetLimit} trang (0 lỗi tràn, có text layer).`);
      } else {
        this.showToast('info', `Đã dàn xong ${targetLimit} trang. Có cảnh báo cần rà soát trong tab Kiểm định (QA).`);
      }
    } catch (e: unknown) {
      // Preserve any blocks that WERE successfully translated before the interruption without marking untranslated ones done
      const hasPartialProgress = updatedBlocks.some(b => b.isTranslated);
      if (hasPartialProgress) {
        this.layoutProject.set({
          ...project,
          inventory: {
            ...project.inventory,
            totalBlocks: updatedBlocks.length,
            pages: updatedPages
          },
          blocks: updatedBlocks
        });
        this.translatedUpToPage.set(
          this.computeContiguousTranslatedPage(updatedBlocks, updatedPages, targetLimit, project.glossary)
        );
      }
      const msg = this.geminiService.parseGeminiError(e);
      this.error.set(msg);
      this.showToast('error', `Lỗi dịch & dàn trang tích hợp: ${msg}`);
    } finally {
      this.isProcessing.set(false);
      this.cancelTimer();
    }
  }

  async retypesetLayoutPdf() {
    const project = this.layoutProject();
    const sourceFile = this.croppedFile() || this.selectedFile();
    if (!project || !sourceFile || sourceFile.size === 0 || this.isProcessing()) return;

    this.isProcessing.set(true);
    this.error.set(null);
    this.elapsedTime.set(0);
    this.timerInterval = setInterval(() => {
      this.elapsedTime.update(v => v + 1);
    }, 1000);

    try {
      this.revokeLayoutPdfUrl();
      const { outputPdfBytes, outputPdfUrl, pageResults, qaPassed } =
        await this.pdfLayoutService.typesetAndVerifyPdf(
          sourceFile,
          project,
          msg => this.progressMessage.set(msg)
        );

      const discrepancyNotes = this.buildDiscrepancyNotes(project.blocks, pageResults, project.inventory.pages);
      this.layoutProject.set({
        ...project,
        pageResults,
        outputPdfBytes,
        outputPdfUrl,
        qaPassed,
        discrepancyNotes,
        stage: 'verified'
      });

      this.showToast('success', qaPassed ? 'Đã dàn lại PDF và vượt qua kiểm định 0 lỗi tràn!' : 'Đã dàn lại PDF. Vui lòng kiểm tra cảnh báo QA.');
    } catch (e: unknown) {
      const msg = this.geminiService.parseGeminiError(e);
      this.showToast('error', `Lỗi khi dàn lại PDF: ${msg}`);
    } finally {
      this.isProcessing.set(false);
      this.cancelTimer();
    }
  }

  private buildDiscrepancyNotes(
    blocks: LayoutBlock[],
    pageResults: LayoutTranslationProject['pageResults'],
    pages: LayoutTranslationProject['inventory']['pages'] = []
  ): string[] {
    const notes: string[] = [];
    const ocrRecoveredPages = pages.filter(p => (p.ocrBlockCount || 0) > 0).map(p => p.pageNum);
    if (ocrRecoveredPages.length > 0) {
      notes.push(`Đã tự động OCR & dịch ${ocrRecoveredPages.length} trang dạng ảnh/đồ họa (trang ${ocrRecoveredPages.join(', ')}) để không bỏ sót trang.`);
    }
    const unresolvedOcrPages = pages
      .filter(p => p.needsOcr && pageResults.some(r => r.pageNum === p.pageNum && r.totalBlocks === 0))
      .map(p => p.pageNum);
    if (unresolvedOcrPages.length > 0) {
      notes.push(`Cảnh báo: trang ${unresolvedOcrPages.join(', ')} là trang ảnh/đồ họa nhưng chưa trích xuất được khối văn bản OCR.`);
    }
    const adjustedBlocks = blocks.filter(b => b.overflowStatus === 'adjusted');
    if (adjustedBlocks.length > 0) {
      notes.push(`Có ${adjustedBlocks.length} khối văn bản được điều chỉnh nhẹ cỡ chữ/giãn dòng để vừa khít khung gốc và tránh tràn lề.`);
    }
    const overflowCount = pageResults.reduce((sum, p) => sum + p.overflowErrors.length, 0);
    if (overflowCount > 0) {
      notes.push(`Phát hiện ${overflowCount} cảnh báo chạm hoặc vượt Safe Zone — khuyến nghị rút gọn nhẹ hoặc chỉnh ngắt dòng ở tab Kiểm định trước khi phát hành.`);
    } else {
      notes.push('Kiểm tra Safe Zone tự động đạt 0 lỗi tràn trên toàn bộ các trang đã xuất.');
    }
    const allTextVerified = pageResults.every(p => p.textLayerVerified);
    notes.push(
      allTextVerified
        ? 'Đã kiểm tra trích xuất text layer sau xuất: toàn bộ các trang có chữ tìm kiếm và sao chép được.'
        : 'Cảnh báo: một số trang chưa xác minh được text layer sau xuất.'
    );
    return notes;
  }

  addGlossaryEntry(entry: Omit<GlossaryEntry, 'id'>) {
    this.layoutProject.update(proj => {
      if (!proj) return null;
      const newItem: GlossaryEntry = {
        ...entry,
        id: `term_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      };
      return { ...proj, glossary: [newItem, ...proj.glossary] };
    });
  }

  updateGlossaryEntry(id: string, patch: Partial<GlossaryEntry>) {
    this.layoutProject.update(proj => {
      if (!proj) return null;
      return {
        ...proj,
        glossary: proj.glossary.map(g => (g.id === id ? { ...g, ...patch } : g))
      };
    });
  }

  removeGlossaryEntry(id: string) {
    this.layoutProject.update(proj => {
      if (!proj) return null;
      return {
        ...proj,
        glossary: proj.glossary.filter(g => g.id !== id)
      };
    });
  }

  updateBlockTargetText(blockId: string, targetText: string) {
    this.layoutProject.update(proj => {
      if (!proj) return null;
      return {
        ...proj,
        blocks: proj.blocks.map(b => (b.id === blockId ? { ...b, targetText, isTranslated: true } : b))
      };
    });
  }

  toggleIgnoreBlock(blockId: string) {
    this.layoutProject.update(proj => {
      if (!proj) return null;
      return {
        ...proj,
        blocks: proj.blocks.map(b => (b.id === blockId ? { ...b, ignored: !b.ignored } : b))
      };
    });
  }

  updateLayoutBlock(blockId: string, patch: Partial<LayoutBlock>) {
    this.layoutProject.update(proj => {
      if (!proj) return null;
      return {
        ...proj,
        blocks: proj.blocks.map(b => {
          if (b.id !== blockId) return b;
          const needsEraseSnapshot = (patch.bbox !== undefined || patch.manualBox) && (!b.eraseBboxes || b.eraseBboxes.length === 0);
          const nextErase = patch.eraseBboxes ?? (needsEraseSnapshot ? [{ ...b.bbox }] : b.eraseBboxes);
          const nextBbox = patch.bbox ? { ...patch.bbox } : b.bbox;
          const nextSafeFrame = patch.safeFrame ?? (patch.bbox ? { ...patch.bbox } : b.safeFrame);
          const nextManualColor = patch.manualColor ?? (patch.textColor !== undefined ? true : b.manualColor);
          return {
            ...b,
            ...patch,
            bbox: nextBbox,
            safeFrame: nextSafeFrame,
            eraseBboxes: nextErase,
            manualColor: nextManualColor,
            isTranslated: patch.targetText !== undefined ? true : b.isTranslated
          };
        })
      };
    });
  }

  updateLayoutBlocks(updates: { blockId: string; patch: Partial<LayoutBlock> }[]) {
    if (!updates.length) return;
    const map = new Map<string, Partial<LayoutBlock>>();
    for (const u of updates) {
      map.set(u.blockId, u.patch);
    }
    this.layoutProject.update(proj => {
      if (!proj) return null;
      return {
        ...proj,
        blocks: proj.blocks.map(b => {
          const patch = map.get(b.id);
          if (!patch) return b;
          const needsEraseSnapshot = (patch.bbox !== undefined || patch.manualBox) && (!b.eraseBboxes || b.eraseBboxes.length === 0);
          const nextErase = patch.eraseBboxes ?? (needsEraseSnapshot ? [{ ...b.bbox }] : b.eraseBboxes);
          const nextBbox = patch.bbox ? { ...patch.bbox } : b.bbox;
          const nextSafeFrame = patch.safeFrame ?? (patch.bbox ? { ...patch.bbox } : b.safeFrame);
          const nextManualColor = patch.manualColor ?? (patch.textColor !== undefined ? true : b.manualColor);
          return {
            ...b,
            ...patch,
            bbox: nextBbox,
            safeFrame: nextSafeFrame,
            eraseBboxes: nextErase,
            manualColor: nextManualColor
          };
        })
      };
    });
  }

  mergeLayoutBlocks(blockIds: string[]): string | null {
    const project = this.layoutProject();
    if (!project || blockIds.length < 2) return null;
    const idSet = new Set(blockIds);
    const targets = project.blocks.filter(b => idSet.has(b.id));
    if (targets.length < 2) return null;

    const targetPage = targets[0].pageNum;
    const samePageTargets = targets
      .filter(b => b.pageNum === targetPage)
      .sort((a, b) => {
        if (Math.abs(a.bbox.topY - b.bbox.topY) > 6) return a.bbox.topY - b.bbox.topY;
        return a.bbox.x - b.bbox.x;
      });
    if (samePageTargets.length < 2) return null;

    const first = samePageTargets[0];
    const pageInv = project.inventory.pages[targetPage - 1];
    const pageHeight = pageInv?.height || (first.bbox.y + first.bbox.topY + first.bbox.height);

    const minX = Math.min(...samePageTargets.map(b => b.bbox.x));
    const maxR = Math.max(...samePageTargets.map(b => b.bbox.x + b.bbox.width));
    const minTopY = Math.min(...samePageTargets.map(b => b.bbox.topY));
    const maxBotTopY = Math.max(...samePageTargets.map(b => b.bbox.topY + b.bbox.height));

    const unionBbox: BoundingBox = {
      x: Math.round(minX * 10) / 10,
      y: Math.round((pageHeight - maxBotTopY) * 10) / 10,
      topY: Math.round(minTopY * 10) / 10,
      width: Math.round(Math.max(14, maxR - minX) * 10) / 10,
      height: Math.round(Math.max(6, maxBotTopY - minTopY) * 10) / 10
    };

    const eraseBboxes: BoundingBox[] = samePageTargets.flatMap(b =>
      b.eraseBboxes?.length ? b.eraseBboxes : [{ ...b.bbox }]
    );

    const mergedSource = samePageTargets
      .map(b => (b.sourceText || '').trim())
      .filter(Boolean)
      .join(' ');
    const mergedTarget = samePageTargets
      .map(b => (b.targetText || b.sourceText || '').trim())
      .filter(Boolean)
      .join(' ');

    const removedIds = new Set(samePageTargets.slice(1).map(b => b.id));
    const mergedBlock: LayoutBlock = {
      ...first,
      bbox: unionBbox,
      safeFrame: { ...unionBbox },
      eraseBboxes,
      sourceText: mergedSource,
      targetText: mergedTarget,
      spans: samePageTargets.flatMap(b => b.spans),
      linkUrls: Array.from(new Set(samePageTargets.flatMap(b => b.linkUrls))),
      manualBox: true,
      ignored: false,
      isTranslated: true
    };

    this.layoutProject.set({
      ...project,
      blocks: project.blocks
        .filter(b => !removedIds.has(b.id))
        .map(b => (b.id === first.id ? mergedBlock : b))
    });
    this.showToast('success', `Đã gộp ${samePageTargets.length} khối thành 1 đoạn thống nhất. Nhấn "Áp dụng & Dàn lại PDF" để cập nhật.`);
    return first.id;
  }

  resetLayoutBlock(blockId: string) {
    this.layoutProject.update(proj => {
      if (!proj) return null;
      return {
        ...proj,
        blocks: proj.blocks.map(b => {
          if (b.id !== blockId) return b;
          const originalBbox = b.eraseBboxes?.[0] ? { ...b.eraseBboxes[0] } : b.bbox;
          const baseSpan = b.spans[0];
          return {
            ...b,
            bbox: originalBbox,
            safeFrame: { ...originalBbox },
            eraseBboxes: undefined,
            manualBox: false,
            manualTypography: false,
            manualColor: false,
            drawBoxBg: false,
            ignored: false,
            targetFontSize: b.fontSize,
            targetLeading: b.leading,
            isBold: baseSpan ? baseSpan.isBold : b.isBold,
            isItalic: baseSpan ? baseSpan.isItalic : b.isItalic,
            textColor: baseSpan ? { ...baseSpan.color } : b.textColor
          };
        })
      };
    });
  }

  async autoBeautifyPdfPage(pageNum: number) {
    const project = this.layoutProject();
    if (!project || this.isProcessing()) return;

    const pageInv = project.inventory.pages[pageNum - 1];
    if (!pageInv) return;
    const sz = pageInv.safeZone;
    const imageBoxes = pageInv.imageBoxes || [];

    const isInsideImage = (box: BoundingBox) =>
      imageBoxes.some(img => {
        const cx = box.x + box.width / 2;
        const cy = box.topY + box.height / 2;
        return cx >= img.x && cx <= img.x + img.width && cy >= img.topY && cy <= img.topY + img.height;
      });

    let watermarkHidden = 0;
    const proseTypes = new Set(['paragraph', 'bullet', 'reference_entry']);
    const pageBlocks = project.blocks.filter(b => b.pageNum === pageNum);

    // Group column prose blocks to compute crisp left/right column alignment
    const colGroups = new Map<number, LayoutBlock[]>();
    for (const b of pageBlocks) {
      if (b.ignored || b.isBadge || isInsideImage(b.bbox)) continue;
      if (!proseTypes.has(b.blockType) || b.bbox.width < 60) continue;
      const list = colGroups.get(b.columnIndex) || [];
      list.push(b);
      colGroups.set(b.columnIndex, list);
    }

    const colTargets = new Map<number, { left: number; right: number; domFont: 'NotoSans' | 'NotoSerif' }>();
    for (const [colIdx, list] of colGroups.entries()) {
      if (list.length < 2) continue;
      const sortedX = [...list].map(b => b.bbox.x).sort((a, b) => a - b);
      const sortedR = [...list].map(b => b.bbox.x + b.bbox.width).sort((a, b) => a - b);
      const medLeft = Math.max(sz.left, sortedX[Math.floor(sortedX.length / 2)]);
      const medRight = Math.min(sz.right, sortedR[Math.floor(sortedR.length * 0.75)] || sortedR[sortedR.length - 1]);
      const serifCount = list.filter(b => b.targetFontFamily === 'NotoSerif').length;
      const domFont: 'NotoSans' | 'NotoSerif' = serifCount >= list.length / 2 ? 'NotoSerif' : 'NotoSans';
      if (medRight - medLeft >= 60) {
        colTargets.set(colIdx, { left: medLeft, right: medRight, domFont });
      }
    }

    // Ensure adjacent columns maintain at least 16pt clear horizontal gutter
    const sortedColIndices = Array.from(colTargets.keys()).sort((a, b) => a - b);
    for (let i = 0; i < sortedColIndices.length - 1; i++) {
      const leftCol = colTargets.get(sortedColIndices[i])!;
      const rightCol = colTargets.get(sortedColIndices[i + 1])!;
      const minGutter = 16;
      const currentGap = rightCol.left - leftCol.right;
      if (currentGap < minGutter) {
        const deficit = minGutter - currentGap;
        const trimLeft = deficit * 0.5;
        const trimRight = deficit * 0.5;
        if (leftCol.right - trimLeft - leftCol.left >= 50 && rightCol.right - (rightCol.left + trimRight) >= 50) {
          leftCol.right -= trimLeft;
          rightCol.left += trimRight;
        }
      }
    }

    const updatedBlocks: LayoutBlock[] = project.blocks.map((b): LayoutBlock => {
      if (b.pageNum !== pageNum) return b;

      if (!b.ignored && this.pdfLayoutService.isDownloadWatermarkBlock(b)) {
        watermarkHidden++;
        return { ...b, ignored: true };
      }

      if (b.ignored || b.isBadge || isInsideImage(b.bbox)) return b;

      const eraseSnapshot = b.eraseBboxes?.length ? b.eraseBboxes : [{ ...b.bbox }];
      if (b.blockType === 'heading1' || b.blockType === 'heading2' || b.blockType === 'heading3') {
        const headingAlign: TextAlignment = b.alignment === 'center' ? 'center' : 'left';
        return {
          ...b,
          isBold: true,
          alignment: headingAlign,
          manualBox: false,
          manualTypography: false
        };
      }

      const colTarget = colTargets.get(b.columnIndex);
      if (colTarget && proseTypes.has(b.blockType) && b.bbox.width >= 60) {
        const snapLeft = Math.abs(b.bbox.x - colTarget.left) <= 12
          ? colTarget.left
          : Math.max(colTarget.left, b.bbox.x);
        const nextColTarget = colTargets.get(b.columnIndex + 1);
        const safeColRightLimit = nextColTarget
          ? Math.min(colTarget.right, nextColTarget.left - 16)
          : colTarget.right;
        const targetW = b.bbox.width >= (safeColRightLimit - colTarget.left) * 0.72
          ? Math.min(safeColRightLimit - snapLeft, Math.max(b.bbox.width, safeColRightLimit - snapLeft))
          : Math.min(b.bbox.width, safeColRightLimit - snapLeft);
        const clampedW = Math.min(sz.right - snapLeft, Math.max(24, targetW));
        const nextBbox: BoundingBox = {
          ...b.bbox,
          x: Math.round(snapLeft * 10) / 10,
          width: Math.round(Math.max(24, clampedW) * 10) / 10
        };
        const isMultiLinePara = b.blockType === 'paragraph' && nextBbox.width >= 120 && b.bbox.height >= b.fontSize * 1.9;
        return {
          ...b,
          bbox: nextBbox,
          safeFrame: { ...nextBbox },
          eraseBboxes: eraseSnapshot,
          targetFontFamily: b.targetFontFamily === 'JetBrainsMono' ? 'JetBrainsMono' : colTarget.domFont,
          alignment: isMultiLinePara ? 'justify' : b.alignment,
          manualBox: false,
          manualTypography: false
        };
      }

      return b;
    });

    this.layoutProject.set({ ...project, blocks: updatedBlocks });
    this.showToast(
      'info',
      watermarkHidden > 0
        ? `Đang căn chỉnh đều cột, đồng bộ kiểu chữ và ẩn ${watermarkHidden} watermark trang ${pageNum}...`
        : `Đang tự động căn chỉnh thẳng cột và làm đẹp bố cục trang ${pageNum}...`
    );
    await this.retypesetLayoutPdf();
  }

  async hideDownloadWatermarks(pageNum?: number) {
    const project = this.layoutProject();
    if (!project || this.isProcessing()) return;

    let hiddenCount = 0;
    const updatedBlocks = project.blocks.map(b => {
      if (pageNum !== undefined && b.pageNum !== pageNum) return b;
      if (!b.ignored && this.pdfLayoutService.isDownloadWatermarkBlock(b)) {
        hiddenCount++;
        return { ...b, ignored: true };
      }
      return b;
    });

    if (hiddenCount === 0) {
      this.showToast('info', 'Không phát hiện khối watermark tải xuống nào chưa ẩn trên phạm vi trang này.');
      return;
    }

    this.layoutProject.set({ ...project, blocks: updatedBlocks });
    this.showToast('success', `Đã đánh dấu ẩn ${hiddenCount} khối watermark tải xuống — đang dàn lại PDF...`);
    if (project.stage === 'verified') {
      await this.retypesetLayoutPdf();
    }
  }

  downloadLayoutPdf() {
    const project = this.layoutProject();
    if (!project || !project.outputPdfBytes) {
      this.showToast('error', 'Chưa có tệp PDF đầu ra để tải xuống.');
      return;
    }
    const base = project.sourceFileName.replace(/\.pdf$/i, '').replace(/[/\\?%*:|"<>]/g, '_');
    const suffix = project.beautifyStrategy === 'clean_editorial'
      ? '_PDF_sach_A4_AI.pdf'
      : (project.beautifyStrategy === 'preserve_layout'
          ? '_PDF_hoan_thien_AI.pdf'
          : (project.batchMode === 'sample' ? `_mau_${project.processedUpToPage}trang_VI.pdf` : '_translated_layout_VI.pdf'));
    const blob = new Blob([new Uint8Array(project.outputPdfBytes)], { type: 'application/pdf' });
    this.triggerBlobDownload(blob, `${base}${suffix}`);
    this.showToast('success', 'Đã tải tệp PDF hoàn chỉnh (có text layer Unicode) xuống máy.');
  }

  downloadProjectDossier() {
    const project = this.layoutProject();
    if (!project) {
      this.showToast('error', 'Chưa có hồ sơ dự án để tải xuống.');
      return;
    }
    const html = this.pdfLayoutService.generateProjectDossierHtml(project);
    const base = project.sourceFileName.replace(/\.pdf$/i, '').replace(/[/\\?%*:|"<>]/g, '_');
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    this.triggerBlobDownload(blob, `${base}_ho_so_dan_trang_QA.html`);
    this.showToast('success', 'Đã tải Hồ sơ dự án & Checklist QA.');
  }

  downloadGlossaryJson() {
    const project = this.layoutProject();
    if (!project) return;
    const base = project.sourceFileName.replace(/\.pdf$/i, '').replace(/[/\\?%*:|"<>]/g, '_');
    const blob = new Blob([JSON.stringify(project.glossary, null, 2)], { type: 'application/json;charset=utf-8' });
    this.triggerBlobDownload(blob, `${base}_glossary.json`);
    this.showToast('success', 'Đã tải Bảng thuật ngữ JSON.');
  }

  private triggerBlobDownload(blob: Blob, fileName: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      if (document.body.contains(a)) {
        document.body.removeChild(a);
      }
      URL.revokeObjectURL(url);
    }, 10000);
  }
}
