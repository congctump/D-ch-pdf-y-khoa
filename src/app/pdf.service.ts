import { Injectable } from '@angular/core';
import { PDFDocument } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import { ExtractedImage } from './image-processor.service';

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

export const MAX_INLINE_BASE64_BYTES = 16 * 1024 * 1024; // 16MB threshold for eager base64 strings

export interface PdfCropResult {
  fileBase64: string;
  croppedFile: File;
}

@Injectable({
  providedIn: 'root'
})
export class PdfService {

  async hashFile(file: File): Promise<string> {
    const LARGE_HASH_THRESHOLD = 40 * 1024 * 1024;
    let bufferToHash: ArrayBuffer;

    if (file.size > LARGE_HASH_THRESHOLD) {
      // Fast deterministic fingerprint from head + middle + tail + metadata for huge files
      const SLICE_SIZE = 2 * 1024 * 1024;
      const head = await file.slice(0, SLICE_SIZE).arrayBuffer();
      const midStart = Math.max(0, Math.floor(file.size / 2 - SLICE_SIZE / 2));
      const mid = await file.slice(midStart, midStart + SLICE_SIZE).arrayBuffer();
      const tailStart = Math.max(0, file.size - SLICE_SIZE);
      const tail = await file.slice(tailStart, file.size).arrayBuffer();
      const meta = new TextEncoder().encode(`${file.name}:${file.size}:${file.lastModified}`);
      const combined = new Uint8Array(head.byteLength + mid.byteLength + tail.byteLength + meta.byteLength);
      let offset = 0;
      combined.set(new Uint8Array(head), offset);
      offset += head.byteLength;
      combined.set(new Uint8Array(mid), offset);
      offset += mid.byteLength;
      combined.set(new Uint8Array(tail), offset);
      offset += tail.byteLength;
      combined.set(meta, offset);
      bufferToHash = combined.buffer;
    } else {
      bufferToHash = await file.arrayBuffer();
    }

    const hashBuffer = await crypto.subtle.digest('SHA-256', bufferToHash);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const sha256 = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    // Thêm mốc thời gian (timestamp) để đảm bảo tính duy nhất tuyệt đối cho mỗi phiên dịch,
    // tránh trùng lặp hoặc chia sẻ tài nguyên ảnh giữa các lần dịch khác nhau.
    return `${sha256}_${Date.now()}`;
  }

  async extractTextFromPdfBuffer(buffer: ArrayBuffer): Promise<string> {
    let pdf: pdfjsLib.PDFDocumentProxy | null = null;
    try {
      const uint8Data = new Uint8Array(buffer.slice(0));
      const loadingTask = pdfjsLib.getDocument({
        data: uint8Data,
        useSystemFonts: true
      });
      pdf = await loadingTask.promise;
      const pagesText: string[] = [];

      for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
        let page: pdfjsLib.PDFPageProxy | null = null;
        try {
          page = await pdf.getPage(pageNum);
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
        } finally {
          try {
            page?.cleanup();
          } catch {
            // ignore cleanup error
          }
        }
      }
      return pagesText.join('\n\n');
    } catch (e) {
      console.warn('Lỗi trích xuất văn bản từ PDF:', e);
      return '';
    } finally {
      if (pdf) {
        try {
          await (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.();
        } catch {
          // ignore destroy error
        }
      }
    }
  }

  async extractImagesFromPDF(file: File): Promise<ExtractedImage[]> {
    let blobUrl: string | null = null;
    let pdf: pdfjsLib.PDFDocumentProxy;
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && file.size > MAX_INLINE_BASE64_BYTES) {
      try {
        blobUrl = URL.createObjectURL(file);
        pdf = await pdfjsLib.getDocument({
          url: blobUrl,
          useSystemFonts: true
        }).promise;
      } catch {
        if (blobUrl) {
          URL.revokeObjectURL(blobUrl);
          blobUrl = null;
        }
        const arrayBuffer = await file.arrayBuffer();
        pdf = await pdfjsLib.getDocument({
          data: new Uint8Array(arrayBuffer),
          useSystemFonts: true
        }).promise;
      }
    } else {
      const arrayBuffer = await file.arrayBuffer();
      pdf = await pdfjsLib.getDocument({
        data: new Uint8Array(arrayBuffer),
        useSystemFonts: true
      }).promise;
    }

    const images: ExtractedImage[] = [];
    const seenHashes = new Set<string>();
    let imgCount = 0;

