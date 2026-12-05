import { Injectable, inject } from '@angular/core';
import { LayoutAnalysisService } from './layout-analysis.service';
import { HtmlParagraphSegmenterService } from './html-paragraph-segmenter.service';

export interface ExtractedImage {
  id: string;
  dataUrl: string;
  pageNum?: number;
  aliases?: string[];
  bbox?: {
    x: number;
    topY: number;
    width: number;
    height: number;
  };
  sourceKind?: 'native' | 'diagram_crop' | 'page_fallback';
}

@Injectable({
  providedIn: 'root'
})
export class ImageProcessorService {
  private layoutAnalysis = inject(LayoutAnalysisService);
  private paragraphSegmenter = inject(HtmlParagraphSegmenterService);
  extractImagesFromHtml(html: string): { cleanHtml: string; extractedImages: ExtractedImage[] } {
    const extractedImages: ExtractedImage[] = [];
    
    const regex = /(?:src|href|data)=(['"])(data:image\/.*?)\1|url\((['"]?)(data:image\/.*?)\3\)/gi;
    
    const cleanHtml = html.replace(regex, (match, q1, g1, q2, g2) => {
      const dataUrl = g1 || g2;
      const id = `img_placeholder_${crypto.randomUUID()}`;
      extractedImages.push({ id, dataUrl });
      return match.replace(dataUrl, id);
    });

    return { cleanHtml, extractedImages };
  }

  extractHtml(text: string): string {
    if (!text) return '';
    let cleaned = text.trim();
    
    // Check for standard code block ```html ... ``` or unclosed ```html ...
    const codeBlockMatch = cleaned.match(/^```(?:html|xml)?\s*\n?([\s\S]*?)(?:\n?```)?$/i);
    if (codeBlockMatch && codeBlockMatch[1]) {
      cleaned = codeBlockMatch[1].trim();
    } else {
      const innerMatch = cleaned.match(/```(?:html|xml)?\s*\n?([\s\S]*?)(?:\n?```|$)/i);
      if (innerMatch && innerMatch[1]) {
        cleaned = innerMatch[1].trim();
      }
    }
    
    // If output starts with <!DOCTYPE or <html or contains <body, ensure everything before <!DOCTYPE is stripped if preamble text exists
    const docTypeIdx = cleaned.indexOf('<!DOCTYPE');
    const htmlTagIdx = cleaned.indexOf('<html');
    const startIdx = docTypeIdx !== -1 ? docTypeIdx : htmlTagIdx;
    if (startIdx > 0) {
      cleaned = cleaned.substring(startIdx).trim();
    }

    return cleaned;
  }

  /**
   * Resolves extracted images inside a single HTML document or page-window fragment,
   * keeping any missed images localized right at the end of that fragment rather than
   * dumping all late-page figures at the bottom of a long multi-page file.
   */
  resolveImagesInHtmlFragment(
    html: string,
    extractedImages: ExtractedImage[],
    globalUsedImageIds?: Set<string>
  ): string {
    if (!html) return html;
    let processedHtml = html;
    const usedImageIds = globalUsedImageIds ?? new Set<string>();
    const localUsedIds = new Set<string>();
    const hasExtractedImages = extractedImages && extractedImages.length > 0;

    if (hasExtractedImages) {
      const aliasMap = new Map<string, ExtractedImage>();

      const cleanKey = (k: string): string => {
        return k.toLowerCase()
          .replace(/[\][]/g, '')
          .replace(/^.*[\\/]/, '')
          .replace(/\.(png|jpe?g|webp|gif|svg)$/i, '')
          .replace(/[\s\-_]+/g, '_')
          .trim();
      };

      for (let index = 0; index < extractedImages.length; index++) {
        const img = extractedImages[index];
        const num = index + 1;
        const paddedNum = num < 10 ? `0${num}` : `${num}`;
        const pageNum = img.pageNum || num;
        const paddedPage = pageNum < 10 ? `0${pageNum}` : `${pageNum}`;

        const registerKey = (rawK: string) => {
          if (!rawK) return;
          const k1 = rawK.toLowerCase().trim();
          const k2 = cleanKey(rawK);
          if (!aliasMap.has(k1)) aliasMap.set(k1, img);
          if (!aliasMap.has(k2)) aliasMap.set(k2, img);
          const kNoUnder = k2.replace(/_/g, '');
          if (!aliasMap.has(kNoUnder)) aliasMap.set(kNoUnder, img);
        };

        registerKey(img.id);
        if (img.aliases) {
          for (const alias of img.aliases) {
            registerKey(alias);
          }
        }

        const baseVariants = [
          `img_${num}`, `img_${paddedNum}`, `img${num}`, `img${paddedNum}`, `img-${num}`,
          `image_${num}`, `image_${paddedNum}`, `image${num}`, `image${paddedNum}`, `image-${num}`,
          `fig_${num}`, `fig_${paddedNum}`, `figure_${num}`, `figure_${paddedNum}`, `fig${num}`,
          `hinh_${num}`, `hinh_${paddedNum}`, `hinh${num}`, `hinh${paddedNum}`,
          `so_do_${num}`, `so_do${num}`, `sodo_${num}`, `sodo${num}`,
          `bieu_do_${num}`, `bieu_do${num}`, `bieudo_${num}`, `bieudo${num}`,
          `anh_${num}`, `anh_${paddedNum}`, `anh${num}`,
          `page_${pageNum}`, `page_${paddedPage}`, `page${pageNum}`, `page${paddedPage}`,
          `trang_${pageNum}`, `trang_${paddedPage}`, `trang${pageNum}`,
          `page_${pageNum}_img_${num}`, `p${pageNum}_img${num}`
        ];

        for (const variant of baseVariants) {
          registerKey(variant);
          for (const letter of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', '1', '2', '3', '4']) {
            registerKey(`${variant}${letter}`);
            registerKey(`${variant}_${letter}`);
            registerKey(`${variant}-${letter}`);
          }
        }
      }

      processedHtml = processedHtml.replace(/!\[([^\]]*)\]\(\s*([^)\s]+)\s*\)/gi, (match, altText, rawKey) => {
        const cleaned = cleanKey(rawKey);
        const img = aliasMap.get(cleaned) || aliasMap.get(rawKey.toLowerCase().trim());
        if (img) {
          usedImageIds.add(img.id);
          localUsedIds.add(img.id);
          return `<figure class="document-figure"><img src="${img.dataUrl}" alt="${altText || 'Hình ảnh tài liệu'}"><figcaption><span class="fig-badge">Hình ảnh</span> ${altText || 'Hình ảnh từ tài liệu gốc'}</figcaption></figure>`;
        }
        return match;
      });

