import { Injectable } from '@angular/core';
import { PDFDocument, PDFFont, PDFImage, PDFPage, rgb } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import {
  PageInventory,
  PageSafeZone,
  PageVerificationResult,
  RgbColor
} from './pdf-layout.types';

export type EditorialPdfPreset = 'editorial_sans' | 'editorial_serif';

export interface EditorialPdfBuildOptions {
  title?: string;
  preset?: EditorialPdfPreset;
  onProgress?: (msg: string) => void;
}

export interface EditorialPdfBuildResult {
  pdfBytes: Uint8Array;
  pageCount: number;
}

interface FontPack {
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
  boldItalic: PDFFont;
}

interface FontBundle {
  body: FontPack;
  heading: FontPack;
  mono: { regular: PDFFont; bold: PDFFont };
}

interface InlineRun {
  text: string;
  bold: boolean;
  italic: boolean;
  mono: boolean;
  isLink?: boolean;
  color?: RgbColor;
}

interface WrappedRunLine {
  runs: InlineRun[];
  width: number;
  isParagraphEnd: boolean;
}

interface Palette {
  ink: RgbColor;
  muted: RgbColor;
  heading: RgbColor;
  accent: RgbColor;
  accentSoft: RgbColor;
  accentBorder: RgbColor;
  calloutBg: RgbColor;
  codeBg: RgbColor;
  tableHeaderBg: RgbColor;
  tableHeaderText: RgbColor;
  tableZebraBg: RgbColor;
  rule: RgbColor;
  ruleStrong: RgbColor;
  link: RgbColor;
}

const SANS_PALETTE: Palette = {
  ink: { r: 0.08, g: 0.11, b: 0.16 },
  muted: { r: 0.35, g: 0.41, b: 0.50 },
  heading: { r: 0.07, g: 0.14, b: 0.32 },
  accent: { r: 0.24, g: 0.27, b: 0.72 },
  accentSoft: { r: 0.93, g: 0.95, b: 1.0 },
  accentBorder: { r: 0.31, g: 0.27, b: 0.90 },
  calloutBg: { r: 0.96, g: 0.97, b: 1.0 },
  codeBg: { r: 0.96, g: 0.97, b: 0.98 },
  tableHeaderBg: { r: 0.93, g: 0.95, b: 0.99 },
  tableHeaderText: { r: 0.08, g: 0.14, b: 0.30 },
  tableZebraBg: { r: 0.98, g: 0.985, b: 0.995 },
  rule: { r: 0.82, g: 0.85, b: 0.90 },
  ruleStrong: { r: 0.20, g: 0.25, b: 0.33 },
  link: { r: 0.15, g: 0.39, b: 0.92 }
};

const SERIF_PALETTE: Palette = {
  ink: { r: 0.10, g: 0.11, b: 0.14 },
  muted: { r: 0.38, g: 0.42, b: 0.48 },
  heading: { r: 0.09, g: 0.16, b: 0.27 },
  accent: { r: 0.12, g: 0.25, b: 0.49 },
  accentSoft: { r: 0.95, g: 0.96, b: 0.98 },
  accentBorder: { r: 0.15, g: 0.31, b: 0.58 },
  calloutBg: { r: 0.97, g: 0.975, b: 0.99 },
  codeBg: { r: 0.96, g: 0.965, b: 0.975 },
  tableHeaderBg: { r: 0.94, g: 0.95, b: 0.97 },
  tableHeaderText: { r: 0.09, g: 0.15, b: 0.25 },
  tableZebraBg: { r: 0.985, g: 0.988, b: 0.994 },
  rule: { r: 0.80, g: 0.83, b: 0.88 },
  ruleStrong: { r: 0.15, g: 0.19, b: 0.26 },
  link: { r: 0.14, g: 0.32, b: 0.65 }
};

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN_X = 50;
const MARGIN_TOP = 54;
const MARGIN_BOTTOM = 52;
const CONTENT_W = A4_WIDTH - MARGIN_X * 2;
const MAX_CONTENT_TOP_Y = A4_HEIGHT - MARGIN_BOTTOM;

@Injectable({
  providedIn: 'root'
})
export class EditorialPdfBuilderService {
  private fontBufferCache = new Map<string, ArrayBuffer>();

  private async loadFontBuffer(path: string): Promise<ArrayBuffer> {
    if (this.fontBufferCache.has(path)) {
      return this.fontBufferCache.get(path)!;
    }
    const response = await fetch(path);
    if (!response.ok) {
      throw new Error(`Không thể tải font nhúng ${path} (HTTP ${response.status})`);
    }
    const buf = await response.arrayBuffer();
    this.fontBufferCache.set(path, buf);
    return buf;
  }

  private async loadFontBundle(pdfDoc: PDFDocument, preset: EditorialPdfPreset): Promise<FontBundle> {
    const fontkitModule = await import('@pdf-lib/fontkit');
    const fontkit = (fontkitModule.default || fontkitModule) as unknown as Parameters<typeof pdfDoc.registerFontkit>[0];
    pdfDoc.registerFontkit(fontkit);
    const [
      sansReg,
      sansBold,
      sansItalic,
      sansBoldItalic,
      serifReg,
      serifBold,
      serifItalic,
      serifBoldItalic,
      monoReg,
      monoBold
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

    const sansPack: FontPack = {
      regular: await pdfDoc.embedFont(sansReg),
      bold: await pdfDoc.embedFont(sansBold),
      italic: await pdfDoc.embedFont(sansItalic),
      boldItalic: await pdfDoc.embedFont(sansBoldItalic)
    };
    const serifPack: FontPack = {
      regular: await pdfDoc.embedFont(serifReg),
      bold: await pdfDoc.embedFont(serifBold),
      italic: await pdfDoc.embedFont(serifItalic),
      boldItalic: await pdfDoc.embedFont(serifBoldItalic)
    };
    const monoPack = {
      regular: await pdfDoc.embedFont(monoReg),
      bold: await pdfDoc.embedFont(monoBold)
    };

    return {
      body: preset === 'editorial_serif' ? serifPack : sansPack,
      heading: preset === 'editorial_serif' ? serifPack : sansPack,
      mono: monoPack
    };
  }

  public sanitizePdfText(text: string): string {
    const cleaned = (text || '')
      .normalize('NFC')
      .replace(/\uFB00/g, 'ff')
      .replace(/\uFB01/g, 'fi')
      .replace(/\uFB02/g, 'fl')
      .replace(/\uFB03/g, 'ffi')
      .replace(/\uFB04/g, 'ffl')
      .replace(/\u00A0/g, ' ')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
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
    page: PDFPage,
    text: string,
    x: number,
    y: number,
    size: number,
    font: PDFFont,
    color: RgbColor
  ) {
    if (!text) return;
    const pdfColor = rgb(color.r, color.g, color.b);
    try {
      page.drawText(text, { x, y, size, font, color: pdfColor });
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
        page.drawText(fallback, { x, y, size, font, color: pdfColor });
      } catch {
        // Ignore unrenderable glyph sequence safely
      }
    }
  }

