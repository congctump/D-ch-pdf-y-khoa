import { Injectable } from '@angular/core';
import { PDFDocument } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';

// Polyfill for browsers missing Symbol.asyncIterator on ReadableStream (e.g. Safari, iOS, WebKit)
if (typeof ReadableStream !== 'undefined' && !(Symbol.asyncIterator in ReadableStream.prototype)) {
  Object.defineProperty(ReadableStream.prototype, Symbol.asyncIterator, {
    value: async function* (this: ReadableStream) {
      const reader = this.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) return;
          yield value;
        }
      } finally {
        reader.releaseLock();
      }
    },
    writable: true,
    configurable: true
  });
}

pdfjsLib.GlobalWorkerOptions.workerSrc = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjsLib.version}/build/pdf.worker.min.mjs`;

export interface PdfCropResult {
  fileBase64: string;
  croppedFile: File;
}

@Injectable({
  providedIn: 'root'
})
export class PdfService {

  async hashFile(file: File): Promise<string> {
    const buffer = await file.arrayBuffer();
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const sha256 = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    // Thêm mốc thời gian (timestamp) để đảm bảo tính duy nhất tuyệt đối cho mỗi phiên dịch,
    // tránh trùng lặp hoặc chia sẻ tài nguyên ảnh giữa các lần dịch khác nhau.
    return `${sha256}_${Date.now()}`;
  }

  async extractTextFromPdfBuffer(buffer: ArrayBuffer): Promise<string> {
    try {
      const uint8Data = new Uint8Array(buffer.slice(0));
      const loadingTask = pdfjsLib.getDocument({
        data: uint8Data,
        useSystemFonts: true
      });
      const pdf = await loadingTask.promise;
      const pagesText: string[] = [];

      for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
        try {
          const page = await pdf.getPage(pageNum);
          const textContent = await page.getTextContent();
          const pageLines: string[] = [];
          let currentLine = '';
          let lastY: number | null = null;
          
          if (textContent && Array.isArray(textContent.items)) {
            for (const item of textContent.items) {
              if (item && typeof item === 'object' && 'str' in item) {
                const strItem = item as { str: string; transform?: number[] };
                const y = strItem.transform ? strItem.transform[5] : null;
                if (lastY !== null && y !== null && Math.abs(y - lastY) > 5) {
                  if (currentLine.trim()) pageLines.push(currentLine.trim());
                  currentLine = strItem.str;
                } else {
                  currentLine += (currentLine ? ' ' : '') + strItem.str;
                }
                lastY = y;
              }
            }
          }
          if (currentLine.trim()) pageLines.push(currentLine.trim());
          pagesText.push(`--- TRANG ${pageNum} ---\n` + (pageLines.length ? pageLines.join('\n') : '(Không có văn bản dạng selectable)'));
        } catch (pageErr) {
          console.warn(`Lỗi đọc trang ${pageNum}:`, pageErr);
          pagesText.push(`--- TRANG ${pageNum} ---\n(Lỗi trích xuất văn bản trang này)`);
        }
      }
      return pagesText.join('\n\n');
    } catch (e) {
      console.warn('Lỗi trích xuất văn bản từ PDF:', e);
      return '';
    }
  }

  async extractImagesFromPDF(file: File): Promise<{ id: string, dataUrl: string }[]> {
    const arrayBuffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({
      data: new Uint8Array(arrayBuffer),
      useSystemFonts: true
    }).promise;
    const images: { id: string, dataUrl: string }[] = [];
    const seenHashes = new Set<string>();
    let imgCount = 0;

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      // Use 1.5x scale for sharper rendering of embedded graphics and scans
      const viewport = page.getViewport({ scale: 1.5 });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) continue;

      const originalDrawImage = ctx.drawImage;
      const originalPutImageData = ctx.putImageData;
      
      const extractAndSave = (source: HTMLImageElement | HTMLCanvasElement | ImageBitmap) => {
        let w = source.width;
        let h = source.height;
        // Don't filter out small diagram elements/icons - keep threshold small (20x20)
        if (w < 20 || h < 20) return;

        let scale = 1;
        if (w > 2400) {
          scale = 2400 / w;
          w = 2400;
          h = Math.round(h * scale);
        }
        
        const tempCanvas = document.createElement('canvas');
        tempCanvas.width = w;
        tempCanvas.height = h;
        const tempCtx = tempCanvas.getContext('2d', { willReadFrequently: true });
        if (tempCtx) {
          tempCtx.imageSmoothingEnabled = true;
          tempCtx.imageSmoothingQuality = 'high';
          tempCtx.drawImage(source as CanvasImageSource, 0, 0, w, h);
          const format = this.detectOptimalImageFormat(tempCtx, w, h);
          const dataUrl = tempCanvas.toDataURL(format.mimeType, format.quality);
          
          // Fast deduplication signature based on dimension and head of data
          const signature = `${w}x${h}_${dataUrl.substring(dataUrl.length - 80)}`;
          if (seenHashes.has(signature)) return;
          seenHashes.add(signature);

          imgCount++;
          // Clean, predictable ID for LLMs: img_1, img_2, etc.
          images.push({ id: `img_${imgCount}`, dataUrl });
        }
      };

      (ctx as unknown as { drawImage: (...args: unknown[]) => void }).drawImage = function(...args: unknown[]) {
        const imgSource = args[0];
        try {
          if (imgSource instanceof HTMLImageElement || imgSource instanceof HTMLCanvasElement || imgSource instanceof ImageBitmap) {
            extractAndSave(imgSource);
          }
        } catch { /* ignore extraction errors */ }
        return (originalDrawImage as (...a: unknown[]) => void).apply(this, args);
      };

      (ctx as unknown as { putImageData: (...args: unknown[]) => void }).putImageData = function(...args: unknown[]) {
        const imgData = args[0];
        try {
          if (imgData instanceof ImageData) {
            const tempCanvas = document.createElement('canvas');
            tempCanvas.width = imgData.width;
            tempCanvas.height = imgData.height;
            const tempCtx = tempCanvas.getContext('2d', { willReadFrequently: true });
            tempCtx?.putImageData(imgData, 0, 0);
            extractAndSave(tempCanvas);
          }
        } catch { /* ignore extraction errors */ }
        return (originalPutImageData as (...a: unknown[]) => void).apply(this, args);
      };

      try {
        await page.render({ canvasContext: ctx, viewport: viewport } as unknown as Parameters<typeof page.render>[0]).promise;
      } catch (err) {
        console.warn(`Error rendering page ${pageNum} for image extraction:`, err);
      }
    }
    
    return images;
  }

  private detectOptimalImageFormat(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number
  ): { mimeType: 'image/png' | 'image/jpeg'; quality?: number } {
    try {
      const imageData = ctx.getImageData(0, 0, width, height);
      const data = imageData.data;
      const totalPixels = width * height;
      const step = Math.max(1, Math.floor(totalPixels / 2500));

      let hasTransparency = false;
      const colorSet = new Set<number>();

      for (let i = 0; i < data.length; i += step * 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const a = data[i + 3];

        if (a < 250) {
          hasTransparency = true;
          break;
        }

        const quantized = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        colorSet.add(quantized);
      }

      if (hasTransparency || colorSet.size < 350) {
        return { mimeType: 'image/png' };
      }

      return { mimeType: 'image/jpeg', quality: 0.95 };
    } catch {
      return { mimeType: 'image/jpeg', quality: 0.95 };
    }
  }

  async getPageCount(file: File): Promise<number> {
    const arrayBuffer = await file.arrayBuffer();
    const pdfDoc = await PDFDocument.load(arrayBuffer);
    return pdfDoc.getPageCount();
  }

  async cropPdf(file: File, start: number, end: number, totalPages: number): Promise<PdfCropResult> {
    if (start > end) {
      throw new Error('Trang bắt đầu không được lớn hơn trang kết thúc.');
    }

    const arrayBuffer = await file.arrayBuffer();
    const originalPdf = await PDFDocument.load(arrayBuffer);
    const newPdf = await PDFDocument.create();

    const pageIndices = [];
    for (let i = start - 1; i < Math.min(end, totalPages); i++) {
      pageIndices.push(i);
    }

    const copiedPages = await newPdf.copyPages(originalPdf, pageIndices);
    copiedPages.forEach(page => newPdf.addPage(page));

    const pdfBytes = await newPdf.save();
    const croppedBlob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
    const croppedFileObj = new File([croppedBlob], file.name, { type: 'application/pdf' });

    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const base64String = (reader.result as string).split(',')[1];
        resolve({
          fileBase64: base64String,
          croppedFile: croppedFileObj
        });
      };
      reader.onerror = () => reject(new Error('Lỗi khi đọc file cắt.'));
      reader.readAsDataURL(croppedFileObj);
    });
  }

  async countPdfTokens(file: File | Blob): Promise<number> {
    try {
      const arrayBuffer = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({
        data: new Uint8Array(arrayBuffer),
        useSystemFonts: true
      }).promise;
      let totalChars = 0;
      const numPages = pdf.numPages;

      for (let pageNum = 1; pageNum <= numPages; pageNum++) {
        try {
          const page = await pdf.getPage(pageNum);
          const textContent = await page.getTextContent();
          const pageText = textContent.items
            .map((item: unknown) => {
              if (item && typeof item === 'object' && 'str' in item) {
                return (item as { str: string }).str;
              }
              return '';
            })
            .join(' ');
          totalChars += pageText.trim().length;
        } catch {
          // ignore page text extraction failure
        }
      }

      // Gemini standard PDF token estimation:
      // - Text tokens: ~1 token per 3.8 characters
      // - Page visual layout/rasterization: ~258 tokens per page
      const textTokens = Math.ceil(totalChars / 3.8);
      const pageTokens = numPages * 258;

      return Math.max(1, textTokens + pageTokens);
    } catch (e) {
      console.warn('Error counting PDF tokens with pdfjs:', e);
      return 500;
    }
  }
}