      const placeholderRegex = /(?:\[(?:IMAGE|HÌNH|HÌNH ẢNH|SƠ ĐỒ|BIỂU ĐỒ|FIGURE|FIG):\s*([^\]]+)\]|\{\{(?:IMAGE|FIGURE):\s*([^}]+)\}\}|<!--\s*(?:IMAGE|FIGURE):\s*([^-]+)\s*-->)/gi;
      processedHtml = processedHtml.replace(placeholderRegex, (match, g1, g2, g3) => {
        const rawKey = (g1 || g2 || g3 || '').trim();
        const cleaned = cleanKey(rawKey);
        const img = aliasMap.get(cleaned) || aliasMap.get(rawKey.toLowerCase().trim());
        if (img) {
          usedImageIds.add(img.id);
          localUsedIds.add(img.id);
          return `<figure class="document-figure"><img src="${img.dataUrl}" alt="Hình ảnh tài liệu"><figcaption><span class="fig-badge">Hình ảnh</span> Hình ảnh minh họa từ tài liệu gốc</figcaption></figure>`;
        }
        return match;
      });

      const extractImgAttr = (attrs: string, name: string): string => {
        const quoted = attrs.match(new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, 'i'));
        if (quoted) return quoted[2].trim();
        const unquoted = attrs.match(new RegExp(`\\b${name}\\s*=\\s*([^\\s"'=<>\`]+)`, 'i'));
        return unquoted ? unquoted[1].trim() : '';
      };

      const stripImgLayoutAttrs = (attrs: string): string => {
        return attrs
          .replace(/\/\s*$/g, '')
          .replace(/\b(?:src|data-src|loading|style|width|height|onerror)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi, '')
          .replace(/\s{2,}/g, ' ')
          .trim();
      };

      let imgTagCounter = 0;
      processedHtml = processedHtml.replace(/<img\b([^>]*?)>/gi, (fullTag, rawAttrs: string) => {
        const srcAttr = extractImgAttr(rawAttrs, 'src');
        const dataSrcAttr = extractImgAttr(rawAttrs, 'data-src');
        const isBlankSrc = !srcAttr || srcAttr === '#' || srcAttr === 'about:blank';
        const rawSrc = isBlankSrc ? dataSrcAttr : srcAttr;
        if (!rawSrc) {
          return fullTag;
        }

        const cleanedAttrs = stripImgLayoutAttrs(rawAttrs);
        const attrPrefix = cleanedAttrs ? ` ${cleanedAttrs}` : '';
        const embeddedTokenMatch = rawSrc.match(/\b(fig_ai_\d+|img_placeholder_[a-f0-9-]+)\b/i);

        const isExternalOrData =
          rawSrc.startsWith('data:') ||
          rawSrc.startsWith('blob:') ||
          ((rawSrc.startsWith('http://') || rawSrc.startsWith('https://')) && !embeddedTokenMatch);

        if (isExternalOrData) {
          const matchedData = extractedImages.find(im => im.dataUrl === rawSrc);
          if (matchedData) {
            usedImageIds.add(matchedData.id);
            localUsedIds.add(matchedData.id);
          }
          return `<img${attrPrefix} src="${rawSrc}" loading="lazy" style="max-width: 100%; height: auto; display: block; margin: 0 auto; border-radius: 8px;">`;
        }

        const lookupKey = embeddedTokenMatch ? embeddedTokenMatch[1] : rawSrc;
        const cleaned = cleanKey(lookupKey);
        const rawLower = lookupKey.toLowerCase().trim();
        let matched: ExtractedImage | undefined;

        if (aliasMap.has(cleaned)) {
          matched = aliasMap.get(cleaned);
        } else if (aliasMap.has(rawLower)) {
          matched = aliasMap.get(rawLower);
        }

        if (!matched) {
          const stripped = cleaned.replace(/[a-z]$/i, '').replace(/_$/i, '');
          if (aliasMap.has(stripped)) {
            matched = aliasMap.get(stripped);
          }
        }

        if (!matched) {
          const numMatch = cleaned.match(/\d+/);
          if (numMatch) {
            const num = parseInt(numMatch[0], 10);
            const byPage = extractedImages.find(im => im.pageNum === num);
            if (byPage) {
              matched = byPage;
            } else if (num >= 1 && num <= extractedImages.length) {
              matched = extractedImages[num - 1];
            }
          }
        }

        if (!matched) {
          const nextUnused = extractedImages.find(im => !localUsedIds.has(im.id));
          if (nextUnused) {
            matched = nextUnused;
          } else {
            matched = extractedImages[imgTagCounter % extractedImages.length];
          }
        }

        imgTagCounter++;

        if (matched) {
          usedImageIds.add(matched.id);
          localUsedIds.add(matched.id);
          return `<img${attrPrefix} src="${matched.dataUrl}" loading="lazy" style="max-width: 100%; height: auto; display: block; margin: 0 auto; border-radius: 8px;">`;
        }

        return `<img${attrPrefix} src="${extractedImages[0].dataUrl}" loading="lazy" style="max-width: 100%; height: auto; display: block; margin: 0 auto; border-radius: 8px;">`;
      });

      const unusedImages = extractedImages.filter(im => !localUsedIds.has(im.id) && !usedImageIds.has(im.id));
      if (unusedImages.length > 0) {
        const additionalFiguresHtml = unusedImages.map(img => {
          usedImageIds.add(img.id);
          const pageInfo = img.pageNum ? ` (Trang ${img.pageNum})` : '';
          return `
<figure class="document-figure">
  <img src="${img.dataUrl}" alt="Hình ảnh từ tài liệu gốc${pageInfo}" loading="lazy">
  <figcaption>
    <span class="fig-badge">Hình ảnh gốc</span>
    <span>Hình ảnh / Sơ đồ trích xuất từ tài liệu gốc${pageInfo}</span>
  </figcaption>
</figure>`;
        }).join('\n');

        const figuresBlock = `
<div class="document-supplementary-figures">
  <h3>Hình ảnh &amp; Sơ đồ bổ sung từ tài liệu gốc</h3>
  <p>Toàn bộ hình ảnh, sơ đồ và biểu đồ trong phần tài liệu này được lưu giữ đầy đủ:</p>
  ${additionalFiguresHtml}
</div>`;

        if (processedHtml.includes('<section id="references"') || processedHtml.includes('<div class="references-section"') || processedHtml.includes('id="tai-lieu-tham-khao"')) {
          processedHtml = processedHtml.replace(/(<section id="references"|<div class="references-section"|<h2[^>]*id="tai-lieu-tham-khao")/i, `${figuresBlock}\n$1`);
        } else if (processedHtml.includes('</div>\n</body>')) {
          processedHtml = processedHtml.replace('</div>\n</body>', `${figuresBlock}\n</div>\n</body>`);
        } else if (processedHtml.includes('</body>')) {
          processedHtml = processedHtml.replace('</body>', `${figuresBlock}\n</body>`);
        } else {
          processedHtml += figuresBlock;
        }
      }
    } else {
      const renderSchematicCard = (captionHtml: string) => `
<div class="figure-schematic-card">
  <div class="figure-schematic-header">
    <span class="fig-badge">Sơ đồ / Hình minh họa</span>
  </div>
  <div class="figure-schematic-body">
    <p class="figure-caption-text">${captionHtml}</p>
    <p class="figure-schematic-note">Sơ đồ cấu trúc từ tài liệu gốc.</p>
  </div>
</div>`;

      processedHtml = processedHtml.replace(/<figure\b([^>]*?)>([\s\S]*?)<img\b([^>]*?)src=["']([^"']+)["']([^>]*)>([\s\S]*?)<\/figure>/gi, (fullFigure, _figAttrs, beforeImg, _imgBefore, rawSrc, _imgAfter, afterImg) => {
        const hasInternalToken = /\b(fig_ai_\d+|img_placeholder_[a-f0-9-]+)\b/i.test(rawSrc);
        if ((rawSrc.startsWith('data:') || rawSrc.startsWith('http://') || rawSrc.startsWith('https://')) && !hasInternalToken) {
          return fullFigure;
        }
        const captionMatch = afterImg.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i) || beforeImg.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i);
        const captionHtml = captionMatch ? captionMatch[1].trim() : 'Sơ đồ / Hình minh họa từ tài liệu gốc';
        return renderSchematicCard(captionHtml);
      });

      processedHtml = processedHtml.replace(/<img\b([^>]*?)src=["']([^"']+)["']([^>]*)>/gi, (fullTag, before, rawSrc, after) => {
        const hasInternalToken = /\b(fig_ai_\d+|img_placeholder_[a-f0-9-]+)\b/i.test(rawSrc);
        if ((rawSrc.startsWith('data:') || rawSrc.startsWith('blob:') || rawSrc.startsWith('http://') || rawSrc.startsWith('https://')) && !hasInternalToken) {
          return fullTag;
        }
        const altMatch = `${before} ${after}`.match(/\balt=["']([^"']+)["']/i);
        return renderSchematicCard(altMatch ? altMatch[1].trim() : 'Sơ đồ / Hình minh họa từ tài liệu gốc');
      });
    }

    return processedHtml;
  }

  postProcessHtml(html: string, extractedImages: ExtractedImage[], formatBibliography = true): string {
    if (!html) return html;
    let processedHtml = this.resolveImagesInHtmlFragment(html, extractedImages);

    // 2. Wrap any raw unwrapped <table> with <div class="table-wrapper">
    processedHtml = this.wrapTables(processedHtml);

    // 3. Automated Layout Analysis: scan & mark bibliographic/reference sections for specialized readability
    if (formatBibliography) {
      processedHtml = this.layoutAnalysis.markAndFormatHtmlBibliography(processedHtml, true).html;
    }

    // 3.5. Automatic Paragraph Segmentation via sentence-structure & line-end analysis
    processedHtml = this.paragraphSegmenter.segmentHtmlParagraphs(processedHtml).segmentedHtml;

    // 4. Enhance with Master Editorial Layout, Typography & Interactive Tools
    processedHtml = this.enhanceMasterLayoutAndStyles(processedHtml);

    return processedHtml;
  }

  private wrapTables(html: string): string {
    // If a table is already inside a table-wrapper, don't double wrap
    return html.replace(
      /(<div\b[^>]*class=["'][^"']*table-wrapper[^"']*["'][^>]*>\s*(?:<p\b[^>]*class=["'][^"']*pdf-table-caption[^"']*["'][^>]*>[\s\S]*?<\/p>\s*)?)?<table\b([^>]*)>([\s\S]*?)<\/table>/gi,
      (match, existingWrapper, attrs, content) => {
        if (existingWrapper) return match;
        return `<div class="table-wrapper"><table${attrs}>${content}</table></div>`;
      }
    );
  }

  upgradeHtmlEditorialLayout(
    html: string,
    preset: 'editorial_sans' | 'editorial_serif' = 'editorial_sans',
    formatBibliography = true
  ): string {
    if (!html) return html;
    let updated = html;

    // Strip outdated injected master styles, progress bar, lightbox & reader toolbar safely without leaving orphan </div>
    if (typeof DOMParser !== 'undefined' && /<(?:!DOCTYPE|html|body)\b/i.test(updated)) {
      const doc = new DOMParser().parseFromString(updated, 'text/html');
      doc.querySelectorAll(
        '#master-publication-styles, #doc-reader-logic, #doc-read-progress, #doc-lightbox, #doc-toc-overlay, #doc-toc-drawer, #doc-reader-bar, .doc-reader-toolbar, #doc-masthead-bar'
      ).forEach(el => el.remove());
      updated = `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
    } else {
      updated = updated.replace(/<style\s+id=["']master-publication-styles["'][^>]*>[\s\S]*?<\/style>/i, '');
      updated = updated.replace(/<!--\s*Reader Tools & Navigation Helper\s*-->[\s\S]*?<script\s+id=["']doc-reader-logic["'][^>]*>[\s\S]*?<\/script>/i, '');
      updated = updated.replace(/<script\s+id=["']doc-reader-logic["'][^>]*>[\s\S]*?<\/script>/gi, '');
      updated = updated.replace(/<div\s+id=["']doc-read-progress["'][^>]*>[\s\S]*?<\/div>/gi, '');
      updated = updated.replace(/<div\s+id=["']doc-lightbox["'][^>]*>[\s\S]*?<div\s+id=["']doc-lightbox-caption["'][^>]*>[\s\S]*?<\/div>\s*<\/div>/gi, '');
      updated = updated.replace(/<div\s+id=["']doc-toc-overlay["'][^>]*>[\s\S]*?<\/div>/gi, '');
      updated = updated.replace(/<div\s+id=["']doc-toc-drawer["'][^>]*>[\s\S]*?<div\s+id=["']doc-toc-list["'][^>]*>[\s\S]*?<\/div>\s*<\/div>/gi, '');
      updated = updated.replace(/<div\b[^>]*id=["']doc-reader-bar["'][^>]*>[\s\S]*?(?=<script\b|<\/body>)/gi, '');
      updated = updated.replace(/<div\s+id=["']doc-masthead-bar["'][^>]*>[\s\S]*?<\/div>/gi, '');
    }

    if (formatBibliography) {
      updated = this.layoutAnalysis.markAndFormatHtmlBibliography(updated, true, true).html;
    } else {
      updated = this.layoutAnalysis.stripBibliographyFormatting(updated);
    }

    updated = this.paragraphSegmenter.segmentHtmlParagraphs(updated).segmentedHtml;
    updated = this.enhanceMasterLayoutAndStyles(updated);

    const fontAttr = preset === 'editorial_serif' ? 'serif' : 'sans';
    if (/<html\b([^>]*)>/i.test(updated)) {
      updated = updated.replace(/<html\b([^>]*)>/i, (m, attrs) => {
        const cleanedAttrs = attrs.replace(/\sdata-font=["'][^"']*["']/gi, '');
        return `<html${cleanedAttrs} data-font="${fontAttr}">`;
      });
    }
    return updated;
  }

  private enhanceMasterLayoutAndStyles(html: string): string {
    let result = html.trim();

    // Ensure fundamental HTML structure
    if (!result.includes('<!DOCTYPE html>') && !result.includes('<html')) {
      result = `<!DOCTYPE html>\n<html lang="vi" data-font="sans" data-measure="comfort">\n<head>\n<meta charset="UTF-8">\n<meta name="viewport" content="width=device-width, initial-scale=1.0">\n<title>Tài liệu dịch thuật</title>\n</head>\n<body>\n<div class="document-container">\n${result}\n</div>\n</body>\n</html>`;
    }

    // Wrap body content in a clean document-container if not present
    if (result.includes('<body') && !result.includes('class="document-container"')) {
      result = result.replace(/<body([^>]*)>([\s\S]*?)<\/body>/i, (match, bodyAttrs, bodyContent) => {
        return `<body${bodyAttrs}>\n<div class="document-container">\n${bodyContent.trim()}\n</div>\n</body>`;
      });
    }

    const masterStyles = `
<style id="master-publication-styles">
  @import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:ital,wght@0,400;0,500;0,600;0,700;0,800;1,400;1,600&family=Lora:ital,wght@0,400;0,500;0,600;0,700;1,400;1,600&family=JetBrains+Mono:wght@400;500&display=swap');

  :root {
    --bg-canvas: #f6f5f1;
    --bg-document: #ffffff;
    --text-primary: #14181f;
    --text-secondary: #435066;
    --text-muted: #64748b;
    --border-color: #e2e8f0;
    --border-subtle: #edeff2;
    --accent-color: #1e3a8a;
    --accent-light: #eff4ff;
    --accent-dark: #172554;
    --card-bg: #faf9f6;
    --card-border: #e5e7eb;
    --table-header-bg: #f4f5f7;
    --table-header-text: #0f172a;
    --table-row-even: #fafbfc;
    --table-row-hover: #f1f5f9;
    --code-bg: #0f172a;
    --code-text: #f8fafc;
    --shadow-document: 0 12px 36px -12px rgba(15, 23, 42, 0.08), 0 0 0 1px rgba(15, 23, 42, 0.05);
    --base-font-size: 16.5px;
    --line-height: 1.76;
    --font-reading: 'Plus Jakarta Sans', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    --font-display: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;
    --prose-max-w: 68ch;
  }

  [data-font="serif"] {
    --font-reading: 'Lora', Georgia, 'Times New Roman', serif;
    --font-display: 'Lora', Georgia, serif;
    --line-height: 1.82;
  }

  [data-measure="wide"] {
    --prose-max-w: 100%;
  }

  [data-theme="sepia"] {
    --bg-canvas: #f2ece1;
    --bg-document: #fcf9f2;
    --text-primary: #1c1917;
    --text-secondary: #44403c;
    --text-muted: #78716c;
    --border-color: #e5dccd;
    --border-subtle: #efe8dc;
    --accent-color: #9a3412;
    --accent-light: #f6eadf;
    --accent-dark: #7c2d12;
    --card-bg: #f6f0e6;
    --card-border: #e2d6c3;
    --table-header-bg: #ede3d3;
    --table-header-text: #1c1917;
    --table-row-even: #f8f2e8;
    --table-row-hover: #ece2d1;
    --code-bg: #292524;
    --code-text: #fafaf9;
    --shadow-document: 0 12px 34px -10px rgba(41, 37, 36, 0.1), 0 0 0 1px rgba(41, 37, 36, 0.06);
  }

  [data-theme="dark"] {
    --bg-canvas: #090d16;
    --bg-document: #111827;
    --text-primary: #f1f5f9;
    --text-secondary: #cbd5e1;
    --text-muted: #94a3b8;
    --border-color: #1f2937;
    --border-subtle: #1a2232;
    --accent-color: #93c5fd;
    --accent-light: #172554;
    --accent-dark: #bfdbfe;
    --card-bg: #161f30;
    --card-border: #263248;
    --table-header-bg: #1b2538;
    --table-header-text: #f8fafc;
    --table-row-even: #141c2b;
    --table-row-hover: #1e293b;
    --code-bg: #030712;
    --code-text: #e2e8f0;
    --shadow-document: 0 14px 36px -8px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(255, 255, 255, 0.06);
  }

  *, *::before, *::after {
    box-sizing: border-box;
  }

  html {
    scroll-behavior: smooth;
    font-size: var(--base-font-size);
  }

  body {
    margin: 0;
    padding: clamp(16px, 2.8vw, 34px) clamp(12px, 2.2vw, 24px) 92px;
    background-color: var(--bg-canvas);
    color: var(--text-primary);
    font-family: var(--font-reading);
    line-height: var(--line-height);
    text-rendering: optimizeLegibility;
    -webkit-font-smoothing: antialiased;
    transition: background-color 0.2s ease, color 0.2s ease;
  }

  [data-theme="dark"] body {
    letter-spacing: 0.008em;
  }

  /* Editorial Reading Progress Hairline */
  #doc-read-progress {
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 2.5px;
    background: var(--accent-color);
    transform-origin: left center;
    transform: scaleX(0);
    z-index: 10001;
    pointer-events: none;
    opacity: 0.85;
  }

  .document-container {
    max-width: 920px;
    margin: 0 auto;
    background-color: var(--bg-document);
    padding: clamp(26px, 4.6vw, 58px) clamp(20px, 5.2vw, 66px);
    border-radius: 14px;
    box-shadow: var(--shadow-document);
    position: relative;
    overflow-wrap: break-word;
    transition: background-color 0.2s ease;
  }

  /* Editorial Publication Masthead Strip */
  #doc-masthead-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1.25rem;
    padding-bottom: 0.85rem;
    margin-bottom: 1.35rem;
    border-bottom: 1px solid var(--border-subtle);
    font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
    font-size: 0.72rem;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--text-muted);
  }

  .masthead-kicker {
    font-weight: 700;
    color: var(--accent-color);
  }

  .masthead-stats {
    font-variant-numeric: tabular-nums;
    font-weight: 500;
    letter-spacing: 0.04em;
  }

  /* Typography & Editorial Headings — :where() keeps zero specificity so original heading colors always win */
  :where(h1, h2, h3, h4, h5, h6) {
    font-family: var(--font-display);
    color: var(--text-primary);
    font-weight: 700;
    line-height: 1.3;
    margin-top: 2.3rem;
    margin-bottom: 0.85rem;
    text-wrap: balance;
    break-after: avoid;
    page-break-after: avoid;
  }

  h1 {
    font-size: clamp(1.72rem, 3vw, 2.32rem);
    font-weight: 800;
    margin-top: 0.25rem;
    margin-bottom: 1.75rem;
    letter-spacing: -0.024em;
    border-bottom: 3px double var(--border-color);
    padding-bottom: 1.15rem;
    position: relative;
  }

  .document-container > h1:first-of-type::before {
    content: "";
    display: block;
    width: 48px;
    height: 3px;
    background-color: var(--accent-color);
    margin-bottom: 0.9rem;
    border-radius: 2px;
  }

  .document-container > h1:first-of-type + p {
    font-size: 1.06rem;
    line-height: 1.82;
    color: var(--text-primary);
  }

  h2 {
    font-size: clamp(1.28rem, 2.05vw, 1.54rem);
    font-weight: 700;
    margin-top: 2.75rem;
    padding-bottom: 0.5rem;
    border-bottom: 1px solid var(--border-subtle);
    letter-spacing: -0.015em;
  }

  hr {
    border: 0;
    border-top: 1px solid var(--border-color);
    margin: 2.35rem 0;
  }

  h3 {
    font-size: 1.18rem;
    font-weight: 650;
    margin-top: 1.85rem;
  }

  h4, h5, h6 {
    font-size: 1.04rem;
    font-weight: 600;
  }

  p {
    margin-top: 0;
    margin-bottom: 1.15rem;
    color: var(--text-primary);
    max-width: var(--prose-max-w);
    text-wrap: pretty;
  }

  strong, b {
    font-weight: 700;
    color: inherit;
  }

  em, i {
    font-style: italic;
  }

  a {
    color: var(--accent-color);
    text-decoration: underline;
    text-underline-offset: 3px;
    transition: opacity 0.15s ease;
  }

  a:hover {
    opacity: 0.82;
  }

  /* Refined Hairline Cards & Callouts (No thick left stripe clutter) */
  .abstract-box, blockquote, .callout-box, .info-card, .key-takeaways, .figure-schematic-card, .document-supplementary-figures {
    background-color: var(--card-bg);
    border: 1px solid var(--card-border);
    padding: 1.25rem 1.45rem;
    border-radius: 12px;
    margin: 1.75rem 0;
    color: var(--text-secondary);
    position: relative;
  }

  .abstract-box > p, blockquote > p, .callout-box > p, .key-takeaways > p {
    max-width: none;
  }

  .abstract-box > :last-child, blockquote > :last-child, .callout-box > :last-child, .key-takeaways > :last-child {
    margin-bottom: 0;
  }

  blockquote {
    font-style: normal;
  }

  .abstract-box::before {
    content: "TÓM TẮT TÀI LIỆU";
    display: block;
    font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--accent-color);
    margin-bottom: 0.55rem;
  }

  .callout-box.success, .key-takeaways {
    background-color: color-mix(in srgb, var(--card-bg) 88%, #10b981 12%);
  }

  .callout-box.warning {
    background-color: color-mix(in srgb, var(--card-bg) 88%, #f59e0b 12%);
  }

  .callout-box.error {
    background-color: color-mix(in srgb, var(--card-bg) 90%, #ef4444 10%);
  }

  .key-takeaways::before {
    content: "ĐIỂM CỐT LÕI";
    display: block;
    font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: #059669;
    margin-bottom: 0.55rem;
  }

  .document-supplementary-figures h3 {
    margin-top: 0;
    font-size: 1.1rem;
    color: var(--text-primary);
  }

  /* Academic Booktabs Tables */
  .table-wrapper {
    width: 100%;
    overflow-x: auto;
    margin: 2rem 0;
    border-radius: 10px;
    border: 1px solid var(--border-color);
    background-color: var(--bg-document);
    -webkit-overflow-scrolling: touch;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.92rem;
    text-align: left;
    font-variant-numeric: tabular-nums;
    border-top: 2px solid var(--text-primary);
    border-bottom: 2px solid var(--text-primary);
  }

  th, td {
    padding: 11px 14px;
    border-bottom: 1px solid var(--border-subtle);
    vertical-align: top;
    line-height: 1.56;
  }

  th {
    background-color: var(--table-header-bg);
    color: var(--table-header-text);
    font-weight: 700;
    font-size: 0.84rem;
    letter-spacing: 0.02em;
    border-bottom: 1.5px solid var(--border-color);
  }

  tr:last-child td {
    border-bottom: none;
  }

  tbody tr:nth-child(even) {
    background-color: var(--table-row-even);
  }

  tbody tr:hover {
    background-color: var(--table-row-hover);
  }

  .ws-nowrap,
  th.cell-num,
  td.cell-num {
    white-space: nowrap;
  }

  th.cell-num,
  td.cell-num {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  .pdf-doc-main > .pdf-page-section + .pdf-page-section {
    margin-top: 0.75rem;
  }

  /* Figures, Images & Museum-Grade Captions */
  figure, .document-figure {
    margin: 2.1rem auto;
    padding: clamp(12px, 2.4vw, 20px);
    background-color: var(--card-bg);
    border: 1px solid var(--border-color);
    border-radius: 12px;
    max-width: 100%;
    position: relative;
  }

  figure img, .document-figure img {
    max-width: 100%;
    height: auto;
    border-radius: 8px;
    margin: 0 auto;
    border: 1px solid var(--border-color);
    display: block;
    background-color: var(--bg-document);
    cursor: zoom-in;
    transition: transform 0.2s ease, box-shadow 0.2s ease;
  }

  figure img:hover, .document-figure img:hover {
    box-shadow: 0 8px 24px -8px rgba(15, 23, 42, 0.16);
  }

  .document-figure.img-load-fallback {
    border-style: dashed;
  }

  figcaption {
    text-align: left;
    font-style: normal;
    font-size: 0.9rem;
    color: var(--text-secondary);
    margin-top: 0.95rem;
    padding-top: 0.8rem;
    border-top: 1px solid var(--border-color);
    line-height: 1.65;
  }

  .fig-badge {
    display: inline-block;
    font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
    color: var(--accent-color);
    font-weight: 700;
    font-size: 0.78rem;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    font-style: normal;
    margin-right: 8px;
    vertical-align: baseline;
  }

  /* Interactive Image Lightbox */
  #doc-lightbox {
    position: fixed;
    inset: 0;
    z-index: 10002;
    background: rgba(9, 13, 22, 0.88);
    backdrop-filter: blur(6px);
    -webkit-backdrop-filter: blur(6px);
    display: none;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: clamp(16px, 4vw, 40px);
    cursor: zoom-out;
  }

  #doc-lightbox.open {
    display: flex;
  }

  #doc-lightbox img {
    max-width: 94vw;
    max-height: 82vh;
    object-fit: contain;
    border-radius: 8px;
    background: #ffffff;
    box-shadow: 0 24px 50px rgba(0, 0, 0, 0.45);
    cursor: default;
  }

  #doc-lightbox-caption {
    margin-top: 12px;
    max-width: 72ch;
    color: #e2e8f0;
    font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
    font-size: 0.86rem;
    line-height: 1.5;
    text-align: center;
  }

  #doc-lightbox-close {
    position: fixed;
    top: 16px;
    right: 20px;
    background: rgba(255, 255, 255, 0.14);
    color: #ffffff;
    border: 1px solid rgba(255, 255, 255, 0.25);
    border-radius: 8px;
    width: 36px;
    height: 36px;
    font-size: 20px;
    line-height: 1;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .figure-schematic-header {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-bottom: 0.5rem;
  }

  .figure-caption-text {
    font-size: 0.94rem;
    font-weight: 600;
    color: var(--text-primary);
    margin-bottom: 0.35rem;
    max-width: none;
  }

  .figure-schematic-note {
    font-size: 0.84rem;
    color: var(--text-muted);
    margin: 0;
  }

  /* Grid & Flex Layouts for Multi-column Content — generous gutter so columns never crowd or touch */
  .grid-2col {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    column-gap: clamp(2rem, 3.6vw, 3rem);
    row-gap: 1.5rem;
    align-items: start;
    margin: 1.65rem 0;
  }

  .grid-3col {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    column-gap: clamp(1.5rem, 2.8vw, 2.25rem);
    row-gap: 1.35rem;
    align-items: start;
    margin: 1.65rem 0;
  }

  .grid-4col {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    column-gap: clamp(1.25rem, 2.2vw, 1.75rem);
    row-gap: 1.25rem;
    align-items: start;
    margin: 1.65rem 0;
  }

  .flex-columns {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    column-gap: clamp(2rem, 3.6vw, 3rem);
    row-gap: 1.5rem;
    align-items: flex-start;
    margin: 1.65rem 0;
  }

  .flex-column-item {
    flex: 1 1 280px;
    min-width: 0;
  }

  .grid-2col > *, .grid-3col > *, .grid-4col > *, .flex-columns > * {
    min-width: 0;
    overflow-wrap: break-word;
  }

  [style*="column-count"] {
    column-gap: clamp(2rem, 3.6vw, 3rem) !important;
  }

  @media (max-width: 768px) {
    .grid-2col, .grid-3col, .grid-4col {
      grid-template-columns: 1fr;
      gap: 1.15rem;
    }
    .flex-columns {
      flex-direction: column;
      gap: 1.15rem;
    }
  }

  /* Code Blocks */
  pre {
    background-color: var(--code-bg);
    color: var(--code-text);
    padding: 14px 18px;
    border-radius: 10px;
    overflow-x: auto;
    font-family: 'JetBrains Mono', Consolas, Monaco, monospace;
    font-size: 0.86rem;
    line-height: 1.6;
    margin: 1.5rem 0;
  }

  code {
    font-family: 'JetBrains Mono', Consolas, Monaco, monospace;
    font-size: 0.88em;
    background-color: var(--card-bg);
    color: var(--accent-color);
    padding: 2px 6px;
    border-radius: 4px;
    border: 1px solid var(--border-color);
  }

  pre code {
    background-color: transparent;
    color: inherit;
    padding: 0;
    border: none;
  }

  /* Math Equations */
  .math-display, .mjx-chtml {
    overflow-x: auto;
    overflow-y: hidden;
    padding: 0.5rem 0;
  }

  /* Bilingual Mode Blocks (Responsive 2-column side-by-side on wide screens) */
  .bilingual-block {
    display: grid;
    grid-template-columns: 1fr;
    gap: 0.85rem;
    margin: 1.5rem 0;
    padding: 1rem 1.15rem;
    border-radius: 12px;
    background-color: var(--bg-document);
    border: 1px solid var(--border-color);
  }

  @media (min-width: 768px) {
    .bilingual-block {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      column-gap: 1.75rem;
      row-gap: 1rem;
    }
  }

  .en-content, .vi-content {
    padding: 12px 14px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle);
    font-size: 0.96rem;
  }

  .en-content {
    background-color: var(--card-bg);
    color: var(--text-secondary);
  }

  .vi-content {
    background-color: var(--bg-document);
    color: var(--text-primary);
  }

  .lang-badge {
    display: inline-block;
    font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
    font-size: 0.7rem;
    font-weight: 700;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    margin-right: 8px;
    padding-bottom: 1px;
    border-bottom: 1.5px solid currentColor;
  }

  .badge-en { color: var(--text-muted); }
  .badge-vi { color: var(--accent-color); }

  /* Lists */
  ul, ol {
    padding-left: 1.45rem;
    margin-bottom: 1.2rem;
    max-width: var(--prose-max-w);
  }

  li {
    margin-bottom: 0.45rem;
  }

  /* References & Automated Layout Analysis Bibliography Formatting */
  .references, .bibliography, ol.references-list, .bibliography-specialized {
    font-size: 0.91rem;
    color: var(--text-secondary);
    max-width: none;
  }

  .bibliography-specialized {
    margin: 2.35rem 0 1.5rem;
    padding: 1.35rem 1.5rem;
    background-color: var(--card-bg);
    border: 1px solid var(--border-color);
    border-radius: 14px;
  }

  .bibliography-specialized .bibliography-heading {
    margin-top: 0;
    margin-bottom: 0.65rem;
    padding-bottom: 0.45rem;
    border-bottom: 1px solid var(--border-color);
    color: var(--text-primary);
  }

  .bibliography-section-banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    margin-bottom: 1rem;
    padding: 0.45rem 0.75rem;
    border-radius: 8px;
    background-color: var(--bg-document);
    border: 1px solid var(--border-subtle);
    font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
    font-size: 0.76rem;
  }

  .bib-banner-pill {
    font-weight: 700;
    color: var(--accent-color);
    letter-spacing: 0.015em;
  }

  .bib-banner-meta {
    color: var(--text-muted);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }

  .bibliography-specialized ol, .bibliography-specialized ul {
    max-width: none;
    margin: 0.5rem 0 0;
    padding-left: 1.65rem;
  }

  .references li, .bibliography li, li.bibliography-entry {
    margin-bottom: 0.75rem;
    padding-left: 0.35rem;
    line-height: 1.64;
    overflow-wrap: anywhere;
  }

  .bibliography-specialized li.bibliography-entry::marker {
    font-weight: 700;
    color: var(--accent-color);
    font-variant-numeric: tabular-nums;
  }

  p.bibliography-entry, div.bibliography-entry {
    max-width: none;
    margin: 0 0 0.72rem;
    padding-left: 2.35em;
    text-indent: -2.35em;
    line-height: 1.64;
    text-align: left;
    overflow-wrap: anywhere;
  }

  p.bibliography-entry:last-child, div.bibliography-entry:last-child, li.bibliography-entry:last-child {
    margin-bottom: 0;
  }

  .bib-index {
    display: inline-block;
    min-width: 1.9em;
    font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
    font-weight: 700;
    color: var(--accent-color);
    font-variant-numeric: tabular-nums;
  }

  .bib-meta-token {
    font-family: 'JetBrains Mono', Consolas, Monaco, monospace;
    font-size: 0.84em;
    color: var(--accent-color);
    background-color: var(--accent-light);
    padding: 1px 5px;
    border-radius: 4px;
    overflow-wrap: anywhere;
    word-break: break-word;
  }

  /* Print Stylesheet */
  @page {
    size: A4;
    margin: 18mm 16mm 20mm;
  }

  @media print {
    body {
      background-color: #fff !important;
      color: #000 !important;
      padding: 0 !important;
      font-size: 10.5pt !important;
      line-height: 1.55 !important;
    }
    .document-container {
      max-width: 100% !important;
      padding: 0 !important;
      box-shadow: none !important;
      border: none !important;
    }
    .doc-reader-toolbar, #doc-toc-drawer, #doc-toc-overlay, #doc-read-progress, #doc-lightbox, .no-print {
      display: none !important;
    }
    h1, h2, h3 {
      page-break-after: avoid;
      break-after: avoid;
    }
    img, figure, table, tr, .abstract-box, blockquote, .callout-box, .key-takeaways, .bilingual-block {
      page-break-inside: avoid;
      break-inside: avoid;
    }
    a {
      text-decoration: none !important;
      color: #000 !important;
    }
    .bibliography-specialized {
      background: #fff !important;
      border: 1px solid #cbd5e1 !important;
      padding: 0.75rem 1rem !important;
    }
    .bibliography-section-banner {
      display: none !important;
    }
    .bib-meta-token {
      background: transparent !important;
      color: #1e293b !important;
      padding: 0 !important;
    }
  }

  /* Floating Reader Toolbar — Strictly single-line on desktop & mobile */
  .doc-reader-toolbar {
    position: fixed;
    bottom: 16px;
    right: 16px;
    z-index: 9999;
    display: flex;
    align-items: center;
    gap: 4px;
    max-width: calc(100vw - 24px);
    overflow-x: auto;
    scrollbar-width: none;
    background: rgba(15, 23, 42, 0.9);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    padding: 5px 8px;
    border-radius: 12px;
    box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.28), 0 0 0 1px rgba(255, 255, 255, 0.1);
    color: #ffffff;
    font-family: 'Plus Jakarta Sans', system-ui, sans-serif;
    font-size: 12px;
    user-select: none;
    white-space: nowrap;
  }

  .doc-reader-toolbar::-webkit-scrollbar {
    display: none;
  }

  @media (max-width: 640px) {
    .doc-reader-toolbar {
      left: 12px;
      right: 12px;
      bottom: 12px;
      margin: 0 auto;
      width: fit-content;
    }
  }

  .doc-reader-toolbar button {
    background: transparent;
    border: none;
    color: #e2e8f0;
    padding: 6px 9px;
    border-radius: 8px;
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
    flex-shrink: 0;
    transition: background-color 0.15s ease, color 0.15s ease;
  }

  .doc-reader-toolbar button:hover {
    background: rgba(255, 255, 255, 0.14);
    color: #ffffff;
  }

  .doc-reader-toolbar .divider {
    width: 1px;
    height: 16px;
    background: rgba(255, 255, 255, 0.18);
    flex-shrink: 0;
  }

  /* Table of Contents Drawer */
  #doc-toc-drawer {
    position: fixed;
    top: 0;
    right: -360px;
    width: min(340px, 88vw);
    height: 100vh;
    background-color: var(--bg-document);
    border-left: 1px solid var(--border-color);
    box-shadow: -10px 0 30px rgba(0, 0, 0, 0.15);
    z-index: 10000;
    padding: 22px 18px;
    overflow-y: auto;
    transition: right 0.25s cubic-bezier(0.16, 1, 0.3, 1);
  }

  #doc-toc-drawer.open {
    right: 0;
  }

  #doc-toc-drawer h3 {
    margin-top: 0;
    font-size: 1.05rem;
    display: flex;
    justify-content: space-between;
    align-items: center;
    border-bottom: 1px solid var(--border-color);
    padding-bottom: 12px;
  }

  #doc-toc-drawer ul {
    list-style: none;
    padding-left: 0;
    margin: 12px 0;
    max-width: none;
  }

  #doc-toc-drawer li {
    margin-bottom: 6px;
    font-size: 0.88rem;
  }

  #doc-toc-drawer li.toc-h2 {
    font-weight: 600;
    padding-left: 0;
  }

  #doc-toc-drawer li.toc-h3 {
    padding-left: 14px;
    font-size: 0.84rem;
    color: var(--text-secondary);
  }

  #doc-toc-drawer a {
    color: var(--text-primary);
    text-decoration: none;
    display: block;
    padding: 5px 8px;
    border-radius: 6px;
  }

  #doc-toc-drawer a:hover,
  #doc-toc-drawer a.active {
    background-color: var(--accent-light);
    color: var(--accent-color);
  }

  #doc-toc-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.32);
    z-index: 9999;
    display: none;
  }

  #doc-toc-overlay.open {
    display: block;
  }

  @media (prefers-reduced-motion: reduce) {
    html { scroll-behavior: auto; }
    *, *::before, *::after {
      transition-duration: 0.01ms !important;
      animation-duration: 0.01ms !important;
    }
  }