  private pickFont(bundle: FontBundle, role: 'body' | 'heading', run: { bold: boolean; italic: boolean; mono: boolean }): PDFFont {
    if (run.mono) {
      return run.bold ? bundle.mono.bold : bundle.mono.regular;
    }
    const pack = role === 'heading' ? bundle.heading : bundle.body;
    if (run.bold && run.italic) return pack.boldItalic;
    if (run.bold) return pack.bold;
    if (run.italic) return pack.italic;
    return pack.regular;
  }

  private parseColorCss(raw: string | null | undefined): RgbColor | undefined {
    if (!raw) return undefined;
    const trimmed = raw.trim();
    const hexMatch = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hexMatch) {
      let hex = hexMatch[1];
      if (hex.length === 3) {
        hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
      }
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      return { r, g, b };
    }
    const rgbMatch = trimmed.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (rgbMatch) {
      return {
        r: Math.max(0, Math.min(255, Number(rgbMatch[1]))) / 255,
        g: Math.max(0, Math.min(255, Number(rgbMatch[2]))) / 255,
        b: Math.max(0, Math.min(255, Number(rgbMatch[3]))) / 255
      };
    }
    return undefined;
  }

  private extractInlineRuns(node: Node, inherited: { bold: boolean; italic: boolean; mono: boolean; isLink?: boolean; color?: RgbColor } = { bold: false, italic: false, mono: false }): InlineRun[] {
    if (node.nodeType === 3) {
      const raw = this.sanitizePdfText(node.textContent || '').replace(/[ \t\r\n]+/g, ' ');
      if (!raw) return [];
      return [{ text: raw, ...inherited }];
    }
    if (node.nodeType !== 1) return [];
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'svg' || tag === 'button') {
      return [];
    }
    if (tag === 'br') {
      return [{ text: '\n', ...inherited }];
    }

    const styleAttr = el.getAttribute('style') || '';
    const colorMatch = styleAttr.match(/(?:^|;)\s*color\s*:\s*([^;]+)/i);
    const parsedColor = colorMatch ? this.parseColorCss(colorMatch[1]) : undefined;
    const isBoldTag = tag === 'strong' || tag === 'b' || /font-weight\s*:\s*(?:bold|[6-9]\d\d)/i.test(styleAttr);
    const isItalicTag = tag === 'em' || tag === 'i' || /font-style\s*:\s*italic/i.test(styleAttr);
    const isMonoTag = tag === 'code' || tag === 'kbd' || tag === 'samp';

    const nextInherited = {
      bold: inherited.bold || isBoldTag,
      italic: inherited.italic || isItalicTag,
      mono: inherited.mono || isMonoTag,
      isLink: inherited.isLink || tag === 'a',
      color: parsedColor || inherited.color
    };

    const out: InlineRun[] = [];
    for (const child of Array.from(el.childNodes)) {
      out.push(...this.extractInlineRuns(child, nextInherited));
    }
    return out;
  }

  private normalizeInlineRuns(runs: InlineRun[]): InlineRun[] {
    const merged: InlineRun[] = [];
    for (const run of runs) {
      if (!run.text) continue;
      const last = merged[merged.length - 1];
      if (
        last &&
        last.text !== '\n' &&
        run.text !== '\n' &&
        last.bold === run.bold &&
        last.italic === run.italic &&
        last.mono === run.mono &&
        last.isLink === run.isLink &&
        last.color?.r === run.color?.r &&
        last.color?.g === run.color?.g &&
        last.color?.b === run.color?.b
      ) {
        last.text += run.text;
      } else {
        merged.push({ ...run });
      }
    }

    // Trim leading/trailing spaces of entire sequence cleanly
    if (merged.length > 0) {
      merged[0].text = merged[0].text.replace(/^\s+/, '');
      merged[merged.length - 1].text = merged[merged.length - 1].text.replace(/\s+$/, '');
    }
    return merged.filter(r => r.text.length > 0);
  }

  private wrapInlineRuns(
    runs: InlineRun[],
    maxWidth: number,
    fontSize: number,
    bundle: FontBundle,
    role: 'body' | 'heading'
  ): WrappedRunLine[] {
    const normalized = this.normalizeInlineRuns(runs);
    if (!normalized.length || maxWidth <= 8) return [];

    // Split into paragraphs on explicit '\n'
    const paragraphs: InlineRun[][] = [[]];
    for (const r of normalized) {
      if (r.text.includes('\n')) {
        const parts = r.text.split('\n');
        parts.forEach((p, idx) => {
          if (p) paragraphs[paragraphs.length - 1].push({ ...r, text: p });
          if (idx < parts.length - 1) paragraphs.push([]);
        });
      } else {
        paragraphs[paragraphs.length - 1].push(r);
      }
    }

    const allLines: WrappedRunLine[] = [];

    for (const paraRuns of paragraphs) {
      const wordTokens: InlineRun[] = [];
      for (const r of paraRuns) {
        const parts = r.text.split(/(\s+)/);
        for (const p of parts) {
          if (!p) continue;
          if (/^\s+$/.test(p)) {
            wordTokens.push({ ...r, text: ' ' });
          } else {
            wordTokens.push({ ...r, text: p });
          }
        }
      }

      if (!wordTokens.length) continue;

      let currentRuns: InlineRun[] = [];
      let currentWidth = 0;

      const flushLine = (isEnd: boolean) => {
        while (currentRuns.length > 0 && /^\s+$/.test(currentRuns[currentRuns.length - 1].text)) {
          const removed = currentRuns.pop()!;
          const f = this.pickFont(bundle, role, removed);
          currentWidth -= this.safeMeasureWidth(f, removed.text, fontSize);
        }
        if (currentRuns.length > 0) {
          allLines.push({
            runs: currentRuns,
            width: Math.max(0, currentWidth),
            isParagraphEnd: isEnd
          });
        }
        currentRuns = [];
        currentWidth = 0;
      };

      for (const tok of wordTokens) {
        const f = this.pickFont(bundle, role, tok);
        if (tok.text === ' ') {
          if (currentRuns.length === 0) continue;
          const prev = currentRuns[currentRuns.length - 1];
          if (prev.text === ' ') continue;
          const sw = this.safeMeasureWidth(f, ' ', fontSize);
          currentRuns.push(tok);
          currentWidth += sw;
          continue;
        }

        const w = this.safeMeasureWidth(f, tok.text, fontSize);
        if (currentWidth + w <= maxWidth || currentRuns.length === 0) {
          if (w <= maxWidth) {
            currentRuns.push(tok);
            currentWidth += w;
          } else {
            // Hard break long token/URL across lines safely
            let seg = '';
            let segW = 0;
            for (const ch of tok.text) {
              const cw = this.safeMeasureWidth(f, ch, fontSize);
              if (seg && segW + cw > maxWidth) {
                if (currentRuns.length > 0) flushLine(false);
                currentRuns.push({ ...tok, text: seg });
                currentWidth = segW;
                flushLine(false);
                seg = ch;
                segW = cw;
              } else {
                seg += ch;
                segW += cw;
              }
            }
            if (seg) {
              if (currentWidth + segW > maxWidth && currentRuns.length > 0) {
                flushLine(false);
              }
              currentRuns.push({ ...tok, text: seg });
              currentWidth += segW;
            }
          }
        } else {
          flushLine(false);
          currentRuns.push(tok);
          currentWidth = w;
        }
      }
      flushLine(true);
    }

    return allLines;
  }

  private drawWrappedLines(
    page: PDFPage,
    lines: WrappedRunLine[],
    startX: number,
    startTopY: number,
    maxWidth: number,
    fontSize: number,
    leading: number,
    bundle: FontBundle,
    role: 'body' | 'heading',
    defaultColor: RgbColor,
    palette: Palette,
    alignment: 'left' | 'center' | 'right' | 'justify' = 'left',
    hangingIndentPt = 0
  ) {
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const topY = startTopY + idx * leading;
      const baselineY = A4_HEIGHT - (topY + fontSize * 0.85);
      const indent = idx > 0 ? hangingIndentPt : 0;
      const availW = Math.max(20, maxWidth - indent);

      let drawX = startX + indent;
      if (alignment === 'center') {
        drawX = startX + Math.max(0, (maxWidth - line.width) / 2);
      } else if (alignment === 'right') {
        drawX = startX + Math.max(0, maxWidth - line.width);
      }

      const spaceRuns = line.runs.filter(r => r.text === ' ');
      const extraSpaceTotal = availW - line.width;
      const shouldJustify =
        alignment === 'justify' &&
        !line.isParagraphEnd &&
        idx < lines.length - 1 &&
        spaceRuns.length >= 4 &&
        extraSpaceTotal > 0 &&
        extraSpaceTotal / spaceRuns.length <= fontSize * 0.36;
      const extraPerGap = shouldJustify ? extraSpaceTotal / spaceRuns.length : 0;

      let cursorX = drawX;
      for (const r of line.runs) {
        const f = this.pickFont(bundle, role, r);
        if (r.text === ' ') {
          cursorX += this.safeMeasureWidth(f, ' ', fontSize) + extraPerGap;
        } else {
          const color = r.color || (r.isLink ? palette.link : defaultColor);
          this.safeDrawText(page, r.text, cursorX, baselineY, fontSize, f, color);
          cursorX += this.safeMeasureWidth(f, r.text, fontSize);
        }
      }
    }
  }

  private drawHorizontalRule(page: PDFPage, x1: number, x2: number, topY: number, thickness: number, color: RgbColor) {
    const y = A4_HEIGHT - topY;
    page.drawLine({
      start: { x: x1, y },
      end: { x: x2, y },
      thickness,
      color: rgb(color.r, color.g, color.b)
    });
  }

  private async embedImageDataUrl(pdfDoc: PDFDocument, src: string, imageCache: Map<string, PDFImage | null>): Promise<PDFImage | null> {
    if (!src || !src.startsWith('data:image/')) return null;
    if (imageCache.has(src)) return imageCache.get(src)!;

    try {
      const mimeMatch = src.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
      if (!mimeMatch) {
        imageCache.set(src, null);
        return null;
      }
      const mime = mimeMatch[1].toLowerCase();
      const base64 = mimeMatch[2];
      const decodeBase64 = (b64: string): Uint8Array => {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) {
          bytes[i] = bin.charCodeAt(i);
        }
        return bytes;
      };

      if (mime === 'image/png') {
        const embedded = await pdfDoc.embedPng(decodeBase64(base64));
        imageCache.set(src, embedded);
        return embedded;
      }
      if (mime === 'image/jpeg' || mime === 'image/jpg') {
        const embedded = await pdfDoc.embedJpg(decodeBase64(base64));
        imageCache.set(src, embedded);
        return embedded;
      }

      // Convert webp / gif / svg+xml via browser Image + Canvas if available
      if (typeof Image !== 'undefined' && typeof document !== 'undefined') {
        const pngDataUrl = await new Promise<string | null>(resolve => {
          const img = new Image();
          img.onload = () => {
            try {
              const canvas = document.createElement('canvas');
              canvas.width = Math.max(1, img.naturalWidth || img.width || 600);
              canvas.height = Math.max(1, img.naturalHeight || img.height || 400);
              const ctx = canvas.getContext('2d');
              if (!ctx) {
                resolve(null);
                return;
              }
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.drawImage(img, 0, 0);
              resolve(canvas.toDataURL('image/png'));
            } catch {
              resolve(null);
            }
          };
          img.onerror = () => resolve(null);
          img.src = src;
        });

        if (pngDataUrl && pngDataUrl.startsWith('data:image/png;base64,')) {
          const pngB64 = pngDataUrl.split(',')[1] || '';
          const embedded = await pdfDoc.embedPng(decodeBase64(pngB64));
          imageCache.set(src, embedded);
          return embedded;
        }
      }
    } catch {
      // Skip malformed image gracefully
    }
    imageCache.set(src, null);
    return null;
  }

  private cleanHtmlDocument(rawHtml: string, fallbackTitle?: string): { root: Element; title: string } {
    const parser = new DOMParser();
    const doc = parser.parseFromString(rawHtml, 'text/html');

    const titleFromHtml =
      doc.querySelector('.pdf-doc-header h1, header h1, h1')?.textContent?.trim() ||
      doc.querySelector('title')?.textContent?.trim() ||
      fallbackTitle ||
      'Tài liệu biên tập';

    const selectorsToRemove = [
      '#doc-lightbox',
      '#doc-reader-bar',
      '#doc-toc-drawer',
      '#doc-masthead-bar',
      'script',
      'style',
      'noscript',
      'button',
      '.doc-reader-chrome'
    ];
    for (const sel of selectorsToRemove) {
      doc.querySelectorAll(sel).forEach(n => n.remove());
    }

    const container =
      doc.querySelector('#doc-shell, .doc-shell, main, article, .page-container') ||
      doc.body;

    return {
      root: container,
      title: this.sanitizePdfText(titleFromHtml)
    };
  }

  private isCalloutElement(el: Element): boolean {
    const cls = (el.getAttribute('class') || '').toLowerCase();
    return (
      /\b(abstract-box|key-takeaways|info-card|callout-box|doc-executive-summary|summary-box|highlight-box)\b/.test(cls) ||
      el.id === 'doc-executive-summary-card'
    );
  }

  private isTwoColElement(el: Element): boolean {
    const cls = (el.getAttribute('class') || '').toLowerCase();
    return /\b(pdf-editorial-2col|grid-2col|flex-columns|bilingual-block)\b/.test(cls);
  }

  private isBibContainer(el: Element): boolean {
    const cls = (el.getAttribute('class') || '').toLowerCase();
    return /\b(bibliography-specialized|bibliography|references-list)\b/.test(cls);
  }

  async buildEditorialPdfFromHtml(
    html: string,
    options: EditorialPdfBuildOptions = {}
  ): Promise<EditorialPdfBuildResult> {
    const preset: EditorialPdfPreset = options.preset || 'editorial_sans';
    const palette = preset === 'editorial_serif' ? SERIF_PALETTE : SANS_PALETTE;
    const onProgress = options.onProgress;

    onProgress?.('Đang khởi tạo tài liệu PDF A4 & nạp font Unicode đầy đủ...');
    const pdfDoc = await PDFDocument.create();
    const bundle = await this.loadFontBundle(pdfDoc, preset);
    const { root, title } = this.cleanHtmlDocument(html, options.title);
    const docTitle = (options.title || title || 'Tài liệu biên tập').trim();
    pdfDoc.setTitle(this.sanitizePdfText(docTitle));
    pdfDoc.setProducer('Sila AI Editorial PDF Engine');

    const imageCache = new Map<string, PDFImage | null>();

    let page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
    let cursorTopY = MARGIN_TOP;

    const newPage = () => {
      page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
      cursorTopY = MARGIN_TOP;
      return page;
    };

    const ensureSpace = (neededHeight: number) => {
      if (cursorTopY + neededHeight > MAX_CONTENT_TOP_Y && cursorTopY > MARGIN_TOP + 8) {
        newPage();
      }
    };

    const renderTextBlock = (
      runs: InlineRun[],
      x: number,
      width: number,
      fontSize: number,
      leading: number,
      role: 'body' | 'heading',
      color: RgbColor,
      alignment: 'left' | 'center' | 'right' | 'justify',
      spaceBefore: number,
      spaceAfter: number,
      hangingIndentPt = 0,
      keepTogetherMinLines = 2
    ) => {
      const lines = this.wrapInlineRuns(runs, width, fontSize, bundle, role);
      if (!lines.length) return;

      if (cursorTopY > MARGIN_TOP + 4) {
        cursorTopY += spaceBefore;
      }

      const minLinesHeight = Math.min(lines.length, keepTogetherMinLines) * leading;
      if (cursorTopY + minLinesHeight > MAX_CONTENT_TOP_Y && cursorTopY > MARGIN_TOP + 8) {
        newPage();
      }

      // Draw line by line cleanly across pages if paragraph spans page boundary
      let idx = 0;
      while (idx < lines.length) {
        const availLines = Math.max(1, Math.floor((MAX_CONTENT_TOP_Y - cursorTopY) / leading));
        const sliceCount = Math.min(lines.length - idx, availLines);
        const chunk = lines.slice(idx, idx + sliceCount);

        this.drawWrappedLines(
          page,
          chunk,
          x,
          cursorTopY,
          width,
          fontSize,
          leading,
          bundle,
          role,
          color,
          palette,
          alignment,
          hangingIndentPt
        );
        cursorTopY += chunk.length * leading;
        idx += chunk.length;

        if (idx < lines.length) {
          newPage();
        }
      }

      cursorTopY += spaceAfter;
    };

    const renderList = (
      listEl: Element,
      ordered: boolean,
      x: number,
      width: number,
      inBib = false
    ) => {
      const items = Array.from(listEl.children).filter(c => c.tagName.toLowerCase() === 'li');
      const fontSize = inBib ? 9.2 : 10.3;
      const leading = inBib ? 13.8 : 15.2;
      const indent = 16;

      items.forEach((li, index) => {
        const marker = ordered ? `${index + 1}. ` : '• ';
        const liRuns = this.extractInlineRuns(li, { bold: false, italic: false, mono: false });
        const prefixedRuns: InlineRun[] = [{ text: marker, bold: ordered, italic: false, mono: false, color: palette.accent }, ...liRuns];
        renderTextBlock(
          prefixedRuns,
          x,
          width,
          fontSize,
          leading,
          'body',
          palette.ink,
          inBib ? 'left' : 'left',
          index === 0 ? 2 : 0,
          inBib ? 5 : 4,
          indent,
          2
        );
      });
      cursorTopY += 4;
    };

    const renderFigure = async (figEl: Element, x: number, width: number) => {
      const imgEl = figEl.tagName.toLowerCase() === 'img' ? figEl : figEl.querySelector('img');
      const captionEl = figEl.tagName.toLowerCase() === 'figure' ? figEl.querySelector('figcaption') : null;
      const src = imgEl?.getAttribute('src') || '';
      const embedded = src ? await this.embedImageDataUrl(pdfDoc, src, imageCache) : null;
      const captionText = this.sanitizePdfText(captionEl?.textContent?.trim() || '');
      const captionRuns: InlineRun[] = captionText
        ? [{ text: captionText, bold: false, italic: true, mono: false, color: palette.muted }]
        : [];
      const captionLines = captionRuns.length
        ? this.wrapInlineRuns(captionRuns, width, 9.0, bundle, 'body')
        : [];
      const captionH = captionLines.length ? captionLines.length * 13 + 6 : 0;

      if (embedded) {
        const dims = embedded.scale(1);
        const maxImgW = width;
        const maxImgH = Math.min(370, MAX_CONTENT_TOP_Y - MARGIN_TOP - captionH - 22);
        const scale = Math.min(maxImgW / Math.max(1, dims.width), maxImgH / Math.max(1, dims.height), 1);
        const drawW = dims.width * scale;
        const drawH = dims.height * scale;
        const totalNeed = drawH + captionH + 18;

        ensureSpace(totalNeed);

        const drawX = x + (width - drawW) / 2;
        const imgBottomY = A4_HEIGHT - (cursorTopY + drawH);

        page.drawRectangle({
          x: drawX - 2,
          y: imgBottomY - 2,
          width: drawW + 4,
          height: drawH + 4,
          borderColor: rgb(palette.rule.r, palette.rule.g, palette.rule.b),
          borderWidth: 0.6
        });
        page.drawImage(embedded, {
          x: drawX,
          y: imgBottomY,
          width: drawW,
          height: drawH
        });

        cursorTopY += drawH + 8;

        if (captionLines.length > 0) {
          this.drawWrappedLines(
            page,
            captionLines,
            x,
            cursorTopY,
            width,
            9.0,
            13,
            bundle,
            'body',
            palette.muted,
            palette,
            'center'
          );
          cursorTopY += captionLines.length * 13 + 8;
        } else {
          cursorTopY += 8;
        }
      } else if (captionLines.length > 0) {
        renderTextBlock(captionRuns, x, width, 9.0, 13, 'body', palette.muted, 'left', 4, 8);
      }
    };

    const renderTable = (tableEl: Element, x: number, width: number, captionText?: string) => {
      const theadRows = Array.from(tableEl.querySelectorAll('thead > tr'));
      let bodyRows = Array.from(tableEl.querySelectorAll('tbody > tr'));
      if (bodyRows.length === 0) {
        const allTr = Array.from(tableEl.querySelectorAll('tr'));
        if (theadRows.length === 0 && allTr.length > 0 && allTr[0].querySelector('th')) {
          theadRows.push(allTr[0]);
          bodyRows = allTr.slice(1);
        } else {
          bodyRows = allTr.filter(r => !theadRows.includes(r));
        }
      }
      if (theadRows.length === 0 && bodyRows.length === 0) return;

      const extractRowCells = (tr: Element): { runs: InlineRun[]; isHeader: boolean; isNumeric: boolean }[] =>
        Array.from(tr.children)
          .filter(c => c.tagName.toLowerCase() === 'th' || c.tagName.toLowerCase() === 'td')
          .map(cell => {
            const isHeader = cell.tagName.toLowerCase() === 'th';
            const runs = this.extractInlineRuns(cell, {
              bold: isHeader,
              italic: false,
              mono: false
            });
            const plain = runs.map(r => r.text).join('').trim();
            const isNumeric = !isHeader && (/^[\d.,+\-–/%()<>=±:\s]+$/.test(plain) || /^\d+(?:\.\d+)?\s*%$/.test(plain));
            return { runs, isHeader, isNumeric };
          });

      const parsedHeaders = theadRows.map(extractRowCells).filter(r => r.length > 0);
      const parsedBody = bodyRows.map(extractRowCells).filter(r => r.length > 0);
      const colCount = Math.max(
        1,
        ...parsedHeaders.map(r => r.length),
        ...parsedBody.map(r => r.length)
      );

      // Compute smart proportional widths weighted by content length
      const colScores = new Array<number>(colCount).fill(8);
      const allParsedRows = [...parsedHeaders, ...parsedBody.slice(0, 25)];
      for (const row of allParsedRows) {
        row.forEach((cell, cIdx) => {
          if (cIdx < colCount) {
            const len = cell.runs.map(r => r.text).join('').trim().length;
            colScores[cIdx] = Math.max(colScores[cIdx], Math.min(54, Math.sqrt(Math.max(4, len)) * 4.5));
          }
        });
      }

      const minColW = Math.min(48, (width / colCount) * 0.72);
      const scoreSum = colScores.reduce((a, b) => a + b, 0) || colCount;
      let colWidths = colScores.map(s => Math.max(minColW, (s / scoreSum) * width));
      const rawSum = colWidths.reduce((a, b) => a + b, 0);
      colWidths = colWidths.map(w => (w / rawSum) * width);

      const fontSize = colCount >= 6 ? 8.0 : (colCount >= 4 ? 8.6 : 9.2);
      const leading = fontSize * 1.38;
      const cellPadX = colCount >= 6 ? 4 : 6;
      const cellPadY = 5;

      const measureRowLayout = (row: { runs: InlineRun[]; isHeader: boolean; isNumeric: boolean }[]) => {
        const cellWrapped = colWidths.map((cw, cIdx) => {
          const cell = row[cIdx];
          if (!cell) return [] as WrappedRunLine[];
          return this.wrapInlineRuns(cell.runs, Math.max(16, cw - cellPadX * 2), fontSize, bundle, 'body');
        });
        const maxLines = Math.max(1, ...cellWrapped.map(w => w.length));
        const rowHeight = maxLines * leading + cellPadY * 2;
        return { cellWrapped, rowHeight };
      };

      const headerLayouts = parsedHeaders.map(r => ({ cells: r, ...measureRowLayout(r) }));
      const bodyLayouts = parsedBody.map(r => ({ cells: r, ...measureRowLayout(r) }));

      const tableCaptionText = this.sanitizePdfText(
        captionText || tableEl.querySelector('caption')?.textContent?.trim() || ''
      );
      const headerTotalH = headerLayouts.reduce((s, r) => s + r.rowHeight, 0);
      const firstRowH = bodyLayouts[0]?.rowHeight || 0;

      // Render caption if present, kept with table start
      let captionLines: WrappedRunLine[] = [];
      if (tableCaptionText) {
        captionLines = this.wrapInlineRuns(
          [{ text: tableCaptionText, bold: true, italic: false, mono: false, color: palette.heading }],
          width,
          9.5,
          bundle,
          'heading'
        );
      }
      const captionH = captionLines.length ? captionLines.length * 13.5 + 4 : 0;

      ensureSpace(captionH + headerTotalH + firstRowH + 14);

      if (captionLines.length > 0) {
        this.drawWrappedLines(
          page,
          captionLines,
          x,
          cursorTopY + 2,
          width,
          9.5,
          13.5,
          bundle,
          'heading',
          palette.heading,
          palette,
          'left'
        );
        cursorTopY += captionLines.length * 13.5 + 6;
      }

      const drawHeaderGroup = () => {
        if (!headerLayouts.length) return;
        this.drawHorizontalRule(page, x, x + width, cursorTopY, 1.2, palette.ruleStrong);
        for (const hRow of headerLayouts) {
          const rectBottomY = A4_HEIGHT - (cursorTopY + hRow.rowHeight);
          page.drawRectangle({
            x,
            y: rectBottomY,
            width,
            height: hRow.rowHeight,
            color: rgb(palette.tableHeaderBg.r, palette.tableHeaderBg.g, palette.tableHeaderBg.b)
          });
          let colX = x;
          colWidths.forEach((cw, cIdx) => {
            const lines = hRow.cellWrapped[cIdx] || [];
            if (lines.length > 0) {
              this.drawWrappedLines(
                page,
                lines,
                colX + cellPadX,
                cursorTopY + cellPadY,
                Math.max(16, cw - cellPadX * 2),
                fontSize,
                leading,
                bundle,
                'body',
                palette.tableHeaderText,
                palette,
                'left'
              );
            }
            colX += cw;
          });
          cursorTopY += hRow.rowHeight;
        }
        this.drawHorizontalRule(page, x, x + width, cursorTopY, 0.85, palette.ruleStrong);
      };

      drawHeaderGroup();
      if (!headerLayouts.length) {
        this.drawHorizontalRule(page, x, x + width, cursorTopY, 1.0, palette.ruleStrong);
      }

      bodyLayouts.forEach((bRow, rowIdx) => {
        if (cursorTopY + bRow.rowHeight > MAX_CONTENT_TOP_Y - 6 && cursorTopY > MARGIN_TOP + 8) {
          this.drawHorizontalRule(page, x, x + width, cursorTopY, 0.7, palette.rule);
          newPage();
          drawHeaderGroup();
        }
        if (rowIdx % 2 === 1) {
          const rectBottomY = A4_HEIGHT - (cursorTopY + bRow.rowHeight);
          page.drawRectangle({
            x,
            y: rectBottomY,
            width,
            height: bRow.rowHeight,
            color: rgb(palette.tableZebraBg.r, palette.tableZebraBg.g, palette.tableZebraBg.b)
          });
        }
        let colX = x;
        colWidths.forEach((cw, cIdx) => {
          const lines = bRow.cellWrapped[cIdx] || [];
          const cellMeta = bRow.cells[cIdx];
          if (lines.length > 0) {
            this.drawWrappedLines(
              page,
              lines,
              colX + cellPadX,
              cursorTopY + cellPadY,
              Math.max(16, cw - cellPadX * 2),
              fontSize,
              leading,
              bundle,
              'body',
              palette.ink,
              palette,
              cellMeta?.isNumeric ? 'right' : 'left'
            );
          }
          colX += cw;
        });
        cursorTopY += bRow.rowHeight;
        if (rowIdx < bodyLayouts.length - 1) {
          this.drawHorizontalRule(page, x, x + width, cursorTopY, 0.45, palette.rule);
        }
      });

      this.drawHorizontalRule(page, x, x + width, cursorTopY, 1.0, palette.ruleStrong);
      cursorTopY += 12;
    };

    const measureCalloutInnerHeight = (calloutEl: Element, innerW: number): number => {
      let total = 0;
      const children = Array.from(calloutEl.children);
      const list = children.length ? children : [calloutEl];
      for (const child of list) {
        const tag = child.tagName.toLowerCase();
        const runs = this.extractInlineRuns(child);
        if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
          const lines = this.wrapInlineRuns(runs, innerW, 11.2, bundle, 'heading');
          total += lines.length * 16 + 6;
        } else if (tag === 'ul' || tag === 'ol') {
          const lis = Array.from(child.children).filter(c => c.tagName.toLowerCase() === 'li');
          for (const li of lis) {
            const liRuns = [{ text: '• ', bold: false, italic: false, mono: false }, ...this.extractInlineRuns(li)];
            const lines = this.wrapInlineRuns(liRuns, innerW, 9.8, bundle, 'body');
            total += lines.length * 14.2 + 4;
          }
        } else {
          const lines = this.wrapInlineRuns(runs, innerW, 9.8, bundle, 'body');
          total += lines.length * 14.2 + 5;
        }
      }
      return total;
    };

    const renderCallout = async (calloutEl: Element, x: number, width: number) => {
      const padX = 14;
      const padY = 11;
      const innerW = Math.max(60, width - padX * 2);
      const innerH = measureCalloutInnerHeight(calloutEl, innerW);
      const maxSinglePageH = MAX_CONTENT_TOP_Y - MARGIN_TOP - 16;

      if (innerH <= 0) return;

      // If whole card fits comfortably on one page, push it together cleanly so no split border
      if (innerH + padY * 2 <= maxSinglePageH) {
        ensureSpace(innerH + padY * 2 + 8);
        const boxTopY = cursorTopY;
        const boxHeight = innerH + padY * 2;
        const boxBottomY = A4_HEIGHT - (boxTopY + boxHeight);

        page.drawRectangle({
          x,
          y: boxBottomY,
          width,
          height: boxHeight,
          color: rgb(palette.calloutBg.r, palette.calloutBg.g, palette.calloutBg.b),
          borderColor: rgb(palette.rule.r, palette.rule.g, palette.rule.b),
          borderWidth: 0.6
        });
        page.drawRectangle({
          x,
          y: boxBottomY,
          width: 3.5,
          height: boxHeight,
          color: rgb(palette.accentBorder.r, palette.accentBorder.g, palette.accentBorder.b)
        });

        cursorTopY += padY;
        const children = Array.from(calloutEl.children);
        const nodes = children.length ? children : [calloutEl];
        for (const child of nodes) {
          const tag = child.tagName.toLowerCase();
          if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
            const runs = this.extractInlineRuns(child, { bold: true, italic: false, mono: false, color: palette.heading });
            const lines = this.wrapInlineRuns(runs, innerW, 11.2, bundle, 'heading');
            this.drawWrappedLines(page, lines, x + padX, cursorTopY, innerW, 11.2, 16, bundle, 'heading', palette.heading, palette, 'left');
            cursorTopY += lines.length * 16 + 6;
          } else if (tag === 'ul' || tag === 'ol') {
            const ordered = tag === 'ol';
            const lis = Array.from(child.children).filter(c => c.tagName.toLowerCase() === 'li');
            lis.forEach((li, i) => {
              const marker = ordered ? `${i + 1}. ` : '• ';
              const runs: InlineRun[] = [
                { text: marker, bold: ordered, italic: false, mono: false, color: palette.accent },
                ...this.extractInlineRuns(li)
              ];
              const lines = this.wrapInlineRuns(runs, innerW, 9.8, bundle, 'body');
              this.drawWrappedLines(page, lines, x + padX, cursorTopY, innerW, 9.8, 14.2, bundle, 'body', palette.ink, palette, 'left', 14);
              cursorTopY += lines.length * 14.2 + 4;
            });
          } else {
            const runs = this.extractInlineRuns(child);
            const lines = this.wrapInlineRuns(runs, innerW, 9.8, bundle, 'body');
            this.drawWrappedLines(page, lines, x + padX, cursorTopY, innerW, 9.8, 14.2, bundle, 'body', palette.ink, palette, 'left');
            cursorTopY += lines.length * 14.2 + 5;
          }
        }
        cursorTopY = boxTopY + boxHeight + 10;
        return;
      }

      // Ultra-long callout -> stream children sequentially without losing content
      const children = Array.from(calloutEl.children);
      for (const child of children) {
        await processElement(child, x + 8, width - 12);
      }
    };

    const renderDocHeader = (headerEl: Element) => {
      const metaEl = headerEl.querySelector('.pdf-meta-line');
      const h1El = headerEl.querySelector('h1');
      const leadEl = headerEl.querySelector('.pdf-lead-deck, p');

      if (metaEl?.textContent?.trim()) {
        renderTextBlock(
          [{ text: this.sanitizePdfText(metaEl.textContent.trim().toUpperCase()), bold: true, italic: false, mono: false, color: palette.accent }],
          MARGIN_X,
          CONTENT_W,
          8.5,
          12,
          'heading',
          palette.accent,
          'left',
          0,
          6
        );
      }
      if (h1El?.textContent?.trim()) {
        renderTextBlock(
          this.extractInlineRuns(h1El, { bold: true, italic: false, mono: false, color: palette.heading }),
          MARGIN_X,
          CONTENT_W,
          19.5,
          25,
          'heading',
          palette.heading,
          'left',
          0,
          8
        );
      }
      if (leadEl && leadEl !== metaEl && leadEl.textContent?.trim()) {
        renderTextBlock(
          this.extractInlineRuns(leadEl, { bold: false, italic: false, mono: false, color: palette.muted }),
          MARGIN_X,
          CONTENT_W,
          11.0,
          16.5,
          'body',
          palette.muted,
          'left',
          0,
          10
        );
      }
      this.drawHorizontalRule(page, MARGIN_X, MARGIN_X + CONTENT_W, cursorTopY, 1.4, palette.accentBorder);
      cursorTopY += 14;
    };

    const processElement = async (el: Element, x: number, width: number, inBib = false): Promise<void> => {
      const tag = el.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'svg' || tag === 'button') {
        return;
      }

      if (tag === 'header' || el.classList.contains('pdf-doc-header')) {
        renderDocHeader(el);
        return;
      }

      if (this.isCalloutElement(el)) {
        await renderCallout(el, x, width);
        return;
      }

      if (tag === 'figure' || tag === 'img') {
        await renderFigure(el, x, width);
        return;
      }

      if (tag === 'table') {
        renderTable(el, x, width);
        return;
      }

      if (el.classList.contains('pdf-table-caption')) {
        const nextEl = el.nextElementSibling;
        if (nextEl && nextEl.tagName.toLowerCase() === 'table') {
          renderTable(nextEl, x, width, el.textContent?.trim() || undefined);
          nextEl.setAttribute('data-editorial-rendered', '1');
          return;
        }
        renderTextBlock(
          this.extractInlineRuns(el, { bold: true, italic: false, mono: false, color: palette.heading }),
          x,
          width,
          9.6,
          13.5,
          'heading',
          palette.heading,
          'left',
          6,
          4
        );
        return;
      }

      if (el.getAttribute('data-editorial-rendered') === '1') {
        return;
      }

      if (this.isTwoColElement(el)) {
        const colChildren = Array.from(el.children).filter(c => {
          const t = c.tagName.toLowerCase();
          return t !== 'script' && t !== 'style';
        });
        if (colChildren.length === 2 && width >= 300 && !colChildren.some(c => c.querySelector('table, figure, img'))) {
          const gutter = 16;
          const colW = (width - gutter) / 2;
          const leftLines = this.wrapInlineRuns(this.extractInlineRuns(colChildren[0]), colW, 10.0, bundle, 'body');
          const rightLines = this.wrapInlineRuns(this.extractInlineRuns(colChildren[1]), colW, 10.0, bundle, 'body');
          const maxH = Math.max(leftLines.length, rightLines.length) * 14.5;
          if (maxH > 0 && maxH <= MAX_CONTENT_TOP_Y - MARGIN_TOP - 16) {
            ensureSpace(maxH + 10);
            const rowTop = cursorTopY;
            this.drawWrappedLines(page, leftLines, x, rowTop, colW, 10.0, 14.5, bundle, 'body', palette.ink, palette, 'left');
            this.drawWrappedLines(page, rightLines, x + colW + gutter, rowTop, colW, 10.0, 14.5, bundle, 'body', palette.ink, palette, 'left');
            cursorTopY = rowTop + maxH + 10;
            return;
          }
        }
      }

      if (tag === 'h1') {
        renderTextBlock(
          this.extractInlineRuns(el, { bold: true, italic: false, mono: false, color: palette.heading }),
          x,
          width,
          17.0,
          22.5,
          'heading',
          palette.heading,
          'left',
          10,
          7,
          0,
          3
        );
        return;
      }

      if (tag === 'h2') {
        const runs = this.extractInlineRuns(el, { bold: true, italic: false, mono: false, color: palette.heading });
        const lines = this.wrapInlineRuns(runs, width, 13.8, bundle, 'heading');
        if (lines.length) {
          ensureSpace(lines.length * 18.5 + 34);
          renderTextBlock(runs, x, width, 13.8, 18.5, 'heading', palette.heading, 'left', 10, 4, 0, 2);
          this.drawHorizontalRule(page, x, x + Math.min(width, 160), cursorTopY - 2, 1.0, palette.accentBorder);
          cursorTopY += 4;
        }
        return;
      }

      if (tag === 'h3') {
        renderTextBlock(
          this.extractInlineRuns(el, { bold: true, italic: false, mono: false, color: palette.heading }),
          x,
          width,
          11.8,
          16.2,
          'heading',
          palette.heading,
          'left',
          8,
          4,
          0,
          2
        );
        return;
      }

      if (tag === 'h4') {
        renderTextBlock(
          this.extractInlineRuns(el, { bold: true, italic: false, mono: false, color: palette.accent }),
          x,
          width,
          10.6,
          14.8,
          'heading',
          palette.accent,
          'left',
          6,
          3,
          0,
          2
        );
        return;
      }

      if (tag === 'blockquote') {
        const runs = this.extractInlineRuns(el, { bold: false, italic: true, mono: false, color: palette.muted });
        const lines = this.wrapInlineRuns(runs, width - 16, 10.2, bundle, 'body');
        if (lines.length) {
          const blockH = lines.length * 15 + 10;
          ensureSpace(Math.min(blockH, 80));
          const topY = cursorTopY + 2;
          page.drawRectangle({
            x,
            y: A4_HEIGHT - (topY + Math.min(blockH, MAX_CONTENT_TOP_Y - topY)),
            width: 2.8,
            height: Math.min(blockH, MAX_CONTENT_TOP_Y - topY),
            color: rgb(palette.accentBorder.r, palette.accentBorder.g, palette.accentBorder.b)
          });
          renderTextBlock(runs, x + 12, width - 12, 10.2, 15, 'body', palette.muted, 'left', 4, 8);
        }
        return;
      }

      if (tag === 'pre') {
        const rawCode = this.sanitizePdfText(el.textContent || '');
        const runs: InlineRun[] = [{ text: rawCode, bold: false, italic: false, mono: true, color: palette.ink }];
        const lines = this.wrapInlineRuns(runs, width - 18, 8.8, bundle, 'body');
        if (lines.length) {
          const boxH = lines.length * 13 + 14;
          if (boxH <= MAX_CONTENT_TOP_Y - MARGIN_TOP - 16) {
            ensureSpace(boxH + 8);
            const topY = cursorTopY;
            page.drawRectangle({
              x,
              y: A4_HEIGHT - (topY + boxH),
              width,
              height: boxH,
              color: rgb(palette.codeBg.r, palette.codeBg.g, palette.codeBg.b),
              borderColor: rgb(palette.rule.r, palette.rule.g, palette.rule.b),
              borderWidth: 0.6
            });
            cursorTopY += 7;
            this.drawWrappedLines(page, lines, x + 9, cursorTopY, width - 18, 8.8, 13, bundle, 'body', palette.ink, palette, 'left');
            cursorTopY = topY + boxH + 8;
          } else {
            renderTextBlock(runs, x + 8, width - 16, 8.8, 13, 'body', palette.ink, 'left', 4, 8);
          }
        }
        return;
      }

      if (tag === 'ul' || tag === 'ol') {
        renderList(el, tag === 'ol', x, width, inBib || this.isBibContainer(el));
        return;
      }

      if (tag === 'hr') {
        ensureSpace(14);
        cursorTopY += 6;
        this.drawHorizontalRule(page, x, x + width, cursorTopY, 0.6, palette.rule);
        cursorTopY += 8;
        return;
      }

      if (el.classList.contains('bibliography-entry')) {
        const runs = this.extractInlineRuns(el);
        renderTextBlock(runs, x, width, 9.2, 13.8, 'body', palette.ink, 'left', 0, 5, 16, 2);
        return;
      }

      if (tag === 'p') {
        // Check if paragraph only wraps an image
        if (el.querySelector('img') && !(el.textContent || '').trim()) {
          for (const imgChild of Array.from(el.querySelectorAll('img'))) {
            await renderFigure(imgChild, x, width);
          }
          return;
        }
        const runs = this.extractInlineRuns(el);
        const totalChars = runs.map(r => r.text).join('').trim().length;
        const align: 'left' | 'justify' = inBib || totalChars < 130 ? 'left' : 'justify';
        renderTextBlock(
          runs,
          x,
          width,
          inBib ? 9.2 : 10.4,
          inBib ? 13.8 : 15.6,
          'body',
          palette.ink,
          align,
          0,
          inBib ? 5 : 7,
          inBib ? 16 : 0,
          2
        );
        return;
      }

      // Container elements: walk children recursively so complex nested blocks keep exact order
      const childElements = Array.from(el.children);
      if (childElements.length === 0) {
        const runs = this.extractInlineRuns(el);
        if (runs.length > 0) {
          renderTextBlock(runs, x, width, 10.4, 15.6, 'body', palette.ink, 'left', 0, 6);
        }
        return;
      }

      const nextInBib = inBib || this.isBibContainer(el);
      // Handle mixed direct text nodes + inline/block children gracefully
      let pendingInline: InlineRun[] = [];
      const flushPendingInline = () => {
        if (!pendingInline.length) return;
        const normalized = this.normalizeInlineRuns(pendingInline);
        if (normalized.length > 0) {
          renderTextBlock(
            normalized,
            x,
            width,
            nextInBib ? 9.2 : 10.4,
            nextInBib ? 13.8 : 15.6,
            'body',
            palette.ink,
            nextInBib ? 'left' : 'left',
            0,
            6,
            nextInBib ? 16 : 0
          );
        }
        pendingInline = [];
      };

      const inlineTags = new Set(['span', 'strong', 'b', 'em', 'i', 'a', 'code', 'sup', 'sub', 'small', 'mark']);
      for (const node of Array.from(el.childNodes)) {
        if (node.nodeType === 3) {
          const text = this.sanitizePdfText(node.textContent || '');
          if (text.trim()) {
            pendingInline.push(...this.extractInlineRuns(node));
          }
        } else if (node.nodeType === 1) {
          const childEl = node as Element;
          if (inlineTags.has(childEl.tagName.toLowerCase())) {
            pendingInline.push(...this.extractInlineRuns(childEl));
          } else {
            flushPendingInline();
            await processElement(childEl, x, width, nextInBib);
          }
        }
      }
      flushPendingInline();
    };

    onProgress?.('Đang dàn trang tự động A4, căn bảng biểu & giữ nguyên hình ảnh...');
    await processElement(root, MARGIN_X, CONTENT_W);

    // Stamp running headers (pages >= 2) and crisp Vietnamese page numbers (all pages)
    const pages = pdfDoc.getPages();
    const totalPages = pages.length;
    const headerTitle = docTitle.length > 74 ? `${docTitle.slice(0, 71)}...` : docTitle;

    pages.forEach((p, idx) => {
      const pageNum = idx + 1;
      if (pageNum >= 2) {
        const hdrBaselineY = A4_HEIGHT - 32;
        this.safeDrawText(p, headerTitle, MARGIN_X, hdrBaselineY, 8.2, bundle.body.italic, palette.muted);
        this.drawHorizontalRule(p, MARGIN_X, MARGIN_X + CONTENT_W, 38, 0.45, palette.rule);
      }

      this.drawHorizontalRule(p, MARGIN_X, MARGIN_X + CONTENT_W, A4_HEIGHT - 38, 0.45, palette.rule);
      const footerText = `Trang ${pageNum} / ${totalPages}`;
      const fW = this.safeMeasureWidth(bundle.body.regular, footerText, 8.5);
      this.safeDrawText(
        p,
        footerText,
        A4_WIDTH - MARGIN_X - fW,
        24,
        8.5,
        bundle.body.regular,
        palette.muted
      );
    });

    onProgress?.('Đang đóng gói PDF chuẩn Unicode...');
    const pdfBytes = await pdfDoc.save();
    return {
      pdfBytes,
      pageCount: totalPages
    };
  }

  async verifyRenderedPdfPages(
    pdfBytes: Uint8Array,
    sourcePages: PageInventory[] = [],
    onProgress?: (msg: string) => void
  ): Promise<PageVerificationResult[]> {
    onProgress?.('Đang dựng ảnh xem trước & xác minh Text Layer cho PDF hoàn chỉnh...');
    const pdfDoc = await pdfjsLib.getDocument({
      data: new Uint8Array(pdfBytes.slice(0)),
      useSystemFonts: true
    }).promise;

    const results: PageVerificationResult[] = [];
    const pageCount = pdfDoc.numPages;

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const outPage = await pdfDoc.getPage(pageNum);
      const vp1 = outPage.getViewport({ scale: 1 });
      let outputImageUrl = '';

      if (typeof document !== 'undefined') {
        const vp = outPage.getViewport({ scale: 1.4 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          await outPage.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
          outputImageUrl = canvas.toDataURL('image/png');
          canvas.width = 0;
          canvas.height = 0;
        }
      }

      const textContent = await outPage.getTextContent();
      const extractedText = textContent.items
        .map(it => ('str' in it && typeof it.str === 'string') ? it.str : '')
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      const matchingSource = sourcePages[pageNum - 1];
      const safeZone: PageSafeZone = {
        left: MARGIN_X,
        top: MARGIN_TOP,
        right: A4_WIDTH - MARGIN_X,
        bottom: MAX_CONTENT_TOP_Y,
        paddingPctX: Math.round((MARGIN_X / A4_WIDTH) * 1000) / 10,
        paddingPctY: Math.round((MARGIN_TOP / A4_HEIGHT) * 1000) / 10,
        sourceMarginDetected: true
      };

      results.push({
        pageNum,
        pageWidth: Math.round(vp1.width * 10) / 10,
        pageHeight: Math.round(vp1.height * 10) / 10,
        safeZone,
        referenceImageUrl: matchingSource?.referenceImageUrl || outputImageUrl,
        outputImageUrl,
        totalBlocks: 0,
        adjustedBlocks: 0,
        overflowErrors: [],
        badgeChecks: [],
        textLayerVerified: extractedText.length > 0,
        extractedCharCount: extractedText.length,
        copiedTextSample: extractedText.slice(0, 320),
        qaPassed: extractedText.length > 0
      });
    }

    return results;
  }
}
