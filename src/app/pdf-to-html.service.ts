import { Injectable, inject } from '@angular/core';
import { ExtractedImage, ImageProcessorService } from './image-processor.service';
import { PdfLayoutService } from './pdf-layout.service';
import {
  BoundingBox,
  LayoutBlock,
  PageInventory,
  PageVerificationResult,
  RgbColor
} from './pdf-layout.types';

export interface PdfToHtmlOptions {
  title: string;
  subtitle?: string;
  pages: PageInventory[];
  blocks: LayoutBlock[];
  extractedImages?: ExtractedImage[];
  pageResults?: PageVerificationResult[];
  useTargetText: boolean;
  readingPreset?: 'editorial_sans' | 'editorial_serif';
  enableBibliographyFormatting?: boolean;
}

interface PositionedItem {
  kind: 'block' | 'figure';
  topY: number;
  x: number;
  width: number;
  block?: LayoutBlock;
  figure?: {
    image?: ExtractedImage;
    captionText?: string;
    pageNum: number;
  };
}

interface PageBand {
  kind: 'single' | 'multi_col';
  items?: PositionedItem[];
  columns?: PositionedItem[][];
}

@Injectable({
  providedIn: 'root'
})
export class PdfToHtmlService {
  private imageProcessorService = inject(ImageProcessorService);
  private pdfLayoutService = inject(PdfLayoutService);

  /**
   * Crops genuine diagram/figure regions from rendered page images when native XObject extraction
   * did not capture vector charts or translated-PDF page figures.
   */
  async supplementMissingPageFigures(
    pages: PageInventory[],
    blocks: LayoutBlock[],
    existingImages: ExtractedImage[],
    pageResults: PageVerificationResult[] = []
  ): Promise<ExtractedImage[]> {
    const result = [...existingImages];
    if (typeof document === 'undefined' || typeof Image === 'undefined') {
      return result;
    }

    const resultByPage = new Map<number, PageVerificationResult>();
    for (const pr of pageResults) {
      resultByPage.set(pr.pageNum, pr);
    }

    for (const page of pages) {
      const pageBlocks = blocks.filter(b => b.pageNum === page.pageNum && !b.ignored);
      const hasNativePageImages = result.some(
        img => img.pageNum === page.pageNum && !img.id.startsWith('page_')
      );
      const pageImgSrc = resultByPage.get(page.pageNum)?.outputImageUrl || page.referenceImageUrl;
      if (!pageImgSrc) continue;

      // Scanned / image-only page with 0 text blocks: keep full page visual cleanly
      if (pageBlocks.length === 0 && !result.some(img => img.pageNum === page.pageNum)) {
        result.push({
          id: `page_${page.pageNum}`,
          dataUrl: pageImgSrc,
          pageNum: page.pageNum,
          aliases: [`page_${page.pageNum}`, `fig_page_${page.pageNum}`]
        });
        continue;
      }

      if (!page.imageBoxes || page.imageBoxes.length === 0) {
        continue;
      }

      const figureBoxes = page.imageBoxes.filter(
        box =>
          box.width >= 50 &&
          box.height >= 40 &&
          !(box.width > page.width * 0.85 && box.height > page.height * 0.85)
      );
      if (figureBoxes.length === 0) continue;

      const hasTranslatedOverlayPage = Boolean(resultByPage.get(page.pageNum)?.outputImageUrl);
      const boxOverlapRatio = (
        a: { x: number; topY: number; width: number; height: number },
        b: { x: number; topY: number; width: number; height: number }
      ) => {
        const ix1 = Math.max(a.x, b.x);
        const iy1 = Math.max(a.topY, b.topY);
        const ix2 = Math.min(a.x + a.width, b.x + b.width);
        const iy2 = Math.min(a.topY + a.height, b.topY + b.height);
        if (ix2 <= ix1 || iy2 <= iy1) return 0;
        const inter = (ix2 - ix1) * (iy2 - iy1);
        return inter / Math.max(1, Math.min(a.width * a.height, b.width * b.height));
      };

      const existingPageImgs = result.filter(
        img => img.pageNum === page.pageNum && !img.id.startsWith('page_')
      );

      // Determine which figureBoxes need a fresh composite crop from the rendered page
      const boxesNeedingCrop: { box: BoundingBox; idx: number; replaceIds: Set<string> }[] = [];
      figureBoxes.forEach((box, idx) => {
        const matchingExisting = existingPageImgs.filter(img => {
          if (img.bbox) {
            return boxOverlapRatio(img.bbox, box) >= 0.45;
          }
          // When native XObjects don't carry bbox metadata, associate positional index if counts match cleanly
          return existingPageImgs.length === figureBoxes.length && existingPageImgs[idx] === img;
        });

        const hasExistingDiagramCrop = matchingExisting.some(img => img.sourceKind === 'diagram_crop');
        const blocksInsideBox = pageBlocks.filter(b => {
          if (b.blockType === 'caption' || b.blockType === 'table_cell') return false;
          const bCx = b.bbox.x + b.bbox.width / 2;
          const bCy = b.bbox.topY + b.bbox.height / 2;
          return (
            bCx >= box.x - 4 &&
            bCx <= box.x + box.width + 4 &&
            bCy >= box.topY - 4 &&
            bCy <= box.topY + box.height + 4
          );
        });

        // Always keep 2x retina diagram crops from PdfService unless a translated outputImageUrl overrides them
        if (hasExistingDiagramCrop && !hasTranslatedOverlayPage) {
          return;
        }

        const needsCompositeCrop =
          matchingExisting.length === 0 ||
          blocksInsideBox.length > 0 ||
          hasTranslatedOverlayPage;

        if (needsCompositeCrop) {
          boxesNeedingCrop.push({
            box,
            idx,
            replaceIds: new Set(matchingExisting.map(m => m.id))
          });
        }
      });

      if (boxesNeedingCrop.length === 0 && hasNativePageImages) {
        continue;
      }

      try {
        const imgEl = await this.loadHtmlImage(pageImgSrc);
        if (!imgEl.width || !imgEl.height) continue;
        const scaleX = imgEl.width / Math.max(1, page.width);
        const scaleY = imgEl.height / Math.max(1, page.height);

        for (const { box, idx, replaceIds } of boxesNeedingCrop) {
          const sx = Math.max(0, Math.floor((box.x - 4) * scaleX));
          const sy = Math.max(0, Math.floor((box.topY - 4) * scaleY));
          const sw = Math.min(imgEl.width - sx, Math.ceil((box.width + 8) * scaleX));
          const sh = Math.min(imgEl.height - sy, Math.ceil((box.height + 8) * scaleY));
          if (sw < 40 || sh < 40) continue;

          const canvas = document.createElement('canvas');
          canvas.width = sw;
          canvas.height = sh;
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;

          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, sw, sh);
          ctx.drawImage(imgEl, sx, sy, sw, sh, 0, 0, sw, sh);
          const dataUrl = canvas.toDataURL('image/png');
          canvas.width = 0;
          canvas.height = 0;

          if (dataUrl.length > 250) {
            // Remove plain raw native XObjects superseded by this complete composite crop
            if (replaceIds.size > 0) {
              for (let ri = result.length - 1; ri >= 0; ri--) {
                if (result[ri].pageNum === page.pageNum && replaceIds.has(result[ri].id)) {
                  result.splice(ri, 1);
                }
              }
            }
            result.push({
              id: `crop_p${page.pageNum}_fig_${idx + 1}`,
              dataUrl,
              pageNum: page.pageNum,
              aliases: [`page_${page.pageNum}_crop_${idx + 1}`, `fig_p${page.pageNum}_${idx + 1}`],
              bbox: { x: box.x, topY: box.topY, width: box.width, height: box.height },
              sourceKind: 'diagram_crop'
            });
          }
        }
      } catch {
        // Ignore single-page crop errors and fall back cleanly
      }
    }