</style>
`;

    // Reader Toolbar, Reading Progress, Lightbox & Auto-TOC script
    const readerToolbarScript = `
<!-- Reader Tools & Navigation Helper -->
<div id="doc-read-progress" class="no-print" aria-hidden="true"></div>
<div id="doc-lightbox" class="no-print" role="dialog" aria-modal="true" aria-label="Phóng to hình minh họa">
  <button id="doc-lightbox-close" type="button" aria-label="Đóng">&times;</button>
  <img id="doc-lightbox-img" alt="Xem phóng to hình minh họa" />
  <div id="doc-lightbox-caption"></div>
</div>
<div id="doc-toc-overlay" onclick="toggleDocToc(false)"></div>
<div id="doc-toc-drawer">
  <h3>
    <span>Mục lục tài liệu</span>
    <button onclick="toggleDocToc(false)" style="background:none;border:none;cursor:pointer;font-size:18px;color:var(--text-muted);">&times;</button>
  </h3>
  <div id="doc-toc-list"></div>
</div>

<div class="doc-reader-toolbar no-print" id="doc-reader-bar">
  <button onclick="toggleDocToc()" title="Xem mục lục đề mục">Mục lục</button>
  <button onclick="jumpToBibliography()" id="btn-bib-jump" style="display:none;" title="Nhảy nhanh tới mục Tài liệu tham khảo đã chuẩn hóa">Tham khảo</button>
  <div class="divider"></div>
  <button onclick="cycleTheme()" id="btn-theme" title="Đổi chế độ: Sáng / Giấy ấm / Tối">Giao diện</button>
  <button onclick="cycleReadingFont()" id="btn-font" title="Đổi kiểu chữ: Không chân / Sách Serif">Kiểu chữ</button>
  <button onclick="toggleMeasure()" id="btn-measure" title="Chuyển bề rộng đoạn văn: Gọn 68ch / Đầy khung">Khổ chữ</button>
  <div class="divider"></div>
  <button onclick="adjustFontSize(-1)" title="Giảm cỡ chữ">A-</button>
  <button onclick="adjustFontSize(1)" title="Tăng cỡ chữ">A+</button>
  <div class="divider"></div>
  <button onclick="window.print()" title="In ấn / Xuất file PDF">In / PDF</button>
  <button onclick="window.scrollTo({top:0,behavior:'smooth'})" title="Lên đầu trang">&uarr;</button>
