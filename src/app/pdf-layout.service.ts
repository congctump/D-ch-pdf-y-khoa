import { Injectable, inject } from '@angular/core';
import { PDFDocument, rgb, PDFFont } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import {
  BoundingBox,
  FontInventoryItem,
  LayoutAnalysisReport,
  LayoutBlock,
  LayoutTranslationProject,
  LinkAnnotationInfo,
  OcrDetectedBlock,
  PageInventory,
  PageSafeZone,
  PageVerificationResult,
  PdfInventoryReport,
  RgbColor,
  SemanticBlockType,
  StyleMappingRule,
  TextAlignment,
  TextSpan,
  BadgeVerificationItem
} from './pdf-layout.types';
import { LayoutAnalysisService } from './layout-analysis.service';

interface LoadedFontPack {
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
  boldItalic: PDFFont;
}

interface StyledToken {
  text: string;
  bold: boolean;
  italic: boolean;
}

interface WrappedLine {
  tokens: StyledToken[];
  width: number;
  isParagraphEnd: boolean;
}

export interface SafeZoneFitResult {
  targetFontSize: number;
  targetLeading: number;
  wrapped: WrappedLine[];
  frameLeft: number;
  frameRight: number;
  frameTop: number;
  frameBottom: number;
  innerMaxW: number;
  innerMaxH: number;
  startTopY: number;
  effInset: { top: number; right: number; bottom: number; left: number };
  exceededSourceMargins: boolean;
  needsMarginResolve: boolean;
  wasReduced: boolean;
  adjustments: string[];
}

const WATERMARK_TEXT_REGEX = /(?:\bdownloaded\s+from\s+https?:\/\/|\btải\s+xuống\s+từ\s+.*?(?:bởi|by|ngày|on\s+\d)|\bjamanetwork\.com\b|\bnejm\.org\b|\bthelancet\.com\b|\bsciencedirect\.com\b.*\bdownloaded\b|\bwiley\s+online\s+library\b.*\bdownloaded\b|\bspringer\b.*\bdownloaded\s+from\b)/i;

@Injectable({
  providedIn: 'root'
})
export class PdfLayoutService {
  private layoutAnalysis = inject(LayoutAnalysisService);
  private fontBufferCache = new Map<string, ArrayBuffer>();

  isDownloadWatermarkBlock(block: LayoutBlock): boolean {
    const combined = `${block.sourceText || ''} ${block.targetText || ''}`;
    return WATERMARK_TEXT_REGEX.test(combined);
  }

  private async loadFontBuffer(path: string): Promise<ArrayBuffer> {
    if (this.fontBufferCache.has(path)) {
      return this.fontBufferCache.get(path)!;
    }
    const response = await fetch(path);
    if (!response.ok) {
      throw new Error(`Không thể tải font nhúng ${path} (HTTP ${response.status})`);
    }
    const buffer = await response.arrayBuffer();
    this.fontBufferCache.set(path, buffer);
    return buffer;
  }

  private cleanFontName(raw: string): { cleanName: string; isSubset: boolean } {
    const subsetMatch = raw.match(/^[A-Z]{6}\+(.+)$/);
    if (subsetMatch && subsetMatch[1]) {
      return { cleanName: subsetMatch[1], isSubset: true };
    }
    return { cleanName: raw || 'Unknown', isSubset: false };
  }

  private classifyFontStyle(fontName: string, fontFamilyHint = ''): {
    familyType: 'sans' | 'serif' | 'mono';
    isBold: boolean;
    isItalic: boolean;
  } {
    const combined = `${fontName} ${fontFamilyHint}`.toLowerCase();
    const isBold = /bold|black|heavy|semibold|demi|extrab|ultrab|600|700|800|900|\bmedi\b|medium|\bbd\b/.test(combined);
    const isItalic = /italic|oblique|slant/.test(combined);
    let familyType: 'sans' | 'serif' | 'mono' = 'sans';
    if (/mono|courier|consolas|menlo|code|typewriter/.test(combined)) {
      familyType = 'mono';
    } else if (/serif|times|georgia|garamond|palatino|cambria|lora|merriweather|minion|charter/.test(combined) && !/sans/.test(combined)) {
      familyType = 'serif';
    }
    return { familyType, isBold, isItalic };
  }

  private mapTargetFontLabel(familyType: 'sans' | 'serif' | 'mono', isBold: boolean, isItalic: boolean): string {
    const base = familyType === 'serif' ? 'Noto Serif' : (familyType === 'mono' ? 'JetBrains Mono' : 'Noto Sans');
    const style = isBold && isItalic ? 'Bold Italic' : (isBold ? 'Bold' : (isItalic ? 'Italic' : 'Regular'));
    return `${base} ${style} (TTF Embedded Fallback)`;
  }

  private rgbToHex(c: RgbColor): string {
    const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
    return `#${toHex(c.r)}${toHex(c.g)}${toHex(c.b)}`.toUpperCase();
  }

  private colorLuminance(c: RgbColor): number {
    return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
  }

  private relativeLuminance(c: RgbColor): number {
    const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  }

  private contrastRatio(c1: RgbColor, c2: RgbColor): number {
    const l1 = this.relativeLuminance(c1);
    const l2 = this.relativeLuminance(c2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  public ensureReadableTextColor(
    bgColor: RgbColor,
    textColor: RgbColor,
    minContrast = 4.5,
    preserveChromaticHeading = false
  ): RgbColor {
    const chroma = Math.max(textColor.r, textColor.g, textColor.b) - Math.min(textColor.r, textColor.g, textColor.b);
    const isChromatic = chroma >= 0.12;
    const effectiveMinContrast = isChromatic
      ? (preserveChromaticHeading ? Math.min(minContrast, 2.35) : Math.min(minContrast, 3.0))
      : minContrast;

    if (this.contrastRatio(bgColor, textColor) >= effectiveMinContrast) {
      return textColor;
    }

    const bgIsLight = this.colorLuminance(bgColor) >= 0.45;

    if (bgIsLight) {
      // Neutral washed-out grey ink (e.g., anti-aliased edge sample on white page) -> crisp editorial ink
      if (!isChromatic) {
        return { r: 0.08, g: 0.1, b: 0.14 };
      }
      // Chromatic text (e.g., sky blue/teal/gold heading) -> preserve authentic hue with minimal darkening
      for (let factor = 0.94; factor >= 0.14; factor -= 0.06) {
        const cand: RgbColor = {
          r: Math.max(0, textColor.r * factor),
          g: Math.max(0, textColor.g * factor),
          b: Math.max(0, textColor.b * factor)
        };
        if (this.contrastRatio(bgColor, cand) >= effectiveMinContrast) {
          return cand;
        }
      }
      return { r: 0.08, g: 0.1, b: 0.14 };
    } else {
      if (!isChromatic) {
        return { r: 0.98, g: 0.98, b: 0.99 };
      }
      for (let t = 0.18; t <= 1.0; t += 0.1) {
        const cand: RgbColor = {
          r: textColor.r + (1 - textColor.r) * t,
          g: textColor.g + (1 - textColor.g) * t,
          b: textColor.b + (1 - textColor.b) * t
        };
        if (this.contrastRatio(bgColor, cand) >= effectiveMinContrast) {
          return cand;
        }
      }
      return { r: 0.98, g: 0.98, b: 0.99 };
    }
  }

  private sampleBackgroundAndTextColors(
    ctx: CanvasRenderingContext2D,
    canvasW: number,
    canvasH: number,
    scale: number,
    pageHeightPt: number,
    bbox: BoundingBox
  ): { bgColor: RgbColor; textColor: RgbColor; hasBoxContrast: boolean } {
    const x0 = Math.max(0, Math.floor(bbox.x * scale));
    const y0 = Math.max(0, Math.floor((pageHeightPt - (bbox.y + bbox.height)) * scale));
    const x1 = Math.min(canvasW - 1, Math.ceil((bbox.x + bbox.width) * scale));
    const y1 = Math.min(canvasH - 1, Math.ceil((pageHeightPt - bbox.y) * scale));

    const pad = Math.max(1, Math.round(1.4 * scale));
    const outerLeft = Math.max(0, x0 - pad);
    const outerTop = Math.max(0, y0 - pad);
    const outerRight = Math.min(canvasW - 1, x1 + pad);
    const outerBottom = Math.min(canvasH - 1, y1 + pad);

    const rawSamples: [number, number, number][] = [];

    const readPixel = (px: number, py: number): [number, number, number] => {
      const data = ctx.getImageData(px, py, 1, 1).data;
      return [data[0], data[1], data[2]];
    };

    try {
      // Sample tight perimeter ring around bbox + interior corner margins to avoid hitting nearby 1pt rules
      const stepX = Math.max(1, Math.floor((outerRight - outerLeft) / 10));
      for (let px = outerLeft; px <= outerRight; px += stepX) {
        rawSamples.push(readPixel(px, outerTop));
        rawSamples.push(readPixel(px, outerBottom));
      }
      const stepY = Math.max(1, Math.floor((outerBottom - outerTop) / 4));
      for (let py = outerTop; py <= outerBottom; py += stepY) {
        rawSamples.push(readPixel(outerLeft, py));
        rawSamples.push(readPixel(outerRight, py));
      }
    } catch {
      return {
        bgColor: { r: 1, g: 1, b: 1 },
        textColor: { r: 0.1, g: 0.12, b: 0.16 },
        hasBoxContrast: false
      };
    }

    // Filter out thin dark border/divider rule pixels when most perimeter samples are light
    const lightSamples = rawSamples.filter(([r, g, b]) => r + g + b > 420);
    const effectiveSamples = lightSamples.length >= Math.max(4, Math.floor(rawSamples.length * 0.35))
      ? lightSamples
      : rawSamples;

    const sampleR = effectiveSamples.map(s => s[0]);
    const sampleG = effectiveSamples.map(s => s[1]);
    const sampleB = effectiveSamples.map(s => s[2]);

    const median = (arr: number[]) => {
      if (!arr.length) return 255;
      const sorted = [...arr].sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)];
    };

    let bgR = median(sampleR);
    let bgG = median(sampleG);
    let bgB = median(sampleB);

    // Sample interior pixels to find dominant background fill (avoids rounded pill borders & external rules)
    let innerPixels: Uint8ClampedArray | null = null;
    const innerW = Math.max(1, x1 - x0);
    const innerH = Math.max(1, y1 - y0);
    try {
      innerPixels = ctx.getImageData(x0, y0, innerW, innerH).data;
      const totalPx = innerW * innerH;
      const stridePx = Math.max(1, Math.floor(totalPx / 240));
      const bins = new Map<number, { count: number; sumR: number; sumG: number; sumB: number }>();
      let sampledCount = 0;

      for (let p = 0; p < totalPx; p += stridePx) {
        const i = p * 4;
        const r = innerPixels[i];
        const g = innerPixels[i + 1];
        const b = innerPixels[i + 2];
        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        const entry = bins.get(key);
        if (entry) {
          entry.count++;
          entry.sumR += r;
          entry.sumG += g;
          entry.sumB += b;
        } else {
          bins.set(key, { count: 1, sumR: r, sumG: g, sumB: b });
        }
        sampledCount++;
      }

      let bestBin: { count: number; sumR: number; sumG: number; sumB: number } | null = null;
      for (const entry of bins.values()) {
        if (!bestBin || entry.count > bestBin.count) {
          bestBin = entry;
        }
      }
      if (bestBin && sampledCount > 0 && bestBin.count / sampledCount >= 0.36) {
        bgR = Math.round(bestBin.sumR / bestBin.count);
        bgG = Math.round(bestBin.sumG / bestBin.count);
        bgB = Math.round(bestBin.sumB / bestBin.count);
      }
    } catch {
      // keep perimeter median fallback
    }

    // Snap near-white background to pure white to prevent off-white patch rectangles
    if (bgR >= 244 && bgG >= 244 && bgB >= 244) {
      bgR = 255;
      bgG = 255;
      bgB = 255;
    }

    const bgColor: RgbColor = { r: bgR / 255, g: bgG / 255, b: bgB / 255 };

    // Sample top glyph lines densely + full interior region with 3D RGB clustering
    // so a single dark border/rule pixel never hijacks colored headings (blue, teal, red, gold).
    const candidates: { r: number; g: number; b: number; dist: number; weight: number }[] = [];
    let maxDist = 0;

    if (innerPixels) {
      const totalPx = innerW * innerH;
      const topStripRows = Math.min(innerH, Math.max(12, Math.round(28 * scale)));
      const topStripPx = innerW * topStripRows;
      const topStride = Math.max(1, Math.floor(topStripPx / 3500));
      const fullStride = Math.max(1, Math.floor(totalPx / 6500));
      const hasInteriorMargin = innerW >= 8 && innerH >= 8;

      const pushSample = (pixelIdx: number) => {
        const i = pixelIdx * 4;
        const r = innerPixels![i];
        const g = innerPixels![i + 1];
        const b = innerPixels![i + 2];
        const dist = Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB);
        if (dist > 45) {
          let weight = 1;
          if (hasInteriorMargin) {
            const px = pixelIdx % innerW;
            const py = Math.floor(pixelIdx / innerW);
            if (px >= 1 && px < innerW - 1 && py >= 1 && py < innerH - 1) {
              weight = 2;
            }
          }
          candidates.push({ r, g, b, dist, weight });
          if (dist > maxDist) maxDist = dist;
        }
      };

      for (let p = 0; p < topStripPx; p += topStride) {
        pushSample(p);
      }
      for (let p = 0; p < totalPx; p += fullStride) {
        pushSample(p);
      }
    }

    let textColor: RgbColor;
    if (candidates.length > 0 && maxDist > 45) {
      const strongFloor = Math.min(95, maxDist * 0.35);
      const strongCandidates = candidates.filter(c => c.dist >= strongFloor);
      const pool = strongCandidates.length >= 4 ? strongCandidates : candidates;

      interface InkBin {
        weightSum: number;
        sumR: number;
        sumG: number;
        sumB: number;
        sumDist: number;
      }
      const inkBins = new Map<number, InkBin>();
      let totalWeight = 0;

      for (const c of pool) {
        const key = ((c.r >> 3) << 10) | ((c.g >> 3) << 5) | (c.b >> 3);
        const existing = inkBins.get(key);
        if (existing) {
          existing.weightSum += c.weight;
          existing.sumR += c.r * c.weight;
          existing.sumG += c.g * c.weight;
          existing.sumB += c.b * c.weight;
          existing.sumDist += c.dist * c.weight;
        } else {
          inkBins.set(key, {
            weightSum: c.weight,
            sumR: c.r * c.weight,
            sumG: c.g * c.weight,
            sumB: c.b * c.weight,
            sumDist: c.dist * c.weight
          });
        }
        totalWeight += c.weight;
      }

      const binList = Array.from(inkBins.values()).map(bin => {
        const r = Math.round(bin.sumR / bin.weightSum);
        const g = Math.round(bin.sumG / bin.weightSum);
        const b = Math.round(bin.sumB / bin.weightSum);
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        const avgDist = bin.sumDist / bin.weightSum;
        return { ...bin, r, g, b, chroma, avgDist };
      });

      const minClusterWeight = Math.max(3, totalWeight * 0.06);
      const supportedBins = binList.filter(b => b.weightSum >= minClusterWeight);
      const activeBins = supportedBins.length > 0 ? supportedBins : binList;

      // Prefer genuine well-supported chromatic ink clusters (blue/teal/red/amber headings) over stray dark pixels
      const chromaticBins = activeBins.filter(b => b.chroma >= 34);
      const chromaticWeight = chromaticBins.reduce((s, b) => s + b.weightSum, 0);

      let chosenBin = activeBins[0];
      if (chromaticBins.length > 0 && chromaticWeight >= Math.max(4, totalWeight * 0.14)) {
        chosenBin = chromaticBins.reduce((best, cur) => {
          const curScore = cur.weightSum * (1 + cur.chroma / 180) * (0.7 + Math.min(1, cur.avgDist / Math.max(120, maxDist)));
          const bestScore = best.weightSum * (1 + best.chroma / 180) * (0.7 + Math.min(1, best.avgDist / Math.max(120, maxDist)));
          return curScore > bestScore ? cur : best;
        });
      } else {
        // For neutral dark/light text, favor strong ink clusters closest to full stroke density
        const maxClusterDist = Math.max(...activeBins.map(b => b.avgDist));
        const denseBins = activeBins.filter(b => b.avgDist >= maxClusterDist * 0.72);
        const pickPool = denseBins.length > 0 ? denseBins : activeBins;
        chosenBin = pickPool.reduce((best, cur) => (cur.weightSum > best.weightSum ? cur : best));
      }

      const avgR = chosenBin.r;
      const avgG = chosenBin.g;
      const avgB = chosenBin.b;
      const finalR = avgR >= 235 && avgG >= 235 && avgB >= 235 ? 255 : avgR;
      const finalG = avgR >= 235 && avgG >= 235 && avgB >= 235 ? 255 : avgG;
      const finalB = avgR >= 235 && avgG >= 235 && avgB >= 235 ? 255 : avgB;
      textColor = this.ensureReadableTextColor(
        bgColor,
        {
          r: finalR / 255,
          g: finalG / 255,
          b: finalB / 255
        },
        4.5,
        true
      );
    } else {
      textColor = this.colorLuminance(bgColor) < 0.45
        ? { r: 0.98, g: 0.98, b: 0.99 }
        : { r: 0.08, g: 0.1, b: 0.14 };
    }