    return result;
  }

  private loadHtmlImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = err => reject(err);
      img.src = src;
    });
  }

  /**
   * Converts PDF LayoutBlocks + page metadata + images into an editorial, responsive HTML document
   * preserving heading colors, bold hierarchy, 2-column gutters, lists, tables, figures, and bibliography.
   */
  convertBlocksToEditorialHtml(options: PdfToHtmlOptions): string {
    const {
      title,
      subtitle,
      pages,
      blocks,
      extractedImages = [],
      pageResults = [],
      useTargetText,
      readingPreset = 'editorial_sans',
      enableBibliographyFormatting = true
    } = options;

    const pageMap = new Map<number, PageInventory>();
    for (const p of pages) {
      pageMap.set(p.pageNum, p);
    }

    const pageNumbers = pages.length > 0
      ? pages.map(p => p.pageNum).sort((a, b) => a - b)
      : Array.from(new Set(blocks.map(b => b.pageNum))).sort((a, b) => a - b);

    const usableImages = this.filterUsableFigures(extractedImages, blocks);
    const repeatingMarginKeys = this.detectRepeatingHeaderFooterKeys(blocks, pageMap, pageNumbers.length);
    const activeBlocks = blocks.filter(b => !this.shouldExcludeBlock(b, pageMap.get(b.pageNum), repeatingMarginKeys));

    // Determine primary document title block on Page 1
    const firstPageNum = pageNumbers[0] ?? 1;
    const firstPageHeight = pageMap.get(firstPageNum)?.height || 792;
    const titleCandidate = this.findPrimaryTitleBlock(activeBlocks, firstPageNum, firstPageHeight);

    const docTitleText = titleCandidate
      ? this.stripMarkdownMarkers(this.getBlockText(titleCandidate, useTargetText))
      : this.cleanTitleFromFileName(title);

    const titleInlineHtml = titleCandidate
      ? this.formatInlineRichText(this.getBlockText(titleCandidate, useTargetText), titleCandidate.linkUrls, true)
      : this.escapeHtml(docTitleText);

    const titleStyleAttr = titleCandidate ? this.buildHeadingStyleAttr(titleCandidate, true) : '';
    const consumedTitleId = titleCandidate?.id;

    const resultByPage = new Map<number, PageVerificationResult>();
    for (const pr of pageResults) {
      resultByPage.set(pr.pageNum, pr);
    }

    const pageSectionsHtml: string[] = [];
    let usedFirstTitleHeader = false;

    for (const pageNum of pageNumbers) {
      const pageInv = pageMap.get(pageNum);
      const pageWidth = pageInv?.width || 595;
      const pageHeight = pageInv?.height || 842;

      const pageBlocks = activeBlocks.filter(
        b => b.pageNum === pageNum && b.id !== consumedTitleId
      );
      const pageImages = usableImages.filter(img => img.pageNum === pageNum);

      // Scanned page fallback
      if (pageBlocks.length === 0) {
        const fallbackImg = pageImages[0]?.dataUrl || resultByPage.get(pageNum)?.outputImageUrl || pageInv?.referenceImageUrl;
        if (fallbackImg) {
          pageSectionsHtml.push(`
<section class="pdf-page-section" data-pdf-page="${pageNum}">
  <figure class="document-figure">
    <img src="${this.escapeAttr(fallbackImg)}" alt="Trang ${pageNum} — ${this.escapeAttr(docTitleText)}" loading="lazy" />
    <figcaption><span class="fig-badge">Trang ${pageNum}</span>Nội dung trang dạng hình ảnh từ tài liệu PDF gốc.</figcaption>
  </figure>
</section>`);
        }
        continue;
      }

      const items = this.buildPositionedPageItems(
        pageBlocks,
        pageImages,
        pageInv?.imageBoxes || [],
        useTargetText
      );

      const bands = this.segmentPageIntoBands(items, pageBlocks, pageWidth, pageHeight, pageInv?.imageBoxes || []);
      const renderedBands = bands
        .map(band => this.renderBandHtml(band, pageWidth, useTargetText, consumedTitleId !== undefined || usedFirstTitleHeader))
        .filter(Boolean);

      if (titleCandidate) {
        usedFirstTitleHeader = true;
      }

      if (renderedBands.length > 0) {
        pageSectionsHtml.push(`
<section class="pdf-page-section" data-pdf-page="${pageNum}">
  ${pageNumbers.length > 1 && pageNum > firstPageNum ? `<div class="pdf-page-divider" aria-label="Trang ${pageNum}"><span>Trang ${pageNum}</span></div>` : ''}
  ${renderedBands.join('\n')}
</section>`);
      }
    }

    const totalPagesCount = pageNumbers.length || 1;
    const headerMetaParts: string[] = [];
    if (subtitle && subtitle.trim()) {
      headerMetaParts.push(this.escapeHtml(subtitle.trim()));
    }
    headerMetaParts.push(`${totalPagesCount} trang`);

    const rawDocumentHtml = `<!DOCTYPE html>
<html lang="vi" data-font="${readingPreset === 'editorial_serif' ? 'serif' : 'sans'}" data-measure="comfort">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${this.escapeHtml(docTitleText)}</title>
</head>
<body>
  <div class="document-container">
    <header class="pdf-doc-header">
      <div class="pdf-doc-meta-line">${headerMetaParts.join(' · ')}</div>
      <h1${titleStyleAttr}>${titleInlineHtml}</h1>
    </header>
    <main class="pdf-doc-main">
      ${pageSectionsHtml.join('\n')}
    </main>
  </div>
</body>
</html>`;

    // Apply editorial typography, Booktabs tables, bibliography formatting & paragraph segmentation
    let styledHtml = this.imageProcessorService.upgradeHtmlEditorialLayout(
      rawDocumentHtml,
      readingPreset,
      enableBibliographyFormatting
    );

    // Inject persistent structural CSS for 2-column editorial grids & PDF header/callouts
    // (Kept outside #master-publication-styles so theme/preset/beautify actions preserve it)
    styledHtml = this.injectPersistentStructureStyles(styledHtml);
    return styledHtml;
  }

  /**
   * Strips heavy inline styles/scripts and replaces base64 data:image URIs with compact
   * fig_ai_X tokens so AI can focus purely on semantic re-layout & crystal clarity.
   */
  prepareDraftHtmlForAiLayout(html: string): {
    cleanBodyHtml: string;
    tokenizedImages: ExtractedImage[];
    docTitle: string;
    pageSectionChunks: string[];
  } {
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const docTitle = titleMatch ? titleMatch[1].replace(/<[^>]*>/g, '').trim() : 'Tài liệu biên tập';

    let working = html;
    // Remove injected reader styles and scripts first
    working = working.replace(/<style\s+id=["'](?:master-publication-styles|pdf-editorial-structure-styles)["'][^>]*>[\s\S]*?<\/style>/gi, '');
    working = working.replace(/<!--\s*Reader Tools & Navigation Helper\s*-->[\s\S]*?<script\s+id=["']doc-reader-logic["'][^>]*>[\s\S]*?<\/script>/gi, '');
    working = working.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    working = working.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

    const tokenizedImages: ExtractedImage[] = [];
    const urlToToken = new Map<string, string>();
    const registerDataUrlToken = (rawDataUrl: string): string => {
      const normalizedUrl = rawDataUrl.trim();
      let token = urlToToken.get(normalizedUrl);
      if (!token) {
        const idx = tokenizedImages.length + 1;
        token = `fig_ai_${idx}`;
        urlToToken.set(normalizedUrl, token);
        tokenizedImages.push({
          id: token,
          dataUrl: normalizedUrl,
          aliases: [token, `fig_${idx}`]
        });
      }
      return token;
    };

    const pageSectionChunks: string[] = [];

    // Use DOMParser when available for accurate chrome removal, image tokenization, and chunk extraction
    if (typeof DOMParser !== 'undefined') {
      try {
        const doc = new DOMParser().parseFromString(working, 'text/html');
        // Remove nested reader chrome safely via DOM so no orphan </div> tags remain
        [
          'doc-read-progress',
          'doc-lightbox',
          'doc-toc-overlay',
          'doc-toc-drawer',
          'doc-reader-bar',
          'doc-masthead-bar'
        ].forEach(id => doc.getElementById(id)?.remove());
        doc.querySelectorAll('.doc-reader-toolbar, #MathJax-script').forEach(el => el.remove());

        const container = doc.querySelector('.document-container') || doc.body;
        if (container) {
          // Tokenize every data-URI <img> (including whitespace-padded src or data-src fallbacks)
          const imgs = Array.from(container.querySelectorAll('img'));
          for (const img of imgs) {
            const rawSrc = (img.getAttribute('src') || img.getAttribute('data-src') || '').trim();
            if (/^data:(?:image\/|application\/octet-stream;base64,)/i.test(rawSrc)) {
              const token = registerDataUrlToken(rawSrc);
              img.setAttribute('src', token);
              img.removeAttribute('data-src');
              img.removeAttribute('loading');
              img.removeAttribute('style');
              img.removeAttribute('width');
              img.removeAttribute('height');
            }
          }

          working = container.innerHTML.trim();

          // Extract balanced structural chunks, unwrapping oversized wrapper containers (>16K) if needed
          const directChildren = Array.from(container.children);
          const initialTop: Element[] = [];
          for (const child of directChildren) {
            if (child.tagName.toLowerCase() === 'main') {
              initialTop.push(...Array.from(child.children));
            } else {
              initialTop.push(child);
            }
          }

          const PROTECTED_CHUNK_SELECTOR =
            'figure, table, .table-wrapper, .abstract-box, .callout-box, .key-takeaways, .info-card, .bibliography-specialized, .pdf-editorial-2col, .pdf-editorial-3col, .grid-2col, .grid-3col';

          const collectBalancedChunks = (els: Element[], depth = 0) => {
            for (const el of els) {
              const htmlSeg = el.outerHTML?.trim();
              if (!htmlSeg) continue;
              const tag = el.tagName.toLowerCase();
              const isGenericWrapper =
                (tag === 'div' || tag === 'article' || tag === 'section') &&
                !el.matches(PROTECTED_CHUNK_SELECTOR) &&
                el.children.length > 1;
              if (htmlSeg.length > 16000 && isGenericWrapper && depth < 2) {
                collectBalancedChunks(Array.from(el.children), depth + 1);
              } else {
                pageSectionChunks.push(htmlSeg);
              }
            }
          };
          collectBalancedChunks(initialTop);
        }
      } catch {
        const bodyMatch = working.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
        if (bodyMatch?.[1]) working = bodyMatch[1].trim();
      }
    } else {
      working = working.replace(
        /<div\s+id=["'](?:doc-read-progress|doc-toc-overlay|doc-reader-bar|doc-masthead-bar)["'][^>]*>[\s\S]*?<\/div>/gi,
        ''
      );
      working = working.replace(/<div\s+id=["']doc-lightbox["'][^>]*>[\s\S]*?<div\s+id=["']doc-lightbox-caption["'][^>]*><\/div>\s*<\/div>/gi, '');
      const bodyMatch = working.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
      if (bodyMatch?.[1]) working = bodyMatch[1].trim();
    }

    // Regex sweep catches any remaining data:image URIs (including whitespace/unquoted src)
    working = working.replace(
      /(<img\b[^>]*?\bsrc\s*=\s*)(?:(['"])\s*(data:(?:image\/|application\/octet-stream;base64,)[^'"]+?)\s*\2|(data:(?:image\/|application\/octet-stream;base64,)[^\s>]+))/gi,
      (_full, prefix: string, quote: string | undefined, quotedDataUrl: string | undefined, unquotedDataUrl: string | undefined) => {
        const dataUrl = quotedDataUrl || unquotedDataUrl || '';
        if (!dataUrl) return _full;
        const token = registerDataUrlToken(dataUrl);
        const q = quote || '"';
        return `${prefix}${q}${token}${q}`;
      }
    );

    // Strip redundant inline responsive img styles added by postProcessHtml so prompt stays ultra-clean
    working = working.replace(
      /\s+loading=["']lazy["'](?:\s+style=["'][^"']*max-width:\s*100%[^"']*["'])?/gi,
      ''
    );

    if (pageSectionChunks.length === 0) {
      const headerMatch = working.match(/<header\b[^>]*class=["'][^"']*pdf-doc-header[^"']*["'][^>]*>[\s\S]*?<\/header>/i);
      if (headerMatch?.[0]) {
        pageSectionChunks.push(headerMatch[0]);
      }
      const parts = working.split(/(?=<section\b[^>]*class=["'][^"']*pdf-page-section[^"']*["'])/i);
      for (const part of parts) {
        const trimmed = part.trim();
        if (/^<section\b[^>]*class=["'][^"']*pdf-page-section/i.test(trimmed)) {
          pageSectionChunks.push(trimmed);
        }
      }
    }

    return {
      cleanBodyHtml: working.trim(),
      tokenizedImages,
      docTitle: docTitle || 'Tài liệu biên tập',
      pageSectionChunks
    };
  }

  /**
   * Restores tokenized images, wraps document structure safely, and applies
   * editorial publication styles + persistent multi-column/callout styles.
   */
  assembleAndFinalizeAiHtml(
    aiOutputHtml: string,
    tokenizedImages: ExtractedImage[],
    docTitle: string,
    readingPreset: 'editorial_sans' | 'editorial_serif' = 'editorial_sans',
    enableBibliographyFormatting = true
  ): string {
    let extracted = this.imageProcessorService.extractHtml(aiOutputHtml || '').trim();
    if (!extracted) {
      throw new Error('AI không trả về nội dung HTML hợp lệ để bố cục lại.');
    }

    // Strip any untrusted scripts/styles or inline event handlers from AI output
    extracted = extracted
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

    let bodyInner = extracted;
    if (/<body\b[^>]*>([\s\S]*?)<\/body>/i.test(extracted)) {
      const m = extracted.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
      if (m?.[1]) {
        bodyInner = m[1].trim();
      }
    } else {
      // Remove stray doctype/html/head tags if partially emitted
      bodyInner = bodyInner
        .replace(/<!DOCTYPE[^>]*>/gi, '')
        .replace(/<\/?html[^>]*>/gi, '')
        .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
        .replace(/<\/?body[^>]*>/gi, '')
        .trim();
    }

    if (!/class=["'][^"']*document-container[^"']*["']/i.test(bodyInner)) {
      bodyInner = `<div class="document-container">\n${bodyInner}\n</div>`;
    }

    const fullDoc = `<!DOCTYPE html>
<html lang="vi" data-font="${readingPreset === 'editorial_serif' ? 'serif' : 'sans'}" data-measure="comfort">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${this.escapeHtml(docTitle || 'Tài liệu biên tập')}</title>
</head>
<body>
${bodyInner}
</body>
</html>`;

    const postProcessed = this.imageProcessorService.postProcessHtml(
      fullDoc,
      tokenizedImages,
      enableBibliographyFormatting
    );
    const upgraded = this.imageProcessorService.upgradeHtmlEditorialLayout(
      postProcessed,
      readingPreset,
      enableBibliographyFormatting
    );
    return this.injectPersistentStructureStyles(upgraded);
  }

  public injectPersistentStructureStyles(html: string): string {
    const styleId = 'pdf-editorial-structure-styles';
    const structureStyles = `
<style id="${styleId}">
  .pdf-doc-header {
    margin-bottom: 1.85rem;
  }
  .pdf-doc-header .pdf-doc-meta-line {
    font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
    font-size: 0.78rem;
    font-weight: 600;
    letter-spacing: 0.04em;
    color: var(--text-muted);
    margin-bottom: 0.55rem;
  }
  .pdf-doc-header h1 {
    margin-top: 0;
  }
  .pdf-doc-header h1::before {
    content: "";
    display: block;
    width: 48px;
    height: 3px;
    background-color: var(--accent-color);
    margin-bottom: 0.9rem;
    border-radius: 2px;
  }
  .pdf-lead-deck {
    font-size: 1.04rem;
    line-height: 1.68;
    color: var(--text-secondary);
    margin: -0.65rem 0 1.35rem;
    max-width: var(--prose-max-w);
  }
  .pdf-doc-section {
    margin: 1.45rem 0;
  }
  .callout-box h3,
  .info-card h3,
  .abstract-box h3,
  .key-takeaways h3 {
    margin-top: 0;
    font-size: 1.05rem;
    margin-bottom: 0.55rem;
    color: var(--text-primary);
  }
  .pdf-page-section {
    margin-bottom: 0.5rem;
  }
  .pdf-page-divider {
    display: flex;
    align-items: center;
    gap: 0.85rem;
    margin: 2.2rem 0 1.45rem;
    color: var(--text-muted);
    font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
    font-size: 0.72rem;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .pdf-page-divider::before,
  .pdf-page-divider::after {
    content: "";
    flex: 1;
    height: 1px;
    background-color: var(--border-subtle);
  }
  .pdf-editorial-2col {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    column-gap: clamp(2.25rem, 4vw, 3.25rem);
    row-gap: 1.5rem;
    align-items: start;
    margin: 1.4rem 0 1.75rem;
  }
  .pdf-editorial-3col {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    column-gap: clamp(1.5rem, 2.8vw, 2.25rem);
    row-gap: 1.35rem;
    align-items: start;
    margin: 1.4rem 0 1.75rem;
  }
  .pdf-col {
    min-width: 0;
    overflow-wrap: break-word;
  }
  .pdf-col > :first-child {
    margin-top: 0;
  }
  .pdf-col > :last-child {
    margin-bottom: 0;
  }
  .pdf-col p {
    max-width: none;
  }
  .pdf-callout-banner {
    padding: 0.9rem 1.2rem;
    border-radius: 10px;
    margin: 1.25rem 0;
    border: 1px solid rgba(15, 23, 42, 0.08);
    line-height: 1.55;
  }
  .pdf-callout-banner h2,
  .pdf-callout-banner h3,
  .pdf-callout-banner p {
    color: inherit;
    margin: 0;
    border-bottom: none;
    padding-bottom: 0;
    max-width: none;
  }
  .pdf-badge-card {
    display: inline-block;
    padding: 0.4rem 0.85rem;
    border-radius: 8px;
    border: 1px solid var(--border-color);
    background-color: var(--card-bg);
    font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
    font-size: 0.85rem;
    font-weight: 600;
    margin: 0.35rem 0 0.75rem;
  }
  .pdf-label-line {
    font-size: 0.92rem;
    color: var(--text-secondary);
    margin-bottom: 0.65rem;
  }
  .pdf-table-caption {
    font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
    font-size: 0.94rem;
    font-weight: 700;
    color: var(--text-primary);
    margin: 0 0 0.6rem;
    line-height: 1.45;
  }
  @media (max-width: 768px) {
    .pdf-editorial-2col,
    .pdf-editorial-3col {
      grid-template-columns: 1fr;
      row-gap: 1.25rem;
    }
  }
  @media print {
    .pdf-page-divider {
      margin: 1.2rem 0 0.85rem;
    }
  }
</style>`;

    let cleaned = html.replace(
      new RegExp(`<style\\s+id=["']${styleId}["'][^>]*>[\\s\\S]*?<\\/style>`, 'i'),
      ''
    );

    if (cleaned.includes('</head>')) {
      cleaned = cleaned.replace('</head>', `${structureStyles}\n</head>`);
    } else {
      cleaned = `${structureStyles}\n${cleaned}`;
    }
    return cleaned;
  }

  private cleanTitleFromFileName(fileName: string): string {
    const base = (fileName || 'Tài liệu PDF').replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim();
    return base || 'Tài liệu PDF';
  }

  private filterUsableFigures(images: ExtractedImage[], blocks: LayoutBlock[]): ExtractedImage[] {
    const pagesWithText = new Set(blocks.filter(b => !b.ignored).map(b => b.pageNum));
    return images.filter(img => {
      if (!img.dataUrl) return false;
      // Avoid duplicating entire page raster fallbacks when text blocks already exist on that page
      if (img.id.startsWith('page_') && img.pageNum !== undefined && pagesWithText.has(img.pageNum)) {
        return false;
      }
      return true;
    });
  }

  private normalizeMarginKey(text: string): string {
    return text
      .replace(/\*{1,3}/g, '')
      .replace(/\d+/g, '#')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  private detectRepeatingHeaderFooterKeys(
    blocks: LayoutBlock[],
    pageMap: Map<number, PageInventory>,
    totalPages: number
  ): Set<string> {
    const keysToExclude = new Set<string>();
    if (totalPages < 3) return keysToExclude;

    const topPagesByKey = new Map<string, Set<number>>();
    const botPagesByKey = new Map<string, Set<number>>();

    for (const b of blocks) {
      if (b.ignored) continue;
      const pageH = pageMap.get(b.pageNum)?.height || 842;
      const isTopEdge = b.bbox.topY < pageH * 0.085;
      const isBotEdge = b.bbox.topY + b.bbox.height > pageH * 0.915;
      if (!isTopEdge && !isBotEdge) continue;

      const raw = (b.targetText || b.sourceText || '').replace(/\*{1,3}/g, '').trim();
      if (!raw || raw.length < 2 || raw.length > 95) continue;

      const norm = this.normalizeMarginKey(raw);
      if (!norm) continue;
      const targetMap = isTopEdge ? topPagesByKey : botPagesByKey;
      const set = targetMap.get(norm) || new Set<number>();
      set.add(b.pageNum);
      targetMap.set(norm, set);
    }

    const minRepeatThreshold = Math.min(4, Math.max(3, Math.ceil(totalPages * 0.45)));
    for (const [k, pages] of topPagesByKey.entries()) {
      if (pages.size >= minRepeatThreshold) keysToExclude.add(`top:${k}`);
    }
    for (const [k, pages] of botPagesByKey.entries()) {
      if (pages.size >= minRepeatThreshold) keysToExclude.add(`bot:${k}`);
    }
    return keysToExclude;
  }

  private shouldExcludeBlock(
    block: LayoutBlock,
    pageInv?: PageInventory,
    repeatingMarginKeys?: Set<string>
  ): boolean {
    if (block.ignored) return true;
    if (block.blockType === 'header_footer') return true;
    if (this.pdfLayoutService.isDownloadWatermarkBlock(block)) return true;

    const text = (block.targetText || block.sourceText || '').replace(/\*{1,3}/g, '').trim();
    if (!text) return true;

    const pageHeight = pageInv?.height || 842;
    const isNearTopEdge = block.bbox.topY < pageHeight * 0.085;
    const isNearBottomEdge = block.bbox.topY + block.bbox.height > pageHeight * 0.915;
    if ((isNearTopEdge || isNearBottomEdge) && repeatingMarginKeys && repeatingMarginKeys.size > 0 && text.length <= 95) {
      const norm = this.normalizeMarginKey(text);
      if (
        (isNearTopEdge && repeatingMarginKeys.has(`top:${norm}`)) ||
        (isNearBottomEdge && repeatingMarginKeys.has(`bot:${norm}`))
      ) {
        return true;
      }
    }

    const isStrictTopEdge = block.bbox.topY < pageHeight * 0.045;
    const isStrictBottomEdge = block.bbox.topY + block.bbox.height > pageHeight * 0.945;
    if ((isStrictTopEdge || isStrictBottomEdge) && text.length <= 45) {
      if (/^(?:page|trang)?\s*\d+(?:\s*[/|]\s*\d+)?$/i.test(text) || /^[-–—]\s*\d+\s*[-–—]$/.test(text)) {
        return true;
      }
    }
    return false;
  }

  private findPrimaryTitleBlock(
    blocks: LayoutBlock[],
    firstPageNum: number,
    firstPageHeight: number
  ): LayoutBlock | undefined {
    const candidates = blocks
      .filter(
        b =>
          b.pageNum === firstPageNum &&
          (b.blockType === 'heading1' || b.blockType === 'heading2') &&
          b.bbox.topY < firstPageHeight * 0.55 &&
          this.stripMarkdownMarkers(b.targetText || b.sourceText).length >= 4 &&
          this.stripMarkdownMarkers(b.targetText || b.sourceText).length <= 240
      )
      .sort((a, b) => {
        if (Math.abs(b.fontSize - a.fontSize) > 1.5) return b.fontSize - a.fontSize;
        return a.bbox.topY - b.bbox.topY;
      });
    return candidates[0];
  }

  private isTableCaptionText(rawText: string): boolean {
    const plain = this.stripMarkdownMarkers(rawText);
    return /^\s*(?:Bảng|Table|Tab\.?)\s*(?:\d+[a-z]?|[IVX]+)?(?:\s*[:.\-–—]|\s+\S|$)/i.test(plain);
  }

  private buildPositionedPageItems(
    pageBlocks: LayoutBlock[],
    pageImages: ExtractedImage[],
    imageBoxes: BoundingBox[],
    useTargetText: boolean
  ): PositionedItem[] {
    const items: PositionedItem[] = [];
    const remainingImages = [...pageImages];
    const consumedCaptionIds = new Set<string>();
    const renderedFigureBoxes: BoundingBox[] = [];

    const findBestImageIndexForCaption = (cap: LayoutBlock, capPlain: string): number => {
      const numMatch = capPlain.match(/(?:Hình|Figure|Fig\.?|Sơ đồ|Biểu đồ|Chart|Diagram|Lưu đồ)\s*(\d+[a-z]?)/i);
      const figToken = numMatch ? numMatch[1].toLowerCase() : '';

      if (figToken) {
        const tokenIdx = remainingImages.findIndex(
          img =>
            img.id.toLowerCase().includes(`fig_${figToken}`) ||
            img.aliases?.some(
              al =>
                al.toLowerCase().includes(`fig_${figToken}`) ||
                al.toLowerCase().includes(`hinh_${figToken}`) ||
                al.toLowerCase().includes(`so_do_${figToken}`) ||
                al.toLowerCase().includes(`bieu_do_${figToken}`)
            )
        );
        if (tokenIdx >= 0) return tokenIdx;
      }

      // Spatial proximity fallback: match image whose bbox sits closest above (preferred) or below caption
      let bestIdx = -1;
      let bestScore = Infinity;
      const capCenterX = cap.bbox.x + cap.bbox.width / 2;
      remainingImages.forEach((img, idx) => {
        if (!img.bbox) return;
        const ib = img.bbox;
        const ibCenterX = ib.x + ib.width / 2;
        const dx = Math.abs(ibCenterX - capCenterX);
        const hOverlap = Math.min(ib.x + ib.width, cap.bbox.x + cap.bbox.width) - Math.max(ib.x, cap.bbox.x);
        const isAbove = ib.topY + ib.height <= cap.bbox.topY + 18;
        const isBelow = ib.topY >= cap.bbox.topY + cap.bbox.height - 8;
        const distY = isAbove
          ? cap.bbox.topY - (ib.topY + ib.height)
          : (isBelow ? ib.topY - (cap.bbox.topY + cap.bbox.height) : 0);
        if (distY > 420) return;
        const penalty = (isAbove ? 0 : 120) + (hOverlap > -30 ? 0 : dx * 0.8);
        const score = distY + penalty;
        if (score < bestScore) {
          bestScore = score;
          bestIdx = idx;
        }
      });

      return bestIdx >= 0 ? bestIdx : 0;
    };

    const resolveBoxForImage = (img: ExtractedImage, cap?: LayoutBlock): BoundingBox | undefined => {
      if (img.bbox) {
        return {
          x: img.bbox.x,
          y: 0,
          topY: img.bbox.topY,
          width: img.bbox.width,
          height: img.bbox.height
        };
      }
      if (cap) {
        return (
          imageBoxes.find(ib => ib.topY < cap.bbox.topY + 14 && ib.topY + ib.height > cap.bbox.topY - 380) ||
          imageBoxes.find(ib => ib.topY >= cap.bbox.topY + cap.bbox.height - 6 && ib.topY <= cap.bbox.topY + cap.bbox.height + 260)
        );
      }
      return undefined;
    };

    // Pair ONLY figure/diagram captions with images (NEVER steal Table/Bảng captions for <img>!)
    const figureCaptions = pageBlocks
      .filter(b => b.blockType === 'caption' && !this.isTableCaptionText(this.getBlockText(b, useTargetText)))
      .sort((a, b) => a.bbox.topY - b.bbox.topY);

    for (const cap of figureCaptions) {
      if (remainingImages.length === 0) break;
      let capPlain = this.stripMarkdownMarkers(this.getBlockText(cap, useTargetText));
      const matchIdx = findBestImageIndexForCaption(cap, capPlain);
      const [matchedImg] = remainingImages.splice(matchIdx, 1);
      consumedCaptionIds.add(cap.id);

      // Absorb an immediate figure footnote/note right beneath the caption if present
      const capBottom = cap.bbox.topY + cap.bbox.height;
      const noteFollower = pageBlocks.find(b => {
        if (b === cap || consumedCaptionIds.has(b.id) || b.ignored) return false;
        if (b.blockType !== 'paragraph' && b.blockType !== 'label' && b.blockType !== 'caption') return false;
        const txt = this.stripMarkdownMarkers(this.getBlockText(b, useTargetText));
        if (!/^(?:Ghi chú|Chú thích|Note|Nguồn|Source)\s*[:.]/i.test(txt)) return false;
        const dy = b.bbox.topY - capBottom;
        return dy >= -2 && dy <= 24 && Math.abs(b.bbox.x - cap.bbox.x) <= 36;
      });
      if (noteFollower) {
        consumedCaptionIds.add(noteFollower.id);
        capPlain = `${capPlain} ${this.stripMarkdownMarkers(this.getBlockText(noteFollower, useTargetText))}`;
      }

      const figBox = resolveBoxForImage(matchedImg, cap);
      if (figBox && matchedImg.dataUrl && matchedImg.sourceKind !== 'page_fallback') {
        renderedFigureBoxes.push(figBox);
      }

      items.push({
        kind: 'figure',
        topY: figBox ? Math.min(figBox.topY, cap.bbox.topY) : Math.max(0, cap.bbox.topY - 60),
        x: figBox ? figBox.x : cap.bbox.x,
        width: figBox ? figBox.width : cap.bbox.width,
        figure: {
          image: matchedImg,
          captionText: capPlain,
          pageNum: cap.pageNum
        }
      });
    }

    // Place any uncaptioned page images at their detected bbox / imageBox positions or bottom
    remainingImages.forEach((img, idx) => {
      const box = resolveBoxForImage(img) || imageBoxes[idx];
      if (box && img.dataUrl && img.sourceKind !== 'page_fallback') {
        renderedFigureBoxes.push(box);
      }
      items.push({
        kind: 'figure',
        topY: box ? box.topY : 99990 + idx,
        x: box ? box.x : 0,
        width: box ? box.width : 500,
        figure: {
          image: img,
          pageNum: img.pageNum ?? pageBlocks[0]?.pageNum ?? 1
        }
      });
    });

    const isBlockInsideRenderedFigure = (block: LayoutBlock): boolean => {
      if (renderedFigureBoxes.length === 0) return false;
      if (
        block.blockType === 'caption' ||
        block.blockType === 'table_cell' ||
        block.blockType === 'heading1' ||
        block.blockType === 'heading2' ||
        block.blockType === 'reference_heading' ||
        block.blockType === 'reference_entry'
      ) {
        return false;
      }
      const plain = this.stripMarkdownMarkers(this.getBlockText(block, useTargetText));
      if (plain.length >= 120) return false;

      const bArea = Math.max(1, block.bbox.width * block.bbox.height);
      const bCx = block.bbox.x + block.bbox.width / 2;
      const bCy = block.bbox.topY + block.bbox.height / 2;

      return renderedFigureBoxes.some(fb => {
        if (bCx < fb.x - 4 || bCx > fb.x + fb.width + 4 || bCy < fb.topY - 4 || bCy > fb.topY + fb.height + 4) {
          return false;
        }
        const ix1 = Math.max(block.bbox.x, fb.x - 4);
        const iy1 = Math.max(block.bbox.topY, fb.topY - 4);
        const ix2 = Math.min(block.bbox.x + block.bbox.width, fb.x + fb.width + 4);
        const iy2 = Math.min(block.bbox.topY + block.bbox.height, fb.topY + fb.height + 4);
        if (ix2 <= ix1 || iy2 <= iy1) return false;
        return ((ix2 - ix1) * (iy2 - iy1)) / bArea >= 0.72;
      });
    };

    for (const b of pageBlocks) {
      if (consumedCaptionIds.has(b.id)) continue;
      if (isBlockInsideRenderedFigure(b)) continue;
      items.push({
        kind: 'block',
        topY: b.bbox.topY,
        x: b.bbox.x,
        width: b.bbox.width,
        block: b
      });
    }

    items.sort((a, b) => {
      if (Math.abs(a.topY - b.topY) > 6) return a.topY - b.topY;
      return a.x - b.x;
    });

    return items;
  }

  private segmentPageIntoBands(
    items: PositionedItem[],
    pageBlocks: LayoutBlock[],
    pageWidth: number,
    pageHeight: number,
    imageBoxes: BoundingBox[]
  ): PageBand[] {
    if (items.length === 0) return [];

    // Detect prose gutter centers excluding table cells (table columns should stay unified as a <table>)
    const gutterSourceBlocks = pageBlocks.filter(
      b => b.blockType !== 'table_cell' && b.blockType !== 'reference_heading'
    );
    const gutterBands = this.pdfLayoutService.detectColumnGutterBands(
      gutterSourceBlocks.map(b => b.bbox),
      pageWidth,
      pageHeight,
      imageBoxes
    );

    // Fallback gutter detection using explicit columnIndex 0 / 1 bounds if detectColumnGutterBands returned empty
    let primaryGutterCenter: number | null = gutterBands.length > 0 ? gutterBands[0].center : null;
    if (primaryGutterCenter === null) {
      const col0 = gutterSourceBlocks.filter(b => b.columnIndex === 0 && b.bbox.width < pageWidth * 0.54);
      const col1 = gutterSourceBlocks.filter(b => b.columnIndex === 1 && b.bbox.width < pageWidth * 0.54);
      if (col0.length >= 1 && col1.length >= 1) {
        const maxLeft = Math.max(...col0.map(b => b.bbox.x + b.bbox.width));
        const minRight = Math.min(...col1.map(b => b.bbox.x));
        if (minRight >= maxLeft - 4) {
          primaryGutterCenter = (maxLeft + minRight) / 2;
        }
      }
    }

    if (primaryGutterCenter === null && gutterBands.length === 0) {
      return [{ kind: 'single', items }];
    }

    const centers = gutterBands.length > 0
      ? gutterBands.map(g => g.center).sort((a, b) => a - b)
      : [primaryGutterCenter!];

    // Pre-detect contiguous table_cell runs whose cells span across a column gutter
    const tableSpanningIds = new Set<string>();
    const tableCells = items.filter(it => it.kind === 'block' && it.block?.blockType === 'table_cell');
    if (tableCells.length >= 2) {
      const tableMinX = Math.min(...tableCells.map(c => c.x));
      const tableMaxX = Math.max(...tableCells.map(c => c.x + c.width));
      if (centers.some(c => tableMinX < c - 14 && tableMaxX > c + 14)) {
        for (const tc of tableCells) {
          if (tc.block) tableSpanningIds.add(tc.block.id);
        }
      }
    }

    const isSpanningItem = (item: PositionedItem): boolean => {
      if (item.kind === 'figure' && item.width > pageWidth * 0.56) return true;
      if (item.width > pageWidth * 0.56) return true;
      if (item.block) {
        if (item.block.blockType === 'reference_heading') return true;
        if (tableSpanningIds.has(item.block.id)) return true;
      }
      const left = item.x;
      const right = item.x + item.width;
      return centers.some(c => left < c - 18 && right > c + 18);
    };

    const getColumnSlot = (item: PositionedItem): number => {
      const midX = item.x + item.width / 2;
      for (let i = 0; i < centers.length; i++) {
        if (midX < centers[i]) return i;
      }
      return centers.length;
    };

    const rawBands: { spanning: boolean; items: PositionedItem[] }[] = [];
    for (const item of items) {
      const spanning = isSpanningItem(item);
      const last = rawBands[rawBands.length - 1];
      if (!last || last.spanning !== spanning) {
        rawBands.push({ spanning, items: [item] });
      } else {
        last.items.push(item);
      }
    }

    const bands: PageBand[] = [];
    const colCount = Math.min(3, centers.length + 1);

    for (const rb of rawBands) {
      if (rb.spanning) {
        bands.push({ kind: 'single', items: rb.items });
        continue;
      }

      const cols: PositionedItem[][] = Array.from({ length: colCount }, () => []);
      for (const item of rb.items) {
        const slot = Math.min(colCount - 1, getColumnSlot(item));
        cols[slot].push(item);
      }

      const populatedCols = cols.filter(c => c.length > 0);
      if (populatedCols.length >= 2) {
        for (const c of populatedCols) {
          c.sort((a, b) => {
            if (Math.abs(a.topY - b.topY) > 6) return a.topY - b.topY;
            return a.x - b.x;
          });
        }
        bands.push({ kind: 'multi_col', columns: populatedCols });
      } else {
        bands.push({ kind: 'single', items: rb.items });
      }
    }

    return bands;
  }

  private renderBandHtml(
    band: PageBand,
    pageWidth: number,
    useTargetText: boolean,
    hasDocumentH1: boolean
  ): string {
    if (band.kind === 'single') {
      return this.renderFlowItems(band.items || [], pageWidth, useTargetText, hasDocumentH1);
    }
    const cols = band.columns || [];
    if (cols.length < 2) {
      return this.renderFlowItems(cols[0] || [], pageWidth, useTargetText, hasDocumentH1);
    }
    const gridClass = cols.length === 3 ? 'pdf-editorial-3col' : 'pdf-editorial-2col';
    const colsHtml = cols
      .map(colItems => `<div class="pdf-col">${this.renderFlowItems(colItems, pageWidth, useTargetText, hasDocumentH1)}</div>`)
      .join('\n');
    return `<div class="${gridClass}">${colsHtml}</div>`;
  }

  private renderFlowItems(
    items: PositionedItem[],
    pageWidth: number,
    useTargetText: boolean,
    hasDocumentH1: boolean
  ): string {
    const out: string[] = [];
    let i = 0;

    while (i < items.length) {
      const cur = items[i];

      if (cur.kind === 'figure' && cur.figure) {
        out.push(this.renderFigureHtml(cur.figure));
        i++;
        continue;
      }

      const b = cur.block;
      if (!b) {
        i++;
        continue;
      }

      // 0. Attach preceding Table caption directly onto the immediately following table
      if (
        b.blockType === 'caption' &&
        this.isTableCaptionText(this.getBlockText(b, useTargetText)) &&
        i + 1 < items.length &&
        items[i + 1].kind === 'block' &&
        items[i + 1].block?.blockType === 'table_cell'
      ) {
        const capHtml = `<div class="pdf-table-caption">${this.formatInlineRichText(this.getBlockText(b, useTargetText), b.linkUrls, true)}</div>`;
        const cellBlocks: LayoutBlock[] = [];
        let j = i + 1;
        while (j < items.length && items[j].kind === 'block' && items[j].block?.blockType === 'table_cell') {
          cellBlocks.push(items[j].block!);
          j++;
        }
        out.push(this.renderTableBlocksHtml(cellBlocks, useTargetText, capHtml));
        i = j;
        continue;
      }

      // 1. Group consecutive table_cell blocks into an editorial Booktabs <table>
      if (b.blockType === 'table_cell') {
        const cellBlocks: LayoutBlock[] = [b];
        let j = i + 1;
        while (j < items.length && items[j].kind === 'block' && items[j].block?.blockType === 'table_cell') {
          cellBlocks.push(items[j].block!);
          j++;
        }
        out.push(this.renderTableBlocksHtml(cellBlocks, useTargetText));
        i = j;
        continue;
      }

      // 2. Group consecutive bullet blocks into <ul>
      if (b.blockType === 'bullet') {
        const bulletBlocks: LayoutBlock[] = [b];
        let j = i + 1;
        while (j < items.length && items[j].kind === 'block' && items[j].block?.blockType === 'bullet') {
          bulletBlocks.push(items[j].block!);
          j++;
        }
        out.push(this.renderBulletListHtml(bulletBlocks, useTargetText));
        i = j;
        continue;
      }

      // 3. Group reference_heading + reference_entry runs into a structured bibliography section
      if (b.blockType === 'reference_heading' || b.blockType === 'reference_entry') {
        let headingBlock: LayoutBlock | undefined;
        const entryBlocks: LayoutBlock[] = [];
        let j = i;
        if (b.blockType === 'reference_heading') {
          headingBlock = b;
          j++;
        }
        while (j < items.length && items[j].kind === 'block' && items[j].block?.blockType === 'reference_entry') {
          entryBlocks.push(items[j].block!);
          j++;
        }
        if (entryBlocks.length > 0 || headingBlock) {
          out.push(this.renderBibliographySectionHtml(headingBlock, entryBlocks, useTargetText));
          i = j;
          continue;
        }
      }

      // 4. Individual semantic block (heading, badge, caption, label, paragraph)
      out.push(this.renderSingleBlockHtml(b, pageWidth, useTargetText, hasDocumentH1));
      i++;
    }

    return out.join('\n');
  }

  private renderFigureHtml(fig: NonNullable<PositionedItem['figure']>): string {
    if (!fig.image?.dataUrl) return '';
    const altText = fig.captionText || `Hình minh họa trang ${fig.pageNum}`;
    const captionBlock = fig.captionText
      ? `<figcaption><span class="fig-badge">Hình · Tr. ${fig.pageNum}</span>${this.formatInlineRichText(fig.captionText, [], false)}</figcaption>`
      : `<figcaption><span class="fig-badge">Hình · Tr. ${fig.pageNum}</span>Hình minh họa từ tài liệu PDF.</figcaption>`;

    return `<figure class="document-figure">
  <img src="${this.escapeAttr(fig.image.dataUrl)}" alt="${this.escapeAttr(altText)}" loading="lazy" />
  ${captionBlock}
</figure>`;
  }

  private renderTableBlocksHtml(
    cellBlocks: LayoutBlock[],
    useTargetText: boolean,
    tableCaptionHtml = ''
  ): string {
    if (cellBlocks.length === 0) return '';
    // Cluster cells into rows by topY proximity OR vertical midpoint overlap (handles vertically centered cells in tall rows)
    const sorted = [...cellBlocks].sort((a, b) => {
      if (Math.abs(a.bbox.topY - b.bbox.topY) > 6) return a.bbox.topY - b.bbox.topY;
      return a.bbox.x - b.bbox.x;
    });

    const rows: LayoutBlock[][] = [];
    for (const cell of sorted) {
      const lastRow = rows[rows.length - 1];
      const tol = Math.max(8, cell.fontSize * 0.85);
      if (lastRow) {
        const rowTop = Math.min(...lastRow.map(c => c.bbox.topY));
        const rowBot = Math.max(...lastRow.map(c => c.bbox.topY + c.bbox.height));
        const cMidY = cell.bbox.topY + cell.bbox.height / 2;
        if (Math.abs(rowTop - cell.bbox.topY) <= tol || (cMidY >= rowTop - 2 && cMidY <= rowBot + 2)) {
          lastRow.push(cell);
          continue;
        }
      }
      rows.push([cell]);
    }

    for (const r of rows) {
      r.sort((a, b) => a.bbox.x - b.bbox.x);
    }

    // Single-column narrow cells look cleaner as normal paragraphs if only 1 cell per row and < 2 rows
    if (rows.length === 1 && rows[0].length === 1) {
      const singleHtml = this.renderSingleBlockHtml(rows[0][0], 595, useTargetText, true);
      return tableCaptionHtml ? `${tableCaptionHtml}\n${singleHtml}` : singleHtml;
    }

    // Build shared horizontal column slots across ALL rows so sparse rows keep exact column alignment
    interface TableColSlot {
      minX: number;
      maxX: number;
      center: number;
    }
    const colSlots: TableColSlot[] = [];
    const xSorted = [...cellBlocks].sort((a, b) => a.bbox.x - b.bbox.x);
    for (const cell of xSorted) {
      const cLeft = cell.bbox.x;
      const cRight = cell.bbox.x + cell.bbox.width;
      const cCenter = cLeft + cell.bbox.width / 2;

      let bestIdx = -1;
      let bestScore = -1;
      for (let i = 0; i < colSlots.length; i++) {
        const slot = colSlots[i];
        const overlap = Math.min(slot.maxX, cRight) - Math.max(slot.minX, cLeft);
        const minW = Math.max(1, Math.min(slot.maxX - slot.minX, cell.bbox.width));
        const sameColumn =
          overlap / minW >= 0.32 ||
          Math.abs(slot.minX - cLeft) <= 16 ||
          Math.abs(slot.center - cCenter) <= 20;
        if (sameColumn) {
          const score = overlap > 0 ? overlap : Math.max(1, 20 - Math.abs(slot.center - cCenter));
          if (score > bestScore) {
            bestScore = score;
            bestIdx = i;
          }
        }
      }

      if (bestIdx >= 0) {
        const slot = colSlots[bestIdx];
        slot.minX = Math.min(slot.minX, cLeft);
        slot.maxX = Math.max(slot.maxX, cRight);
        slot.center = (slot.minX + slot.maxX) / 2;
      } else {
        colSlots.push({ minX: cLeft, maxX: cRight, center: cCenter });
      }
    }
    colSlots.sort((a, b) => a.minX - b.minX);

    const resolveColSlotIndex = (cell: LayoutBlock): number => {
      const cLeft = cell.bbox.x;
      const cRight = cell.bbox.x + cell.bbox.width;
      const cCenter = cLeft + cell.bbox.width / 2;
      let bestIdx = 0;
      let bestOverlap = -Infinity;
      let bestDist = Infinity;

      for (let i = 0; i < colSlots.length; i++) {
        const slot = colSlots[i];
        const overlap = Math.min(slot.maxX, cRight) - Math.max(slot.minX, cLeft);
        const dist = Math.abs(slot.center - cCenter);
        if (overlap > bestOverlap || (overlap === bestOverlap && dist < bestDist)) {
          bestOverlap = overlap;
          bestDist = dist;
          bestIdx = i;
        }
      }
      return bestIdx;
    };

    const slottedRows: LayoutBlock[][][] = rows.map(row => {
      const slots: LayoutBlock[][] = Array.from({ length: colSlots.length }, () => []);
      for (const cell of row) {
        const idx = resolveColSlotIndex(cell);
        slots[idx].push(cell);
      }
      return slots;
    });

    const firstRowIsHeader =
      rows.length >= 2 &&
      (rows[0].every(c => c.isBold || c.isDarkBg) || rows[0].length >= 2);

    const headerHasCustomBanner =
      firstRowIsHeader &&
      rows[0].some(c => c.isDarkBg || (this.colorChroma(c.bgColor) >= 0.08 && this.relativeLuminance(c.bgColor) < 0.90));
    const headerRowStyleAttr = headerHasCustomBanner
      ? (() => {
          const sample = rows[0].find(c => c.isDarkBg || this.colorChroma(c.bgColor) >= 0.08) || rows[0][0];
          return ` style="background-color: ${this.rgbToHex(sample.bgColor)}; color: ${this.rgbToHex(sample.textColor)};"`;
        })()
      : '';

    const bodySlottedRows = firstRowIsHeader ? slottedRows.slice(1) : slottedRows;
    const isNumericValue = (raw: string): boolean => {
      const plain = this.stripMarkdownMarkers(raw).trim();
      if (!plain || plain.length > 36) return false;
      return (
        /^[<>≤≥±~]?\s*-?\d+(?:[.,]\d+)?(?:\s*%|\s*\([^)]+\)|\s*±\s*\d+(?:[.,]\d+)?|\s*(?:–|-|to)\s*\d+(?:[.,]\d+)?)?$/i.test(plain) ||
        /^p\s*[<=>≤≥]\s*0[.,]\d+$/i.test(plain)
      );
    };

    const colIsNumeric: boolean[] = colSlots.map((_slot, colIdx) => {
      if (colIdx === 0 && colSlots.length >= 2) return false;
      const nonEmpty = bodySlottedRows
        .flatMap(r => r[colIdx])
        .map(c => this.getBlockText(c, useTargetText))
        .filter(t => t.trim().length > 0);
      if (nonEmpty.length < 2) return false;
      const numHits = nonEmpty.filter(isNumericValue).length;
      return numHits / nonEmpty.length >= 0.6;
    });

    const renderSlottedRow = (rowSlots: LayoutBlock[][], tag: 'th' | 'td') =>
      rowSlots
        .map((cellsInSlot, colIdx) => {
          const classAttr = colIsNumeric[colIdx] ? ' class="cell-num"' : '';
          const thStyleAttr = tag === 'th' ? headerRowStyleAttr : '';
          if (cellsInSlot.length === 0) {
            return `<${tag}${classAttr}${thStyleAttr}></${tag}>`;
          }
          const innerHtml = cellsInSlot
            .map(cell => {
              const text = this.getBlockText(cell, useTargetText);
              return this.formatInlineRichText(text, cell.linkUrls, cell.isBold && tag === 'td');
            })
            .join('<br>');
          return `<${tag}${classAttr}${thStyleAttr}>${innerHtml}</${tag}>`;
        })
        .join('');

    if (firstRowIsHeader) {
      const thead = `<thead><tr>${renderSlottedRow(slottedRows[0], 'th')}</tr></thead>`;
      const tbody = `<tbody>${slottedRows.slice(1).map(r => `<tr>${renderSlottedRow(r, 'td')}</tr>`).join('')}</tbody>`;
      return `<div class="table-wrapper">${tableCaptionHtml}<table>${thead}${tbody}</table></div>`;
    }

    const tbody = `<tbody>${slottedRows.map(r => `<tr>${renderSlottedRow(r, 'td')}</tr>`).join('')}</tbody>`;
    return `<div class="table-wrapper">${tableCaptionHtml}<table>${tbody}</table></div>`;
  }

  private renderBulletListHtml(bulletBlocks: LayoutBlock[], useTargetText: boolean): string {
    const itemsHtml = bulletBlocks
      .map(b => {
        const raw = this.getBlockText(b, useTargetText);
        const stripped = raw.replace(/^\s*(?:[•▪◦●■‣⁃]|[-–—*](?=\s))\s*/u, '').trim();
        return `<li>${this.formatInlineRichText(stripped, b.linkUrls, false)}</li>`;
      })
      .join('\n');
    return `<ul>\n${itemsHtml}\n</ul>`;
  }

  private renderBibliographySectionHtml(
    headingBlock: LayoutBlock | undefined,
    entryBlocks: LayoutBlock[],
    useTargetText: boolean
  ): string {
    const headingText = headingBlock
      ? this.getBlockText(headingBlock, useTargetText)
      : 'Tài liệu tham khảo';
    const headingStyle = headingBlock ? this.buildHeadingStyleAttr(headingBlock, true) : '';
    const cleanHeadingHtml = this.formatInlineRichText(headingText, headingBlock?.linkUrls || [], true);

    const entriesHtml = entryBlocks
      .map(entry => {
        const raw = this.getBlockText(entry, useTargetText);
        return `<p class="bibliography-entry">${this.formatInlineRichText(raw, entry.linkUrls, false)}</p>`;
      })
      .join('\n');

    return `<section class="bibliography-specialized" data-layout-role="bibliography-section">
  <h2 class="bibliography-heading"${headingStyle}>${cleanHeadingHtml}</h2>
  ${entriesHtml}
</section>`;
  }

  private renderSingleBlockHtml(
    block: LayoutBlock,
    pageWidth: number,
    useTargetText: boolean,
    hasDocumentH1: boolean
  ): string {
    const text = this.getBlockText(block, useTargetText);
    if (!text.trim()) return '';

    // Colored / dark-background banner heading or callout box
    if (block.isDarkBg && (block.blockType === 'heading1' || block.blockType === 'heading2' || block.blockType === 'heading3' || block.bbox.width > pageWidth * 0.35)) {
      const bgHex = this.rgbToHex(block.bgColor);
      const fgHex = this.rgbToHex(block.textColor);
      const isHeading = block.blockType === 'heading1' || block.blockType === 'heading2' || block.blockType === 'heading3';
      const innerTag = isHeading ? (block.blockType === 'heading3' ? 'h3' : 'h2') : 'p';
      const innerHtml = this.formatInlineRichText(text, block.linkUrls, isHeading || block.isBold);
      return `<div class="pdf-callout-banner" style="background-color: ${bgHex}; color: ${fgHex};"><${innerTag} style="color: ${fgHex}; font-weight: ${block.isBold || isHeading ? 700 : 500};">${innerHtml}</${innerTag}></div>`;
    }

    if (block.blockType === 'badge') {
      const bgHex = this.rgbToHex(block.bgColor);
      const fgHex = this.rgbToHex(block.textColor);
      const bgLum = this.relativeLuminance(block.bgColor);
      const useCustomBg = block.isDarkBg || this.colorChroma(block.bgColor) >= 0.08 || bgLum < 0.94;
      const styleAttr = useCustomBg
        ? ` style="background-color: ${bgHex}; color: ${fgHex};"`
        : (this.shouldApplyInlineChromaticColor(block.textColor) ? ` style="color: ${fgHex};"` : '');
      return `<div class="pdf-badge-card"${styleAttr}>${this.formatInlineRichText(text, block.linkUrls, block.isBold)}</div>`;
    }

    if (block.blockType === 'heading1' || block.blockType === 'heading2' || block.blockType === 'heading3' || block.blockType === 'toc') {
      const tag = block.blockType === 'heading1'
        ? (hasDocumentH1 ? 'h2' : 'h1')
        : (block.blockType === 'heading3' ? 'h3' : 'h2');
      const styleAttr = this.buildHeadingStyleAttr(block, tag === 'h1' ? false : block.isBold || true);
      const contentHtml = this.formatHeadingInlineText(text, block.linkUrls);
      return `<${tag}${styleAttr}>${contentHtml}</${tag}>`;
    }

    if (block.blockType === 'caption') {
      return `<p class="pdf-label-line"><em>${this.formatInlineRichText(text, block.linkUrls, false)}</em></p>`;
    }

    if (block.blockType === 'label') {
      const styleParts: string[] = [];
      if (this.shouldApplyInlineChromaticColor(block.textColor)) {
        styleParts.push(`color: ${this.rgbToHex(block.textColor)}`);
      }
      if (block.isBold) {
        styleParts.push('font-weight: 700');
      }
      const styleAttr = styleParts.length ? ` style="${styleParts.join('; ')}"` : '';
      return `<p class="pdf-label-line"${styleAttr}>${this.formatInlineRichText(text, block.linkUrls, block.isBold)}</p>`;
    }

    // Standard prose paragraph (preserving intentional short-line breaks inside metadata/address blocks)
    const lines = text.split(/\n+/).map(l => l.trim()).filter(Boolean);
    const styleParts: string[] = [];
    if (this.shouldApplyInlineChromaticColor(block.textColor)) {
      styleParts.push(`color: ${this.rgbToHex(block.textColor)}`);
    }
    if (block.alignment === 'center' && text.length <= 160) {
      styleParts.push('text-align: center');
    } else if (block.alignment === 'right' && text.length <= 120) {
      styleParts.push('text-align: right');
    }
    const styleAttr = styleParts.length ? ` style="${styleParts.join('; ')}"` : '';

    if (lines.length > 1) {
      const joined = lines
        .map(line => this.formatInlineRichText(line, block.linkUrls, block.isBold))
        .join('<br />\n');
      return `<p${styleAttr}>${joined}</p>`;
    }

    return `<p${styleAttr}>${this.formatInlineRichText(text, block.linkUrls, block.isBold)}</p>`;
  }

  private getBlockText(block: LayoutBlock, useTargetText: boolean): string {
    if (useTargetText) {
      const tr = (block.targetText || '').trim();
      if (tr) return tr;
    }
    return (block.sourceText || block.targetText || '').trim();
  }

  private stripMarkdownMarkers(text: string): string {
    return (text || '').replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1').replace(/\s+/g, ' ').trim();
  }

  private formatHeadingInlineText(rawText: string, linkUrls: string[]): string {
    const trimmed = rawText.trim();
    // If entire heading is wrapped in **...**, unwrap outer bold marker since heading CSS is already bold
    const fullBoldMatch = trimmed.match(/^\*\*([^*]+)\*\*$/);
    const normalized = fullBoldMatch ? fullBoldMatch[1].trim() : trimmed;
    return this.formatInlineRichText(normalized, linkUrls, false);
  }

  private formatInlineRichText(rawText: string, linkUrls: string[] = [], wrapWholeBold = false): string {
    const text = (rawText || '').trim();
    if (!text) return '';

    const tokens: string[] = [];
    const regex = /(\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|\*[^*]+\*|https?:\/\/[^\s<>()]+[^\s<>().,;:'"])/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        tokens.push(this.escapeHtml(text.slice(lastIndex, match.index)));
      }
      const seg = match[0];
      if (seg.startsWith('***') && seg.endsWith('***')) {
        tokens.push(`<strong><em>${this.escapeHtml(seg.slice(3, -3))}</em></strong>`);
      } else if (seg.startsWith('**') && seg.endsWith('**')) {
        tokens.push(`<strong>${this.escapeHtml(seg.slice(2, -2))}</strong>`);
      } else if (seg.startsWith('*') && seg.endsWith('*')) {
        tokens.push(`<em>${this.escapeHtml(seg.slice(1, -1))}</em>`);
      } else if (/^https?:\/\//i.test(seg)) {
        const safeUrl = this.sanitizeUrl(seg);
        tokens.push(safeUrl ? `<a href="${this.escapeAttr(safeUrl)}" target="_blank" rel="noopener noreferrer">${this.escapeHtml(seg)}</a>` : this.escapeHtml(seg));
      } else {
        tokens.push(this.escapeHtml(seg));
      }
      lastIndex = regex.lastIndex;
    }

    if (lastIndex < text.length) {
      tokens.push(this.escapeHtml(text.slice(lastIndex)));
    }

    let html = tokens.join('');
    if (wrapWholeBold && !/^<strong>[\s\S]*<\/strong>$/.test(html)) {
      html = `<strong>${html}</strong>`;
    }

    // Attach primary annotation link if the block had a link annotation and text didn't render a URL inline
    if (linkUrls.length > 0 && !html.includes('<a ')) {
      const safeUrl = this.sanitizeUrl(linkUrls[0]);
      if (safeUrl) {
        html = `<a href="${this.escapeAttr(safeUrl)}" target="_blank" rel="noopener noreferrer">${html}</a>`;
      }
    }

    return html;
  }

  private buildHeadingStyleAttr(block: LayoutBlock, ensureBold: boolean): string {
    const parts: string[] = [];
    if (this.shouldApplyInlineChromaticColor(block.textColor)) {
      parts.push(`color: ${this.rgbToHex(block.textColor)}`);
    }
    if (ensureBold || block.isBold) {
      parts.push(`font-weight: ${block.blockType === 'heading1' ? 800 : 700}`);
    }
    if (block.alignment === 'center') {
      parts.push('text-align: center');
    }
    return parts.length > 0 ? ` style="${parts.join('; ')}"` : '';
  }

  private shouldApplyInlineChromaticColor(color: RgbColor): boolean {
    if (!color) return false;
    const chroma = this.colorChroma(color);
    const lum = this.relativeLuminance(color);
    // Preserve authentic colored headings/text (blue, teal, red, amber, purple) while letting neutral black adapt to Dark/Sepia themes
    return chroma >= 0.10 && lum <= 0.72;
  }

  private colorChroma(c: RgbColor): number {
    return Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
  }

  private relativeLuminance(c: RgbColor): number {
    const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  }

  private rgbToHex(c: RgbColor): string {
    const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
    return `#${toHex(c.r)}${toHex(c.g)}${toHex(c.b)}`;
  }

  private sanitizeUrl(raw: string): string {
    const trimmed = (raw || '').trim();
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    return '';
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  private escapeAttr(str: string): string {
    return this.escapeHtml(str);
  }
}