    // Pattern to identify figure/diagram captions (exclude Table/Bảng which must stay as HTML <table>)
    const captionStartRegex = /^\s*(?:Figure|Fig\.?|Hình|Sơ đồ|Biểu đồ|Chart|Diagram|Scheme|Graph|Plate|Illustration|Ảnh|Photo|Bản đồ|Map|Lưu đồ)\s*(?:(\d+)([a-z]?))?(?:\s*[:.\-–—]|\s+\S)/i;

    try {
      for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
        let page: pdfjsLib.PDFPageProxy | null = null;
        try {
          page = await pdf.getPage(pageNum);
          const scale = 2.0; // Retina 2x rendering for crisp diagram and chart quality
          const viewport = page.getViewport({ scale });

        // 1. Extract text content on this page to identify captions and paragraphs
        const textContent = await page.getTextContent();
        interface VisualItem {
          str: string;
          x: number;
          y: number;
          top: number;
          bottom: number;
          width: number;
          height: number;
        }

        interface VisualLine {
          text: string;
          items: VisualItem[];
          minX: number;
          maxX: number;
          top: number;
          bottom: number;
          baseline: number;
          fontHeight: number;
          isCaption?: boolean;
          isParagraph?: boolean;
        }

        const rawItems: VisualItem[] = [];
        for (const item of textContent.items) {
          if ('str' in item && typeof item.str === 'string' && item.transform) {
            const transform = item.transform as number[];
            const [vx, vy] = viewport.convertToViewportPoint(transform[4], transform[5]);
            const fontHeight = Math.max(8, Math.hypot(transform[2], transform[3]) * viewport.scale);
            const itemW = (item.width || 0) * viewport.scale;
            rawItems.push({
              str: item.str,
              x: vx,
              y: vy,
              top: vy - fontHeight * 0.85,
              bottom: vy + fontHeight * 0.2,
              width: itemW,
              height: fontHeight
            });
          }
        }

        // Group text items into lines
        const sortedItems = [...rawItems].sort((a, b) => {
          if (Math.abs(a.y - b.y) > 4) {
            return a.y - b.y;
          }
          return a.x - b.x;
        });

        const lines: VisualLine[] = [];
        for (const item of sortedItems) {
          if (!item.str.trim()) continue;
          let line = lines.find(l => Math.abs(l.baseline - item.y) <= Math.max(l.fontHeight, item.height) * 0.45);
          if (!line) {
            line = {
              text: item.str,
              items: [item],
              minX: item.x,
              maxX: item.x + item.width,
              top: item.top,
              bottom: item.bottom,
              baseline: item.y,
              fontHeight: item.height
            };
            lines.push(line);
          } else {
            line.items.push(item);
            line.minX = Math.min(line.minX, item.x);
            line.maxX = Math.max(line.maxX, item.x + item.width);
            line.top = Math.min(line.top, item.top);
            line.bottom = Math.max(line.bottom, item.bottom);
            line.fontHeight = Math.max(line.fontHeight, item.height);
          }
        }

        for (const line of lines) {
          line.items.sort((a, b) => a.x - b.x);
          line.text = line.items.map(i => i.str).join(' ').replace(/\s+/g, ' ').trim();
        }
        lines.sort((a, b) => a.top - b.top);

        // Detect figure captions on this page
        interface CaptionMeta {
          figNum: string;
          subLetter: string;
          top: number;
          bottom: number;
          minX: number;
          maxX: number;
          text: string;
        }

        const captions: CaptionMeta[] = [];
        let unnumberedCapSeq = 0;
        for (let i = 0; i < lines.length; i++) {
          const l = lines[i];
          const match = l.text.match(captionStartRegex);
          if (match && !/^\s*(?:Bảng|Table|Tab\.?)\b/i.test(l.text)) {
            l.isCaption = true;
            const figNum = match[1] || `p${pageNum}_${++unnumberedCapSeq}`;
            const subLetter = (match[2] || '').toLowerCase();
            const captionGroup = [l];

            let j = i + 1;
            while (j < lines.length) {
              const nextLine = lines[j];
              if (
                nextLine.top - captionGroup[captionGroup.length - 1].bottom < l.fontHeight * 1.8 &&
                !captionStartRegex.test(nextLine.text) &&
                Math.abs(nextLine.minX - l.minX) < 120
              ) {
                nextLine.isCaption = true;
                captionGroup.push(nextLine);
                j++;
              } else {
                break;
              }
            }

            captions.push({
              figNum,
              subLetter,
              top: Math.min(...captionGroup.map(c => c.top)),
              bottom: Math.max(...captionGroup.map(c => c.bottom)),
              minX: Math.min(...captionGroup.map(c => c.minX)),
              maxX: Math.max(...captionGroup.map(c => c.maxX)),
              text: captionGroup.map(c => c.text).join(' ')
            });
          }
        }

        // Classify real narrative prose paragraphs (do NOT mark short chart axis ticks or flowchart box labels as prose!)
        for (let i = 0; i < lines.length; i++) {
          const l = lines[i];
          if (l.isCaption) continue;
          const lineW = l.maxX - l.minX;
          const prev = i > 0 ? lines[i - 1] : null;
          const next = i + 1 < lines.length ? lines[i + 1] : null;
          const hasAdjacentProseNeighbor = Boolean(
            (prev && !prev.isCaption && Math.abs(l.top - prev.bottom) < l.fontHeight * 1.6 && Math.abs(l.minX - prev.minX) < 28 && (prev.maxX - prev.minX) > viewport.width * 0.28) ||
            (next && !next.isCaption && Math.abs(next.top - l.bottom) < l.fontHeight * 1.6 && Math.abs(next.minX - l.minX) < 28 && (next.maxX - next.minX) > viewport.width * 0.28)
          );
          const isWideProseSentence =
            lineW > viewport.width * 0.34 &&
            (l.text.length >= 65 || (l.text.length >= 42 && hasAdjacentProseNeighbor));
          const isFullSentenceEnd = l.text.length >= 80 && /[.!?]$/.test(l.text);
          if (isWideProseSentence || isFullSentenceEnd || (hasAdjacentProseNeighbor && l.text.length >= 38)) {
            l.isParagraph = true;
          }
        }

        // 2. Extract ALL Native Embedded Images (XObjects) from this page stream
        let pageNativeCount = 0;
        try {
          const ops = await page.getOperatorList();
          for (let i = 0; i < ops.fnArray.length; i++) {
            const fn = ops.fnArray[i];
            if (
              fn === pdfjsLib.OPS.paintImageXObject ||
              fn === pdfjsLib.OPS.paintInlineImageXObject ||
              fn === pdfjsLib.OPS.paintImageMaskXObject
            ) {
              const objId = ops.argsArray[i]?.[0];
              if (!objId || typeof objId !== 'string') continue;

              await new Promise<void>((resolve) => {
                const handleImgObj = (imgObj: unknown) => {
                  if (!imgObj) {
                    resolve();
                    return;
                  }
                  try {
                    let dataUrl: string | null = null;
                    if (typeof ImageBitmap !== 'undefined' && imgObj instanceof ImageBitmap) {
                      const w = imgObj.width;
                      const h = imgObj.height;
                      // Keep all non-trivial graphics (exclude tiny 1px lines or spacer dots)
                      if (w >= 35 && h >= 35 && (w / h < 25) && (h / w < 25)) {
                        const maxSide = 1800;
                        const scaleRatio = Math.max(w, h) > maxSide ? maxSide / Math.max(w, h) : 1;
                        const outW = Math.max(1, Math.round(w * scaleRatio));
                        const outH = Math.max(1, Math.round(h * scaleRatio));
                        const canvas = document.createElement('canvas');
                        canvas.width = outW;
                        canvas.height = outH;
                        const ctx = canvas.getContext('2d', { willReadFrequently: true });
                        if (ctx) {
                          ctx.drawImage(imgObj, 0, 0, outW, outH);
                          if (!this.isBlankOrSolidColor(ctx, outW, outH)) {
                            const format = this.detectOptimalImageFormat(ctx, outW, outH);
                            dataUrl = canvas.toDataURL(format.mimeType, format.quality);
                          }
                        }
                        canvas.width = 0;
                        canvas.height = 0;
                      }
                    } else if (imgObj && typeof imgObj === 'object' && 'data' in imgObj && 'width' in imgObj && 'height' in imgObj) {
                      const raw = imgObj as { data: Uint8Array | Uint8ClampedArray; width: number; height: number };
                      const w = raw.width;
                      const h = raw.height;
                      if (w >= 35 && h >= 35 && (w / h < 25) && (h / w < 25)) {
                        const canvas = document.createElement('canvas');
                        canvas.width = w;
                        canvas.height = h;
                        const ctx = canvas.getContext('2d', { willReadFrequently: true });
                        if (ctx) {
                          const rawData = raw.data;
                          let imgData: ImageData | null = null;
                          if (rawData.length === w * h * 4) {
                            imgData = ctx.createImageData(w, h);
                            imgData.data.set(rawData);
                          } else if (rawData.length === w * h * 3) {
                            imgData = ctx.createImageData(w, h);
                            const rgba = imgData.data;
                            for (let p = 0, q = 0; p < rawData.length; p += 3, q += 4) {
                              rgba[q] = rawData[p];
                              rgba[q + 1] = rawData[p + 1];
                              rgba[q + 2] = rawData[p + 2];
                              rgba[q + 3] = 255;
                            }
                          } else if (rawData.length === w * h) {
                            imgData = ctx.createImageData(w, h);
                            const rgba = imgData.data;
                            for (let p = 0, q = 0; p < rawData.length; p++, q += 4) {
                              const val = rawData[p];
                              rgba[q] = val;
                              rgba[q + 1] = val;
                              rgba[q + 2] = val;
                              rgba[q + 3] = 255;
                            }
                          }
                          if (imgData) {
                            ctx.putImageData(imgData, 0, 0);
                            if (!this.isBlankOrSolidColor(ctx, w, h)) {
                              const format = this.detectOptimalImageFormat(ctx, w, h);
                              dataUrl = canvas.toDataURL(format.mimeType, format.quality);
                            }
                          }
                        }
                        canvas.width = 0;
                        canvas.height = 0;
                      }
                    }

                    if (dataUrl && dataUrl.length > 200) {
                      const signature = `${dataUrl.length}_${dataUrl.substring(50, 150)}_${dataUrl.substring(dataUrl.length - 60)}`;
                      if (!seenHashes.has(signature)) {
                        seenHashes.add(signature);
                        imgCount++;
                        pageNativeCount++;

                        // Build rich aliases linking this native image to figures on this page if present
                        const matchedCap = captions[pageNativeCount - 1] || captions[0];
                        const aliases = [
                          `img_${imgCount}`,
                          `img${imgCount}`,
                          `page_${pageNum}_img_${pageNativeCount}`,
                          `page_${pageNum}_img`,
                          `page_${pageNum}`,
                          `p${pageNum}_img${pageNativeCount}`
                        ];

                        if (matchedCap) {
                          aliases.push(
                            `fig_${matchedCap.figNum}`,
                            `fig_${matchedCap.figNum}${matchedCap.subLetter}`,
                            `fig${matchedCap.figNum}`,
                            `figure_${matchedCap.figNum}`,
                            `figure${matchedCap.figNum}`,
                            `hinh_${matchedCap.figNum}`,
                            `hinh${matchedCap.figNum}`,
                            `so_do_${matchedCap.figNum}`,
                            `bieu_do_${matchedCap.figNum}`
                          );
                        } else {
                          aliases.push(
                            `fig_${imgCount}`,
                            `figure_${imgCount}`,
                            `hinh_${imgCount}`
                          );
                        }

                        const primaryId = matchedCap ? `fig_${matchedCap.figNum}${matchedCap.subLetter}` : `img_${imgCount}`;

                        images.push({
                          id: primaryId,
                          dataUrl,
                          pageNum,
                          aliases: Array.from(new Set(aliases.filter(Boolean))),
                          sourceKind: 'native'
                        });
                      }
                    }
                  } catch (e) {
                    console.warn(`Lỗi trích xuất XObject trang ${pageNum}:`, e);
                  }
                  resolve();
                };

                const objs = (page as unknown as { objs?: { has: (id: string) => boolean; get: (id: string, cb?: (o: unknown) => void) => unknown } }).objs;
                const commonObjs = (page as unknown as { commonObjs?: { has: (id: string) => boolean; get: (id: string, cb?: (o: unknown) => void) => unknown } }).commonObjs;

                if (objs && typeof objs.has === 'function' && objs.has(objId)) {
                  handleImgObj(objs.get(objId));
                } else if (commonObjs && typeof commonObjs.has === 'function' && commonObjs.has(objId)) {
                  handleImgObj(commonObjs.get(objId));
                } else if (objs && typeof objs.get === 'function') {
                  objs.get(objId, handleImgObj);
                } else {
                  resolve();
                }
              });
            }
          }
        } catch (opErr) {
          console.warn(`Lỗi duyệt XObject trang ${pageNum}:`, opErr);
        }

        // 3. Extract Vector Diagrams / Schematics / Composite Figures for any caption missing a matched figure
        const unmatchedCaptions = captions.filter(
          cap =>
            !images.some(
              img =>
                img.pageNum === pageNum &&
                (img.id === `fig_${cap.figNum}${cap.subLetter}` || img.aliases?.includes(`fig_${cap.figNum}`))
            )
        );
        if (unmatchedCaptions.length > 0) {
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            await page.render({ canvasContext: ctx, viewport, canvas }).promise;

            const tryCropRegionForCaption = (
              cap: CaptionMeta,
              searchMinX: number,
              searchMaxX: number,
              searchTop: number,
              searchBottom: number,
              isAboveCaption: boolean
            ): boolean => {
              const availableH = searchBottom - searchTop;
              const availableW = searchMaxX - searchMinX;
              if (availableH < 45 || availableW < 60) return false;

              const clampX = Math.max(0, Math.floor(searchMinX));
              const clampY = Math.max(0, Math.floor(searchTop));
              const clampW = Math.min(viewport.width - clampX, Math.ceil(availableW));
              const clampH = Math.min(viewport.height - clampY, Math.ceil(availableH));
              if (clampW < 60 || clampH < 45) return false;

              const imgData = ctx.getImageData(clampX, clampY, clampW, clampH);
              const data = imgData.data;

              let minX = clampW;
              let maxX = 0;
              let minY = clampH;
              let maxY = 0;
              let nonWhiteCount = 0;

              for (let y = 0; y < clampH; y += 2) {
                for (let x = 0; x < clampW; x += 2) {
                  const idx = (y * clampW + x) * 4;
                  const r = data[idx];
                  const g = data[idx + 1];
                  const b = data[idx + 2];
                  const a = data[idx + 3];

                  if (a > 30 && (r < 244 || g < 244 || b < 244)) {
                    nonWhiteCount++;
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                    if (y < minY) minY = y;
                    if (y > maxY) maxY = y;
                  }
                }
              }

              if (nonWhiteCount < 180) return false;
              const graphicW = maxX - minX + 1;
              const graphicH = maxY - minY + 1;
              if (graphicW < 65 || graphicH < 45) return false;

              const absMinX = clampX + minX;
              const absMinY = clampY + minY;

              const pad = 10;
              const finalX = Math.max(0, absMinX - pad);
              let finalY = Math.max(0, absMinY - pad);
              const finalW = Math.min(viewport.width - finalX, graphicW + pad * 2);
              let finalH = Math.min(viewport.height - finalY, graphicH + pad * 2);

              if (isAboveCaption && finalY + finalH >= cap.top) {
                finalH = Math.max(40, cap.top - finalY - 4);
              } else if (!isAboveCaption && finalY <= cap.bottom) {
                const trim = cap.bottom + 4 - finalY;
                finalY = cap.bottom + 4;
                finalH = Math.max(40, finalH - trim);
              }
              if (finalW < 60 || finalH < 40) return false;

              const cropCanvas = document.createElement('canvas');
              cropCanvas.width = finalW;
              cropCanvas.height = finalH;
              const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });
              if (!cropCtx) return false;

              cropCtx.fillStyle = '#ffffff';
              cropCtx.fillRect(0, 0, finalW, finalH);
              cropCtx.drawImage(canvas, finalX, finalY, finalW, finalH, 0, 0, finalW, finalH);

              if (this.isBlankOrSolidColor(cropCtx, finalW, finalH)) {
                cropCanvas.width = 0;
                cropCanvas.height = 0;
                return false;
              }

              const format = this.detectOptimalImageFormat(cropCtx, finalW, finalH);
              const dataUrl = cropCanvas.toDataURL(format.mimeType, format.quality);
              cropCanvas.width = 0;
              cropCanvas.height = 0;

              if (dataUrl && dataUrl.length > 200) {
                const signature = `${dataUrl.length}_${dataUrl.substring(50, 150)}_${dataUrl.substring(dataUrl.length - 60)}`;
                if (!seenHashes.has(signature)) {
                  seenHashes.add(signature);
                  imgCount++;
                  const primaryId = `fig_${cap.figNum}${cap.subLetter}`;
                  const aliases = [
                    primaryId,
                    `fig_${cap.figNum}`,
                    `fig${cap.figNum}`,
                    `fig${cap.figNum}${cap.subLetter}`,
                    `figure_${cap.figNum}`,
                    `figure_${cap.figNum}${cap.subLetter}`,
                    `figure${cap.figNum}`,
                    `hinh_${cap.figNum}`,
                    `hinh_${cap.figNum}${cap.subLetter}`,
                    `hinh${cap.figNum}`,
                    `so_do_${cap.figNum}`,
                    `bieu_do_${cap.figNum}`,
                    `img_${imgCount}`,
                    `img_${cap.figNum}`,
                    `img_${cap.figNum}${cap.subLetter}`,
                    `page_${pageNum}_fig_${cap.figNum}`,
                    `page_${pageNum}_img`
                  ];

                  images.push({
                    id: primaryId,
                    dataUrl,
                    pageNum,
                    aliases: Array.from(new Set(aliases.filter(Boolean))),
                    bbox: {
                      x: Math.round((finalX / scale) * 10) / 10,
                      topY: Math.round((finalY / scale) * 10) / 10,
                      width: Math.round((finalW / scale) * 10) / 10,
                      height: Math.round((finalH / scale) * 10) / 10
                    },
                    sourceKind: 'diagram_crop'
                  });
                  return true;
                }
              }
              return false;
            };

            for (const cap of unmatchedCaptions) {
              const pageWidth = viewport.width;
              const pageMid = pageWidth / 2;
              let searchMinX = 0;
              let searchMaxX = pageWidth;

              if (cap.maxX < pageMid + 35) {
                searchMinX = 0;
                searchMaxX = pageMid + 25;
              } else if (cap.minX > pageMid - 35) {
                searchMinX = pageMid - 25;
                searchMaxX = pageWidth;
              }

              // First try region ABOVE the caption (standard Figure/Chart placement)
              const searchBottomAbove = Math.max(0, cap.top - 6);
              const blockersAbove = lines.filter(
                l =>
                  (l.isParagraph || l.isCaption) &&
                  l.bottom < cap.top - 6 &&
                  l.maxX > searchMinX + 15 &&
                  l.minX < searchMaxX - 15
              );
              let searchTopAbove = 50;
              if (blockersAbove.length > 0) {
                searchTopAbove = Math.max(...blockersAbove.map(l => l.bottom)) + 6;
              } else {
                const headerLines = lines.filter(l => l.top < 85);
                if (headerLines.length > 0) {
                  searchTopAbove = Math.max(...headerLines.map(l => l.bottom)) + 10;
                }
              }

              let cropped = tryCropRegionForCaption(
                cap,
                searchMinX,
                searchMaxX,
                searchTopAbove,
                searchBottomAbove,
                true
              );

              // If nothing substantial sat above caption (e.g. "Sơ đồ 1:" placed above diagram), try BELOW caption
              if (!cropped) {
                const searchTopBelow = cap.bottom + 6;
                const blockersBelow = lines.filter(
                  l =>
                    (l.isParagraph || l.isCaption) &&
                    l.top > cap.bottom + 6 &&
                    l.maxX > searchMinX + 15 &&
                    l.minX < searchMaxX - 15
                );
                const searchBottomBelow = blockersBelow.length > 0
                  ? Math.min(...blockersBelow.map(l => l.top)) - 6
                  : viewport.height - 50;
                cropped = tryCropRegionForCaption(
                  cap,
                  searchMinX,
                  searchMaxX,
                  searchTopBelow,
                  searchBottomBelow,
                  false
                );
              }
            }

            canvas.width = 0;
            canvas.height = 0;
          }
        }
      } catch (pageErr) {
        console.warn(`Lỗi trích xuất sơ đồ/hình ảnh trang ${pageNum}:`, pageErr);
      } finally {
        try {
          page?.cleanup();
        } catch {
          // ignore cleanup error
        }
      }
    }

    // 4. Fallback for scanned PDF pages without text or XObjects
    if (images.length === 0) {
      for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
        let page: pdfjsLib.PDFPageProxy | null = null;
        try {
          page = await pdf.getPage(pageNum);
          const viewport = page.getViewport({ scale: 1.5 });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            await page.render({ canvasContext: ctx, viewport, canvas }).promise;
            if (!this.isBlankOrSolidColor(ctx, viewport.width, viewport.height)) {
              const format = this.detectOptimalImageFormat(ctx, viewport.width, viewport.height);
              const dataUrl = canvas.toDataURL(format.mimeType, format.quality);
              imgCount++;
              images.push({
                id: `page_${pageNum}`,
                dataUrl,
                pageNum,
                aliases: [`page_${pageNum}`, `img_${imgCount}`, `fig_${pageNum}`, `hinh_${pageNum}`]
              });
            }
          }
          canvas.width = 0;
          canvas.height = 0;
        } catch (e) {
          console.warn(`Lỗi quét fallback trang ${pageNum}:`, e);
        } finally {
          try {
            page?.cleanup();
          } catch {
            // ignore cleanup error
          }
        }
      }
    }

    return images;
    } finally {
      try {
        await (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.();
      } catch {
        // ignore destroy error
      }
      if (blobUrl) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // ignore revoke error
        }
      }
    }
  }

  private isBlankOrSolidColor(ctx: CanvasRenderingContext2D, w: number, h: number): boolean {
    if (w < 35 || h < 35) return true;
    try {
      const imgData = ctx.getImageData(0, 0, w, h);
      const data = imgData.data;
      const totalPixels = w * h;
      const sampleCount = Math.min(3000, totalPixels);
      const step = Math.max(1, Math.floor(totalPixels / sampleCount));
      
      let sumR = 0, sumG = 0, sumB = 0;
      let count = 0;
      
      for (let i = 0; i < data.length; i += step * 4) {
        sumR += data[i];
        sumG += data[i + 1];
        sumB += data[i + 2];
        count++;
      }
      
      if (count === 0) return true;
      const meanR = sumR / count;
      const meanG = sumG / count;
      const meanB = sumB / count;
      
      // If it is almost pure white/transparent background
      if (meanR > 250 && meanG > 250 && meanB > 250) {
        let nonWhite = 0;
        for (let i = 0; i < data.length; i += step * 4) {
          if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) {
            nonWhite++;
          }
        }
        if (nonWhite / count < 0.015) return true;
      }

      let varSum = 0;
      let identicalCount = 0;
      for (let i = 0; i < data.length; i += step * 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const dr = r - meanR;
        const dg = g - meanG;
        const db = b - meanB;
        varSum += dr * dr + dg * dg + db * db;
        if (Math.abs(r - meanR) < 3 && Math.abs(g - meanG) < 3 && Math.abs(b - meanB) < 3) {
          identicalCount++;
        }
      }
      
      const stdDev = Math.sqrt(varSum / count);
      // Flat solid color (standard deviation < 8.5 or >92% identical pixels)
      return stdDev < 8.5 || (identicalCount / count) > 0.92;
    } catch {
      return false;
    }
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
    let blobUrl: string | null = null;
    let pdf: pdfjsLib.PDFDocumentProxy | null = null;

    // Fast path via PDF.js streaming / blob URL so huge PDFs don't construct a full pdf-lib AST just to count pages
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && file.size > MAX_INLINE_BASE64_BYTES) {
      try {
        blobUrl = URL.createObjectURL(file);
        pdf = await pdfjsLib.getDocument({
          url: blobUrl,
          useSystemFonts: true
        }).promise;
        return pdf.numPages;
      } catch {
        // Fallback to arrayBuffer / pdf-lib below
      } finally {
        if (pdf) {
          try {
            await (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.();
          } catch {
            // ignore
          }
          pdf = null;
        }
        if (blobUrl) {
          try {
            URL.revokeObjectURL(blobUrl);
          } catch {
            // ignore
          }
          blobUrl = null;
        }
      }
    }

    const arrayBuffer = await file.arrayBuffer();
    try {
      pdf = await pdfjsLib.getDocument({
        data: new Uint8Array(arrayBuffer),
        useSystemFonts: true
      }).promise;
      return pdf.numPages;
    } catch {
      const pdfDoc = await PDFDocument.load(arrayBuffer);
      return pdfDoc.getPageCount();
    } finally {
      if (pdf) {
        try {
          await (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.();
        } catch {
          // ignore
        }
      }
    }
  }

  readBlobAsBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = reader.result as string;
        const base64String = res.includes(',') ? res.split(',')[1] : res;
        resolve(base64String);
      };
      reader.onerror = () => reject(new Error('Lỗi khi đọc dữ liệu tệp.'));
      reader.readAsDataURL(blob);
    });
  }

  async cropPdf(
    file: File,
    start: number,
    end: number,
    totalPages: number,
    options?: { includeBase64?: boolean }
  ): Promise<PdfCropResult> {
    if (start > end) {
      throw new Error('Trang bắt đầu không được lớn hơn trang kết thúc.');
    }

    const safeStart = Math.max(1, start);
    const safeEnd = Math.min(Math.max(1, totalPages), end);
    const isFullRange = safeStart <= 1 && safeEnd >= totalPages;

    let croppedFileObj: File;
    if (isFullRange) {
      // Zero-copy fast path: skip cloning the entire PDF via pdf-lib when the full file is selected
      croppedFileObj = file;
    } else {
      const arrayBuffer = await file.arrayBuffer();
      const originalPdf = await PDFDocument.load(arrayBuffer);
      const newPdf = await PDFDocument.create();

      const pageIndices: number[] = [];
      for (let i = safeStart - 1; i < safeEnd; i++) {
        pageIndices.push(i);
      }

      const copiedPages = await newPdf.copyPages(originalPdf, pageIndices);
      copiedPages.forEach(page => newPdf.addPage(page));

      const pdfBytes = await newPdf.save();
      const croppedBlob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
      croppedFileObj = new File([croppedBlob], file.name, { type: 'application/pdf' });
    }

    const shouldEncodeBase64 =
      options?.includeBase64 === true ||
      (options?.includeBase64 !== false && croppedFileObj.size <= MAX_INLINE_BASE64_BYTES);

    const fileBase64 = shouldEncodeBase64 ? await this.readBlobAsBase64(croppedFileObj) : '';
    return {
      fileBase64,
      croppedFile: croppedFileObj
    };
  }

  async countPdfTokens(file: File | Blob): Promise<number> {
    let blobUrl: string | null = null;
    let pdf: pdfjsLib.PDFDocumentProxy | null = null;
    try {
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && file.size > MAX_INLINE_BASE64_BYTES) {
        try {
          blobUrl = URL.createObjectURL(file);
          pdf = await pdfjsLib.getDocument({
            url: blobUrl,
            useSystemFonts: true
          }).promise;
        } catch {
          if (blobUrl) {
            URL.revokeObjectURL(blobUrl);
            blobUrl = null;
          }
          pdf = null;
        }
      }

      if (!pdf) {
        const arrayBuffer = await file.arrayBuffer();
        pdf = await pdfjsLib.getDocument({
          data: new Uint8Array(arrayBuffer),
          useSystemFonts: true
        }).promise;
      }

      const numPages = pdf.numPages;
      if (numPages <= 0) return 1;

      // For very large PDFs (> 60 pages), sample up to 30 evenly spaced pages to keep upload snappy
      let pagesToRead: number[];
      if (numPages <= 60) {
        pagesToRead = Array.from({ length: numPages }, (_, i) => i + 1);
      } else {
        const sampleSet = new Set<number>([1, 2, numPages - 1, numPages]);
        const targetSamples = 30;
        for (let i = 0; i < targetSamples; i++) {
          const p = Math.max(1, Math.min(numPages, Math.round(1 + (i * (numPages - 1)) / (targetSamples - 1))));
          sampleSet.add(p);
        }
        pagesToRead = Array.from(sampleSet).sort((a, b) => a - b);
      }

      let sampledChars = 0;
      for (const pageNum of pagesToRead) {
        let page: pdfjsLib.PDFPageProxy | null = null;
        try {
          page = await pdf.getPage(pageNum);
          const textContent = await page.getTextContent();
          const pageText = textContent.items
            .map((item: unknown) => {
              if (item && typeof item === 'object' && 'str' in item) {
                return (item as { str: string }).str;
              }
              return '';
            })
            .join(' ');
          sampledChars += pageText.trim().length;
        } catch {
          // ignore page text extraction failure
        } finally {
          try {
            page?.cleanup();
          } catch {
            // ignore
          }
        }
      }

      const estimatedTotalChars = pagesToRead.length < numPages
        ? Math.round((sampledChars / pagesToRead.length) * numPages)
        : sampledChars;

      // Gemini standard PDF token estimation:
      // - Text tokens: ~1 token per 3.8 characters
      // - Page visual layout/rasterization: ~258 tokens per page
      const textTokens = Math.ceil(estimatedTotalChars / 3.8);
      const pageTokens = numPages * 258;

      return Math.max(1, textTokens + pageTokens);
    } catch (e) {
      console.warn('Error counting PDF tokens with pdfjs:', e);
      return Math.max(500, Math.round(file.size / 120));
    } finally {
      if (pdf) {
        try {
          await (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.();
        } catch {
          // ignore
        }
      }
      if (blobUrl) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // ignore
        }
      }
    }
  }
}