</div>

<script id="doc-reader-logic">
  (function() {
    var tocLinks = [];
    var headingNodes = [];

    function generateToc() {
      var headings = document.querySelectorAll('.document-container h1, .document-container h2, .document-container h3');
      var tocList = document.getElementById('doc-toc-list');
      if (!tocList || headings.length === 0) return;

      tocLinks = [];
      headingNodes = [];
      var ul = document.createElement('ul');
      headings.forEach(function(h, index) {
        if (!h.id) {
          h.id = 'heading-sec-' + index;
        }
        var li = document.createElement('li');
        var level = h.tagName.toLowerCase();
        li.className = 'toc-' + level;

        var a = document.createElement('a');
        a.href = '#' + h.id;
        a.textContent = h.textContent.trim();
        a.onclick = function(e) {
          e.preventDefault();
          h.scrollIntoView({ behavior: 'smooth' });
          toggleDocToc(false);
        };
        li.appendChild(a);
        ul.appendChild(li);
        tocLinks.push(a);
        headingNodes.push(h);
      });
      tocList.innerHTML = '';
      tocList.appendChild(ul);
      updateActiveTocAndProgress();
    }

    function updateActiveTocAndProgress() {
      var bar = document.getElementById('doc-read-progress');
      if (bar) {
        var docH = document.documentElement.scrollHeight - window.innerHeight;
        var ratio = docH > 0 ? Math.max(0, Math.min(1, window.scrollY / docH)) : 0;
        bar.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
      }
      if (headingNodes.length > 0 && tocLinks.length === headingNodes.length) {
        var activeIdx = 0;
        for (var i = 0; i < headingNodes.length; i++) {
          var rect = headingNodes[i].getBoundingClientRect();
          if (rect.top <= 120) {
            activeIdx = i;
          }
        }
        for (var j = 0; j < tocLinks.length; j++) {
          if (j === activeIdx) tocLinks[j].classList.add('active');
          else tocLinks[j].classList.remove('active');
        }
      }
    }

    window.addEventListener('scroll', updateActiveTocAndProgress, { passive: true });
    window.addEventListener('resize', updateActiveTocAndProgress, { passive: true });

    window.toggleDocToc = function(force) {
      var drawer = document.getElementById('doc-toc-drawer');
      var overlay = document.getElementById('doc-toc-overlay');
      if (!drawer) return;
      var isOpen = typeof force === 'boolean' ? force : !drawer.classList.contains('open');
      if (isOpen) {
        generateToc();
        drawer.classList.add('open');
        if (overlay) overlay.classList.add('open');
      } else {
        drawer.classList.remove('open');
        if (overlay) overlay.classList.remove('open');
      }
    };

    var currentTheme = document.documentElement.getAttribute('data-theme') || 'light';
    window.cycleTheme = function() {
      var themes = ['light', 'sepia', 'dark'];
      var nextIndex = (themes.indexOf(currentTheme) + 1) % themes.length;
      currentTheme = themes[nextIndex];
      document.documentElement.setAttribute('data-theme', currentTheme);
      var btn = document.getElementById('btn-theme');
      if (btn) {
        var labels = { 'light': 'Sáng', 'sepia': 'Giấy ấm', 'dark': 'Tối' };
        btn.textContent = labels[currentTheme] || 'Giao diện';
      }
    };

    window.cycleReadingFont = function() {
      var cur = document.documentElement.getAttribute('data-font') || 'sans';
      var next = cur === 'sans' ? 'serif' : 'sans';
      document.documentElement.setAttribute('data-font', next);
      var btn = document.getElementById('btn-font');
      if (btn) {
        btn.textContent = next === 'serif' ? 'Sách Serif' : 'Sans hiện đại';
      }
    };

    window.toggleMeasure = function() {
      var cur = document.documentElement.getAttribute('data-measure') || 'comfort';
      var next = cur === 'comfort' ? 'wide' : 'comfort';
      document.documentElement.setAttribute('data-measure', next);
      var btn = document.getElementById('btn-measure');
      if (btn) {
        btn.textContent = next === 'wide' ? 'Đầy khung' : 'Khổ gọn';
      }
    };

    var baseSize = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--base-font-size')) || 16.5;
    window.adjustFontSize = function(delta) {
      baseSize = Math.max(13, Math.min(24, baseSize + delta * 1.5));
      document.documentElement.style.setProperty('--base-font-size', baseSize + 'px');
    };

    window.jumpToBibliography = function() {
      var bib = document.querySelector('.bibliography-specialized, [data-layout-role="bibliography-section"]');
      if (bib) {
        bib.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    };

    function updateBibButton() {
      var btn = document.getElementById('btn-bib-jump');
      var bib = document.querySelector('.bibliography-specialized, [data-layout-role="bibliography-section"]');
      if (btn && bib) {
        btn.style.display = 'inline-flex';
      }
    }

    function setupLightbox() {
      var box = document.getElementById('doc-lightbox');
      var boxImg = document.getElementById('doc-lightbox-img');
      var boxCap = document.getElementById('doc-lightbox-caption');
      var closeBtn = document.getElementById('doc-lightbox-close');
      if (!box || !boxImg) return;

      function closeLightbox() {
        box.classList.remove('open');
        boxImg.removeAttribute('src');
      }

      if (closeBtn) closeBtn.onclick = closeLightbox;
      box.onclick = function(e) {
        if (e.target === box || e.target === closeBtn) closeLightbox();
      };

      document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') {
          if (box.classList.contains('open')) closeLightbox();
          toggleDocToc(false);
        }
      });

      var imgs = document.querySelectorAll('.document-container img:not(#doc-lightbox-img)');
      imgs.forEach(function(img) {
        img.addEventListener('click', function() {
          if (!img.getAttribute('src')) return;
          boxImg.src = img.src;
          var fig = img.closest('figure');
          var cap = fig ? fig.querySelector('figcaption') : null;
          if (boxCap) boxCap.textContent = cap ? cap.textContent.trim() : (img.alt || '');
          box.classList.add('open');
        });
      });
    }

    function renderEditorialMasthead() {
      var container = document.querySelector('.document-container');
      if (!container || document.getElementById('doc-masthead-bar')) return;
      var text = (container.innerText || container.textContent || '').trim();
      var words = text ? text.split(/\\s+/).filter(Boolean).length : 0;
      if (words < 35) return;
      var mins = Math.max(1, Math.round(words / 220));
      var secs = container.querySelectorAll('h2').length;

      var bar = document.createElement('div');
      bar.id = 'doc-masthead-bar';

      var left = document.createElement('span');
      left.className = 'masthead-kicker';
      left.textContent = 'BẢN DỊCH BIÊN TẬP · Y KHOA & KHOA HỌC';

      var right = document.createElement('span');
      right.className = 'masthead-stats';
      right.textContent = words.toLocaleString('vi-VN') + ' từ · ~' + mins + ' phút đọc' + (secs > 0 ? ' · ' + secs + ' mục lớn' : '');

      bar.appendChild(left);
      bar.appendChild(right);
      container.insertBefore(bar, container.firstChild);
    }

    setTimeout(function() {
      renderEditorialMasthead();
      generateToc();
      updateBibButton();
      setupLightbox();
      updateActiveTocAndProgress();
    }, 220);
  })();
</script>
`;

    // MathJax Script guarantee
    const mathJaxScript = '<script id="MathJax-script" async src="https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-mml-chtml.js"></script>';

    // Inject Master Styles into <head>
    if (result.includes('</head>')) {
      if (!result.includes('id="master-publication-styles"')) {
        result = result.replace('</head>', `${masterStyles}\n${!result.includes('tex-mml-chtml.js') ? mathJaxScript + '\n' : ''}</head>`);
      }
    } else if (result.includes('<body')) {
      result = `<head>\n${masterStyles}\n${mathJaxScript}\n</head>\n` + result;
    }

    // Inject Toolbar right before </body>
    if (result.includes('</body>')) {
      if (!result.includes('id="doc-reader-bar"')) {
        result = result.replace('</body>', `${readerToolbarScript}\n</body>`);
      }
    } else {
      result += readerToolbarScript;
    }

    return result;
  }
}