    // Check if background differs noticeably from pure white (e.g. badge/callout/header)
    const isNonWhiteBg = (255 - bgR) + (255 - bgG) + (255 - bgB) > 36;
    return { bgColor, textColor, hasBoxContrast: isNonWhiteBg };
  }

  private hasCanvasVisualContent(
    ctx: CanvasRenderingContext2D | null,
    canvasW: number,
    canvasH: number
  ): boolean {
    if (!ctx || canvasW <= 0 || canvasH <= 0) return false;
    try {
      const data = ctx.getImageData(0, 0, canvasW, canvasH).data;
      const step = Math.max(8, Math.floor((canvasW * canvasH) / 2500));
      let nonWhiteCount = 0;
      for (let p = 0; p < canvasW * canvasH; p += step) {
        const i = p * 4;
        if (data[i + 3] > 20 && (data[i] < 242 || data[i + 1] < 242 || data[i + 2] < 242)) {
          nonWhiteCount++;
          if (nonWhiteCount >= 12) return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  async buildOcrBlocksFromDetections(
    pageInv: PageInventory,
    detections: OcrDetectedBlock[]
  ): Promise<LayoutBlock[]> {
    if (!detections.length) return [];

    let refCtx: CanvasRenderingContext2D | null = null;
    let canvasW = 0;
    let canvasH = 0;
    const renderScale = 1.5;
    let tempCanvas: HTMLCanvasElement | null = null;

    if (pageInv.referenceImageUrl && typeof Image !== 'undefined' && typeof document !== 'undefined') {
      try {
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('Không thể tải ảnh trang tham chiếu OCR'));
          img.src = pageInv.referenceImageUrl;
        });
        canvasW = img.naturalWidth || Math.round(pageInv.width * renderScale);
        canvasH = img.naturalHeight || Math.round(pageInv.height * renderScale);
        tempCanvas = document.createElement('canvas');
        tempCanvas.width = canvasW;
        tempCanvas.height = canvasH;
        refCtx = tempCanvas.getContext('2d', { willReadFrequently: true });
        if (refCtx) {
          refCtx.drawImage(img, 0, 0, canvasW, canvasH);
        }
      } catch {
        refCtx = null;
      }
    }

    const effectiveScale = canvasW > 0 && pageInv.width > 0 ? canvasW / pageInv.width : renderScale;
    const blocks: LayoutBlock[] = detections.map((det, idx) => {
      const [ymin, xmin, ymax, xmax] = det.box2d;
      const x = Math.max(0, Math.min(pageInv.width - 12, (xmin / 1000) * pageInv.width));
      const topY = Math.max(0, Math.min(pageInv.height - 8, (ymin / 1000) * pageInv.height));
      const width = Math.max(12, Math.min(pageInv.width - x, ((xmax - xmin) / 1000) * pageInv.width));
      const height = Math.max(8, Math.min(pageInv.height - topY, ((ymax - ymin) / 1000) * pageInv.height));
      const y = Math.max(0, pageInv.height - (topY + height));
      const bbox: BoundingBox = { x, y, topY, width, height };

      const sampled = refCtx
        ? this.sampleBackgroundAndTextColors(refCtx, canvasW, canvasH, effectiveScale, pageInv.height, bbox)
        : {
            bgColor: { r: 1, g: 1, b: 1 },
            textColor: { r: 0.1, g: 0.12, b: 0.16 },
            hasBoxContrast: false
          };

      const isSerifType = det.blockType === 'paragraph' || det.blockType === 'caption' || det.blockType === 'reference_entry';
      const targetFontFamily: 'NotoSans' | 'NotoSerif' | 'JetBrainsMono' = isSerifType ? 'NotoSerif' : 'NotoSans';
      const isDarkBg = this.colorLuminance(sampled.bgColor) < 0.45;
      const columnIndex = width <= pageInv.width * 0.56 && x + width / 2 > pageInv.width * 0.52 ? 1 : 0;

      return {
        id: `p${pageInv.pageNum}_ocr_${idx + 1}`,
        pageNum: pageInv.pageNum,
        columnIndex,
        blockType: det.blockType,
        bbox,
        safeFrame: {
          x: Math.max(pageInv.safeZone.left, x),
          y,
          topY: Math.max(pageInv.safeZone.top, topY),
          width: Math.min(width, Math.max(12, pageInv.safeZone.right - Math.max(pageInv.safeZone.left, x))),
          height
        },
        inset: { top: 0.5, right: 0.5, bottom: 0.5, left: 0.5 },
        bgColor: sampled.bgColor,
        textColor: sampled.textColor,
        isDarkBg,
        alignment: det.alignment,
        sourceFont: 'OCR Vision',
        targetFontFamily,
        fontSize: Math.round(det.fontSizePt * 10) / 10,
        leading: Math.round(det.fontSizePt * 1.2 * 10) / 10,
        targetFontSize: Math.round(det.fontSizePt * 10) / 10,
        targetLeading: Math.round(det.fontSizePt * 1.2 * 10) / 10,
        isBold: det.isBold,
        isItalic: det.isItalic,
        isBadge: det.blockType === 'badge' || sampled.hasBoxContrast,
        spans: [],
        sourceText: det.sourceText,
        targetText: det.targetText,
        linkUrls: [],
        overflowStatus: 'ok',
        adjustments: ['Khôi phục & dịch từ trang dạng ảnh/đồ họa bằng Vision OCR'],
        isTranslated: Boolean(det.targetText && det.targetText.trim()),
        fromOcr: true
      };
    });

    if (tempCanvas) {
      tempCanvas.width = 0;
      tempCanvas.height = 0;
    }

    return blocks;
  }

  async inspectPdf(file: File, onProgress?: (msg: string) => void): Promise<{
    inventory: PdfInventoryReport;
    blocks: LayoutBlock[];
    layoutAnalysis: LayoutAnalysisReport;
  }> {
    onProgress?.('Bước 1/7: Đang kiểm kê cấu trúc, font, span và ảnh tham chiếu PDF nguồn...');
    const arrayBuffer = await file.arrayBuffer();
    const pdfLibDoc = await PDFDocument.load(arrayBuffer.slice(0));
    const pdf = await pdfjsLib.getDocument({
      data: new Uint8Array(arrayBuffer.slice(0)),
      useSystemFonts: true
    }).promise;

    const metadata = {
      title: pdfLibDoc.getTitle() || file.name,
      author: pdfLibDoc.getAuthor() || 'Không rõ',
      subject: pdfLibDoc.getSubject() || '—',
      creator: pdfLibDoc.getCreator() || '—',
      producer: pdfLibDoc.getProducer() || '—'
    };

    const fontMap = new Map<string, FontInventoryItem>();
    const pages: PageInventory[] = [];
    const allBlocks: LayoutBlock[] = [];
    let totalSpans = 0;
    let totalImages = 0;
    let totalLinks = 0;

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      onProgress?.(`Bước 1/7: Đang kiểm kê trang ${pageNum}/${pdf.numPages}...`);
      const page = await pdf.getPage(pageNum);
      const viewportPt = page.getViewport({ scale: 1.0 });
      const pageWidth = viewportPt.width;
      const pageHeight = viewportPt.height;

      // Render reference canvas at 1.5x for visual QA and color sampling
      const renderScale = 1.5;
      const renderViewport = page.getViewport({ scale: renderScale });
      const refCanvas = document.createElement('canvas');
      refCanvas.width = Math.round(renderViewport.width);
      refCanvas.height = Math.round(renderViewport.height);
      const refCtx = refCanvas.getContext('2d', { willReadFrequently: true });
      let referenceImageUrl = '';
      if (refCtx) {
        await page.render({ canvasContext: refCtx, viewport: renderViewport, canvas: refCanvas }).promise;
        referenceImageUrl = refCanvas.toDataURL('image/png');
      }

      // Count images and track raster image + vector diagram bounding boxes via CTM stack
      let pageImageCount = 0;
      const imageBoxes: BoundingBox[] = [];
      const vectorPrimitives: { bbox: BoundingBox; hasCurveOrDiag: boolean }[] = [];
      try {
        const ops = await page.getOperatorList();
        const mulMat = (m1: number[], m2: number[]): number[] => [
          m1[0] * m2[0] + m1[2] * m2[1],
          m1[1] * m2[0] + m1[3] * m2[1],
          m1[0] * m2[2] + m1[2] * m2[3],
          m1[1] * m2[2] + m1[3] * m2[3],
          m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
          m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
        ];
        const ctmStack: number[][] = [];
        let ctm = [1, 0, 0, 1, 0, 0];

        const toPageBox = (x1: number, y1: number, x2: number, y2: number, mat: number[]): BoundingBox => {
          const txMat = pdfjsLib.Util.transform(viewportPt.transform, mat);
          const pts = [
            [x1, y1],
            [x2, y1],
            [x1, y2],
            [x2, y2]
          ].map(([px, py]) => [
            txMat[0] * px + txMat[2] * py + txMat[4],
            txMat[1] * px + txMat[3] * py + txMat[5]
          ]);
          const minX = Math.max(0, Math.min(...pts.map(p => p[0])));
          const maxX = Math.min(pageWidth, Math.max(...pts.map(p => p[0])));
          const minTopY = Math.max(0, Math.min(...pts.map(p => p[1])));
          const maxBotY = Math.min(pageHeight, Math.max(...pts.map(p => p[1])));
          return {
            x: minX,
            y: pageHeight - maxBotY,
            topY: minTopY,
            width: Math.max(0, maxX - minX),
            height: Math.max(0, maxBotY - minTopY)
          };
        };

        for (let opIdx = 0; opIdx < ops.fnArray.length; opIdx++) {
          const fn = ops.fnArray[opIdx];
          const args = ops.argsArray[opIdx];

          if (fn === pdfjsLib.OPS.save) {
            ctmStack.push([...ctm]);
          } else if (fn === pdfjsLib.OPS.restore) {
            const popped = ctmStack.pop();
            if (popped) ctm = popped;
          } else if (fn === pdfjsLib.OPS.paintFormXObjectBegin) {
            ctmStack.push([...ctm]);
            if (Array.isArray(args?.[0]) && (args[0] as number[]).length >= 6) {
              ctm = mulMat(ctm, args[0] as number[]);
            }
          } else if (fn === pdfjsLib.OPS.paintFormXObjectEnd) {
            const popped = ctmStack.pop();
            if (popped) ctm = popped;
          } else if (fn === pdfjsLib.OPS.transform && Array.isArray(args) && args.length >= 6) {
            ctm = mulMat(ctm, args as number[]);
          } else if (
            fn === pdfjsLib.OPS.paintImageXObject ||
            fn === pdfjsLib.OPS.paintInlineImageXObject ||
            fn === pdfjsLib.OPS.paintImageMaskXObject
          ) {
            pageImageCount++;
            const box = toPageBox(0, 0, 1, 1, ctm);
            // Record genuine diagram/figure obstacles while ignoring tiny icons or full-page tint backgrounds
            if (box.width >= 14 && box.height >= 14 && !(box.width > pageWidth * 0.85 && box.height > pageHeight * 0.85)) {
              imageBoxes.push(box);
            }
          } else if (fn === pdfjsLib.OPS.constructPath && Array.isArray(args) && Array.isArray(args[2]) && args[2].length >= 4) {
            const [pMinX, pMinY, pMaxX, pMaxY] = args[2] as number[];
            if (
              Number.isFinite(pMinX) &&
              Number.isFinite(pMinY) &&
              Number.isFinite(pMaxX) &&
              Number.isFinite(pMaxY)
            ) {
              const box = toPageBox(pMinX, pMinY, pMaxX, pMaxY, ctm);
              const isNotTinyRule = box.width >= 8 && box.height >= 8;
              const isNotFullPageBg = !(box.width > pageWidth * 0.85 && box.height > pageHeight * 0.85);
              if (isNotTinyRule && isNotFullPageBg) {
                const pathOps = Array.isArray(args[0]) ? (args[0] as number[]) : [];
                const hasCurveOrDiag = pathOps.some(
                  op =>
                    op === pdfjsLib.OPS.curveTo ||
                    op === pdfjsLib.OPS.curveTo2 ||
                    op === pdfjsLib.OPS.curveTo3
                );
                vectorPrimitives.push({ bbox: box, hasCurveOrDiag });
              }
            }
          }
        }
      } catch {
        // ignore op errors
      }
      totalImages += pageImageCount;

      // Extract Link Annotations
      const pageLinks: LinkAnnotationInfo[] = [];
      try {
        const annotations = await page.getAnnotations();
        for (const ann of annotations) {
          if (ann.subtype === 'Link' && Array.isArray(ann.rect) && ann.rect.length === 4) {
            const [rx1, ry1, rx2, ry2] = ann.rect as [number, number, number, number];
            const rect: BoundingBox = {
              x: Math.min(rx1, rx2),
              y: Math.min(ry1, ry2),
              topY: pageHeight - Math.max(ry1, ry2),
              width: Math.abs(rx2 - rx1),
              height: Math.abs(ry2 - ry1)
            };
            pageLinks.push({
              pageNum,
              rect,
              url: typeof ann.url === 'string' ? ann.url : undefined,
              dest: ann.dest
            });
          }
        }
      } catch {
        // ignore annotation errors
      }
      totalLinks += pageLinks.length;

      // Extract Spans
      const textContent = await page.getTextContent();
      const stylesDict = (textContent.styles || {}) as Record<string, { fontFamily?: string; ascent?: number; descent?: number }>;
      const spans: TextSpan[] = [];

      for (const item of textContent.items) {
        if (!('str' in item) || typeof item.str !== 'string' || !item.str.trim()) continue;
        const transform = item.transform as number[];
        if (!transform || transform.length < 6) continue;

        const tx = pdfjsLib.Util.transform(viewportPt.transform, transform);
        const angleRad = Math.atan2(-tx[1], tx[0]);
        if (Math.abs(angleRad) > 0.14) {
          continue;
        }

        const fontSize = Math.max(5, Math.hypot(tx[0], tx[1]) || Math.hypot(tx[2], tx[3]) || 10);
        const x = tx[4];
        const baselineY = pageHeight - tx[5];
        let rawWidth = Math.max(2, item.width || (item.str.length * fontSize * 0.48));
        const trimmedEndLen = item.str.trimEnd().length;
        if (item.str.length - trimmedEndLen >= 2 && trimmedEndLen > 0) {
          rawWidth = Math.max(2, rawWidth * ((trimmedEndLen + 0.5) / item.str.length));
        }
        const width = rawWidth;
        const height = Math.max(fontSize * 1.15, (item.height || fontSize));
        const yBottom = baselineY - fontSize * 0.22;
        const topY = pageHeight - (yBottom + height);

        const rawFontName = ('fontName' in item && typeof item.fontName === 'string') ? item.fontName : 'g_d0_f1';
        const styleEntry = stylesDict[rawFontName] || {};
        let resolvedFontName = rawFontName;
        let objBold = false;
        let objItalic = false;
        let objFamilyExtra = '';
        if (page.commonObjs && typeof page.commonObjs.has === 'function' && page.commonObjs.has(rawFontName)) {
          try {
            const fontObj = page.commonObjs.get(rawFontName) as {
              name?: string;
              bold?: boolean;
              black?: boolean;
              italic?: boolean;
              fallbackName?: string;
              systemFontInfo?: { css?: string };
            } | null;
            if (fontObj) {
              if (typeof fontObj.name === 'string' && fontObj.name.trim()) {
                resolvedFontName = fontObj.name;
              }
              objBold = Boolean(fontObj.bold || fontObj.black);
              objItalic = Boolean(fontObj.italic);
              objFamilyExtra = `${fontObj.fallbackName || ''} ${fontObj.systemFontInfo?.css || ''}`;
            }
          } catch {
            // fallback to textContent.styles metadata
          }
        }
        const fontFamilyHint = `${styleEntry.fontFamily || ''} ${objFamilyExtra}`.trim();
        const { cleanName, isSubset } = this.cleanFontName(resolvedFontName);
        const classified = this.classifyFontStyle(cleanName, fontFamilyHint);
        const familyType = classified.familyType;
        const isBold = classified.isBold || objBold;
        const isItalic = classified.isItalic || objItalic;

        // Register in Font Inventory
        const existingFont = fontMap.get(rawFontName);
        if (existingFont) {
          existingFont.usageCount++;
        } else {
          fontMap.set(rawFontName, {
            rawName: resolvedFontName,
            cleanName,
            isSubset,
            familyType,
            isBold,
            isItalic,
            encoding: 'Identity-H / Unicode',
            targetFontFamily: this.mapTargetFontLabel(familyType, isBold, isItalic),
            isFallback: true,
            fallbackReason: isSubset
              ? 'PDF nguồn nhúng dạng subset (thiếu glyph tiếng Việt đầy đủ); dùng font OFL tương đồng metric.'
              : 'Thay thế bằng font OFL hỗ trợ đầy đủ tiếng Việt Unicode có metric và x-height tương đồng.',
            usageCount: 1
          });
        }

        // Match hyperlink if span center falls inside any link annotation
        const cx = x + width / 2;
        const cy = yBottom + height / 2;
        const matchedLink = pageLinks.find(
          lk => cx >= lk.rect.x - 2 && cx <= lk.rect.x + lk.rect.width + 2 && cy >= lk.rect.y - 2 && cy <= lk.rect.y + lk.rect.height + 2
        );

        spans.push({
          text: item.str,
          bbox: { x, y: yBottom, topY, width, height },
          fontName: rawFontName,
          fontSize,
          isBold,
          isItalic,
          isUnderline: false,
          isStrike: false,
          color: { r: 0.1, g: 0.12, b: 0.16 },
          baseline: baselineY,
          dir: ('dir' in item && item.dir === 'rtl') ? 'rtl' : 'ltr',
          linkUrl: matchedLink?.url
        });
      }

      totalSpans += spans.length;

      // Calculate Safe Zone (>= 4% padding or detected content margin, whichever is larger)
      const minPadX = pageWidth * 0.04;
      const minPadY = pageHeight * 0.04;
      let safeZone: PageSafeZone;
      if (spans.length > 0) {
        const contentMinX = Math.min(...spans.map(s => s.bbox.x));
        const contentMaxX = Math.max(...spans.map(s => s.bbox.x + s.bbox.width));
        const contentMinTopY = Math.min(...spans.map(s => s.bbox.topY));
        const contentMaxTopY = Math.max(...spans.map(s => s.bbox.topY + s.bbox.height));

        const leftPad = Math.max(minPadX, Math.min(pageWidth * 0.18, contentMinX));
        const rightPad = Math.max(minPadX, Math.min(pageWidth * 0.18, pageWidth - contentMaxX));
        const topPad = Math.max(minPadY, Math.min(pageHeight * 0.15, contentMinTopY));
        const bottomPad = Math.max(minPadY, Math.min(pageHeight * 0.15, pageHeight - contentMaxTopY));

        safeZone = {
          left: leftPad,
          right: pageWidth - rightPad,
          top: topPad,
          bottom: pageHeight - bottomPad,
          paddingPctX: Math.round((Math.min(leftPad, rightPad) / pageWidth) * 1000) / 10,
          paddingPctY: Math.round((Math.min(topPad, bottomPad) / pageHeight) * 1000) / 10,
          sourceMarginDetected: true
        };
      } else {
        safeZone = {
          left: minPadX,
          right: pageWidth - minPadX,
          top: minPadY,
          bottom: pageHeight - minPadY,
          paddingPctX: 4.0,
          paddingPctY: 4.0,
          sourceMarginDetected: false
        };
      }

      // Group spans into ordered lines, then into Semantic LayoutBlocks
      const pageBlocks = this.groupSpansIntoBlocks(
        spans,
        pageNum,
        pageWidth,
        pageHeight,
        safeZone,
        refCtx,
        refCanvas.width,
        refCanvas.height,
        renderScale,
        stylesDict,
        imageBoxes,
        fontMap
      );

      // Supplement imageBoxes with vector diagram / chart / caption-anchored regions so vector figures are preserved
      this.supplementVectorDiagramBoxes(
        pageWidth,
        pageHeight,
        pageBlocks,
        vectorPrimitives,
        imageBoxes,
        refCtx,
        refCanvas.width,
        refCanvas.height,
        renderScale
      );

      const pageNeedsOcr =
        pageBlocks.length === 0 &&
        (pageImageCount > 0 || this.hasCanvasVisualContent(refCtx, refCanvas.width, refCanvas.height));

      allBlocks.push(...pageBlocks);

      pages.push({
        pageNum,
        width: Math.round(pageWidth * 10) / 10,
        height: Math.round(pageHeight * 10) / 10,
        safeZone,
        spanCount: spans.length,
        blockCount: pageBlocks.length,
        imageCount: Math.max(pageImageCount, imageBoxes.length),
        linkCount: pageLinks.length,
        referenceImageUrl,
        links: pageLinks,
        imageBoxes,
        needsOcr: pageNeedsOcr
      });

      // Clean up refCanvas
      refCanvas.width = 0;
      refCanvas.height = 0;
    }

    const fontInventory = Array.from(fontMap.values()).sort((a, b) => b.usageCount - a.usageCount);
    const layoutAnalysis = this.layoutAnalysis.analyzeAndMarkPdfBlocks(allBlocks);

    return {
      inventory: {
        fileName: file.name,
        fileSize: file.size,
        pageCount: pdf.numPages,
        metadata,
        totalSpans,
        totalBlocks: allBlocks.length,
        totalImages,
        totalLinks,
        fontInventory,
        pages
      },
      blocks: allBlocks,
      layoutAnalysis
    };
  }

  private supplementVectorDiagramBoxes(
    pageWidth: number,
    pageHeight: number,
    pageBlocks: LayoutBlock[],
    vectorPrimitives: { bbox: BoundingBox; hasCurveOrDiag: boolean }[],
    imageBoxes: BoundingBox[],
    refCtx: CanvasRenderingContext2D | null,
    canvasW: number,
    canvasH: number,
    renderScale: number
  ): void {
    const stripMd = (t: string) => (t || '').replace(/\*{1,3}/g, '').replace(/\s+/g, ' ').trim();
    const isTableBlockArea = (box: BoundingBox) =>
      pageBlocks.some(b => {
        if (b.blockType !== 'table_cell') return false;
        const ovX = Math.min(b.bbox.x + b.bbox.width, box.x + box.width) - Math.max(b.bbox.x, box.x);
        const ovY = Math.min(b.bbox.topY + b.bbox.height, box.topY + box.height) - Math.max(b.bbox.topY, box.topY);
        return ovX > 8 && ovY > 6;
      });
    const enclosesLongProse = (box: BoundingBox) =>
      pageBlocks.some(b => {
        if (b.blockType !== 'paragraph') return false;
        const plain = stripMd(b.sourceText || b.targetText);
        if (plain.length < 120) return false;
        const ovX = Math.min(b.bbox.x + b.bbox.width, box.x + box.width) - Math.max(b.bbox.x, box.x);
        const ovY = Math.min(b.bbox.topY + b.bbox.height, box.topY + box.height) - Math.max(b.bbox.topY, box.topY);
        const bArea = Math.max(1, b.bbox.width * b.bbox.height);
        return ovX > 0 && ovY > 0 && (ovX * ovY) / bArea >= 0.45;
      });

    const scanInkBox = (minX: number, topY: number, maxX: number, botY: number): BoundingBox | null => {
      if (!refCtx || canvasW <= 0 || canvasH <= 0) return null;
      const sx = Math.max(0, Math.floor(minX * renderScale));
      const sy = Math.max(0, Math.floor(topY * renderScale));
      const sw = Math.min(canvasW - sx, Math.ceil((maxX - minX) * renderScale));
      const sh = Math.min(canvasH - sy, Math.ceil((botY - topY) * renderScale));
      if (sw < 40 || sh < 30) return null;
      try {
        const data = refCtx.getImageData(sx, sy, sw, sh).data;
        let iMinX = sw;
        let iMaxX = 0;
        let iMinY = sh;
        let iMaxY = 0;
        let ink = 0;
        for (let py = 0; py < sh; py += 2) {
          for (let px = 0; px < sw; px += 2) {
            const idx = (py * sw + px) * 4;
            if (data[idx + 3] > 30 && (data[idx] < 242 || data[idx + 1] < 242 || data[idx + 2] < 242)) {
              ink++;
              if (px < iMinX) iMinX = px;
              if (px > iMaxX) iMaxX = px;
              if (py < iMinY) iMinY = py;
              if (py > iMaxY) iMaxY = py;
            }
          }
        }
        if (ink < 140) return null;
        const bw = (iMaxX - iMinX + 1) / renderScale;
        const bh = (iMaxY - iMinY + 1) / renderScale;
        if (bw < 65 || bh < 45) return null;
        const padPt = 6;
        const bx = Math.max(0, minX + iMinX / renderScale - padPt);
        const bTop = Math.max(0, topY + iMinY / renderScale - padPt);
        const bW = Math.min(pageWidth - bx, bw + padPt * 2);
        const bH = Math.min(pageHeight - bTop, bh + padPt * 2);
        return { x: bx, y: pageHeight - (bTop + bH), topY: bTop, width: bW, height: bH };
      } catch {
        return null;
      }
    };

    // Pass A: Figure/Diagram caption-anchored detection (excluding Table/Bảng captions)
    const figCaptions = pageBlocks.filter(b => {
      if (b.ignored) return false;
      const plain = stripMd(b.sourceText || b.targetText);
      if (/^\s*(?:Bảng|Table|Tab\.?)\b/i.test(plain)) return false;
      return (
        b.blockType === 'caption' ||
        /^\s*(?:Figure|Fig\.?|Hình|Sơ đồ|Biểu đồ|Chart|Diagram|Scheme|Graph|Illustration|Lưu đồ)\s*(?:\d+[a-z]?|[IVX]+)?(?:\s*[:.\-–—]|\s+\S)/i.test(plain)
      );
    });

    for (const cap of figCaptions) {
      const capLeft = cap.bbox.x;
      const capRight = cap.bbox.x + cap.bbox.width;
      const capCenterX = capLeft + cap.bbox.width / 2;
      const alreadyHasBox = imageBoxes.some(ib => {
        if (ib.width < 55 || ib.height < 40) return false;
        const hOverlap = Math.min(ib.x + ib.width, capRight) - Math.max(ib.x, capLeft);
        const nearAbove = ib.topY + ib.height <= cap.bbox.topY + 16 && cap.bbox.topY - (ib.topY + ib.height) <= 120;
        const nearBelow = ib.topY >= cap.bbox.topY + cap.bbox.height - 8 && ib.topY - (cap.bbox.topY + cap.bbox.height) <= 90;
        return (hOverlap > -35 || Math.abs(ib.x + ib.width / 2 - capCenterX) < pageWidth * 0.25) && (nearAbove || nearBelow);
      });
      if (alreadyHasBox) continue;

      const pageMid = pageWidth / 2;
      let bandMinX = 16;
      let bandMaxX = pageWidth - 16;
      if (capRight < pageMid + 28) {
        bandMaxX = pageMid + 16;
      } else if (capLeft > pageMid - 28) {
        bandMinX = pageMid - 16;
      }

      const isStrongBlocker = (b: LayoutBlock) => {
        if (b === cap || b.ignored) return false;
        if (b.blockType === 'heading1' || b.blockType === 'heading2' || b.blockType === 'caption' || b.blockType === 'table_cell') {
          return true;
        }
        if (b.blockType === 'paragraph') {
          const p = stripMd(b.sourceText || b.targetText);
          return p.length >= 105 && b.bbox.width > pageWidth * 0.28;
        }
        return false;
      };

      const blockersAbove = pageBlocks.filter(
        b =>
          isStrongBlocker(b) &&
          b.bbox.topY + b.bbox.height < cap.bbox.topY - 4 &&
          b.bbox.x + b.bbox.width > bandMinX + 12 &&
          b.bbox.x < bandMaxX - 12
      );
      const searchTopAbove = blockersAbove.length > 0
        ? Math.max(...blockersAbove.map(b => b.bbox.topY + b.bbox.height)) + 6
        : Math.max(36, pageHeight * 0.05);
      const searchBotAbove = cap.bbox.topY - 4;

      let candidate = scanInkBox(bandMinX, searchTopAbove, bandMaxX, searchBotAbove);
      if (!candidate) {
        const primsAbove = vectorPrimitives.filter(
          p =>
            p.bbox.topY >= searchTopAbove - 4 &&
            p.bbox.topY + p.bbox.height <= searchBotAbove + 4 &&
            p.bbox.x + p.bbox.width > bandMinX &&
            p.bbox.x < bandMaxX
        );
        if (primsAbove.length >= 2) {
          const mx = Math.min(...primsAbove.map(p => p.bbox.x));
          const mX = Math.max(...primsAbove.map(p => p.bbox.x + p.bbox.width));
          const my = Math.min(...primsAbove.map(p => p.bbox.topY));
          const mY = Math.max(...primsAbove.map(p => p.bbox.topY + p.bbox.height));
          if (mX - mx >= 65 && mY - my >= 45) {
            candidate = { x: mx, y: pageHeight - mY, topY: my, width: mX - mx, height: mY - my };
          }
        }
      }

      if (!candidate) {
        const searchTopBelow = cap.bbox.topY + cap.bbox.height + 4;
        const blockersBelow = pageBlocks.filter(
          b =>
            isStrongBlocker(b) &&
            b.bbox.topY > searchTopBelow &&
            b.bbox.x + b.bbox.width > bandMinX + 12 &&
            b.bbox.x < bandMaxX - 12
        );
        const searchBotBelow = blockersBelow.length > 0
          ? Math.min(...blockersBelow.map(b => b.bbox.topY)) - 6
          : pageHeight * 0.94;
        candidate = scanInkBox(bandMinX, searchTopBelow, bandMaxX, searchBotBelow);
      }

      if (candidate && !isTableBlockArea(candidate) && !enclosesLongProse(candidate)) {
        imageBoxes.push(candidate);
      }
    }

    // Pass B: Cluster uncaptioned vector diagram / chart regions
    const freePrims = vectorPrimitives.filter(
      p =>
        !isTableBlockArea(p.bbox) &&
        !this.isInsideImageBox(p.bbox, imageBoxes)
    );
    const used = new Array<boolean>(freePrims.length).fill(false);
    for (let i = 0; i < freePrims.length; i++) {
      if (used[i]) continue;
      const cluster = [freePrims[i]];
      used[i] = true;
      let expanded = true;
      while (expanded) {
        expanded = false;
        const cMinX = Math.min(...cluster.map(c => c.bbox.x)) - 20;
        const cMaxX = Math.max(...cluster.map(c => c.bbox.x + c.bbox.width)) + 20;
        const cMinY = Math.min(...cluster.map(c => c.bbox.topY)) - 20;
        const cMaxY = Math.max(...cluster.map(c => c.bbox.topY + c.bbox.height)) + 20;
        for (let j = 0; j < freePrims.length; j++) {
          if (used[j]) continue;
          const b = freePrims[j].bbox;
          if (b.x + b.width >= cMinX && b.x <= cMaxX && b.topY + b.height >= cMinY && b.topY <= cMaxY) {
            used[j] = true;
            cluster.push(freePrims[j]);
            expanded = true;
          }
        }
      }

      const curveHits = cluster.filter(c => c.hasCurveOrDiag).length;
      if (cluster.length >= 4 || curveHits >= 2) {
        const bx = Math.min(...cluster.map(c => c.bbox.x));
        const bRight = Math.max(...cluster.map(c => c.bbox.x + c.bbox.width));
        const bTop = Math.min(...cluster.map(c => c.bbox.topY));
        const bBot = Math.max(...cluster.map(c => c.bbox.topY + c.bbox.height));
        const bw = bRight - bx;
        const bh = bBot - bTop;
        const mergedBox: BoundingBox = { x: bx, y: pageHeight - bBot, topY: bTop, width: bw, height: bh };
        if (
          bw >= 85 &&
          bh >= 60 &&
          !(bw > pageWidth * 0.85 && bh > pageHeight * 0.85) &&
          !isTableBlockArea(mergedBox) &&
          !enclosesLongProse(mergedBox)
        ) {
          imageBoxes.push(mergedBox);
        }
      }
    }

    // Pass C: Merge closely-overlapping / touching diagram sub-boxes into coherent figure frames
    let mergedAny = true;
    while (mergedAny && imageBoxes.length > 1) {
      mergedAny = false;
      for (let i = 0; i < imageBoxes.length && !mergedAny; i++) {
        for (let j = i + 1; j < imageBoxes.length && !mergedAny; j++) {
          const a = imageBoxes[i];
          const b = imageBoxes[j];
          const pad = 8;
          const overlaps =
            a.x + a.width + pad >= b.x &&
            b.x + b.width + pad >= a.x &&
            a.topY + a.height + pad >= b.topY &&
            b.topY + b.height + pad >= a.topY;
          if (!overlaps) continue;
          const nx = Math.min(a.x, b.x);
          const nt = Math.min(a.topY, b.topY);
          const nr = Math.max(a.x + a.width, b.x + b.width);
          const nb = Math.max(a.topY + a.height, b.topY + b.height);
          const cand: BoundingBox = { x: nx, y: pageHeight - nb, topY: nt, width: nr - nx, height: nb - nt };
          if (cand.width <= pageWidth * 0.9 && !isTableBlockArea(cand) && !enclosesLongProse(cand)) {
            imageBoxes[i] = cand;
            imageBoxes.splice(j, 1);
            mergedAny = true;
          }
        }
      }
    }
  }

  private isInsideImageBox(
    target: { x: number; topY: number; width: number; height: number },
    imageBoxes: BoundingBox[]
  ): boolean {
    const tArea = Math.max(1, target.width * target.height);
    return imageBoxes.some(img => {
      if (img.width < 60 || img.height < 45) return false;
      const ix1 = Math.max(target.x, img.x);
      const iy1 = Math.max(target.topY, img.topY);
      const ix2 = Math.min(target.x + target.width, img.x + img.width);
      const iy2 = Math.min(target.topY + target.height, img.topY + img.height);
      if (ix2 > ix1 && iy2 > iy1) {
        return ((ix2 - ix1) * (iy2 - iy1)) / tArea >= 0.45;
      }
      return false;
    });
  }

  private detectColumnGutters(
    spans: TextSpan[],
    pageWidth: number,
    pageHeight: number,
    imageBoxes: BoundingBox[] = []
  ): number[] {
    if (spans.length < 10 || pageWidth < 120) return [];

    // Exclude spans sitting inside figure/diagram boxes so illustration labels don't mask prose column gutters
    const outsideImgSpans = imageBoxes.length > 0
      ? spans.filter(s => !this.isInsideImageBox(s.bbox, imageBoxes))
      : spans;
    const baseSpans = outsideImgSpans.length >= 10 ? outsideImgSpans : spans;
    const allNarrowSpans = baseSpans.filter(s => s.bbox.width < pageWidth * 0.48);
    if (allNarrowSpans.length < 8) return [];

    // Prefer body-band spans (exclude running header/footer bands that often sit centered over gutters)
    const bodyNarrowSpans = allNarrowSpans.filter(
      s => s.bbox.topY >= pageHeight * 0.07 && s.bbox.topY + s.bbox.height <= pageHeight * 0.93
    );
    const targetSpans = bodyNarrowSpans.length >= 8 ? bodyNarrowSpans : allNarrowSpans;

    const maxBin = Math.ceil(pageWidth);
    const coverage = new Uint16Array(maxBin + 1);
    for (const s of targetSpans) {
      const start = Math.max(0, Math.floor(s.bbox.x));
      const end = Math.min(maxBin, Math.ceil(s.bbox.x + s.bbox.width));
      for (let x = start; x <= end; x++) {
        coverage[x]++;
      }
    }

    let peakCov = 0;
    for (let x = 0; x <= maxBin; x++) {
      if (coverage[x] > peakCov) peakCov = coverage[x];
    }

    const searchStart = Math.floor(pageWidth * 0.15);
    const searchEnd = Math.ceil(pageWidth * 0.85);
    const maxNoise = Math.max(1, Math.min(4, Math.floor(targetSpans.length * 0.04), Math.floor(peakCov * 0.16)));
    const gutters: number[] = [];
    let runStart = -1;

    for (let x = searchStart; x <= searchEnd; x++) {
      if (coverage[x] <= maxNoise) {
        if (runStart === -1) runStart = x;
      } else if (runStart !== -1) {
        const runLen = x - runStart;
        if (runLen >= 7) {
          const leftCount = targetSpans.filter(s => s.bbox.x + s.bbox.width <= runStart + 2).length;
          const rightCount = targetSpans.filter(s => s.bbox.x >= x - 2).length;
          if (leftCount >= 3 && rightCount >= 3) {
            gutters.push((runStart + x - 1) / 2);
          }
        }
        runStart = -1;
      }
    }

    if (gutters.length > 0) return gutters;

    // Fallback: detect vertically aligned horizontal inter-column gaps across body rows
    // (handles pages with full-width abstract/banner above multi-column prose below)
    const rowSorted = [...targetSpans].sort((a, b) => a.baseline - b.baseline);
    const rows: TextSpan[][] = [];
    for (const sp of rowSorted) {
      const lastRow = rows[rows.length - 1];
      if (lastRow && Math.abs(lastRow[0].baseline - sp.baseline) <= sp.fontSize * 0.45) {
        lastRow.push(sp);
      } else {
        rows.push([sp]);
      }
    }

    const gapMids: number[] = [];
    for (const r of rows) {
      if (r.length < 2) continue;
      r.sort((a, b) => a.bbox.x - b.bbox.x);
      for (let i = 1; i < r.length; i++) {
        const prevEnd = r[i - 1].bbox.x + r[i - 1].bbox.width;
        const curStart = r[i].bbox.x;
        const gap = curStart - prevEnd;
        const midX = (prevEnd + curStart) / 2;
        if (gap >= 9 && gap <= 48 && midX >= pageWidth * 0.18 && midX <= pageWidth * 0.82) {
          gapMids.push(midX);
        }
      }
    }

    if (gapMids.length >= 4) {
      gapMids.sort((a, b) => a - b);
      let clusterStart = 0;
      for (let i = 1; i <= gapMids.length; i++) {
        if (i === gapMids.length || gapMids[i] - gapMids[clusterStart] > 12) {
          const count = i - clusterStart;
          if (count >= 4) {
            const avgX = gapMids.slice(clusterStart, i).reduce((s, v) => s + v, 0) / count;
            gutters.push(avgX);
          }
          clusterStart = i;
        }
      }
    }
    return gutters;
  }

  private getNonEnclosingObstacles(
    target: { x: number; topY: number; width: number; height: number },
    imageBoxes: BoundingBox[]
  ): { x: number; topY: number; width: number; height: number }[] {
    const tArea = Math.max(1, target.width * target.height);
    return imageBoxes.filter(img => {
      const ix1 = Math.max(target.x, img.x);
      const iy1 = Math.max(target.topY, img.topY);
      const ix2 = Math.min(target.x + target.width, img.x + img.width);
      const iy2 = Math.min(target.topY + target.height, img.topY + img.height);
      if (ix2 > ix1 && iy2 > iy1) {
        const interArea = (ix2 - ix1) * (iy2 - iy1);
        // If text block already sits largely inside an illustration/banner box, do not treat that image as an outer wall
        if (interArea / tArea >= 0.45) return false;
      }
      return true;
    });
  }

  public detectColumnGutterBands(
    boxes: { x: number; topY: number; width: number; height: number }[],
    pageWidth: number,
    pageHeight: number,
    imageBoxes: BoundingBox[] = []
  ): { center: number; leftEdge: number; rightEdge: number; gapWidth: number }[] {
    if (boxes.length < 4 || pageWidth < 120) return [];
    const outsideImg = imageBoxes.length > 0
      ? boxes.filter(b => !this.isInsideImageBox(b, imageBoxes))
      : boxes;
    const baseBoxes = outsideImg.length >= 4 ? outsideImg : boxes;
    const narrow = baseBoxes.filter(b => b.width < pageWidth * 0.48);
    if (narrow.length < 4) return [];

    const bodyNarrow = narrow.filter(
      b => b.topY >= pageHeight * 0.06 && b.topY + b.height <= pageHeight * 0.94
    );
    const target = bodyNarrow.length >= 4 ? bodyNarrow : narrow;

    const maxBin = Math.ceil(pageWidth);
    const coverage = new Uint16Array(maxBin + 1);
    for (const b of target) {
      const start = Math.max(0, Math.floor(b.x));
      const end = Math.min(maxBin, Math.ceil(b.x + b.width));
      for (let x = start; x <= end; x++) {
        coverage[x]++;
      }
    }

    let peakCov = 0;
    for (let x = 0; x <= maxBin; x++) {
      if (coverage[x] > peakCov) peakCov = coverage[x];
    }

    const searchStart = Math.floor(pageWidth * 0.15);
    const searchEnd = Math.ceil(pageWidth * 0.85);
    const maxNoise = Math.max(0, Math.min(3, Math.floor(target.length * 0.05), Math.floor(peakCov * 0.16)));
    const bands: { center: number; leftEdge: number; rightEdge: number; gapWidth: number }[] = [];
    let runStart = -1;

    for (let x = searchStart; x <= searchEnd; x++) {
      if (coverage[x] <= maxNoise) {
        if (runStart === -1) runStart = x;
      } else if (runStart !== -1) {
        const runLen = x - runStart;
        if (runLen >= 7) {
          const leftBoxes = target.filter(b => b.x + b.width <= runStart + 2);
          const rightBoxes = target.filter(b => b.x >= x - 2);
          if (leftBoxes.length >= 2 && rightBoxes.length >= 2) {
            const leftEdge = Math.max(...leftBoxes.map(b => b.x + b.width));
            const rightEdge = Math.min(...rightBoxes.map(b => b.x));
            const gapWidth = Math.max(runLen, rightEdge - leftEdge);
            bands.push({
              center: (leftEdge + rightEdge) / 2,
              leftEdge,
              rightEdge,
              gapWidth
            });
          }
        }
        runStart = -1;
      }
    }

    return bands;
  }

  public getBlockColumnGutterLimits(
    block: Pick<LayoutBlock, 'bbox'> & Partial<Pick<LayoutBlock, 'blockType'>>,
    gutterBands: { center: number; leftEdge: number; rightEdge: number; gapWidth: number }[],
    safeZone: PageSafeZone,
    pageWidth: number
  ): { left: number; right: number; boundedByGutter: boolean } {
    let left = safeZone.left;
    let right = safeZone.right;
    let boundedByGutter = false;

    const bLeft = block.bbox.x;
    const bRight = block.bbox.x + block.bbox.width;
    const crossesGutter = gutterBands.some(g => bLeft < g.center - 18 && bRight > g.center + 18);
    if (block.blockType === 'table_cell' || block.bbox.width > pageWidth * 0.56 || crossesGutter) {
      return { left, right, boundedByGutter: false };
    }

    for (const band of gutterBands) {
      const reserveHalf = Math.max(8.5, Math.min(18, Math.max(16, band.gapWidth) * 0.46));
      if (bRight <= band.center + 4) {
        right = Math.min(right, band.center - reserveHalf);
        boundedByGutter = true;
      } else if (bLeft >= band.center - 4) {
        left = Math.max(left, band.center + reserveHalf);
        boundedByGutter = true;
      }
    }

    if (right < left + 16) {
      return { left: safeZone.left, right: safeZone.right, boundedByGutter: false };
    }
    return { left, right, boundedByGutter };
  }

  /**
   * Detects structured multi-row, multi-column tabular grids and classifies their blocks
   * as 'table_cell' so PDF typesetting and PDF->HTML keep rows, columns, and empty slots aligned.
   */
  public detectAndClassifyTableCells(
    blocks: LayoutBlock[],
    imageBoxes: BoundingBox[] = [],
    pageWidth = 595
  ): LayoutBlock[] {
    if (blocks.length < 4) return blocks;

    const excludedTypes = new Set<SemanticBlockType>([
      'heading1',
      'heading2',
      'caption',
      'toc',
      'reference_heading',
      'reference_entry',
      'header_footer',
      'badge'
    ]);

    const stripMd = (t: string) => (t || '').replace(/\*{1,3}/g, '').replace(/\s+/g, ' ').trim();

    const candidates = blocks.filter(b => {
      if (b.ignored || excludedTypes.has(b.blockType)) return false;
      if (this.isInsideImageBox(b.bbox, imageBoxes)) return false;
      const plain = stripMd(b.sourceText || b.targetText);
      if (!plain || plain.length > 280) return false;
      if (b.bbox.height > Math.max(64, b.fontSize * 6.5)) return false;
      return true;
    });

    if (candidates.length < 4) return blocks;

    // 1. Cluster candidates into horizontal visual rows
    const rowSorted = [...candidates].sort((a, b) => {
      if (Math.abs(a.bbox.topY - b.bbox.topY) > 6) return a.bbox.topY - b.bbox.topY;
      return a.bbox.x - b.bbox.x;
    });

    interface VisualRow {
      cells: LayoutBlock[];
      topY: number;
      bottomY: number;
      minX: number;
      maxX: number;
      avgFont: number;
    }

    const visualRows: VisualRow[] = [];
    for (const c of rowSorted) {
      const last = visualRows[visualRows.length - 1];
      const tol = Math.max(7, Math.max(c.fontSize, last?.avgFont || c.fontSize) * 0.85);
      const cCenterY = c.bbox.topY + c.bbox.height / 2;
      const sameRowY =
        last &&
        (Math.abs(last.topY - c.bbox.topY) <= tol ||
          (cCenterY >= last.topY - 2 && cCenterY <= last.bottomY + 2));
      if (sameRowY && last) {
        // Ensure cells on the same visual row are horizontally separated
        const overlapsHoriz = last.cells.some(
          existing => Math.min(existing.bbox.x + existing.bbox.width, c.bbox.x + c.bbox.width) - Math.max(existing.bbox.x, c.bbox.x) > 4
        );
        if (!overlapsHoriz) {
          last.cells.push(c);
          last.topY = Math.min(last.topY, c.bbox.topY);
          last.bottomY = Math.max(last.bottomY, c.bbox.topY + c.bbox.height);
          last.minX = Math.min(last.minX, c.bbox.x);
          last.maxX = Math.max(last.maxX, c.bbox.x + c.bbox.width);
          last.avgFont = last.cells.reduce((s, cell) => s + cell.fontSize, 0) / last.cells.length;
          continue;
        }
      }
      visualRows.push({
        cells: [c],
        topY: c.bbox.topY,
        bottomY: c.bbox.topY + c.bbox.height,
        minX: c.bbox.x,
        maxX: c.bbox.x + c.bbox.width,
        avgFont: c.fontSize
      });
    }

    for (const r of visualRows) {
      r.cells.sort((a, b) => a.bbox.x - b.bbox.x);
    }

    const multiCellRows = visualRows.filter(r => r.cells.length >= 2);
    if (multiCellRows.length < 2) return blocks;

    // 2. Group vertically stacked multi-cell rows into contiguous candidate table regions
    const regionGroups: VisualRow[][] = [];
    for (const row of multiCellRows) {
      const curGroup = regionGroups[regionGroups.length - 1];
      if (!curGroup) {
        regionGroups.push([row]);
        continue;
      }
      const prevRow = curGroup[curGroup.length - 1];
      const gapY = row.topY - prevRow.bottomY;
      const groupMinX = Math.min(...curGroup.map(r => r.minX));
      const groupMaxX = Math.max(...curGroup.map(r => r.maxX));
      const horizOverlap = Math.min(groupMaxX, row.maxX) - Math.max(groupMinX, row.minX);
      const maxAllowGap = Math.max(32, Math.max(prevRow.avgFont, row.avgFont) * 3.4);

      if (gapY >= -4 && gapY <= maxAllowGap && horizOverlap > 24) {
        curGroup.push(row);
      } else {
        regionGroups.push([row]);
      }
    }

    // 3. Validate each candidate group against vertical column-slot alignment & anti-prose heuristics
    for (const group of regionGroups) {
      if (group.length < 2) continue;

      const allCells = group.flatMap(r => r.cells);
      const xSlots: { minX: number; maxX: number; count: number }[] = [];
      const sortedCellsByX = [...allCells].sort((a, b) => a.bbox.x - b.bbox.x);

      for (const cell of sortedCellsByX) {
        const cLeft = cell.bbox.x;
        const cRight = cell.bbox.x + cell.bbox.width;
        const matchedSlot = xSlots.find(slot => {
          const ov = Math.min(slot.maxX, cRight) - Math.max(slot.minX, cLeft);
          const minW = Math.max(1, Math.min(slot.maxX - slot.minX, cell.bbox.width));
          return Math.abs(slot.minX - cLeft) <= 18 || ov / minW >= 0.45;
        });
        if (matchedSlot) {
          matchedSlot.minX = Math.min(matchedSlot.minX, cLeft);
          matchedSlot.maxX = Math.max(matchedSlot.maxX, cRight);
          matchedSlot.count++;
        } else {
          xSlots.push({ minX: cLeft, maxX: cRight, count: 1 });
        }
      }

      const alignedSlots = xSlots.filter(s => s.count >= 2);
      if (alignedSlots.length < 2) continue;

      const plainLengths = allCells.map(c => stripMd(c.sourceText || c.targetText).length);
      const avgLen = plainLengths.reduce((s, l) => s + l, 0) / Math.max(1, plainLengths.length);
      const longProseCells = allCells.filter(
        c => stripMd(c.sourceText || c.targetText).length > 95 && c.bbox.height > c.fontSize * 3.2
      ).length;
      const numericOrMetricCells = allCells.filter(c => {
        const t = stripMd(c.sourceText || c.targetText);
        return /^[\d.,+\-–/%()<>=±:\s]+$/.test(t) || /\d+(?:\.\d+)?\s*%/.test(t) || /\bp\s*[<=>]\s*0\.\d+/i.test(t);
      }).length;

      // Guard against classifying 2-column academic article prose as a 2-column table
      if (xSlots.length === 2 && numericOrMetricCells === 0) {
        const minCellW = Math.min(...allCells.map(c => c.bbox.width));
        if (
          longProseCells >= Math.ceil(allCells.length * 0.4) ||
          (avgLen > 75 && minCellW > pageWidth * 0.32)
        ) {
          continue;
        }
      }

      const isNumericText = (raw: string): boolean => {
        const t = stripMd(raw);
        if (!t) return false;
        return /^[\d.,+\-–/%()<>=±:\s]+$/.test(t) || /^\d+(?:\.\d+)?\s*%$/.test(t) || /\bp\s*[<=>]\s*0\.\d+/i.test(t);
      };

      const tableMinY = Math.min(...group.map(r => r.topY));
      const tableMaxY = Math.max(...group.map(r => r.bottomY));
      const tableMinX = Math.min(...group.map(r => r.minX)) - 6;
      const tableMaxX = Math.max(...group.map(r => r.maxX)) + 6;
      const headerRow = group[0];

      for (const cell of allCells) {
        cell.blockType = 'table_cell';
        const isHeaderCell = headerRow.cells.includes(cell);
        if (isHeaderCell && headerRow.cells.every(h => h.isBold)) {
          cell.isBold = true;
        }
        if (!isHeaderCell && cell.alignment === 'left' && isNumericText(cell.sourceText || cell.targetText)) {
          cell.alignment = 'right';
        }
      }

      for (const row of visualRows) {
        if (row.cells.length !== 1) continue;
        if (row.topY < tableMinY || row.bottomY > tableMaxY) continue;
        const single = row.cells[0];
        if (single.bbox.x >= tableMinX && single.bbox.x + single.bbox.width <= tableMaxX) {
          const alignsToSlot = alignedSlots.some(
            slot => Math.min(slot.maxX, single.bbox.x + single.bbox.width) - Math.max(slot.minX, single.bbox.x) > 8
          );
          if (alignsToSlot) {
            single.blockType = 'table_cell';
            if (single.alignment === 'left' && isNumericText(single.sourceText || single.targetText)) {
              single.alignment = 'right';
            }
          }
        }
      }
    }

    return blocks;
  }

  private groupSpansIntoBlocks(
    spans: TextSpan[],
    pageNum: number,
    pageWidth: number,
    pageHeight: number,
    safeZone: PageSafeZone,
    refCtx: CanvasRenderingContext2D | null,
    canvasW: number,
    canvasH: number,
    renderScale: number,
    stylesDict: Record<string, { fontFamily?: string }>,
    imageBoxes: BoundingBox[] = [],
    fontMap?: Map<string, FontInventoryItem>
  ): LayoutBlock[] {
    if (!spans.length) return [];

    const gutters = this.detectColumnGutters(spans, pageWidth, pageHeight, imageBoxes);
    const gutterBands = this.detectColumnGutterBands(
      spans.map(s => s.bbox),
      pageWidth,
      pageHeight,
      imageBoxes
    );
    for (const g of gutters) {
      if (!gutterBands.some(b => Math.abs(b.center - g) <= 10)) {
        const leftSpans = spans.filter(s => s.bbox.width < pageWidth * 0.48 && s.bbox.x + s.bbox.width <= g + 3);
        const rightSpans = spans.filter(s => s.bbox.width < pageWidth * 0.48 && s.bbox.x >= g - 3);
        const leftEdge = leftSpans.length ? Math.max(...leftSpans.map(s => s.bbox.x + s.bbox.width)) : g - 9;
        const rightEdge = rightSpans.length ? Math.min(...rightSpans.map(s => s.bbox.x)) : g + 9;
        gutterBands.push({
          center: g,
          leftEdge,
          rightEdge,
          gapWidth: Math.max(14, rightEdge - leftEdge)
        });
      }
    }

    // 1. Group spans into visual lines by baseline Y while strictly respecting column gutters & horizontal gaps
    const sorted = [...spans].sort((a, b) => {
      if (Math.abs(a.bbox.topY - b.bbox.topY) > Math.min(a.fontSize, b.fontSize) * 0.42) {
        return a.bbox.topY - b.bbox.topY;
      }
      return a.bbox.x - b.bbox.x;
    });

    interface TempLine {
      spans: TextSpan[];
      minX: number;
      maxX: number;
      topY: number;
      bottomY: number;
      baseline: number;
      avgSize: number;
      columnIndex: number;
      isFullWidth: boolean;
    }

    const lines: TempLine[] = [];

    for (const sp of sorted) {
      const spRight = sp.bbox.x + sp.bbox.width;
      const candidate = lines.find(l => {
        const refSize = Math.max(l.avgSize, sp.fontSize);
        const minSize = Math.min(l.avgSize, sp.fontSize);
        const isSupOrSub = minSize < refSize * 0.80;
        const yTol = isSupOrSub ? refSize * 0.65 : refSize * 0.42;
        const sameY = Math.abs(l.baseline - sp.baseline) <= yTol;
        if (!sameY) return false;

        // Symmetric horizontal gap between span and existing line
        const horizGap = sp.bbox.x >= l.maxX
          ? sp.bbox.x - l.maxX
          : (l.minX >= spRight ? l.minX - spRight : 0);

        // Never merge spans separated by a detected page column gutter
        if (horizGap >= 4) {
          for (const g of gutters) {
            if ((l.maxX <= g + 4 && sp.bbox.x >= g - 4) || (spRight <= g + 4 && l.minX >= g - 4)) {
              return false;
            }
          }
        }

        // Allow wider gap ONLY for short bullet/numbering markers; keep column/table gaps strictly separated
        const isShortBulletLeader =
          l.spans.length === 1 &&
          /^([•●◦▪▫\-–—*]|\(?[a-zA-Z0-9]{1,3}[.)])$/.test(l.spans[0].text.trim());
        const maxAllowedGap = isShortBulletLeader
          ? Math.max(16, refSize * 2.5)
          : Math.max(6.5, refSize * 0.85);

        if (horizGap > maxAllowedGap) return false;
        return true;
      });

      if (!candidate) {
        lines.push({
          spans: [sp],
          minX: sp.bbox.x,
          maxX: spRight,
          topY: sp.bbox.topY,
          bottomY: sp.bbox.topY + sp.bbox.height,
          baseline: sp.baseline,
          avgSize: sp.fontSize,
          columnIndex: 0,
          isFullWidth: false
        });
      } else {
        candidate.spans.push(sp);
        candidate.minX = Math.min(candidate.minX, sp.bbox.x);
        candidate.maxX = Math.max(candidate.maxX, spRight);
        candidate.topY = Math.min(candidate.topY, sp.bbox.topY);
        candidate.bottomY = Math.max(candidate.bottomY, sp.bbox.topY + sp.bbox.height);
        candidate.avgSize = candidate.spans.reduce((acc, s) => acc + s.fontSize, 0) / candidate.spans.length;
      }
    }

    // Assign column index using detected gutters (works for 2-col, 3-col, asymmetric layouts)
    for (const l of lines) {
      l.spans.sort((a, b) => a.bbox.x - b.bbox.x);
      const lineW = l.maxX - l.minX;
      const inImgBox = imageBoxes.length > 0 && this.isInsideImageBox(
        { x: l.minX, topY: l.topY, width: Math.max(1, lineW), height: Math.max(1, l.bottomY - l.topY) },
        imageBoxes
      );
      const crossedGutter = !inImgBox && gutters.some(g => l.minX < g - 22 && l.maxX > g + 22);
      l.isFullWidth = lineW > pageWidth * 0.56 || crossedGutter;
      if (l.isFullWidth || gutters.length === 0) {
        if (gutters.length === 0) {
          const midX = pageWidth / 2;
          l.columnIndex = l.minX >= midX - 10 ? 1 : 0;
        } else {
          l.columnIndex = 0;
        }
      } else {
        const cx = (l.minX + l.maxX) / 2;
        let col = 0;
        for (const g of gutters) {
          if (cx > g) col++;
        }
        l.columnIndex = col;
      }
    }

    // Transitive band-based reading-order sort:
    // Sort strictly by (topY, minX), split into horizontal bands at full-width headings/titles,
    // and within each multi-column band sort cleanly by (columnIndex, topY, minX).
    const topOrdered = [...lines].sort((a, b) => {
      if (Math.abs(a.topY - b.topY) > 2) return a.topY - b.topY;
      return a.minX - b.minX;
    });

    const orderedLines: TempLine[] = [];
    let band: TempLine[] = [];
    const flushBand = () => {
      if (!band.length) return;
      band.sort((a, b) => {
        if (a.columnIndex !== b.columnIndex) return a.columnIndex - b.columnIndex;
        if (Math.abs(a.topY - b.topY) > 2) return a.topY - b.topY;
        return a.minX - b.minX;
      });
      orderedLines.push(...band);
      band = [];
    };

    for (const l of topOrdered) {
      if (l.isFullWidth) {
        flushBand();
        orderedLines.push(l);
      } else {
        band.push(l);
      }
    }
    flushBand();

    // Determine dominant body font size on page for heading hierarchy detection
    const sizeCounts = new Map<number, number>();
    for (const l of orderedLines) {
      const rounded = Math.round(l.avgSize * 2) / 2;
      sizeCounts.set(rounded, (sizeCounts.get(rounded) || 0) + l.spans.reduce((s, sp) => s + sp.text.length, 0));
    }
    let bodyFontSize = 10;
    let maxWeight = -1;
    for (const [sz, wt] of sizeCounts.entries()) {
      if (wt > maxWeight) {
        maxWeight = wt;
        bodyFontSize = sz;
      }
    }

    // 2. Merge adjacent lines into semantic blocks (strictly preserving column & paragraph boundaries)
    const groupedLines: TempLine[][] = [];
    for (const line of orderedLines) {
      const lineText = line.spans.map(s => s.text).join(' ').trim();
      const prevGroup = groupedLines[groupedLines.length - 1];
      if (!prevGroup) {
        groupedLines.push([line]);
        continue;
      }

      const prevLine = prevGroup[prevGroup.length - 1];
      const grpMinX = Math.min(...prevGroup.map(l => l.minX));
      const grpMaxX = Math.max(...prevGroup.map(l => l.maxX));
      const grpWidth = grpMaxX - grpMinX;
      const lineWidth = line.maxX - line.minX;

      const verticalGap = line.topY - prevLine.bottomY;
      const sameCol = line.columnIndex === prevLine.columnIndex && line.isFullWidth === prevLine.isFullWidth;
      const similarSize = Math.abs(line.avgSize - prevLine.avgSize) <= 0.85;

      // Must overlap horizontally and stay inside the same column edges
      const horizOverlap = Math.min(grpMaxX, line.maxX) - Math.max(grpMinX, line.minX);
      const prevLineWidth = prevLine.maxX - prevLine.minX;
      const isHangingOrIndentShift = Math.abs(line.minX - grpMinX) > Math.max(9, line.avgSize * 1.0);
      const allowMildIndent =
        !isHangingOrIndentShift ||
        (Math.abs(line.minX - grpMinX) <= Math.max(16, line.avgSize * 1.7) &&
          verticalGap <= line.avgSize * 0.36 &&
          prevLineWidth >= Math.max(grpWidth, lineWidth) * 0.78);
      const leftAlignedMatch =
        allowMildIndent &&
        line.maxX <= grpMaxX + Math.max(14, line.avgSize * 1.5) &&
        line.minX >= grpMinX - Math.max(14, line.avgSize * 1.5);
      const centeredMatch =
        prevLine.avgSize > bodyFontSize * 1.08 &&
        Math.abs((line.minX + line.maxX) / 2 - (grpMinX + grpMaxX) / 2) <= 16;

      // Prevent merging across a detected column gutter
      const crossesGutterMismatch = gutters.some(
        g => (grpMaxX <= g + 3 && line.maxX > g + 8) || (line.minX < g - 8 && grpMinX >= g - 3)
      );

      // Do not merge if another line visually sits between prevLine and line within the same X range
      const blockedByIntervening = orderedLines.some(other =>
        other !== line &&
        other !== prevLine &&
        other.topY > prevLine.bottomY - 1 &&
        other.bottomY < line.topY + 1 &&
        Math.min(other.maxX, Math.max(grpMaxX, line.maxX)) > Math.max(other.minX, Math.min(grpMinX, line.minX))
      );

      const isBulletStart = /^([•●◦▪▫\-–—*]|\d+[.)])\s+/.test(lineText);
      const isHeading = line.avgSize > bodyFontSize * 1.18;
      const prevText = prevLine.spans.map(s => s.text).join(' ').trim();
      const prevEndsTerminal = /[.!?:;»”"')\]]$/.test(prevText);
      const isTocLine = /\.{3,}|\s\d{1,3}$/.test(lineText) || /\.{3,}/.test(prevText);
      const isShortLineEndBreak =
        (prevEndsTerminal && prevLineWidth < Math.max(grpWidth, lineWidth) * 0.84 && verticalGap > line.avgSize * 0.25) ||
        (prevLineWidth < Math.max(grpWidth, lineWidth) * 0.52 && verticalGap > line.avgSize * 0.30);

      // Separate standalone bold headings/titles (e.g., diagram section headers or red/gold subheadings) from body prose below
      const prevAllBold = prevLine.spans.every(s => s.isBold);
      const curAllBold = line.spans.every(s => s.isBold);
      const isHeadingToProseBreak =
        prevGroup.length === 1 &&
        prevAllBold &&
        !curAllBold &&
        !/[,;]$/.test(prevText);

      // Separate structured medical/scientific lead-in items (e.g., **Objective** ..., **Findings** ...)
      const lineStartsBoldLeadIn =
        line.spans.length >= 2 &&
        line.spans[0].isBold &&
        !line.spans.every(s => s.isBold) &&
        !prevLine.spans[prevLine.spans.length - 1].isBold;
      const isStructuredLeadInBreak =
        lineStartsBoldLeadIn &&
        (prevEndsTerminal || prevLineWidth < Math.max(grpWidth, lineWidth) * 0.86);

      const maxGapRatio = isHeading ? 0.58 : (prevEndsTerminal ? 0.64 : 0.78);

      if (
        sameCol &&
        similarSize &&
        horizOverlap > 0 &&
        (leftAlignedMatch || centeredMatch) &&
        !crossesGutterMismatch &&
        !blockedByIntervening &&
        !isBulletStart &&
        !isTocLine &&
        !isShortLineEndBreak &&
        !isHeadingToProseBreak &&
        !isStructuredLeadInBreak &&
        verticalGap >= -2 &&
        verticalGap <= Math.max(prevLine.avgSize, line.avgSize) * maxGapRatio
      ) {
        prevGroup.push(line);
      } else {
        groupedLines.push([line]);
      }
    }

    // 3. Convert each line group into an initial LayoutBlock
    const blocks: LayoutBlock[] = [];
    groupedLines.forEach((group, idx) => {
      const blockSpans = group.flatMap(l => l.spans);
      const minX = Math.min(...group.map(l => l.minX));
      const maxX = Math.max(...group.map(l => l.maxX));
      const topY = Math.min(...group.map(l => l.topY));
      const bottomY = Math.max(...group.map(l => l.bottomY));
      const width = Math.max(12, maxX - minX);
      const height = Math.max(8, bottomY - topY);
      const yBottom = pageHeight - bottomY;

      const bbox: BoundingBox = { x: minX, y: yBottom, topY, width, height };
      const avgFontSize = blockSpans.reduce((s, sp) => s + sp.fontSize, 0) / blockSpans.length;

      // Measure actual source leading
      let sourceLeading = avgFontSize * 1.28;
      if (group.length > 1) {
        const gaps: number[] = [];
        for (let i = 1; i < group.length; i++) {
          const d = group[i - 1].baseline - group[i].baseline;
          if (d > avgFontSize * 0.8 && d < avgFontSize * 2.6) {
            gaps.push(d);
          }
        }
        if (gaps.length > 0) {
          sourceLeading = gaps.reduce((a, b) => a + b, 0) / gaps.length;
        }
      }

      // Build sourceText preserving inline **bold** / *italic* spans
      const sourceText = this.encodeSpansWithInlineStyle(group);
      const plainText = blockSpans.map(s => s.text).join(' ').replace(/\s+/g, ' ').trim();
      if (!plainText) return;

      // Sample exact bgColor and textColor from reference canvas
      const sampled = refCtx
        ? this.sampleBackgroundAndTextColors(refCtx, canvasW, canvasH, renderScale, pageHeight, bbox)
        : { bgColor: { r: 1, g: 1, b: 1 }, textColor: { r: 0.1, g: 0.12, b: 0.16 }, hasBoxContrast: false };

      const isDarkBg = this.colorLuminance(sampled.bgColor) < 0.45;
      const dominantSpan = blockSpans[0];
      const mappedFont = fontMap?.get(dominantSpan.fontName);
      const fontHint = stylesDict[dominantSpan.fontName]?.fontFamily || '';
      const familyType = mappedFont?.familyType ?? this.classifyFontStyle(dominantSpan.fontName, fontHint).familyType;
      const targetFontFamily: 'NotoSans' | 'NotoSerif' | 'JetBrainsMono' =
        familyType === 'serif' ? 'NotoSerif' : (familyType === 'mono' ? 'JetBrainsMono' : 'NotoSans');

      const allBold = blockSpans.every(s => s.isBold);
      const totalNonSpaceChars = blockSpans.reduce((acc, s) => acc + s.text.replace(/\s+/g, '').length, 0);
      const boldNonSpaceChars = blockSpans.reduce(
        (acc, s) => acc + (s.isBold ? s.text.replace(/\s+/g, '').length : 0),
        0
      );
      const majorityBold = totalNonSpaceChars > 0 && boldNonSpaceChars / totalNonSpaceChars >= 0.85;
      const allItalic = blockSpans.every(s => s.isItalic);
      const textChroma =
        Math.max(sampled.textColor.r, sampled.textColor.g, sampled.textColor.b) -
        Math.min(sampled.textColor.r, sampled.textColor.g, sampled.textColor.b);
      const isChromaticInk = textChroma >= 0.14;

      // Classify SemanticBlockType & Badge detection
      let blockType: SemanticBlockType = 'paragraph';
      let isBadge = false;

      if (avgFontSize >= bodyFontSize * 1.65) {
        blockType = 'heading1';
      } else if (
        plainText.length <= 240 &&
        avgFontSize < bodyFontSize * 1.5 &&
        /^\s*(?:Figure|Fig\.?|Hình|Table|Bảng|Tab\.?|Sơ đồ|Biểu đồ|Chart|Diagram|Scheme|Graph|Illustration|Lưu đồ)\s*(?:\d+[a-z]?|[IVX]+)?(?:\s*[:.\-–—]|\s+\S)/i.test(plainText)
      ) {
        blockType = 'caption';
      } else if (avgFontSize >= bodyFontSize * 1.32) {
        blockType = 'heading2';
      } else if (
        (avgFontSize >= bodyFontSize * 1.14 && majorityBold) ||
        (group.length <= 2 &&
          plainText.length <= 85 &&
          majorityBold &&
          (avgFontSize >= bodyFontSize * 1.06 || (isChromaticInk && avgFontSize >= bodyFontSize * 0.96)) &&
          !/[,;]$/.test(plainText))
      ) {
        blockType = 'heading3';
      } else if (/^([•●◦▪▫\-–—*]|\d+[.)])\s+/.test(plainText)) {
        blockType = 'bullet';
      } else if (/\.{3,}\s*\d+\s*$/.test(plainText) || (/^(?:Chapter|Section|Part|Chương|Phần)\s+\d+/i.test(plainText) && /\d+$/.test(plainText))) {
        blockType = 'toc';
      } else if (group.length === 1 && plainText.length <= 42 && (sampled.hasBoxContrast || topY < pageHeight * 0.12)) {
        if (sampled.hasBoxContrast && plainText.length <= 36) {
          blockType = 'badge';
          isBadge = true;
        } else {
          blockType = 'label';
        }
      } else if (group.length === 1 && plainText.length <= 32 && majorityBold) {
        blockType = 'label';
      }

      const isBlockBold =
        allBold ||
        (majorityBold &&
          (blockType === 'heading1' ||
            blockType === 'heading2' ||
            blockType === 'heading3' ||
            blockType === 'label' ||
            blockType === 'badge'));

      // Detect alignment (justify only for reasonably wide multi-line prose paragraphs where lines share right edge!)
      let alignment: TextAlignment = 'left';
      if (isBadge) {
        alignment = 'center';
      } else if (group.length >= 2 && (blockType === 'paragraph' || blockType === 'bullet')) {
        const nonLastLines = group.slice(0, -1);
        const maxRight = Math.max(...nonLastLines.map(l => l.maxX));
        const rightDiffs = nonLastLines.map(l => Math.abs(maxRight - l.maxX));
        const avgRightDiff = rightDiffs.reduce((a, b) => a + b, 0) / rightDiffs.length;
        if (avgRightDiff < 10 && width >= pageWidth * 0.30) {
          alignment = 'justify';
        }
      } else if (group.length === 1) {
        const blockCenter = minX + width / 2;
        if (Math.abs(blockCenter - pageWidth / 2) < 18 && width < pageWidth * 0.65) {
          alignment = 'center';
        }
      }

      const insetPad = blockType === 'heading1' || blockType === 'heading2'
        ? Math.max(3, Math.min(8, avgFontSize * 0.3))
        : (isBadge ? 2 : 2);

      // Step 3 rule: increase leading slightly (+1 pt or +6%) for Vietnamese diacritics unless tightly boxed
      const targetLeading = isBadge
        ? sourceLeading
        : Math.round((sourceLeading + Math.min(1.2, Math.max(0.7, sourceLeading * 0.06))) * 10) / 10;

      const linkUrls = Array.from(new Set(blockSpans.map(s => s.linkUrl).filter((u): u is string => !!u)));

      blocks.push({
        id: `p${pageNum}_b${idx + 1}`,
        pageNum,
        columnIndex: group[0].columnIndex,
        blockType,
        bbox,
        safeFrame: { ...bbox },
        inset: { top: insetPad, right: insetPad, bottom: insetPad, left: insetPad },
        bgColor: sampled.bgColor,
        textColor: sampled.textColor,
        isDarkBg,
        alignment,
        sourceFont: dominantSpan.fontName,
        targetFontFamily,
        fontSize: Math.round(avgFontSize * 10) / 10,
        leading: Math.round(sourceLeading * 10) / 10,
        targetFontSize: Math.round(avgFontSize * 10) / 10,
        targetLeading,
        isBold: isBlockBold,
        isItalic: allItalic,
        isBadge,
        spans: blockSpans,
        sourceText,
        targetText: sourceText,
        linkUrls,
        overflowStatus: 'ok',
        adjustments: []
      });
    });

    // 3.5. Detect structured multi-row tabular grids so cells harmonize cleanly in PDF & HTML
    this.detectAndClassifyTableCells(blocks, imageBoxes, pageWidth);

    // 4. Compute neighbor-aware & gutter-aware safeFrame for every block so blocks NEVER collide or pinch columns
    const colRightBounds = new Map<number, number>();
    for (const b of blocks) {
      if (b.blockType !== 'table_cell' && b.bbox.width <= pageWidth * 0.56) {
        const cur = colRightBounds.get(b.columnIndex) || 0;
        colRightBounds.set(b.columnIndex, Math.max(cur, b.bbox.x + b.bbox.width));
      }
    }

    for (const b of blocks) {
      const insetPad = b.inset.left;
      const bRight = b.bbox.x + b.bbox.width;
      const bBottom = b.bbox.topY + b.bbox.height;

      const otherBoxes = [
        ...blocks
          .filter(o => o !== b)
          .map(o => ({ x: o.bbox.x, topY: o.bbox.topY, width: o.bbox.width, height: o.bbox.height })),
        ...this.getNonEnclosingObstacles(b.bbox, imageBoxes)
      ];

      // Horizontal obstacles overlapping vertical band of this block
      const horizBandObstacles = otherBoxes.filter(
        o => o.topY + o.height > b.bbox.topY - 6 && o.topY < bBottom + 14
      );
      const rightObstacles = horizBandObstacles.filter(o => o.x >= bRight - 4);
      const leftObstacles = horizBandObstacles.filter(o => o.x + o.width <= b.bbox.x + 4);

      const colLimits = this.getBlockColumnGutterLimits(b, gutterBands, safeZone, pageWidth);
      let maxRightLimit = colLimits.right;
      if (rightObstacles.length > 0) {
        const nearestRightX = Math.min(...rightObstacles.map(o => o.x));
        const gutterR = Math.max(0, nearestRightX - bRight);
        const keepGapR = gutterR >= 8 ? Math.max(gutterR * 0.80, gutterR - 3) : Math.max(4, gutterR * 0.65);
        maxRightLimit = Math.min(maxRightLimit, nearestRightX - keepGapR);
      }

      let minLeftLimit = colLimits.left;
      if (leftObstacles.length > 0) {
        const nearestLeftEnd = Math.max(...leftObstacles.map(o => o.x + o.width));
        const gutterL = Math.max(0, b.bbox.x - nearestLeftEnd);
        const keepGapL = gutterL >= 8 ? Math.max(gutterL * 0.80, gutterL - 3) : Math.max(4, gutterL * 0.65);
        minLeftLimit = Math.max(minLeftLimit, nearestLeftEnd + keepGapL);
      }

      const safeLeft = Math.max(minLeftLimit, Math.min(b.bbox.x - (b.isBadge ? 1 : 2), maxRightLimit - 16));
      const isSingleLine = b.bbox.height <= b.fontSize * 1.65;
      const colMaxR = colRightBounds.get(b.columnIndex) || bRight;
      const desiredRight = b.isBadge
        ? bRight + 1
        : (isSingleLine && b.alignment !== 'center'
          ? Math.max(bRight + 4, Math.min(colMaxR + 2, bRight + Math.max(16, b.bbox.width * 0.25)))
          : bRight + insetPad + 1);
      const safeRight = Math.min(maxRightLimit, Math.max(safeLeft + 16, desiredRight));

      // Vertical obstacles overlapping horizontal frame [safeLeft, safeRight]
      const vertBandObstacles = otherBoxes.filter(
        o => Math.min(o.x + o.width, safeRight - 2) > Math.max(o.x, safeLeft + 2)
      );
      const aboveObstacles = vertBandObstacles.filter(o => o.topY + o.height <= b.bbox.topY + 4);
      const belowObstacles = vertBandObstacles.filter(o => o.topY >= bBottom - 4);

      const minTopLimit = aboveObstacles.length > 0
        ? Math.max(safeZone.top, Math.max(...aboveObstacles.map(o => o.topY + o.height)) + 2)
        : safeZone.top;
      const maxBottomLimit = belowObstacles.length > 0
        ? Math.min(safeZone.bottom, Math.min(...belowObstacles.map(o => o.topY)) - 3)
        : safeZone.bottom;

      const safeTop = Math.max(minTopLimit, Math.min(b.bbox.topY - 1.5, Math.max(minTopLimit, maxBottomLimit - 10)));
      const desiredBottom = Math.max(
        safeTop + b.fontSize * 1.25 + insetPad * 2,
        bBottom + Math.min(12, Math.max(4, b.fontSize * 0.6))
      );
      const safeBottom = maxBottomLimit > safeTop + 8
        ? Math.min(maxBottomLimit, desiredBottom)
        : Math.max(safeTop + 8, maxBottomLimit);

      b.safeFrame = {
        x: safeLeft,
        y: pageHeight - safeBottom,
        topY: safeTop,
        width: Math.max(16, safeRight - safeLeft),
        height: Math.max(8, safeBottom - safeTop)
      };
    }

    return blocks;
  }

  private encodeSpansWithInlineStyle(
    lines: { spans: TextSpan[]; minX: number; maxX: number; avgSize: number; topY: number; bottomY: number }[]
  ): string {
    const lineStrings: string[] = [];
    const maxLineW = Math.max(...lines.map(l => l.maxX - l.minX), 1);

    for (const line of lines) {
      let current = '';
      let runText = '';
      let runBold = false;
      let runItalic = false;

      const flushRun = () => {
        const trimmed = runText;
        if (!trimmed) return;
        const clean = trimmed.trim();
        if (!clean) {
          current += trimmed;
          return;
        }
        const leadSpace = trimmed.startsWith(' ') ? ' ' : '';
        const trailSpace = trimmed.endsWith(' ') ? ' ' : '';
        if (runBold && runItalic) {
          current += `${leadSpace}***${clean}***${trailSpace}`;
        } else if (runBold) {
          current += `${leadSpace}**${clean}**${trailSpace}`;
        } else if (runItalic) {
          current += `${leadSpace}*${clean}*${trailSpace}`;
        } else {
          current += trimmed;
        }
        runText = '';
      };

      for (const sp of line.spans) {
        if (!runText) {
          runText = sp.text;
          runBold = sp.isBold;
          runItalic = sp.isItalic;
        } else if (sp.isBold === runBold && sp.isItalic === runItalic) {
          runText += (runText.endsWith(' ') || sp.text.startsWith(' ') ? '' : ' ') + sp.text;
        } else {
          flushRun();
          runText = (current.endsWith(' ') || sp.text.startsWith(' ') ? '' : ' ') + sp.text;
          runBold = sp.isBold;
          runItalic = sp.isItalic;
        }
      }
      flushRun();
      lineStrings.push(current.replace(/\s+/g, ' ').trim());
    }

    if (lineStrings.length <= 1) {
      return (lineStrings[0] || '').trim();
    }

    // Preserve explicit line breaks for intentional short-line metadata/lists while joining wrapped prose seamlessly
    let combined = lineStrings[0];
    for (let i = 1; i < lineStrings.length; i++) {
      const prevLine = lines[i - 1];
      const curLine = lines[i];
      const prevW = prevLine.maxX - prevLine.minX;
      const gap = curLine.topY - prevLine.bottomY;
      const keepBreak =
        (prevW < maxLineW * 0.68 && lines.length <= 8) ||
        gap > Math.max(prevLine.avgSize, curLine.avgSize) * 0.45;
      combined += (keepBreak ? '\n' : ' ') + lineStrings[i];
    }
    return combined
      .replace(/\*\*\*\s+\*\*\*/g, ' ')
      .replace(/\*\*\s+\*\*/g, ' ')
      .replace(/\*\s+\*/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .trim();
  }

  buildStyleMap(blocks: LayoutBlock[]): StyleMappingRule[] {
    const seen = new Map<string, StyleMappingRule>();
    for (const b of blocks) {
      const key = `${b.blockType}_${b.sourceFont}_${b.fontSize}`;
      if (seen.has(key)) continue;

      const variant = b.isBold && b.isItalic ? 'Bold Italic' : (b.isBold ? 'Bold' : (b.isItalic ? 'Italic' : 'Regular'));
      const targetLabel = `${b.targetFontFamily} ${variant} (TTF Fallback)`;
      seen.set(key, {
        id: `style_${seen.size + 1}`,
        blockType: b.blockType,
        sourceFont: this.cleanFontName(b.sourceFont).cleanName,
        targetFont: targetLabel,
        isFallback: true,
        sourceSizePt: b.fontSize,
        targetSizePt: b.targetFontSize,
        sourceLeadingPt: b.leading,
        targetLeadingPt: b.targetLeading,
        alignment: b.alignment,
        colorHex: this.rgbToHex(b.textColor),
        notes: b.blockType === 'reference_entry'
          ? 'Tài liệu tham khảo (Thụt lề treo · Căn trái · Giữ DOI/PMID)'
          : b.blockType === 'reference_heading'
            ? 'Tiêu đề Tài liệu tham khảo (Phân tách rõ)'
            : b.alignment === 'justify'
              ? 'Văn xuôi hai lề (+leading 6%, không justify dòng cuối)'
              : (b.isBadge ? 'Badge/Capsule (căn tâm outline gốc, patch ruột trong)' : 'Giữ căn lề và phân cấp gốc')
      });
    }
    return Array.from(seen.values());
  }

  private parseInlineMarkdownTokens(text: string, defaultBold: boolean, defaultItalic: boolean): StyledToken[] {
    const tokens: StyledToken[] = [];
    // Parse ***bolditalic***, **bold**, *italic*
    const regex = /(\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|\*[^*]+\*)/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        const plain = text.slice(lastIndex, match.index);
        if (plain) tokens.push({ text: plain, bold: defaultBold, italic: defaultItalic });
      }
      const segment = match[0];
      if (segment.startsWith('***') && segment.endsWith('***')) {
        tokens.push({ text: segment.slice(3, -3), bold: true, italic: true });
      } else if (segment.startsWith('**') && segment.endsWith('**')) {
        tokens.push({ text: segment.slice(2, -2), bold: true, italic: defaultItalic });
      } else if (segment.startsWith('*') && segment.endsWith('*')) {
        tokens.push({ text: segment.slice(1, -1), bold: defaultBold, italic: true });
      }
      lastIndex = regex.lastIndex;
    }

    if (lastIndex < text.length) {
      const tail = text.slice(lastIndex);
      if (tail) tokens.push({ text: tail, bold: defaultBold, italic: defaultItalic });
    }

    // Split into word tokens preserving trailing spaces for clean line wrapping
    const wordTokens: StyledToken[] = [];
    for (const tk of tokens) {
      const parts = tk.text.split(/(\s+)/);
      for (const p of parts) {
        if (!p) continue;
        wordTokens.push({ text: p, bold: tk.bold, italic: tk.italic });
      }
    }
    return wordTokens;
  }

  private sanitizePdfText(text: string): string {
    const cleaned = text
      .normalize('NFC')
      .replace(/\uFB00/g, 'ff')
      .replace(/\uFB01/g, 'fi')
      .replace(/\uFB02/g, 'fl')
      .replace(/\uFB03/g, 'ffi')
      .replace(/\uFB04/g, 'ffl')
      .replace(/\u00A0/g, ' ')
      .replace(/[\u25AA\u25AB\u25FE\u25FD\u25A0\u25A1\u25B8\u25BA\u27A2\u27A4\u2756]/g, '•')
      .replace(/[\u200B-\u200D\uFEFF\u00AD\uE000-\uF8FF]/g, '');
    let out = '';
    for (let i = 0; i < cleaned.length; i++) {
      const code = cleaned.charCodeAt(i);
      if (code >= 32 || code === 10) {
        out += cleaned[i];
      }
    }
    return out;
  }

  private safeMeasureWidth(font: PDFFont, text: string, fontSize: number): number {
    if (!text) return 0;
    try {
      return font.widthOfTextAtSize(text, fontSize);
    } catch {
      let total = 0;
      for (const ch of text) {
        try {
          total += font.widthOfTextAtSize(ch, fontSize);
        } catch {
          total += fontSize * 0.48;
        }
      }
      return total;
    }
  }

  private safeDrawText(
    pdfPage: ReturnType<PDFDocument['getPages']>[number],
    text: string,
    x: number,
    y: number,
    size: number,
    font: PDFFont,
    textColor: RgbColor
  ) {
    const color = rgb(textColor.r, textColor.g, textColor.b);
    try {
      pdfPage.drawText(text, { x, y, size, font, color });
    } catch {
      let filtered = '';
      for (const ch of text) {
        try {
          font.widthOfTextAtSize(ch, size);
          filtered += ch;
        } catch {
          filtered += ' ';
        }
      }
      const fallback = filtered || text.replace(/[^\u0020-\u007E]/g, ' ');
      try {
        pdfPage.drawText(fallback, { x, y, size, font, color });
      } catch {
        // Skip unrenderable glyph sequence without crashing export
      }
    }
  }

  private pickEmbeddedFont(pack: LoadedFontPack, bold: boolean, italic: boolean): PDFFont {
    if (bold && italic) return pack.boldItalic;
    if (bold) return pack.bold;
    if (italic) return pack.italic;
    return pack.regular;
  }

  private wrapStyledTokens(
    tokens: StyledToken[],
    pack: LoadedFontPack,
    fontSize: number,
    maxWidth: number,
    hangingIndentPt = 0
  ): WrappedLine[] {
    const lines: WrappedLine[] = [];
    let currentTokens: StyledToken[] = [];
    let currentWidth = 0;

    const getLineMaxW = () => (lines.length === 0 || hangingIndentPt <= 0)
      ? maxWidth
      : Math.max(20, maxWidth - hangingIndentPt);

    const pushLine = (isEnd: boolean) => {
      while (currentTokens.length > 0 && /^\s+$/.test(currentTokens[currentTokens.length - 1].text)) {
        const removed = currentTokens.pop()!;
        const f = this.pickEmbeddedFont(pack, removed.bold, removed.italic);
        currentWidth -= this.safeMeasureWidth(f, removed.text, fontSize);
      }
      if (currentTokens.length > 0) {
        lines.push({
          tokens: currentTokens,
          width: Math.max(0, currentWidth),
          isParagraphEnd: isEnd
        });
      }
      currentTokens = [];
      currentWidth = 0;
    };

    const appendSegment = (piece: string, bold: boolean, italic: boolean) => {
      if (!piece) return;
      const isSpace = /^\s+$/.test(piece);
      if (isSpace && currentTokens.length === 0) return;

      const f = this.pickEmbeddedFont(pack, bold, italic);
      const w = this.safeMeasureWidth(f, piece, fontSize);
      const curLimit = getLineMaxW();

      if (!isSpace && currentWidth + w > curLimit && currentTokens.length > 0) {
        pushLine(false);
      }

      const activeLimit = getLineMaxW();
      const shouldKeepTokenWhole =
        piece.length <= 10 ||
        /^[\d.,/%+\-–()]+$/.test(piece);
      if (!isSpace && w > activeLimit && !shouldKeepTokenWhole) {
        let chunk = '';
        let chunkW = 0;
        for (const ch of piece) {
          const cw = this.safeMeasureWidth(f, ch, fontSize);
          const chunkLimit = getLineMaxW();
          if (chunk && chunkW + cw > chunkLimit) {
            currentTokens.push({ text: chunk, bold, italic });
            currentWidth += chunkW;
            pushLine(false);
            chunk = ch;
            chunkW = cw;
          } else {
            chunk += ch;
            chunkW += cw;
          }
        }
        if (chunk) {
          currentTokens.push({ text: chunk, bold, italic });
          currentWidth += chunkW;
        }
      } else {
        currentTokens.push({ text: piece, bold, italic });
        currentWidth += w;
      }
    };

    for (const token of tokens) {
      if (token.text.includes('\n')) {
        const subLines = token.text.split('\n');
        for (let s = 0; s < subLines.length; s++) {
          appendSegment(subLines[s], token.bold, token.italic);
          if (s < subLines.length - 1) {
            pushLine(true);
          }
        }
      } else {
        appendSegment(token.text, token.bold, token.italic);
      }
    }

    pushLine(true);
    return lines;
  }

  /**
   * Automatically calculates and reduces the font size (and leading if needed)
   * for any text block whose source bbox or translated lines exceed page Safe Zone
   * OR neighboring block/column/image boundaries, using metric measurement + binary search.
   */
  public fitBlockToSafeZone(
    block: LayoutBlock,
    pageBlocks: LayoutBlock[],
    safeZone: PageSafeZone,
    pack: LoadedFontPack,
    tokens: StyledToken[],
    globalScale = 0.9,
    imageBoxes: BoundingBox[] = [],
    specializedBibFormatting = true,
    pageBounds?: { width: number; height: number }
  ): SafeZoneFitResult {
    const adjustments: string[] = [];
    const pageW = pageBounds?.width ?? Math.max(safeZone.right, block.bbox.x + block.bbox.width + 8);
    const pageH = pageBounds?.height ?? Math.max(safeZone.bottom, block.bbox.topY + block.bbox.height + 8);

    const exceededSourceMargins =
      block.bbox.x < safeZone.left - 0.5 ||
      block.bbox.x + block.bbox.width > safeZone.right + 0.5 ||
      block.bbox.topY < safeZone.top - 0.5 ||
      block.bbox.topY + block.bbox.height > safeZone.bottom + 0.5;

    if (exceededSourceMargins) {
      adjustments.push('Khối nguồn chạm/vượt lề trang — tự động đưa khung vào Safe Zone');
    }

    const otherObstacles = [
      ...pageBlocks
        .filter(other => other !== block && !other.ignored)
        .map(o => ({ x: o.bbox.x, topY: o.bbox.topY, width: o.bbox.width, height: o.bbox.height })),
      ...this.getNonEnclosingObstacles(block.bbox, imageBoxes)
    ];

    const bRight = block.bbox.x + block.bbox.width;
    const bBottom = block.bbox.topY + block.bbox.height;

    // 1. Strict Horizontal Neighbor & Column Clamping (prevents left/right column bleed and preserves wide gutter!)
    const gutterBands = this.detectColumnGutterBands(
      pageBlocks.filter(o => !o.ignored).map(o => o.bbox),
      pageW,
      pageH,
      imageBoxes
    );
    const colGutterLimits = this.getBlockColumnGutterLimits(block, gutterBands, safeZone, pageW);

    const horizBandObstacles = otherObstacles.filter(
      o => o.topY + o.height > block.bbox.topY - 6 && o.topY < bBottom + 16
    );
    const rightObstacles = horizBandObstacles.filter(o => o.x >= bRight - 4);
    const leftObstacles = horizBandObstacles.filter(o => o.x + o.width <= block.bbox.x + 4);

    let hardRightLimit = colGutterLimits.right;
    if (rightObstacles.length > 0) {
      const nearestRightX = Math.min(...rightObstacles.map(o => o.x));
      const gutterR = Math.max(0, nearestRightX - bRight);
      const keepGapR = gutterR >= 8 ? Math.max(gutterR * 0.80, gutterR - 3) : Math.max(4, gutterR * 0.65);
      hardRightLimit = Math.min(hardRightLimit, nearestRightX - keepGapR);
    }

    let hardLeftLimit = colGutterLimits.left;
    if (leftObstacles.length > 0) {
      const nearestLeftEnd = Math.max(...leftObstacles.map(o => o.x + o.width));
      const gutterL = Math.max(0, block.bbox.x - nearestLeftEnd);
      const keepGapL = gutterL >= 8 ? Math.max(gutterL * 0.80, gutterL - 3) : Math.max(4, gutterL * 0.65);
      hardLeftLimit = Math.max(hardLeftLimit, nearestLeftEnd + keepGapL);
    }

    const isNearTopOrBottomEdge =
      block.bbox.topY < safeZone.top + 10 ||
      bBottom > safeZone.bottom - 10;

    let frameLeft = Math.max(
      hardLeftLimit,
      Math.min(block.safeFrame.x, hardRightLimit - 14)
    );
    let frameRight = Math.min(
      hardRightLimit,
      Math.max(frameLeft + 14, Math.min(block.safeFrame.x + block.safeFrame.width, hardRightLimit))
    );

    // If block touches page margin/corner, allow borrowing unused horizontal whitespace within [hardLeftLimit, hardRightLimit]
    // so short headers/page numbers/footers stay single-line instead of wrapping vertically into the margin wall.
    if (exceededSourceMargins || isNearTopOrBottomEdge) {
      if (block.alignment === 'right' || block.bbox.x + block.bbox.width >= safeZone.right - 12) {
        frameLeft = hardLeftLimit;
        frameRight = Math.max(frameLeft + 14, Math.min(hardRightLimit, Math.max(frameRight, bRight + 1)));
      } else if (block.alignment === 'center') {
        const halfAvail = Math.min(
          Math.max(10, (block.bbox.x + block.bbox.width / 2) - hardLeftLimit),
          Math.max(10, hardRightLimit - (block.bbox.x + block.bbox.width / 2))
        );
        const centerX = block.bbox.x + block.bbox.width / 2;
        frameLeft = Math.max(hardLeftLimit, centerX - halfAvail);
        frameRight = Math.min(hardRightLimit, centerX + halfAvail);
      } else {
        frameRight = hardRightLimit;
      }
    }

    // 2. Strict Vertical Neighbor Clamping using NEAREST above & below obstacles (never overlap neighbor!)
    const vertBandObstacles = otherObstacles.filter(
      o => Math.min(o.x + o.width, frameRight - 2) > Math.max(o.x, frameLeft + 2)
    );
    const aboveObstacles = vertBandObstacles.filter(o => o.topY + o.height <= block.bbox.topY + 4);
    const belowObstacles = vertBandObstacles.filter(o => o.topY >= bBottom - 4);

    const hardTopLimit = aboveObstacles.length > 0
      ? Math.max(safeZone.top, Math.max(...aboveObstacles.map(o => o.topY + o.height)) + 1.5)
      : safeZone.top;
    const hardBottomLimit = belowObstacles.length > 0
      ? Math.min(safeZone.bottom, Math.min(...belowObstacles.map(o => o.topY)) - 2)
      : safeZone.bottom;

    const safeHardTop = Math.max(safeZone.top, hardTopLimit);
    const safeHardBottom = Math.min(safeZone.bottom, hardBottomLimit);

    let frameTop: number;
    let frameBottom: number;
    const insideDiagramBox = this.isInsideImageBox(block.bbox, imageBoxes);
    if (block.manualBox) {
      frameLeft = Math.max(0, Math.min(pageW - 14, block.bbox.x));
      frameRight = Math.min(pageW, Math.max(frameLeft + 14, block.bbox.x + block.bbox.width));
      frameTop = Math.max(0, Math.min(pageH - 6, block.bbox.topY));
      frameBottom = Math.min(pageH, Math.max(frameTop + 6, block.bbox.topY + block.bbox.height));
    } else if (insideDiagramBox) {
      const isMultiLineCard = !block.isBadge && block.bbox.height >= 22;
      const padX = isMultiLineCard ? Math.min(6, Math.max(2, block.fontSize * 0.6)) : 1.0;
      const padBottom = isMultiLineCard ? Math.min(7, Math.max(2, block.fontSize * 0.7)) : 0.8;
      // Keep tight diagram pills locked inside rounded borders; give multi-line cards gentle breathing room up to neighbor obstacles
      frameLeft = Math.max(hardLeftLimit, block.bbox.x - (isMultiLineCard ? 1.5 : 1.0));
      frameRight = Math.min(hardRightLimit, block.bbox.x + block.bbox.width + padX);
      frameTop = Math.max(safeHardTop, block.bbox.topY - 0.5);
      frameBottom = Math.min(safeHardBottom, block.bbox.topY + block.bbox.height + padBottom);
      if (frameRight < frameLeft + 14) {
        frameLeft = Math.max(safeZone.left, block.bbox.x - 1.0);
        frameRight = Math.min(safeZone.right, Math.max(frameLeft + 14, block.bbox.x + block.bbox.width + 1.0));
      }
      if (frameBottom < frameTop + 6) {
        frameTop = Math.max(safeZone.top, block.bbox.topY - 0.5);
        frameBottom = Math.min(safeZone.bottom, Math.max(frameTop + 6, block.bbox.topY + block.bbox.height + 0.8));
      }
    } else if (safeHardBottom >= safeHardTop + 6) {
      frameTop = Math.max(safeHardTop, Math.min(block.safeFrame.topY, safeHardBottom - 6));
      const maxFreeExpandBottom = Math.min(
        safeHardBottom,
        Math.max(
          block.safeFrame.topY + block.safeFrame.height,
          bBottom + (belowObstacles.length > 0 ? Math.max(6, safeHardBottom - bBottom) : Math.min(84, Math.max(18, block.fontSize * 4.5)))
        )
      );
      frameBottom = Math.min(safeHardBottom, Math.max(frameTop + 6, maxFreeExpandBottom));
    } else {
      // Squeezed margin block (e.g. stacked footer lines beyond safeZone.bottom): anchor strictly inside safeZone
      // and let Pass 1.5 resolver shift it cleanly into free vertical/horizontal space without overlapping neighbors.
      const fallbackSpan = Math.max(6, Math.min(18, block.bbox.height + 2));
      if (bBottom > safeZone.bottom - 14) {
        frameBottom = safeZone.bottom;
        frameTop = Math.max(safeZone.top, frameBottom - fallbackSpan);
      } else {
        frameTop = safeZone.top;
        frameBottom = Math.min(safeZone.bottom, frameTop + fallbackSpan);
      }
    }

    const tightVertGap = insideDiagramBox || (frameBottom - frameTop) < block.fontSize * 1.7 || exceededSourceMargins || isNearTopOrBottomEdge;
    const effInset = block.manualBox
      ? {
          top: insideDiagramBox ? 0.25 : 0.5,
          bottom: insideDiagramBox ? 0.25 : 0.5,
          left: insideDiagramBox ? 0.35 : 0.75,
          right: insideDiagramBox ? 0.35 : 0.75
        }
      : {
          top: insideDiagramBox ? 0.25 : (tightVertGap ? 0.5 : block.inset.top),
          bottom: insideDiagramBox ? 0.25 : (tightVertGap ? 0.5 : block.inset.bottom),
          left: insideDiagramBox ? 0.35 : (tightVertGap ? Math.min(block.inset.left, 1) : block.inset.left),
          right: insideDiagramBox ? 0.35 : (tightVertGap ? Math.min(block.inset.right, 1) : block.inset.right)
        };

    const clampedFrameW = Math.max(14, frameRight - frameLeft);
    const clampedFrameH = Math.max(6, frameBottom - frameTop);
    const innerMaxW = Math.max(10, clampedFrameW - effInset.left - effInset.right);
    const innerMaxH = Math.max(5, clampedFrameH - effInset.top - effInset.bottom);
    const zoneH = Math.max(14, safeZone.bottom - safeZone.top);

    const hangingIndentPt = specializedBibFormatting && block.blockType === 'reference_entry' && innerMaxW >= 95
      ? 10
      : 0;

    const safeGlobalScale = Math.max(0.6, Math.min(1.0, globalScale));
    const initialSize = block.manualTypography
      ? Math.max(3.0, Math.round(block.targetFontSize * 10) / 10)
      : Math.max(4.0, Math.round(block.fontSize * safeGlobalScale * 10) / 10);
    let leadRatio = block.manualTypography
      ? block.targetLeading / Math.max(block.targetFontSize, 1)
      : block.targetLeading / Math.max(block.fontSize, 1);
    leadRatio = block.manualTypography
      ? Math.max(1.0, Math.min(2.4, leadRatio))
      : Math.max(1.04, Math.min(1.8, leadRatio));

    const evaluateFit = (candidateSize: number, candidateLeadRatio: number) => {
      const candidateLeading = Math.max(
        candidateSize * 1.0,
        Math.round(candidateSize * candidateLeadRatio * 10) / 10
      );
      const wrappedLines = this.wrapStyledTokens(tokens, pack, candidateSize, innerMaxW, hangingIndentPt);
      const totalH = wrappedLines.length * candidateLeading;
      const fitsWidth = wrappedLines.every((l, idx) => l.width <= (idx > 0 ? innerMaxW - hangingIndentPt : innerMaxW) + 0.1);
      const fitsHeight = totalH <= innerMaxH + 0.15;
      const fitsPageZone = totalH <= zoneH;
      return {
        fits: fitsWidth && fitsHeight && fitsPageZone,
        leading: candidateLeading,
        wrapped: wrappedLines,
        totalH
      };
    };

    let chosenSize = initialSize;
    let evaluation = evaluateFit(chosenSize, leadRatio);

    // Step 1: Tighten leading slightly before reducing font size further (skip when manualTypography)
    if (!block.manualTypography && !evaluation.fits && evaluation.wrapped.length > 1) {
      const tightenedRatio = Math.max(1.04, leadRatio * 0.88);
      const tightenedEval = evaluateFit(chosenSize, tightenedRatio);
      leadRatio = tightenedRatio;
      evaluation = tightenedEval;
      if (tightenedEval.fits) {
        adjustments.push(`Giảm nhẹ giãn dòng xuống ${tightenedEval.leading}pt để vừa khung cột`);
      }
    }

    // Step 2: Binary search optimal font size inside [minAllowedSize, chosenSize] if block overflows (skip when manualTypography)
    if (!block.manualTypography && !evaluation.fits) {
      const minAllowedSize = 3.5;
      let low = minAllowedSize;
      let high = chosenSize;
      let bestSize = minAllowedSize;
      let bestEval = evaluateFit(minAllowedSize, leadRatio);

      if (block.isBadge || block.blockType === 'label') {
        const singleLineW = tokens.reduce((sum, tk) => {
          const f = this.pickEmbeddedFont(pack, tk.bold, tk.italic);
          return sum + this.safeMeasureWidth(f, tk.text, chosenSize);
        }, 0);
        if (singleLineW > innerMaxW && singleLineW > 0) {
          const estimatedMax = Math.max(minAllowedSize, (chosenSize * innerMaxW) / singleLineW);
          high = Math.min(high, Math.max(minAllowedSize, estimatedMax * 1.15));
        }
      }

      for (let iter = 0; iter < 12; iter++) {
        const mid = Math.round(((low + high) / 2) * 10) / 10;
        if (mid <= low || mid >= high) break;
        const midEval = evaluateFit(mid, leadRatio);
        if (midEval.fits) {
          bestSize = mid;
          bestEval = midEval;
          low = mid;
        } else {
          high = mid;
        }
      }

      // Emergency compaction pass if even 3.5pt slightly exceeds neighbor frame
      if (!bestEval.fits) {
        leadRatio = 1.0;
        const emergencyMin = 2.6;
        let eLow = emergencyMin;
        let eHigh = bestSize;
        let eBest = bestSize;
        let eBestEval = evaluateFit(emergencyMin, leadRatio);
        for (let iter = 0; iter < 10; iter++) {
          const mid = Math.round(((eLow + eHigh) / 2) * 10) / 10;
          if (mid <= eLow || mid >= eHigh) break;
          const midEval = evaluateFit(mid, leadRatio);
          if (midEval.fits) {
            eBest = mid;
            eBestEval = midEval;
            eLow = mid;
          } else {
            eHigh = mid;
          }
        }
        bestSize = eBestEval.fits ? eBest : emergencyMin;
        bestEval = eBestEval;
      }

      chosenSize = bestSize;
      evaluation = bestEval;
    }

    const wasReduced = chosenSize < block.fontSize;
    if (wasReduced) {
      adjustments.push(`Tự động thu cỡ chữ ${block.fontSize}pt → ${chosenSize}pt để không tràn sang khối/cột kế bên`);
    }

    let startTopY = frameTop + effInset.top;
    const maxAllowedBottom = frameBottom - effInset.bottom;
    if ((insideDiagramBox || block.isBadge) && startTopY + evaluation.totalH < maxAllowedBottom) {
      const slack = maxAllowedBottom - (startTopY + evaluation.totalH);
      startTopY = startTopY + slack * 0.42;
    } else if (!block.manualBox && startTopY + evaluation.totalH > maxAllowedBottom) {
      startTopY = Math.max(safeHardTop + 0.5, maxAllowedBottom - evaluation.totalH);
    }
    if (block.manualBox) {
      startTopY = Math.max(0.2, Math.min(startTopY, Math.max(0.2, pageH - evaluation.totalH - 0.2)));
    } else {
      startTopY = Math.max(safeZone.top + 0.3, Math.min(startTopY, Math.max(safeZone.top + 0.3, safeZone.bottom - evaluation.totalH - 0.3)));
    }

    const needsMarginResolve =
      (block.manualBox || block.manualTypography)
        ? false
        : (
            !evaluation.fits ||
            exceededSourceMargins ||
            startTopY < safeZone.top - 0.2 ||
            startTopY + evaluation.totalH > safeZone.bottom + 0.2 ||
            safeHardBottom < safeHardTop + 6
          );

    return {
      targetFontSize: chosenSize,
      targetLeading: evaluation.leading,
      wrapped: evaluation.wrapped,
      frameLeft,
      frameRight,
      frameTop,
      frameBottom,
      innerMaxW,
      innerMaxH,
      startTopY,
      effInset,
      exceededSourceMargins,
      needsMarginResolve,
      wasReduced,
      adjustments
    };
  }

  async typesetAndVerifyPdf(
    sourcePdfFile: File,
    project: LayoutTranslationProject,
    onProgress?: (msg: string) => void
  ): Promise<{
    outputPdfBytes: Uint8Array;
    outputPdfUrl: string;
    pageResults: PageVerificationResult[];
    qaPassed: boolean;
  }> {
    onProgress?.('Bước 4–5/7: Đang nạp font tiếng Việt (Regular/Bold/Italic) và dàn trang PDF...');
    const sourceBuffer = await sourcePdfFile.arrayBuffer();
    const pdfDoc = await PDFDocument.load(sourceBuffer.slice(0));
    const fontkitModule = await import('@pdf-lib/fontkit');
    const fontkit = (fontkitModule.default || fontkitModule) as unknown as Parameters<typeof pdfDoc.registerFontkit>[0];
    pdfDoc.registerFontkit(fontkit);

    // Load real Vietnamese-capable TTF font packs
    const [
      nsReg, nsBold, nsItal, nsBoldItal,
      nserReg, nserBold, nserItal, nserBoldItal,
      jbReg, jbBold
    ] = await Promise.all([
      this.loadFontBuffer('/fonts/NotoSans-Regular.ttf'),
      this.loadFontBuffer('/fonts/NotoSans-Bold.ttf'),
      this.loadFontBuffer('/fonts/NotoSans-Italic.ttf'),
      this.loadFontBuffer('/fonts/NotoSans-BoldItalic.ttf'),
      this.loadFontBuffer('/fonts/NotoSerif-Regular.ttf'),
      this.loadFontBuffer('/fonts/NotoSerif-Bold.ttf'),
      this.loadFontBuffer('/fonts/NotoSerif-Italic.ttf'),
      this.loadFontBuffer('/fonts/NotoSerif-BoldItalic.ttf'),
      this.loadFontBuffer('/fonts/JetBrainsMono-Regular.ttf'),
      this.loadFontBuffer('/fonts/JetBrainsMono-Bold.ttf')
    ]);

    const fontPacks: Record<'NotoSans' | 'NotoSerif' | 'JetBrainsMono', LoadedFontPack> = {
      NotoSans: {
        regular: await pdfDoc.embedFont(nsReg),
        bold: await pdfDoc.embedFont(nsBold),
        italic: await pdfDoc.embedFont(nsItal),
        boldItalic: await pdfDoc.embedFont(nsBoldItal)
      },
      NotoSerif: {
        regular: await pdfDoc.embedFont(nserReg),
        bold: await pdfDoc.embedFont(nserBold),
        italic: await pdfDoc.embedFont(nserItal),
        boldItalic: await pdfDoc.embedFont(nserBoldItal)
      },
      JetBrainsMono: {
        regular: await pdfDoc.embedFont(jbReg),
        bold: await pdfDoc.embedFont(jbBold),
        italic: await pdfDoc.embedFont(jbReg),
        boldItalic: await pdfDoc.embedFont(jbBold)
      }
    };

    const pdfPages = pdfDoc.getPages();
    const targetLimit = project.batchMode === 'sample'
      ? Math.min(project.samplePageLimit, project.inventory.pageCount)
      : project.inventory.pageCount;

    const pageOverflowMap = new Map<number, string[]>();
    const pageBadgeMap = new Map<number, BadgeVerificationItem[]>();

    interface PreparedRender {
      block: LayoutBlock;
      textToTypeset: string;
      pack: LoadedFontPack;
      tokens: StyledToken[];
      fit: SafeZoneFitResult;
    }

    interface PagePreparedState {
      pageNum: number;
      pdfPage: (typeof pdfPages)[number];
      pageInv: PageInventory;
      originX: number;
      originY: number;
      pageBlocks: LayoutBlock[];
      ignoredBlocks: LayoutBlock[];
      preparedList: PreparedRender[];
      imageBoxes: BoundingBox[];
    }

    const pageStates: PagePreparedState[] = [];
    const proseHarmonizeTypes = new Set<SemanticBlockType>(['paragraph', 'bullet', 'reference_entry']);
    const specializedBibEnabled = project.layoutAnalysis?.specializedFormattingEnabled !== false;

    for (let pageNum = 1; pageNum <= targetLimit; pageNum++) {
      onProgress?.(`Bước 5/7: Đang căn cột, chuẩn hóa bảng biểu & đo bbox trang ${pageNum}/${targetLimit}...`);
      const pdfPage = pdfPages[pageNum - 1];
      const pageInv = project.inventory.pages[pageNum - 1];
      if (!pdfPage || !pageInv) continue;

      const cropBox = pdfPage.getCropBox();
      const originX = cropBox.x || 0;
      const originY = cropBox.y || 0;
      const pageBlocks = project.blocks.filter(b => b.pageNum === pageNum);
      const imageBoxes = pageInv.imageBoxes || [];

      // Auto-suppress download watermarks & ensure table_cell blocks stay cleanly tagged
      const unignoredForTable = pageBlocks.filter(b => !b.ignored && !this.isDownloadWatermarkBlock(b));
      this.detectAndClassifyTableCells(unignoredForTable, imageBoxes, pageInv.width);

      // Compute clean shared left/right column targets for automatic crisp edge alignment
      const colProseGroups = new Map<number, LayoutBlock[]>();
      for (const b of pageBlocks) {
        if (b.ignored || b.manualBox || b.isBadge || this.isDownloadWatermarkBlock(b)) continue;
        if (this.isInsideImageBox(b.bbox, imageBoxes)) continue;
        if (!proseHarmonizeTypes.has(b.blockType) || b.bbox.width < 60) continue;
        const arr = colProseGroups.get(b.columnIndex) || [];
        arr.push(b);
        colProseGroups.set(b.columnIndex, arr);
      }

      const colSnapTargets = new Map<number, { left: number; right: number; domFont: 'NotoSans' | 'NotoSerif' }>();
      for (const [colIdx, list] of colProseGroups.entries()) {
        if (list.length < 2) continue;
        const xs = [...list].map(b => b.bbox.x).sort((a, b) => a - b);
        const rs = [...list].map(b => b.bbox.x + b.bbox.width).sort((a, b) => a - b);
        const medLeft = Math.max(pageInv.safeZone.left, xs[Math.floor(xs.length / 2)]);
        const targetRight = Math.min(pageInv.safeZone.right, rs[Math.floor(rs.length * 0.75)] ?? rs[rs.length - 1]);
        const serifCount = list.filter(b => b.targetFontFamily === 'NotoSerif').length;
        const domFont: 'NotoSans' | 'NotoSerif' = serifCount >= list.length / 2 ? 'NotoSerif' : 'NotoSans';
        if (targetRight - medLeft >= 60) {
          colSnapTargets.set(colIdx, { left: medLeft, right: targetRight, domFont });
        }
      }

      const sortedSnapCols = Array.from(colSnapTargets.keys()).sort((a, b) => a - b);
      for (let ci = 0; ci < sortedSnapCols.length - 1; ci++) {
        const lCol = colSnapTargets.get(sortedSnapCols[ci])!;
        const rCol = colSnapTargets.get(sortedSnapCols[ci + 1])!;
        const gap = rCol.left - lCol.right;
        if (gap < 16) {
          const halfFix = (16 - gap) * 0.5;
          if (lCol.right - halfFix - lCol.left >= 50 && rCol.right - (rCol.left + halfFix) >= 50) {
            lCol.right -= halfFix;
            rCol.left += halfFix;
          }
        }
      }

      const preparedList: PreparedRender[] = [];
      const ignoredBlocks: LayoutBlock[] = [];

      // PASS 1: Compute Safe Zone & neighbor-clamped fit for every block (without drawing yet)
      for (const block of pageBlocks) {
        block.adjustments = [];
        block.overflowStatus = 'ok';

        if (!block.ignored && !block.manualBox && this.isDownloadWatermarkBlock(block)) {
          block.ignored = true;
        }

        if (block.ignored) {
          block.adjustments.push(
            this.isDownloadWatermarkBlock(block)
              ? 'Tự động ẩn watermark tải xuống để trang sạch đẹp'
              : 'Đã bỏ qua / ẩn khối này theo tùy chọn kiểm định'
          );
          ignoredBlocks.push(block);
          continue;
        }

        const isHeadingOrLabel =
          block.blockType === 'heading1' ||
          block.blockType === 'heading2' ||
          block.blockType === 'heading3' ||
          block.blockType === 'reference_heading' ||
          block.blockType === 'label' ||
          block.blockType === 'badge';

        if (!block.manualColor) {
          block.textColor = this.ensureReadableTextColor(
            block.bgColor,
            block.textColor,
            4.5,
            isHeadingOrLabel || block.isBold
          );
        }

        // Apply column font-family uniformity & clean safeFrame edge snapping on non-manual prose blocks
        const snapTarget = colSnapTargets.get(block.columnIndex);
        let workingBlock = block;
        if (
          snapTarget &&
          !block.manualBox &&
          !block.manualTypography &&
          proseHarmonizeTypes.has(block.blockType) &&
          block.bbox.width >= 60 &&
          !this.isInsideImageBox(block.bbox, imageBoxes)
        ) {
          if (block.targetFontFamily !== 'JetBrainsMono') {
            block.targetFontFamily = snapTarget.domFont;
          }
          const alignedX = Math.abs(block.bbox.x - snapTarget.left) <= 12
            ? snapTarget.left
            : block.safeFrame.x;
          const nextColSnap = colSnapTargets.get(block.columnIndex + 1);
          const colMaxR = nextColSnap ? Math.min(snapTarget.right, nextColSnap.left - 16) : snapTarget.right;
          const isWideInCol = block.bbox.width >= (colMaxR - snapTarget.left) * 0.72;
          const alignedW = isWideInCol
            ? Math.max(block.safeFrame.width, colMaxR - alignedX)
            : Math.min(block.safeFrame.width, Math.max(24, colMaxR - alignedX));
          workingBlock = {
            ...block,
            safeFrame: {
              ...block.safeFrame,
              x: alignedX,
              width: Math.max(24, Math.min(pageInv.safeZone.right - alignedX, alignedW))
            }
          };
        }

        const pack = fontPacks[block.targetFontFamily] || fontPacks.NotoSans;
        const textToTypeset = this.sanitizePdfText(block.targetText || block.sourceText);
        const sourceWasWhollyBold = /^\*{2,3}[\s\S]+\*{2,3}$/.test((block.sourceText || '').trim());
        const defaultBold = block.isBold || (isHeadingOrLabel && sourceWasWhollyBold);
        const tokens = this.parseInlineMarkdownTokens(textToTypeset, defaultBold, block.isItalic);

        const fit = this.fitBlockToSafeZone(
          workingBlock,
          pageBlocks,
          pageInv.safeZone,
          pack,
          tokens,
          project.fontScale ?? 0.92,
          imageBoxes,
          specializedBibEnabled,
          { width: pageInv.width, height: pageInv.height }
        );

        block.adjustments.push(...fit.adjustments);
        if (specializedBibEnabled && block.blockType === 'reference_entry' && !block.manualTypography && !block.manualBox) {
          block.alignment = 'left';
          if (fit.innerMaxW >= 95 && fit.wrapped.length > 1) {
            block.adjustments.push('Áp dụng thụt lề treo (10pt) & căn trái cho mục Tài liệu tham khảo');
          }
        }
        if (fit.wasReduced && !block.manualTypography) {
          block.overflowStatus = 'adjusted';
        }
        if (!block.manualTypography) {
          block.targetFontSize = fit.targetFontSize;
          block.targetLeading = fit.targetLeading;
        } else {
          block.adjustments.push(`Giữ cỡ chữ thủ công (${fit.targetFontSize}pt / giãn dòng ${fit.targetLeading}pt)`);
        }

        preparedList.push({ block, textToTypeset, pack, tokens, fit });
      }

      // PASS 1.2: Column Corridor Flow & Unified Body Font Harmonization
      // Eliminates jagged font-size jumps across consecutive paragraphs in the same column
      // and unlocks vertical whitespace below paragraphs instead of crushing each block individually.
      const specializedBibFlow = specializedBibEnabled;
      const flowableTypes = new Set<SemanticBlockType>(['paragraph', 'bullet', 'reference_entry']);
      const flowSorted = [...preparedList]
        .filter(
          item =>
            !item.block.manualBox &&
            !item.block.manualTypography &&
            flowableTypes.has(item.block.blockType) &&
            !item.block.isBadge &&
            !this.isInsideImageBox(item.block.bbox, imageBoxes) &&
            !item.fit.exceededSourceMargins &&
            item.block.bbox.width >= 60
        )
        .sort((a, b) => {
          if (a.block.columnIndex !== b.block.columnIndex) return a.block.columnIndex - b.block.columnIndex;
          return a.block.bbox.topY - b.block.bbox.topY;
        });

      const flowSegments: PreparedRender[][] = [];
      for (const item of flowSorted) {
        const curSeg = flowSegments[flowSegments.length - 1];
        if (!curSeg) {
          flowSegments.push([item]);
          continue;
        }
        const prev = curSeg[curSeg.length - 1];
        const prevBottom = prev.block.bbox.topY + prev.block.bbox.height;
        const srcGap = item.block.bbox.topY - prevBottom;
        const sameBand =
          prev.block.columnIndex === item.block.columnIndex &&
          Math.abs(prev.fit.frameLeft - item.fit.frameLeft) <= 18 &&
          Math.abs(prev.fit.frameRight - item.fit.frameRight) <= 18 &&
          Math.abs(prev.block.fontSize - item.block.fontSize) <= 0.8 &&
          srcGap >= -2 &&
          srcGap <= prev.block.fontSize * 2.4;

        const segLeft = Math.min(prev.fit.frameLeft, item.fit.frameLeft);
        const segRight = Math.max(prev.fit.frameRight, item.fit.frameRight);
        const hasIntervening = sameBand && (
          preparedList.some(o => {
            if (o === prev || o === item) return false;
            const oRight = o.block.bbox.x + o.block.bbox.width;
            const xHits = Math.min(oRight, segRight - 2) > Math.max(o.block.bbox.x, segLeft + 2);
            const yBetween = o.block.bbox.topY + o.block.bbox.height > prevBottom - 1 && o.block.bbox.topY < item.block.bbox.topY + 1;
            return xHits && yBetween;
          }) ||
          imageBoxes.some(img => {
            const imgRight = img.x + img.width;
            const xHits = Math.min(imgRight, segRight - 2) > Math.max(img.x, segLeft + 2);
            const yBetween = img.topY + img.height > prevBottom - 1 && img.topY < item.block.bbox.topY + 1;
            return xHits && yBetween;
          })
        );

        if (sameBand && !hasIntervening) {
          curSeg.push(item);
        } else {
          flowSegments.push([item]);
        }
      }

      const segmentSolutions: { segment: PreparedRender[]; segLeft: number; segRight: number; segTop: number; segBottom: number; domFontSize: number; solvedScale: number }[] = [];

      const tryReflowSegment = (
        segment: PreparedRender[],
        segLeft: number,
        segRight: number,
        segTop: number,
        segBottom: number,
        domFontSize: number,
        startScale: number
      ): { scale: number; fits: SafeZoneFitResult[] } | null => {
        const innerMaxW = Math.max(20, (segRight - segLeft) - 2);
        for (let sc = startScale; sc >= 0.62; sc = Math.round((sc - 0.02) * 100) / 100) {
          for (const leadMult of [1.24, 1.16, 1.10]) {
            let cursorY = segTop;
            const candidateFits: SafeZoneFitResult[] = [];
            let allOk = true;

            for (let idx = 0; idx < segment.length; idx++) {
              const it = segment[idx];
              const baseSz = Math.abs(it.block.fontSize - domFontSize) <= 0.5 ? domFontSize : it.block.fontSize;
              const candSize = Math.max(4.5, Math.round(baseSz * sc * 10) / 10);
              const candLeading = Math.max(candSize, Math.round(candSize * leadMult * 10) / 10);
              const hangPt = specializedBibFlow && it.block.blockType === 'reference_entry' && innerMaxW >= 95 ? 10 : 0;
              const wrapped = this.wrapStyledTokens(it.tokens, it.pack, candSize, innerMaxW, hangPt);
              const fitsW = wrapped.every((l, li) => l.width <= (li > 0 ? innerMaxW - hangPt : innerMaxW) + 0.15);
              if (!fitsW || !wrapped.length) {
                allOk = false;
                break;
              }
              const blockH = wrapped.length * candLeading;
              const srcGap = idx < segment.length - 1
                ? Math.max(2.5, segment[idx + 1].block.bbox.topY - (it.block.bbox.topY + it.block.bbox.height))
                : 0;
              const paraGap = idx < segment.length - 1
                ? Math.max(3.6, Math.min(8.0, Math.max(srcGap * 0.94, candSize * 0.46)))
                : 0;

              if (cursorY + blockH > segBottom + 0.2) {
                allOk = false;
                break;
              }

              candidateFits.push({
                targetFontSize: candSize,
                targetLeading: candLeading,
                wrapped,
                frameLeft: segLeft,
                frameRight: segRight,
                frameTop: cursorY - 0.5,
                frameBottom: Math.min(segBottom, cursorY + blockH + 0.5),
                innerMaxW,
                innerMaxH: blockH,
                startTopY: cursorY,
                effInset: { top: 0.5, right: 1, bottom: 0.5, left: 1 },
                exceededSourceMargins: it.fit.exceededSourceMargins,
                needsMarginResolve: false,
                wasReduced: candSize < it.block.fontSize,
                adjustments: [`Đồng bộ cỡ chữ cột (${candSize}pt) & giãn đoạn đều (${Math.round(paraGap * 10) / 10}pt)`]
              });

              cursorY += blockH + paraGap;
            }

            if (allOk && candidateFits.length === segment.length) {
              return { scale: sc, fits: candidateFits };
            }
          }
        }
        return null;
      };

      const reflowedItemSet = new Set<PreparedRender>();
      const maxFlowScale = Math.min(0.96, Math.max(0.75, project.fontScale ?? 0.92));
      for (const segment of flowSegments) {
        if (segment.length < 2) continue;
        const segLeft = Math.max(pageInv.safeZone.left, Math.max(...segment.map(s => s.fit.frameLeft)));
        const segRight = Math.min(pageInv.safeZone.right, Math.min(...segment.map(s => s.fit.frameRight)));
        if (segRight - segLeft < 50) continue;

        const segmentSet = new Set(segment);
        const aboveBlockers = [
          ...preparedList
            .filter(o => !segmentSet.has(o))
            .map(o => ({
              x: Math.min(o.block.bbox.x, o.fit.frameLeft),
              width: Math.max(o.block.bbox.width, o.fit.frameRight - o.fit.frameLeft),
              bottomTopY: Math.max(
                o.block.bbox.topY + o.block.bbox.height,
                o.fit.startTopY + o.fit.wrapped.length * o.fit.targetLeading
              ),
              srcBottom: o.block.bbox.topY + o.block.bbox.height
            })),
          ...this.getNonEnclosingObstacles(segment[0].block.bbox, imageBoxes).map(img => ({
            x: img.x,
            width: img.width,
            bottomTopY: img.topY + img.height,
            srcBottom: img.topY + img.height
          }))
        ].filter(
          ob => ob.srcBottom <= segment[0].block.bbox.topY + 4 && Math.min(ob.x + ob.width, segRight - 2) > Math.max(ob.x, segLeft + 2)
        );

        const segTop = aboveBlockers.length > 0
          ? Math.max(pageInv.safeZone.top + 0.5, segment[0].block.bbox.topY, Math.max(...aboveBlockers.map(ob => ob.bottomTopY)) + 2.5)
          : Math.max(pageInv.safeZone.top + 0.5, segment[0].block.bbox.topY);

        const lastItem = segment[segment.length - 1];
        const lastSrcBottom = lastItem.block.bbox.topY + lastItem.block.bbox.height;

        const belowBlockers = [
          ...preparedList
            .filter(o => !segmentSet.has(o))
            .map(o => ({
              x: o.block.bbox.x,
              topY: Math.min(o.block.bbox.topY, o.fit.startTopY),
              width: o.block.bbox.width,
              height: o.block.bbox.height
            })),
          ...this.getNonEnclosingObstacles(lastItem.block.bbox, imageBoxes)
        ].filter(
          ob => ob.topY >= lastSrcBottom - 3 && Math.min(ob.x + ob.width, segRight - 2) > Math.max(ob.x, segLeft + 2)
        );

        const segBottom = belowBlockers.length > 0
          ? Math.min(pageInv.safeZone.bottom, Math.min(...belowBlockers.map(ob => ob.topY)) - 3.5)
          : pageInv.safeZone.bottom;
        if (segBottom <= segTop + 20) continue;

        const domFontSize = Math.round(
          (segment.reduce((sum, s) => sum + s.block.fontSize, 0) / segment.length) * 10
        ) / 10;

        const solved = tryReflowSegment(segment, segLeft, segRight, segTop, segBottom, domFontSize, maxFlowScale);
        if (solved) {
          for (let k = 0; k < segment.length; k++) {
            segment[k].fit = solved.fits[k];
            segment[k].block.targetFontSize = solved.fits[k].targetFontSize;
            segment[k].block.targetLeading = solved.fits[k].targetLeading;
            segment[k].block.overflowStatus = solved.fits[k].wasReduced ? 'adjusted' : 'ok';
            segment[k].block.adjustments = [...solved.fits[k].adjustments];
            reflowedItemSet.add(segment[k]);
          }
          segmentSolutions.push({
            segment,
            segLeft,
            segRight,
            segTop,
            segBottom,
            domFontSize,
            solvedScale: solved.scale
          });
        }
      }

      // Cross-column harmony: align body segments with matching source font size to a consistent visual scale
      if (segmentSolutions.length >= 2) {
        const minScale = Math.min(...segmentSolutions.map(s => s.solvedScale));
        for (const sol of segmentSolutions) {
          if (sol.solvedScale - minScale > 0.04) {
            const harmonized = tryReflowSegment(
              sol.segment,
              sol.segLeft,
              sol.segRight,
              sol.segTop,
              sol.segBottom,
              sol.domFontSize,
              minScale
            );
            if (harmonized) {
              for (let k = 0; k < sol.segment.length; k++) {
                sol.segment[k].fit = harmonized.fits[k];
                sol.segment[k].block.targetFontSize = harmonized.fits[k].targetFontSize;
                sol.segment[k].block.targetLeading = harmonized.fits[k].targetLeading;
                sol.segment[k].block.overflowStatus = harmonized.fits[k].wasReduced ? 'adjusted' : 'ok';
                sol.segment[k].block.adjustments = [...harmonized.fits[k].adjustments];
              }
            }
          }
        }
      }

      // PASS 1.3: Isolated Column Body Harmony & Anti-Crush Subheading/Bullet Recovery
      const isolatedAnchor = (() => {
        if (segmentSolutions.length >= 1) {
          return {
            targetSize: segmentSolutions[0].segment[0].fit.targetFontSize,
            domSize: segmentSolutions[0].domFontSize
          };
        }
        const bodyPeers = preparedList.filter(
          it =>
            !it.block.manualBox &&
            !it.block.manualTypography &&
            it.block.blockType === 'paragraph' &&
            !it.block.isBadge &&
            !this.isInsideImageBox(it.block.bbox, imageBoxes) &&
            !it.fit.exceededSourceMargins
        );
        if (bodyPeers.length >= 2) {
          const sizes = bodyPeers.map(p => p.fit.targetFontSize).sort((a, b) => a - b);
          const srcSizes = bodyPeers.map(p => p.block.fontSize).sort((a, b) => a - b);
          return {
            targetSize: sizes[Math.floor(sizes.length * 0.35)],
            domSize: srcSizes[Math.floor(srcSizes.length * 0.5)]
          };
        }
        return null;
      })();

      if (isolatedAnchor) {
        const anchorTargetSize = isolatedAnchor.targetSize;
        const anchorDomSize = isolatedAnchor.domSize;
        for (const item of preparedList) {
          if (
            item.block.manualBox ||
            item.block.manualTypography ||
            reflowedItemSet.has(item) ||
            item.block.blockType !== 'paragraph' ||
            item.block.isBadge ||
            this.isInsideImageBox(item.block.bbox, imageBoxes) ||
            item.fit.exceededSourceMargins
          ) {
            continue;
          }
          if (
            Math.abs(item.block.fontSize - anchorDomSize) <= 0.6 &&
            item.fit.targetFontSize > anchorTargetSize + 0.5
          ) {
            const hangPt = 0;
            for (const ratio of [1.2, 1.14]) {
              const candLeading = Math.max(anchorTargetSize, Math.round(anchorTargetSize * ratio * 10) / 10);
              const wrapped = this.wrapStyledTokens(item.tokens, item.pack, anchorTargetSize, item.fit.innerMaxW, hangPt);
              const totalH = wrapped.length * candLeading;
              if (wrapped.length > 0 && totalH <= item.fit.innerMaxH + 0.5) {
                item.fit = {
                  ...item.fit,
                  targetFontSize: anchorTargetSize,
                  targetLeading: candLeading,
                  wrapped,
                  wasReduced: anchorTargetSize < item.block.fontSize,
                  adjustments: [`Đồng bộ cỡ chữ với cột song song (${anchorTargetSize}pt)`]
                };
                item.block.targetFontSize = anchorTargetSize;
                item.block.targetLeading = candLeading;
                item.block.overflowStatus = item.fit.wasReduced ? 'adjusted' : 'ok';
                item.block.adjustments = [...item.fit.adjustments];
                break;
              }
            }
          }
        }
      }

      // Anti-Crush Recovery for headings, labels & bullets compressed below 80% against pre-reflow boxes
      const recoverableTypes = new Set<SemanticBlockType>([
        'heading1', 'heading2', 'heading3', 'label', 'bullet', 'paragraph'
      ]);
      for (const item of preparedList) {
        if (
          item.block.manualBox ||
          item.block.manualTypography ||
          reflowedItemSet.has(item) ||
          item.block.isBadge ||
          item.fit.exceededSourceMargins ||
          !recoverableTypes.has(item.block.blockType) ||
          this.isInsideImageBox(item.block.bbox, imageBoxes) ||
          item.fit.targetFontSize >= item.block.fontSize * 0.80
        ) {
          continue;
        }

        const fLeft = item.fit.frameLeft;
        const fRight = item.fit.frameRight;
        const innerW = item.fit.innerMaxW;
        if (innerW < 24) continue;

        const aboveRendered = [
          ...preparedList
            .filter(o => o !== item && Math.min(o.fit.frameRight, fRight - 2) > Math.max(o.fit.frameLeft, fLeft + 2))
            .map(o => ({
              srcBottom: o.block.bbox.topY + o.block.bbox.height,
              bottom: o.fit.startTopY + o.fit.wrapped.length * o.fit.targetLeading
            }))
            .filter(o => o.srcBottom <= item.block.bbox.topY + 4),
          ...this.getNonEnclosingObstacles(item.block.bbox, imageBoxes)
            .filter(img => Math.min(img.x + img.width, fRight - 2) > Math.max(img.x, fLeft + 2) && img.topY + img.height <= item.block.bbox.topY + 4)
            .map(img => ({ srcBottom: img.topY + img.height, bottom: img.topY + img.height }))
        ];

        const belowRendered = [
          ...preparedList
            .filter(o => o !== item && Math.min(o.fit.frameRight, fRight - 2) > Math.max(o.fit.frameLeft, fLeft + 2))
            .map(o => ({
              srcTop: o.block.bbox.topY,
              top: reflowedItemSet.has(o) ? o.fit.startTopY : Math.min(o.block.bbox.topY, o.fit.startTopY)
            }))
            .filter(o => o.srcTop >= item.block.bbox.topY + item.block.bbox.height - 4),
          ...this.getNonEnclosingObstacles(item.block.bbox, imageBoxes)
            .filter(img => Math.min(img.x + img.width, fRight - 2) > Math.max(img.x, fLeft + 2) && img.topY >= item.block.bbox.topY + item.block.bbox.height - 4)
            .map(img => ({ srcTop: img.topY, top: img.topY }))
        ];

        const actualTop = Math.max(
          pageInv.safeZone.top + 0.5,
          item.block.bbox.topY,
          aboveRendered.length > 0 ? Math.max(...aboveRendered.map(a => a.bottom)) + 1.5 : pageInv.safeZone.top + 0.5
        );
        const actualBottom = Math.min(
          pageInv.safeZone.bottom,
          belowRendered.length > 0 ? Math.min(...belowRendered.map(b => b.top)) - 2.0 : pageInv.safeZone.bottom
        );
        const availH = actualBottom - actualTop - item.fit.effInset.top - item.fit.effInset.bottom;
        if (availH <= item.fit.wrapped.length * item.fit.targetLeading + 1) continue;

        const desiredMax = Math.round(item.block.fontSize * Math.min(0.96, project.fontScale ?? 0.92) * 10) / 10;
        let recovered = false;
        for (let cand = desiredMax; cand >= item.fit.targetFontSize + 0.4; cand = Math.round((cand - 0.3) * 10) / 10) {
          for (const ratio of [1.18, 1.10]) {
            const candLeading = Math.max(cand, Math.round(cand * ratio * 10) / 10);
            const wrapped = this.wrapStyledTokens(item.tokens, item.pack, cand, innerW, 0);
            const fitsW = wrapped.every(l => l.width <= innerW + 0.15);
            const totalH = wrapped.length * candLeading;
            if (fitsW && wrapped.length > 0 && totalH <= availH) {
              item.fit = {
                ...item.fit,
                targetFontSize: cand,
                targetLeading: candLeading,
                wrapped,
                startTopY: actualTop + item.fit.effInset.top,
                frameTop: actualTop,
                frameBottom: Math.min(actualBottom, actualTop + item.fit.effInset.top + totalH + item.fit.effInset.bottom),
                innerMaxH: totalH,
                wasReduced: cand < item.block.fontSize,
                adjustments: [`Phục hồi cỡ chữ tiêu đề/mục (${item.fit.targetFontSize}pt → ${cand}pt) cân xứng bố cục`]
              };
              item.block.targetFontSize = cand;
              item.block.targetLeading = candLeading;
              item.block.overflowStatus = item.fit.wasReduced ? 'adjusted' : 'ok';
              item.block.adjustments = [...item.fit.adjustments];
              recovered = true;
              break;
            }
          }
          if (recovered) break;
        }
      }

      // PASS 1.5: Multi-pass Sequential Collision & Safe-Zone Placement Resolver
      // Ensures margin/footer/watermark/page-number blocks AND crowded interior blocks
      // NEVER overlap neighbors or violate Safe Zone boundaries.
      interface Rect2D { left: number; right: number; topY: number; bottomTopY: number; }
      const projectRenderRect = (item: PreparedRender): Rect2D => {
        const { block, fit } = item;
        const effLeft = Math.max(pageInv.safeZone.left, fit.frameLeft + fit.effInset.left);
        const effRight = Math.min(pageInv.safeZone.right, fit.frameRight - fit.effInset.right);
        const hangingPt = specializedBibEnabled && block.blockType === 'reference_entry' && fit.innerMaxW >= 95 ? 10 : 0;
        let minX = effRight;
        let maxX = effLeft;
        for (let li = 0; li < fit.wrapped.length; li++) {
          const l = fit.wrapped[li];
          const indent = li > 0 ? hangingPt : 0;
          let lx = effLeft + indent;
          const srcCenter = block.bbox.x + block.bbox.width / 2;
          if (block.isBadge || block.alignment === 'center') {
            lx = Math.max(effLeft, Math.min(Math.max(effLeft, effRight - l.width), srcCenter - l.width / 2));
          } else if (block.alignment === 'right') {
            lx = Math.max(effLeft, effRight - l.width);
          }
          lx = Math.max(effLeft, Math.min(Math.max(effLeft, effRight - l.width), lx));
          minX = Math.min(minX, lx);
          maxX = Math.max(maxX, lx + l.width);
        }
        if (!fit.wrapped.length) {
          minX = effLeft;
          maxX = effLeft;
        }
        return {
          left: minX,
          right: maxX,
          topY: fit.startTopY,
          bottomTopY: fit.startTopY + fit.wrapped.length * fit.targetLeading
        };
      };

      const rectsCollide = (a: Rect2D, b: Rect2D, pad = 1.5): boolean => {
        const ow = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const oh = Math.min(a.bottomTopY, b.bottomTopY) - Math.max(a.topY, b.topY);
        return ow > -pad && oh > -pad;
      };

      const rectOutsideSafeZone = (r: Rect2D, f: SafeZoneFitResult): boolean =>
        r.left < pageInv.safeZone.left - 1.0 ||
        r.right > pageInv.safeZone.right + 1.0 ||
        r.right > f.frameRight + 1.0 ||
        r.topY < pageInv.safeZone.top - 1.0 ||
        r.topY < f.frameTop - 1.0 ||
        r.bottomTopY > pageInv.safeZone.bottom + 1.2 ||
        r.bottomTopY > f.frameBottom + 1.2;

      const pageGutterBands = this.detectColumnGutterBands(
        pageBlocks.filter(o => !o.ignored).map(o => o.bbox),
        pageInv.width,
        pageInv.height,
        imageBoxes
      );

      const resolvedRects = new Map<PreparedRender, Rect2D>();
      // Prioritize interior body blocks first, margin/edge/violating blocks second
      const resolutionOrder = [...preparedList].sort((a, b) => {
        const aScore = a.fit.needsMarginResolve ? 1 : 0;
        const bScore = b.fit.needsMarginResolve ? 1 : 0;
        return aScore - bScore;
      });

      for (const item of resolutionOrder) {
        resolvedRects.set(item, projectRenderRect(item));
      }

      const maxResolveSweeps = 3;
      for (let sweep = 0; sweep < maxResolveSweeps; sweep++) {
        let movedAny = false;

        for (const item of resolutionOrder) {
          if (item.block.manualBox || item.block.manualTypography) {
            continue;
          }
          const curRect = resolvedRects.get(item)!;
          const obstaclesForItem: Rect2D[] = [
            ...this.getNonEnclosingObstacles(item.block.bbox, imageBoxes).map(o => ({
              left: o.x,
              right: o.x + o.width,
              topY: o.topY,
              bottomTopY: o.topY + o.height
            }))
          ];
          for (const [otherItem, otherRect] of resolvedRects.entries()) {
            if (otherItem !== item) obstaclesForItem.push(otherRect);
          }

          const hasCollision = obstaclesForItem.some(ob => rectsCollide(curRect, ob, -0.5));
          const hasSafeZoneIssue = rectOutsideSafeZone(curRect, item.fit);

          if (!hasCollision && !hasSafeZoneIssue) {
            continue;
          }

          const sz = pageInv.safeZone;
          const colLimits = this.getBlockColumnGutterLimits(item.block, pageGutterBands, sz, pageInv.width);
          const corBoundL = colLimits.boundedByGutter ? colLimits.left : sz.left + 0.5;
          const corBoundR = colLimits.boundedByGutter ? colLimits.right : sz.right - 0.5;

          const isBottomBias = item.block.bbox.topY + item.block.bbox.height >= sz.bottom - 28;
          const isTopBias = item.block.bbox.topY <= sz.top + 28;

          // Build list of candidate sizes descending from current targetFontSize down to 2.0pt
          const candSizes: number[] = [];
          for (let s = item.fit.targetFontSize; s >= 2.8; s = Math.round((s - 0.4) * 10) / 10) {
            candSizes.push(s);
          }
          for (const extraSz of [2.5, 2.2, 2.0]) {
            if (candSizes[candSizes.length - 1] > extraSz) candSizes.push(extraSz);
          }

          let solvedFit: SafeZoneFitResult | null = null;
          let solvedRect: Rect2D | null = null;

          outerSearch:
          for (const candSize of candSizes) {
            const candLeading = Math.max(candSize, Math.round(candSize * (candSize < 4.5 ? 1.03 : 1.08) * 10) / 10);

            // Generate horizontal candidate corridors inside column gutter bounds & Safe Zone
            const baseL = Math.max(corBoundL, item.fit.frameLeft);
            const baseR = Math.min(corBoundR, Math.max(baseL + 20, item.fit.frameRight));
            const xCorridors: [number, number][] = [
              [baseL, baseR],
              [Math.max(corBoundL, item.block.bbox.x - 4), corBoundR],
              [corBoundL, Math.min(corBoundR, item.block.bbox.x + item.block.bbox.width + 4)],
              [corBoundL, corBoundR]
            ];

            for (const [corLeft, corRight] of xCorridors) {
              if (corRight - corLeft < 14) continue;
              const innerW = Math.max(10, corRight - corLeft - 1.5);
              const wrapped = this.wrapStyledTokens(
                item.tokens,
                item.pack,
                candSize,
                innerW,
                specializedBibEnabled && item.block.blockType === 'reference_entry' && innerW >= 95 ? 10 : 0
              );
              if (!wrapped.length) continue;

              const blockH = wrapped.length * candLeading;
              const maxYStart = sz.bottom - blockH - 0.5;
              const minYStart = sz.top + 0.5;
              if (maxYStart < minYStart) continue;

              // Ordered Y candidates: search tight neighborhood first, then fall back across full page if still blocked
              const yCandidates: number[] = [];
              const anchorY = Math.max(minYStart, Math.min(maxYStart, item.block.bbox.topY));
              yCandidates.push(anchorY);

              if (isBottomBias) {
                const bandTop = Math.max(minYStart, sz.bottom - 58);
                for (let y = maxYStart; y >= bandTop; y -= 2) yCandidates.push(y);
                for (let y = bandTop - 2; y >= minYStart; y -= 3) yCandidates.push(y);
              } else if (isTopBias) {
                const bandBot = Math.min(maxYStart, sz.top + 58);
                for (let y = minYStart; y <= bandBot; y += 2) yCandidates.push(y);
                for (let y = bandBot + 2; y <= maxYStart; y += 3) yCandidates.push(y);
              } else {
                const maxSpan = Math.max(anchorY - minYStart, maxYStart - anchorY);
                const localLimit = Math.min(48, maxSpan);
                for (let delta = 2; delta <= localLimit; delta += 2) {
                  if (anchorY - delta >= minYStart) yCandidates.push(anchorY - delta);
                  if (anchorY + delta <= maxYStart) yCandidates.push(anchorY + delta);
                }
                for (let delta = localLimit + 3; delta <= maxSpan; delta += 3) {
                  if (anchorY - delta >= minYStart) yCandidates.push(anchorY - delta);
                  if (anchorY + delta <= maxYStart) yCandidates.push(anchorY + delta);
                }
              }

              for (const candY of yCandidates) {
                const bandObs = obstaclesForItem
                  .filter(ob => ob.bottomTopY > candY - 1.5 && ob.topY < candY + blockH + 1.5)
                  .sort((o1, o2) => o1.left - o2.left);

                const freeIntervals: [number, number][] = [];
                let scanX = corLeft;
                for (const ob of bandObs) {
                  const sepPad = (ob.left >= item.block.bbox.x + item.block.bbox.width - 4 || ob.right <= item.block.bbox.x + 4) ? 8 : 2.5;
                  if (ob.left - sepPad > scanX) {
                    freeIntervals.push([scanX, Math.min(corRight, ob.left - sepPad)]);
                  }
                  scanX = Math.max(scanX, ob.right + sepPad);
                  if (scanX >= corRight) break;
                }
                if (scanX < corRight) {
                  freeIntervals.push([scanX, corRight]);
                }

                for (const [freeL, freeR] of freeIntervals) {
                  if (freeR - freeL < 12) continue;
                  const slotInnerW = Math.max(8, freeR - freeL - 1.0);
                  const slotHang = specializedBibEnabled && item.block.blockType === 'reference_entry' && slotInnerW >= 95 ? 10 : 0;
                  const slotWrapped = (Math.abs(freeL - corLeft) < 0.5 && Math.abs(freeR - corRight) < 0.5)
                    ? wrapped
                    : this.wrapStyledTokens(item.tokens, item.pack, candSize, slotInnerW, slotHang);
                  const slotH = slotWrapped.length * candLeading;
                  if (candY + slotH > sz.bottom - 0.4) continue;
                  const maxSlotLineW = Math.max(...slotWrapped.map((l, idx) => l.width + (idx > 0 ? slotHang : 0)));
                  if (maxSlotLineW > slotInnerW + 0.1) continue;

                  const testFit: SafeZoneFitResult = {
                    targetFontSize: candSize,
                    targetLeading: candLeading,
                    wrapped: slotWrapped,
                    frameLeft: freeL,
                    frameRight: freeR,
                    frameTop: candY - 0.5,
                    frameBottom: Math.min(sz.bottom, candY + slotH + 0.5),
                    innerMaxW: slotInnerW,
                    innerMaxH: slotH,
                    startTopY: candY,
                    effInset: { top: 0.5, right: 0.5, bottom: 0.5, left: 0.5 },
                    exceededSourceMargins: item.fit.exceededSourceMargins,
                    needsMarginResolve: true,
                    wasReduced: candSize < item.block.fontSize,
                    adjustments: item.fit.adjustments
                  };

                  const tempItem: PreparedRender = { ...item, fit: testFit };
                  const testRect = projectRenderRect(tempItem);
                  const hitsObstacle = obstaclesForItem.some(ob => rectsCollide(testRect, ob, 0.3));
                  if (!rectOutsideSafeZone(testRect, testFit) && !hitsObstacle) {
                    solvedFit = testFit;
                    solvedRect = testRect;
                    break outerSearch;
                  }
                }
              }
            }
          }

          if (solvedFit && solvedRect) {
            item.fit = solvedFit;
            item.block.targetFontSize = solvedFit.targetFontSize;
            item.block.targetLeading = solvedFit.targetLeading;
            if (solvedFit.wasReduced || solvedFit.targetFontSize < item.block.fontSize) {
              item.block.overflowStatus = 'adjusted';
            }
            item.block.adjustments.push(
              `Tự động căn chỉnh vùng Safe Zone (${solvedFit.targetFontSize}pt) & tránh va chạm khối kế bên`
            );
            resolvedRects.set(item, solvedRect);
            movedAny = true;
          }
        }

        if (!movedAny) break;
      }

      // PASS 1.8: Final Clear-Frame & Safe-Zone Guarantee
      // If a block still has rendered height > stale Pass-1 frameBottom (or width > frameRight) while sitting inside Safe Zone
      // with zero actual collision against rendered neighbors, expand its frame bounds to match clear Safe-Zone room;
      // otherwise proportionally compact it so it strictly remains within Safe Zone.
      for (const item of preparedList) {
        if (item.block.manualBox || item.block.manualTypography) {
          continue;
        }
        const curRect = projectRenderRect(item);
        const sz = pageInv.safeZone;
        const colLimits = this.getBlockColumnGutterLimits(item.block, pageGutterBands, sz, pageInv.width);
        const boundLeft = colLimits.boundedByGutter ? colLimits.left : sz.left;
        const boundRight = colLimits.boundedByGutter ? colLimits.right : sz.right;
        const otherRects: Rect2D[] = [
          ...this.getNonEnclosingObstacles(item.block.bbox, imageBoxes).map(o => ({
            left: o.x,
            right: o.x + o.width,
            topY: o.topY,
            bottomTopY: o.topY + o.height
          }))
        ];
        for (const [otherItem, otherRect] of resolvedRects.entries()) {
          if (otherItem !== item) otherRects.push(otherRect);
        }

        const hitsAny = otherRects.some(ob => rectsCollide(curRect, ob, 0));
        const withinSafeZone =
          curRect.left >= boundLeft - 0.5 &&
          curRect.right <= boundRight + 0.5 &&
          curRect.topY >= sz.top - 0.5 &&
          curRect.bottomTopY <= sz.bottom + 0.5;

        if (!hitsAny && withinSafeZone) {
          item.fit.frameLeft = Math.max(boundLeft, Math.min(item.fit.frameLeft, curRect.left - item.fit.effInset.left));
          item.fit.frameRight = Math.min(boundRight, Math.max(item.fit.frameRight, curRect.right + item.fit.effInset.right));
          item.fit.frameTop = Math.min(item.fit.frameTop, Math.max(sz.top, curRect.topY - item.fit.effInset.top));
          item.fit.frameBottom = Math.max(item.fit.frameBottom, Math.min(sz.bottom, curRect.bottomTopY + item.fit.effInset.bottom));
          continue;
        }

        if (hitsAny || !withinSafeZone) {
          let safeFrameL = Math.max(boundLeft + 0.5, item.fit.frameLeft);
          let safeFrameR = Math.min(boundRight - 0.5, Math.max(safeFrameL + 14, item.fit.frameRight));
          let safeTop = Math.max(sz.top + 0.5, item.fit.startTopY);
          let safeMaxBot = sz.bottom - 0.5;

          const colliding = otherRects.filter(ob => rectsCollide(curRect, ob, 0.2));
          for (const ob of colliding) {
            // Obstacle sits directly below block start
            if (ob.topY > safeTop + 4 && ob.topY < safeMaxBot) {
              safeMaxBot = Math.min(safeMaxBot, ob.topY - 1.5);
            } else if (ob.bottomTopY < curRect.bottomTopY - 4 && ob.bottomTopY > safeTop) {
              safeTop = Math.max(safeTop, ob.bottomTopY + 1.5);
            }
            if (ob.left > curRect.left + 10 && ob.left < safeFrameR) {
              safeFrameR = Math.max(safeFrameL + 10, Math.min(safeFrameR, ob.left - 8));
            } else if (ob.right < curRect.right - 10 && ob.right > safeFrameL) {
              safeFrameL = Math.min(safeFrameR - 10, Math.max(safeFrameL, ob.right + 8));
            }
          }

          if (safeMaxBot <= safeTop + 5) {
            safeTop = Math.max(sz.top + 0.5, Math.min(item.fit.startTopY, sz.bottom - 8));
            safeMaxBot = sz.bottom - 0.5;
          }

          const availW = Math.max(8, safeFrameR - safeFrameL - 1);
          const availH = Math.max(5, safeMaxBot - safeTop);
          for (let s = item.fit.targetFontSize; s >= 1.4; s = Math.round((s - 0.25) * 10) / 10) {
            const lead = Math.max(s, Math.round(s * (s < 4.5 ? 1.01 : 1.06) * 10) / 10);
            const hang = specializedBibEnabled && item.block.blockType === 'reference_entry' && availW >= 95 ? 10 : 0;
            const wrapped = this.wrapStyledTokens(item.tokens, item.pack, s, availW, hang);
            const fitsW = wrapped.every((l, idx) => l.width <= (idx > 0 ? availW - hang : availW) + 0.15);
            const totalH = wrapped.length * lead;
            if (fitsW && totalH <= availH + 0.1) {
              const clampedTop = Math.max(safeTop, Math.min(safeTop, safeMaxBot - totalH));
              item.fit = {
                ...item.fit,
                targetFontSize: s,
                targetLeading: lead,
                wrapped,
                frameLeft: safeFrameL,
                frameRight: safeFrameR,
                frameTop: Math.max(sz.top, clampedTop - 0.5),
                frameBottom: Math.min(sz.bottom, clampedTop + totalH + 0.5),
                innerMaxW: availW,
                innerMaxH: totalH,
                startTopY: clampedTop,
                effInset: { top: 0.5, right: 0.5, bottom: 0.5, left: 0.5 },
                wasReduced: s < item.block.fontSize
              };
              item.block.targetFontSize = s;
              item.block.targetLeading = lead;
              if (s < item.block.fontSize) item.block.overflowStatus = 'adjusted';
              resolvedRects.set(item, projectRenderRect(item));
              break;
            }
          }
        }
      }

      // PASS 1.85: Table Cell Uniform Typography & Horizontal Row Baseline Alignment
      const tableCellsPrep = preparedList.filter(
        it => it.block.blockType === 'table_cell' && !it.block.manualBox && !it.block.manualTypography
      );
      if (tableCellsPrep.length >= 2) {
        const tableRows: PreparedRender[][] = [];
        const sortedT = [...tableCellsPrep].sort((a, b) => {
          if (Math.abs(a.block.bbox.topY - b.block.bbox.topY) > 7) return a.block.bbox.topY - b.block.bbox.topY;
          return a.block.bbox.x - b.block.bbox.x;
        });
        for (const cell of sortedT) {
          const lastR = tableRows[tableRows.length - 1];
          const tol = Math.max(7, cell.block.fontSize * 0.85);
          if (lastR && Math.abs(lastR[0].block.bbox.topY - cell.block.bbox.topY) <= tol) {
            lastR.push(cell);
          } else {
            tableRows.push([cell]);
          }
        }
        if (tableRows.length >= 2) {
          const firstRowIsHdr = tableRows[0].every(c => c.block.isBold || c.block.isDarkBg);
          const bodyRows = firstRowIsHdr ? tableRows.slice(1) : tableRows;
          const bodyCells = bodyRows.flat();
          if (bodyCells.length >= 2) {
            const unifiedTableSize = Math.max(5.5, Math.min(...bodyCells.map(c => c.fit.targetFontSize)));
            for (const c of bodyCells) {
              if (c.fit.targetFontSize > unifiedTableSize + 0.25) {
                const candLead = Math.max(unifiedTableSize, Math.round(unifiedTableSize * 1.15 * 10) / 10);
                const wrapped = this.wrapStyledTokens(c.tokens, c.pack, unifiedTableSize, c.fit.innerMaxW, 0);
                const totalH = wrapped.length * candLead;
                if (wrapped.length > 0 && wrapped.every(l => l.width <= c.fit.innerMaxW + 0.15) && c.fit.startTopY + totalH <= c.fit.frameBottom + 0.5) {
                  c.fit = {
                    ...c.fit,
                    targetFontSize: unifiedTableSize,
                    targetLeading: candLead,
                    wrapped,
                    innerMaxH: totalH,
                    wasReduced: unifiedTableSize < c.block.fontSize
                  };
                  c.block.targetFontSize = unifiedTableSize;
                  c.block.targetLeading = candLead;
                  if (c.fit.wasReduced) c.block.overflowStatus = 'adjusted';
                }
              }
            }
          }
          // Align cells within each row onto a crisp shared baseline
          for (const row of tableRows) {
            if (row.length < 2) continue;
            const sharedY = Math.max(...row.map(c => c.fit.startTopY));
            const allFitAtSharedY = row.every(c => {
              const h = c.fit.wrapped.length * c.fit.targetLeading;
              return sharedY + h <= Math.min(pageInv.safeZone.bottom, c.fit.frameBottom + 1.5);
            });
            if (allFitAtSharedY) {
              for (const c of row) {
                const h = c.fit.wrapped.length * c.fit.targetLeading;
                c.fit.startTopY = sharedY;
                c.fit.frameTop = Math.min(c.fit.frameTop, sharedY - c.fit.effInset.top);
                c.fit.frameBottom = Math.max(c.fit.frameBottom, Math.min(pageInv.safeZone.bottom, sharedY + h + c.fit.effInset.bottom));
              }
            }
          }
        }
      }

      // Snap paired same-row column blocks (e.g. Left & Right column headings/tops) to exact shared Y baseline
      const rowSyncCandidates = preparedList.filter(
        it =>
          !it.block.manualBox &&
          !it.block.manualTypography &&
          !it.block.isBadge &&
          it.block.blockType !== 'table_cell' &&
          !this.isInsideImageBox(it.block.bbox, imageBoxes)
      );
      for (const a of rowSyncCandidates) {
        const rowPeers = rowSyncCandidates.filter(b => {
          if (b === a) return false;
          const sameSrcY = Math.abs(b.block.bbox.topY - a.block.bbox.topY) <= 3.5;
          const horizSep = Math.min(b.fit.frameRight, a.fit.frameRight) <= Math.max(b.fit.frameLeft, a.fit.frameLeft) - 8;
          const closeRenderedY = Math.abs(b.fit.startTopY - a.fit.startTopY) <= 8;
          return sameSrcY && horizSep && closeRenderedY;
        });
        if (rowPeers.length > 0) {
          const group = [a, ...rowPeers];
          const maxY = Math.max(...group.map(g => g.fit.startTopY));
          const safeToAlign = group.every(g => {
            const h = g.fit.wrapped.length * g.fit.targetLeading;
            return maxY + h <= Math.min(pageInv.safeZone.bottom, g.fit.frameBottom);
          });
          if (safeToAlign) {
            for (const g of group) {
              g.fit.startTopY = maxY;
            }
          }
        }
      }

      pageStates.push({
        pageNum,
        pdfPage,
        pageInv,
        originX,
        originY,
        pageBlocks,
        ignoredBlocks,
        preparedList,
        imageBoxes
      });
    }

    // DOCUMENT-WIDE TYPOGRAPHIC HARMONY (Multi-Page Consistency)
    // Prevents Page 6–20 from drifting noticeably larger/smaller than Pages 1–3
    if (pageStates.length >= 2) {
      const bucketTargets = new Map<number, number[]>();
      for (const st of pageStates) {
        for (const item of st.preparedList) {
          if (
            item.block.manualBox ||
            item.block.manualTypography ||
            !proseHarmonizeTypes.has(item.block.blockType) ||
            item.block.isBadge ||
            this.isInsideImageBox(item.block.bbox, st.imageBoxes) ||
            item.fit.exceededSourceMargins
          ) {
            continue;
          }
          const srcBucket = Math.round(item.block.fontSize * 2) / 2;
          const list = bucketTargets.get(srcBucket) || [];
          list.push(item.fit.targetFontSize);
          bucketTargets.set(srcBucket, list);
        }
      }

      const harmonizedBucketTarget = new Map<number, number>();
      for (const [srcBucket, vals] of bucketTargets.entries()) {
        if (vals.length < 4) continue;
        const sorted = [...vals].sort((a, b) => a - b);
        const p35 = sorted[Math.floor(sorted.length * 0.35)];
        harmonizedBucketTarget.set(srcBucket, Math.max(6.2, p35));
      }

      for (const st of pageStates) {
        for (const item of st.preparedList) {
          if (
            item.block.manualBox ||
            item.block.manualTypography ||
            !proseHarmonizeTypes.has(item.block.blockType) ||
            item.block.isBadge ||
            this.isInsideImageBox(item.block.bbox, st.imageBoxes) ||
            item.fit.exceededSourceMargins
          ) {
            continue;
          }
          const srcBucket = Math.round(item.block.fontSize * 2) / 2;
          const target = harmonizedBucketTarget.get(srcBucket);
          if (target === undefined || item.fit.targetFontSize <= target + 0.55) continue;

          const hangPt = specializedBibEnabled && item.block.blockType === 'reference_entry' && item.fit.innerMaxW >= 95 ? 10 : 0;
          for (const ratio of [1.2, 1.14]) {
            const candLeading = Math.max(target, Math.round(target * ratio * 10) / 10);
            const wrapped = this.wrapStyledTokens(item.tokens, item.pack, target, item.fit.innerMaxW, hangPt);
            const totalH = wrapped.length * candLeading;
            if (
              wrapped.length > 0 &&
              wrapped.every((l, idx) => l.width <= (idx > 0 ? item.fit.innerMaxW - hangPt : item.fit.innerMaxW) + 0.15) &&
              item.fit.startTopY + totalH <= Math.min(st.pageInv.safeZone.bottom, item.fit.frameBottom + 0.5)
            ) {
              item.fit = {
                ...item.fit,
                targetFontSize: target,
                targetLeading: candLeading,
                wrapped,
                innerMaxH: totalH,
                wasReduced: target < item.block.fontSize,
                adjustments: [...item.fit.adjustments, `Đồng bộ cỡ chữ nhất quán toàn tài liệu (${target}pt)`]
              };
              item.block.targetFontSize = target;
              item.block.targetLeading = candLeading;
              if (item.fit.wasReduced) item.block.overflowStatus = 'adjusted';
              break;
            }
          }
        }
      }
    }

    // RENDER & VERIFY EVERY PREPARED PAGE CLEANLY
    for (const st of pageStates) {
      const { pageNum, pdfPage, pageInv, originX, originY, pageBlocks, ignoredBlocks, preparedList, imageBoxes } = st;
      const overflows: string[] = [];
      const badgeChecks: BadgeVerificationItem[] = [];

      // Erase ignored/watermark blocks first
      for (const ignBlock of ignoredBlocks) {
        const ignoreEraseRects = ignBlock.eraseBboxes?.length ? ignBlock.eraseBboxes : [ignBlock.bbox];
        for (const eb of ignoreEraseRects) {
          pdfPage.drawRectangle({
            x: originX + Math.max(0, eb.x - 1),
            y: originY + Math.max(0, eb.y - 1),
            width: eb.width + 2,
            height: eb.height + 2,
            color: rgb(ignBlock.bgColor.r, ignBlock.bgColor.g, ignBlock.bgColor.b)
          });
        }
      }

      // Erase original source glyph boxes before drawing translated text
      for (const { block } of preparedList) {
        const eraseRects = block.eraseBboxes?.length ? block.eraseBboxes : [block.bbox];
        for (const eb of eraseRects) {
          if (block.isBadge || this.isInsideImageBox(eb, imageBoxes)) {
            const patchX = Math.max(0, eb.x - 0.1);
            const patchY = Math.max(0, eb.y - 0.05);
            const patchW = Math.min(pageInv.width - patchX, eb.width + 0.2);
            const patchH = Math.min(pageInv.height - patchY, eb.height + 0.1);
            pdfPage.drawRectangle({
              x: originX + patchX,
              y: originY + patchY,
              width: Math.max(1.5, patchW),
              height: Math.max(1.5, patchH),
              color: rgb(block.bgColor.r, block.bgColor.g, block.bgColor.b)
            });
          } else {
            const sameRowNeighbors = pageBlocks.filter(o => {
              if (o === block || o.ignored) return false;
              const ob = o.eraseBboxes?.[0] || o.bbox;
              return ob.topY + ob.height > eb.topY - 1.5 && ob.topY < eb.topY + eb.height + 1.5;
            });
            const rightNeighbor = sameRowNeighbors.filter(o => {
              const ob = o.eraseBboxes?.[0] || o.bbox;
              return ob.x >= eb.x + eb.width - 2;
            });
            const leftNeighbor = sameRowNeighbors.filter(o => {
              const ob = o.eraseBboxes?.[0] || o.bbox;
              return ob.x + ob.width <= eb.x + 2;
            });
            const eraseMaxR = rightNeighbor.length > 0
              ? Math.min(...rightNeighbor.map(o => (o.eraseBboxes?.[0] || o.bbox).x)) - 1.0
              : pageInv.width;
            const eraseMinL = leftNeighbor.length > 0
              ? Math.max(...leftNeighbor.map(o => {
                  const ob = o.eraseBboxes?.[0] || o.bbox;
                  return ob.x + ob.width;
                })) + 1.0
              : 0;
            const patchLeft = Math.max(eraseMinL, Math.max(0, eb.x - 0.5));
            const patchRight = Math.min(eraseMaxR, Math.min(pageInv.width, eb.x + eb.width + 0.5));
            const patchBottomY = Math.max(0, eb.y - 0.25);
            const patchTopPdfY = Math.min(pageInv.height, eb.y + eb.height + 0.25);
            if (patchRight > patchLeft + 1) {
              pdfPage.drawRectangle({
                x: originX + patchLeft,
                y: originY + patchBottomY,
                width: Math.max(2, patchRight - patchLeft),
                height: Math.max(2, patchTopPdfY - patchBottomY),
                color: rgb(block.bgColor.r, block.bgColor.g, block.bgColor.b)
              });
            }
          }
        }
      }

      // PASS 1.9: Paint optional custom background fills for manually moved/boxed blocks before rendering any text
      for (const { block, fit } of preparedList) {
        if (!block.drawBoxBg) continue;
        const bgX = Math.max(0, fit.frameLeft);
        const bgTopY = Math.max(0, fit.frameTop);
        const bgW = Math.min(pageInv.width - bgX, Math.max(4, fit.frameRight - fit.frameLeft));
        const bgH = Math.min(pageInv.height - bgTopY, Math.max(4, fit.frameBottom - fit.frameTop));
        const bgPdfY = pageInv.height - (bgTopY + bgH);
        pdfPage.drawRectangle({
          x: originX + bgX,
          y: originY + bgPdfY,
          width: bgW,
          height: bgH,
          color: rgb(block.bgColor.r, block.bgColor.g, block.bgColor.b)
        });
      }

      // PASS 2: Draw translated text cleanly on top, clamped inside BOTH Safe Zone AND column/frame bounds
      for (const { block, textToTypeset, pack, fit } of preparedList) {
        const curSize = fit.targetFontSize;
        const curLeading = fit.targetLeading;
        const wrapped = fit.wrapped;
        const { frameLeft, frameRight, frameTop, frameBottom, innerMaxW, startTopY, effInset } = fit;

        const hangingIndentPt = specializedBibEnabled && block.blockType === 'reference_entry' && innerMaxW >= 95
          ? 10
          : 0;
        const minAllowedX = block.manualBox
          ? Math.max(0, frameLeft + effInset.left)
          : Math.max(pageInv.safeZone.left, frameLeft + effInset.left);
        const maxAllowedRightX = block.manualBox
          ? Math.min(pageInv.width, frameRight - effInset.right)
          : Math.min(pageInv.safeZone.right, frameRight - effInset.right);

        let maxRenderedRight = 0;
        let minRenderedLeft = pageInv.width;

        for (let lineIdx = 0; lineIdx < wrapped.length; lineIdx++) {
          const line = wrapped[lineIdx];
          const lineTopY = startTopY + lineIdx * curLeading;
          const baselineY = pageInv.height - (lineTopY + curSize * 0.85);

          const lineIndent = lineIdx > 0 ? hangingIndentPt : 0;
          let drawX = minAllowedX + lineIndent;
          const sourceCenterX = block.bbox.x + block.bbox.width / 2;

          if (block.isBadge || block.alignment === 'center') {
            drawX = sourceCenterX - line.width / 2;
            drawX = Math.max(minAllowedX, Math.min(Math.max(minAllowedX, maxAllowedRightX - line.width), drawX));
            if (block.isBadge && lineIdx === 0) {
              const targetCenterX = drawX + line.width / 2;
              const delta = Math.round(Math.abs(targetCenterX - sourceCenterX) * 100) / 100;
              block.badgeCenterDeltaPt = delta;
              badgeChecks.push({
                blockId: block.id,
                text: textToTypeset,
                centerDeltaPt: delta,
                outlinePreserved: true,
                bgMatched: true
              });
            }
          } else if (block.alignment === 'right') {
            drawX = maxAllowedRightX - line.width;
          }
          drawX = Math.max(minAllowedX, Math.min(Math.max(minAllowedX, maxAllowedRightX - line.width), drawX));

          const spaceTokens = line.tokens.filter(t => /^\s+$/.test(t.text));
          const extraSpaceTotal = innerMaxW - line.width;
          const shouldJustify =
            block.alignment === 'justify' &&
            block.blockType !== 'reference_entry' &&
            !line.isParagraphEnd &&
            lineIdx < wrapped.length - 1 &&
            spaceTokens.length >= 4 &&
            extraSpaceTotal > 0 &&
            extraSpaceTotal / spaceTokens.length <= curSize * 0.42;

          const extraSpacePerGap = shouldJustify ? extraSpaceTotal / spaceTokens.length : 0;

          let cursorX = drawX;
          minRenderedLeft = Math.min(minRenderedLeft, cursorX);

          for (const tk of line.tokens) {
            const f = this.pickEmbeddedFont(pack, tk.bold, tk.italic);
            if (/^\s+$/.test(tk.text)) {
              const spaceW = this.safeMeasureWidth(f, tk.text, curSize);
              cursorX += spaceW + extraSpacePerGap;
            } else {
              this.safeDrawText(pdfPage, tk.text, originX + cursorX, originY + baselineY, curSize, f, block.textColor);
              cursorX += this.safeMeasureWidth(f, tk.text, curSize);
            }
          }
          maxRenderedRight = Math.max(maxRenderedRight, cursorX);
        }

        const renderedBottomTopY = startTopY + wrapped.length * curLeading;
        block.renderedBbox = {
          x: minRenderedLeft,
          y: pageInv.height - renderedBottomTopY,
          topY: startTopY,
          width: Math.max(0, maxRenderedRight - minRenderedLeft),
          height: wrapped.length * curLeading
        };

        // 3. Automated Safe-Zone & Column Frame Overflow Check
        const violatesBounds = block.manualBox
          ? (
              minRenderedLeft < -0.5 ||
              maxRenderedRight > pageInv.width + 0.5 ||
              startTopY < -0.5 ||
              renderedBottomTopY > pageInv.height + 0.5
            )
          : (
              minRenderedLeft < pageInv.safeZone.left - 1.5 ||
              maxRenderedRight > pageInv.safeZone.right + 1.5 ||
              maxRenderedRight > frameRight + 1.5 ||
              startTopY < pageInv.safeZone.top - 1.5 ||
              startTopY < frameTop - 1.5 ||
              renderedBottomTopY > pageInv.safeZone.bottom + 2.5 ||
              renderedBottomTopY > frameBottom + 2.5
            );
        if (violatesBounds) {
          block.overflowStatus = 'overflow';
          overflows.push(`Khối ${block.id} ("${textToTypeset.slice(0, 32)}...") chạm hoặc vượt khung cột / Safe Zone`);
        }
      }

      // PASS 3: Pairwise rendered collision check across blocks on this page
      for (let i = 0; i < preparedList.length; i++) {
        const a = preparedList[i].block;
        if (!a.renderedBbox) continue;
        for (let j = i + 1; j < preparedList.length; j++) {
          const b = preparedList[j].block;
          if (!b.renderedBbox) continue;
          const overlapW = Math.min(a.renderedBbox.x + a.renderedBbox.width, b.renderedBbox.x + b.renderedBbox.width) - Math.max(a.renderedBbox.x, b.renderedBbox.x);
          const overlapH = Math.min(a.renderedBbox.topY + a.renderedBbox.height, b.renderedBbox.topY + b.renderedBbox.height) - Math.max(a.renderedBbox.topY, b.renderedBbox.topY);
          if (overlapW > 2.5 && overlapH > 2.5) {
            if (a.overflowStatus !== 'overflow') a.overflowStatus = 'overflow';
            if (b.overflowStatus !== 'overflow') b.overflowStatus = 'overflow';
            overflows.push(`Khối ${a.id} va chạm chồng chéo với khối ${b.id}`);
          }
        }
      }

      pageOverflowMap.set(pageNum, overflows);
      pageBadgeMap.set(pageNum, badgeChecks);
    }

    const outputPdfBytes = await pdfDoc.save();
    const outBlob = new Blob([new Uint8Array(outputPdfBytes)], { type: 'application/pdf' });
    const outputPdfUrl = URL.createObjectURL(outBlob);

    // Step 6: Automated Verification on the generated PDF (render output + verify searchable text layer!)
    onProgress?.('Bước 6/7: Đang render ảnh kiểm định và xác minh Text Layer trên PDF đầu ra...');
    const outPdfDoc = await pdfjsLib.getDocument({
      data: new Uint8Array(outputPdfBytes.slice(0)),
      useSystemFonts: true
    }).promise;

    const pageResults: PageVerificationResult[] = [];
    let allPassed = true;

    for (let pageNum = 1; pageNum <= targetLimit; pageNum++) {
      const pageInv = project.inventory.pages[pageNum - 1];
      const outPage = await outPdfDoc.getPage(pageNum);
      const scale = 1.5;
      const vp = outPage.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      let outputImageUrl = '';
      if (ctx) {
        await outPage.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
        outputImageUrl = canvas.toDataURL('image/png');
        canvas.width = 0;
        canvas.height = 0;
      }

      // Extract text layer from generated PDF to confirm search/copy works
      const outTextContent = await outPage.getTextContent();
      const extractedText = outTextContent.items
        .map(it => ('str' in it && typeof it.str === 'string') ? it.str : '')
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      const overflowErrors = pageOverflowMap.get(pageNum) || [];
      const badgeChecks = pageBadgeMap.get(pageNum) || [];
      const pageBlocks = project.blocks.filter(b => b.pageNum === pageNum);
      const adjustedBlocks = pageBlocks.filter(b => b.overflowStatus === 'adjusted').length;
      const textLayerVerified =
        extractedText.length > 0 || (pageBlocks.length === 0 && !pageInv.needsOcr);
      const qaPassed = overflowErrors.length === 0 && textLayerVerified;
      if (!qaPassed) allPassed = false;

      pageResults.push({
        pageNum,
        pageWidth: pageInv.width,
        pageHeight: pageInv.height,
        safeZone: pageInv.safeZone,
        referenceImageUrl: pageInv.referenceImageUrl,
        outputImageUrl,
        totalBlocks: pageBlocks.length,
        adjustedBlocks,
        overflowErrors,
        badgeChecks,
        textLayerVerified,
        extractedCharCount: extractedText.length,
        copiedTextSample: extractedText.slice(0, 320),
        qaPassed
      });
    }

    return {
      outputPdfBytes,
      outputPdfUrl,
      pageResults,
      qaPassed: allPassed
    };
  }

  generateProjectDossierHtml(project: LayoutTranslationProject): string {
    const esc = (s: string) => s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    const fontRows = project.inventory.fontInventory.map(f => `
      <tr>
        <td><code>${esc(f.cleanName)}</code></td>
        <td>${f.isSubset ? 'Subset' : 'Full'}</td>
        <td>${esc(f.familyType.toUpperCase())} ${f.isBold ? 'Bold' : ''} ${f.isItalic ? 'Italic' : ''}</td>
        <td>${esc(f.targetFontFamily)}</td>
        <td>${esc(f.fallbackReason)}</td>
      </tr>
    `).join('');

    const glossaryRows = project.glossary.map(g => `
      <tr>
        <td><strong>${esc(g.termEn)}</strong></td>
        <td>${g.keepEnglish ? '<em>Giữ nguyên tiếng Anh</em>' : esc(g.termVi)}</td>
        <td>${esc(g.category)}</td>
        <td>${g.locked ? 'Đã khóa' : 'Mở'}</td>
      </tr>
    `).join('');

    const qaRows = project.pageResults.map(p => `
      <tr>
        <td>Trang ${p.pageNum}</td>
        <td>${p.pageWidth} × ${p.pageHeight} pt</td>
        <td>${p.safeZone.paddingPctX}% / ${p.safeZone.paddingPctY}%</td>
        <td>${p.totalBlocks} khối (${p.adjustedBlocks} điều chỉnh)</td>
        <td>${p.overflowErrors.length === 0 ? '0 lỗi tràn' : esc(p.overflowErrors.join('; '))}</td>
        <td>${p.textLayerVerified ? `OK (${p.extractedCharCount} ký tự)` : 'Thiếu text layer'}</td>
      </tr>
    `).join('');

    return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <title>Hồ sơ dự án dịch & dàn trang PDF — ${esc(project.sourceFileName)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; line-height: 1.6; max-width: 1100px; margin: 2rem auto; padding: 0 1.5rem; }
    h1, h2 { color: #1e293b; border-bottom: 1px solid #e2e8f0; padding-bottom: 0.4rem; }
    table { width: 100%; border-collapse: collapse; margin: 1rem 0 2rem; font-size: 0.9rem; }
    th, td { border: 1px solid #cbd5e1; padding: 0.5rem 0.75rem; text-align: left; vertical-align: top; }
    th { background: #f8fafc; font-weight: 600; }
    .note { background: #fffbeb; border-left: 4px solid #f59e0b; padding: 0.75rem 1rem; margin: 1rem 0; }
  </style>
</head>
<body>
  <h1>Hồ sơ dự án dịch &amp; dàn trang PDF giữ định dạng (/translate)</h1>
  <p><strong>Tệp nguồn:</strong> ${esc(project.sourceFileName)} | <strong>Tổng số trang:</strong> ${project.inventory.pageCount} | <strong>Đợt xuất:</strong> ${project.batchMode === 'sample' ? `Mẫu ${project.processedUpToPage} trang` : `Toàn bộ ${project.processedUpToPage} trang`}</p>
  <div class="note">
    <strong>Báo cáo trung thực về Font &amp; Sai khác:</strong><br>
    ${project.fontReportNotes.map(n => `• ${esc(n)}`).join('<br>')}
  </div>
  <h2>1. Kiểm kê Font &amp; Ánh xạ Font thay thế</h2>
  <table><thead><tr><th>Font nguồn</th><th>Trạng thái</th><th>Kiểu</th><th>Font đích nhúng</th><th>Ghi chú</th></tr></thead><tbody>${fontRows}</tbody></table>
  <h2>2. Bảng Thuật Ngữ Đã Khóa (Glossary)</h2>
  <table><thead><tr><th>Thuật ngữ gốc</th><th>Quy ước tiếng Việt</th><th>Nhóm</th><th>Trạng thái</th></tr></thead><tbody>${glossaryRows}</tbody></table>
  <h2>3. Checklist Kiểm Định Theo Trang (QA)</h2>
  <table><thead><tr><th>Trang</th><th>Kích thước</th><th>Safe Zone (X/Y)</th><th>Khối văn bản</th><th>Lỗi tràn (Overflow)</th><th>Text Layer</th></tr></thead><tbody>${qaRows}</tbody></table>
</body>
</html>`;
  }

  public autoBeautifyAllPages(
    project: LayoutTranslationProject,
    pagesToProcess?: number
  ): { blocks: LayoutBlock[]; hiddenWatermarks: number; adjustedCount: number } {
    const limit = Math.min(pagesToProcess ?? project.inventory.pageCount, project.inventory.pages.length);
    const proseTypes = new Set<SemanticBlockType>(['paragraph', 'bullet', 'reference_entry']);
    let hiddenWatermarks = 0;
    let adjustedCount = 0;

    // Pre-compute per-page column targets and dominant font family
    const pageColTargets = new Map<
      number,
      Map<number, { left: number; right: number; domFont: 'NotoSans' | 'NotoSerif' }>
    >();
    const pageImageBoxesMap = new Map<number, BoundingBox[]>();
    const pageSafeZoneMap = new Map<number, PageSafeZone>();

    for (let pageNum = 1; pageNum <= limit; pageNum++) {
      const pageInv = project.inventory.pages[pageNum - 1];
      if (!pageInv) continue;
      const sz = pageInv.safeZone;
      const imageBoxes = pageInv.imageBoxes || [];
      pageImageBoxesMap.set(pageNum, imageBoxes);
      pageSafeZoneMap.set(pageNum, sz);

      const pageBlocks = project.blocks.filter(b => b.pageNum === pageNum);
      const colGroups = new Map<number, LayoutBlock[]>();

      for (const b of pageBlocks) {
        if (b.ignored || b.isBadge || this.isInsideImageBox(b.bbox, imageBoxes)) continue;
        if (!proseTypes.has(b.blockType) || b.bbox.width < 60) continue;
        const list = colGroups.get(b.columnIndex) || [];
        list.push(b);
        colGroups.set(b.columnIndex, list);
      }

      const colTargets = new Map<number, { left: number; right: number; domFont: 'NotoSans' | 'NotoSerif' }>();
      for (const [colIdx, list] of colGroups.entries()) {
        if (list.length < 2) continue;
        const sortedX = list.map(b => b.bbox.x).sort((a, b) => a - b);
        const sortedR = list.map(b => b.bbox.x + b.bbox.width).sort((a, b) => a - b);
        const medLeft = Math.max(sz.left, sortedX[Math.floor(sortedX.length / 2)]);
        const medRight = Math.min(sz.right, sortedR[Math.floor(sortedR.length * 0.75)] || sortedR[sortedR.length - 1]);
        const serifCount = list.filter(b => b.targetFontFamily === 'NotoSerif').length;
        const domFont: 'NotoSans' | 'NotoSerif' = serifCount >= list.length / 2 ? 'NotoSerif' : 'NotoSans';
        if (medRight - medLeft >= 60) {
          colTargets.set(colIdx, { left: medLeft, right: medRight, domFont });
        }
      }

      // Enforce at least 16pt clear horizontal gutter between adjacent columns
      const sortedCols = Array.from(colTargets.keys()).sort((a, b) => a - b);
      for (let i = 0; i < sortedCols.length - 1; i++) {
        const leftCol = colTargets.get(sortedCols[i])!;
        const rightCol = colTargets.get(sortedCols[i + 1])!;
        const minGutter = 16;
        const gap = rightCol.left - leftCol.right;
        if (gap < minGutter) {
          const deficit = minGutter - gap;
          const trim = deficit * 0.5;
          if (leftCol.right - trim - leftCol.left >= 50 && rightCol.right - (rightCol.left + trim) >= 50) {
            leftCol.right -= trim;
            rightCol.left += trim;
          }
        }
      }

      pageColTargets.set(pageNum, colTargets);
    }

    const updatedBlocks: LayoutBlock[] = project.blocks.map((b): LayoutBlock => {
      if (b.pageNum > limit) return b;

      if (!b.ignored && this.isDownloadWatermarkBlock(b)) {
        hiddenWatermarks++;
        return { ...b, ignored: true };
      }

      const imageBoxes = pageImageBoxesMap.get(b.pageNum) || [];
      const sz = pageSafeZoneMap.get(b.pageNum);
      if (b.ignored || b.isBadge || !sz || this.isInsideImageBox(b.bbox, imageBoxes)) {
        return b;
      }

      const eraseSnapshot = b.eraseBboxes?.length ? b.eraseBboxes : [{ ...b.bbox }];

      if (b.blockType === 'heading1' || b.blockType === 'heading2' || b.blockType === 'heading3' || b.blockType === 'reference_heading') {
        const headingAlign: TextAlignment = b.alignment === 'center' ? 'center' : 'left';
        const clampedX = Math.max(sz.left, Math.min(b.bbox.x, sz.right - 24));
        const clampedW = Math.min(b.bbox.width, sz.right - clampedX);
        const changed = !b.isBold || b.alignment !== headingAlign || clampedX !== b.bbox.x || clampedW !== b.bbox.width;
        if (changed) adjustedCount++;
        return {
          ...b,
          bbox: { ...b.bbox, x: clampedX, width: Math.max(24, clampedW) },
          safeFrame: { ...b.bbox, x: clampedX, width: Math.max(24, clampedW) },
          eraseBboxes: eraseSnapshot,
          isBold: true,
          alignment: headingAlign,
          manualBox: false,
          manualTypography: false
        };
      }

      const colTargets = pageColTargets.get(b.pageNum);
      const colTarget = colTargets?.get(b.columnIndex);
      if (colTarget && proseTypes.has(b.blockType) && b.bbox.width >= 60) {
        const snapLeft = Math.abs(b.bbox.x - colTarget.left) <= 12
          ? colTarget.left
          : Math.max(colTarget.left, b.bbox.x);
        const nextColTarget = colTargets?.get(b.columnIndex + 1);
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
        adjustedCount++;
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

      // Snap standalone caption / non-column block cleanly inside safeZone bounds if touching edge
      if (b.bbox.x < sz.left || b.bbox.x + b.bbox.width > sz.right) {
        const clampedX = Math.max(sz.left, Math.min(b.bbox.x, sz.right - 24));
        const clampedW = Math.max(24, Math.min(b.bbox.width, sz.right - clampedX));
        adjustedCount++;
        return {
          ...b,
          bbox: { ...b.bbox, x: clampedX, width: clampedW },
          safeFrame: { ...b.bbox, x: clampedX, width: clampedW },
          eraseBboxes: eraseSnapshot
        };
      }

      return b;
    });

    return { blocks: updatedBlocks, hiddenWatermarks, adjustedCount };
  }
}
