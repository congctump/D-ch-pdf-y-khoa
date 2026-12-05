import { Injectable } from '@angular/core';
import * as pdfjsLib from 'pdfjs-dist';
import {
  CitationStyleType,
  DetectedReferenceSection,
  LayoutAnalysisReport,
  LayoutBlock
} from './pdf-layout.types';

const REF_HEADING_REGEX = /^(?:\d+(?:\.\d+)*\.?\s+|[IVXLCDM]+\.\s+|Chapter\s+\d+[:.\s]+|Section\s+\d+[:.\s]+)?(?:references?|bibliograph(?:y|ies)|works\s+cited|literature\s+cited|reference\s+list|cited\s+literature|cited\s+references?|further\s+reading|sources\s+and\s+references?|tài\s+liệu\s+tham\s+khảo|danh\s+mục\s+tài\s+liệu\s+tham\s+khảo|thư\s+mục\s+tham\s+khảo|tài\s+liệu\s+trích\s+dẫn|nguồn\s+tham\s+khảo)\s*:?$/i;

const END_OF_REF_HEADING_REGEX = /^(?:\d+(?:\.\d+)*\.?\s+|[IVXLCDM]+\.\s+)?(?:appendix(?:\s+[a-z0-9]+)?|appendices|supplementary\s+(?:material|information|data|appendix)|acknowledg(?:e)?ments?|author\s+contributions?|funding|conflict(?:s)?\s+of\s+interest|competing\s+interests?|glossary|index|abbreviations?|phụ\s+lục|lời\s+cảm\s+ơn|thuật\s+ngữ\s+viết\s+tắt|bảng\s+chú\s+giải)\b/i;

const NUMBERED_BRACKET_START_REGEX = /^\s*\[\s*\d{1,4}\s*\]\s+\S/;
const NUMBERED_DOT_START_REGEX = /^\s*\d{1,4}[.)]\s+[A-ZÀ-Ỹa-zà-ỹ"“]/;
const CITATION_SIGNAL_REGEX = /(?:\bdoi\s*:\s*10\.\d{4,}|\bhttps?:\/\/(?:dx\.)?doi\.org\/10\.\d{4,}|\bPMID\s*:\s*\d+|\bPMCID\s*:\s*PMC\d+|\bet\s+al\.|\(\s*(?:19|20)\d{2}[a-z]?\s*\)|(?:19|20)\d{2}\s*;\s*\d+(?:\s*\(\d+\))?\s*:|\bpp?\.\s*\d+\s*[-–]\s*\d+|\bVol\.\s*\d+)/i;

@Injectable({
  providedIn: 'root'
})
export class LayoutAnalysisService {
  isReferenceHeadingText(text: string): boolean {
    const clean = text.replace(/\*{1,3}/g, '').replace(/\s+/g, ' ').trim();
    if (!clean || clean.length > 90) return false;
    return REF_HEADING_REGEX.test(clean);
  }

  isEndOfReferenceHeadingText(text: string): boolean {
    const clean = text.replace(/\*{1,3}/g, '').replace(/\s+/g, ' ').trim();
    if (!clean || clean.length > 95) return false;
    return END_OF_REF_HEADING_REGEX.test(clean);
  }

  isLikelyCitationEntry(text: string): boolean {
    const clean = text.replace(/\*{1,3}/g, '').replace(/\s+/g, ' ').trim();
    if (clean.length < 18) return false;
    if (NUMBERED_BRACKET_START_REGEX.test(clean)) return true;
    if (NUMBERED_DOT_START_REGEX.test(clean) && (CITATION_SIGNAL_REGEX.test(clean) || clean.length >= 35)) {
      return true;
    }
    // Author-year or structured reference with year/DOI/et al.
    if (CITATION_SIGNAL_REGEX.test(clean)) {
      const hasAuthorPattern = /^[A-ZÀ-Ỹ][a-zà-ỹ'-]+(?:\s+[A-Z]{1,3}|,\s*[A-Z]\.?)/.test(clean);
      const hasJournalYear = /(?:19|20)\d{2}\s*[;,.]/.test(clean) || /doi:|PMID:|et al\./i.test(clean);
      return hasAuthorPattern || hasJournalYear;
    }
    return false;
  }

  classifyCitationStyle(texts: string[]): CitationStyleType {
    if (!texts.length) return 'general';
    let bracket = 0;
    let dot = 0;
    let authorYear = 0;
    let doiCount = 0;

    for (const raw of texts) {
      const t = raw.replace(/\*{1,3}/g, '').trim();
      if (NUMBERED_BRACKET_START_REGEX.test(t)) bracket++;
      else if (NUMBERED_DOT_START_REGEX.test(t)) dot++;
      else if (/^[A-ZÀ-Ỹ].*\(\s*(?:19|20)\d{2}[a-z]?\s*\)/.test(t)) authorYear++;
      if (/\bdoi\s*:|doi\.org\/|PMID:/i.test(t)) doiCount++;
    }

    const total = texts.length;
    if (bracket >= total * 0.45) return 'numbered_bracket';
    if (dot >= total * 0.45) return 'numbered_dot';
    if (authorYear >= total * 0.45) return 'author_year';
    if (doiCount >= total * 0.45) return 'doi_pmid_url';
    if (bracket + dot + authorYear > 0) return 'mixed';
    return 'general';
  }

  formatStyleLabel(style: CitationStyleType): string {
    switch (style) {
      case 'numbered_bracket':
        return 'Đánh số [1], [2] (IEEE / Vancouver)';
      case 'numbered_dot':
        return 'Đánh số 1., 2. (Vancouver / AMA)';
      case 'author_year':
        return 'Tác giả - Năm (APA / Harvard)';
      case 'doi_pmid_url':
        return 'Trích dẫn kèm DOI / PMID';
      case 'mixed':
        return 'Hỗn hợp trích dẫn học thuật';
      default:
        return 'Tài liệu tham khảo chuẩn';
    }
  }

  private countExpandedCitations(text: string): number {
    // Handles single PDF/HTML blocks that contain multiple [1] / 1. lines
    const clean = text.replace(/\*{1,3}/g, '').trim();
    const lines = clean.split(/\n+/).map(l => l.trim()).filter(Boolean);
    if (lines.length > 1) {
      const lineHits = lines.filter(l => NUMBERED_BRACKET_START_REGEX.test(l) || NUMBERED_DOT_START_REGEX.test(l)).length;
      if (lineHits >= 2) return lineHits;
    }
    const inlineBrackets = clean.match(/(?:^|\s)\[\d{1,4}\]\s+[A-ZÀ-Ỹ]/g);
    if (inlineBrackets && inlineBrackets.length >= 2) {
      return inlineBrackets.length;
    }
    return 1;
  }

  /**
   * Scans full PDF blocks (from PdfLayoutService.inspectPdf), classifies reference headings
   * and individual bibliographic entries, and produces a complete LayoutAnalysisReport.
   */
  analyzeAndMarkPdfBlocks(blocks: LayoutBlock[], specializedFormattingEnabled = true): LayoutAnalysisReport {
    const sections: DetectedReferenceSection[] = [];
    const pagesSet = new Set<number>();
    const headingTitles: string[] = [];

    let inReferenceSection = false;
    let currentSection: DetectedReferenceSection | null = null;
    let currentSectionTexts: string[] = [];

    const closeSection = () => {
      if (currentSection) {
        currentSection.style = this.classifyCitationStyle(currentSectionTexts);
        if (currentSection.entryCount > 0) {
          sections.push(currentSection);
        }
      }
      currentSection = null;
      currentSectionTexts = [];
      inReferenceSection = false;
    };

    for (const b of blocks) {
      const plain = b.sourceText.replace(/\*{1,3}/g, '').replace(/\s+/g, ' ').trim();
      if (!plain) continue;

      if (this.isReferenceHeadingText(plain) && b.bbox.width < 520) {
        closeSection();
        inReferenceSection = true;
        b.blockType = 'reference_heading';
        headingTitles.push(plain);
        pagesSet.add(b.pageNum);
        currentSection = {
          id: `pdf_ref_sec_${sections.length + 1}`,
          title: plain,
          pageNum: b.pageNum,
          entryCount: 0,
          style: 'general',
          sampleText: ''
        };
        continue;
      }

      if (inReferenceSection) {
        const looksLikeMajorHeading =
          b.blockType === 'heading1' ||
          b.blockType === 'heading2' ||
          this.isEndOfReferenceHeadingText(plain);

        if (looksLikeMajorHeading && !this.isLikelyCitationEntry(plain)) {
          closeSection();
          continue;
        }

        // Skip repeating page headers/footers (e.g. bare page number "12")
        if (/^\d{1,4}$/.test(plain) && b.bbox.width < 60) {
          continue;
        }

        if (
          b.blockType === 'paragraph' ||
          b.blockType === 'bullet' ||
          b.blockType === 'label' ||
          this.isLikelyCitationEntry(plain)
        ) {
          b.blockType = 'reference_entry';
          b.alignment = 'left'; // Never awkwardly justify URLs/DOIs
          pagesSet.add(b.pageNum);
          if (currentSection) {
            const countInc = this.countExpandedCitations(plain);
            currentSection.entryCount += countInc;
            currentSectionTexts.push(plain);
            if (!currentSection.sampleText) {
              currentSection.sampleText = plain.slice(0, 140);
            }
          }
          continue;
        }
      }
    }
    closeSection();

    // Fallback: If no explicit "References" heading was found, scan trailing dense citation clusters (>= 3 consecutive entries)
    if (sections.length === 0) {
      let run: LayoutBlock[] = [];
      const flushRun = () => {
        if (run.length >= 3) {
          const texts = run.map(r => r.sourceText.replace(/\*{1,3}/g, '').trim());
          let count = 0;
          for (const r of run) {
            r.blockType = 'reference_entry';
            r.alignment = 'left';
            pagesSet.add(r.pageNum);
            count += this.countExpandedCitations(r.sourceText);
          }
          sections.push({
            id: `pdf_ref_sec_${sections.length + 1}`,
            title: 'Danh mục trích dẫn tự động nhận diện',
            pageNum: run[0].pageNum,
            entryCount: count,
            style: this.classifyCitationStyle(texts),
            sampleText: texts[0]?.slice(0, 140) || ''
          });
        }
        run = [];
      };

      for (const b of blocks) {
        const plain = b.sourceText.replace(/\*{1,3}/g, '').replace(/\s+/g, ' ').trim();
        if (this.isLikelyCitationEntry(plain)) {
          run.push(b);
        } else if (/^\d{1,4}$/.test(plain) && b.bbox.width < 60) {
          // ignore bare page numbers inside run
        } else {
          flushRun();
        }
      }
      flushRun();
    }

    const totalEntries = sections.reduce((sum, s) => sum + s.entryCount, 0);
    const refPages = Array.from(pagesSet).sort((a, b) => a - b);
    const allTexts = blocks
      .filter(b => b.blockType === 'reference_entry')
      .map(b => b.sourceText.replace(/\*{1,3}/g, '').trim());
    const overallStyle = this.classifyCitationStyle(allTexts);

    return {
      sourceType: 'pdf',
      analyzedAt: Date.now(),
      scannedPageCount: blocks.length ? Math.max(...blocks.map(b => b.pageNum)) : 0,
      hasReferences: sections.length > 0 && totalEntries > 0,
      referenceSectionCount: sections.length,
      referenceEntryCount: totalEntries,
      referencePages: refPages,
      detectedStyleLabel: sections.length > 0 ? this.formatStyleLabel(overallStyle) : 'Không phát hiện mục tham khảo',
      detectedHeadingTitles: headingTitles.length ? headingTitles : sections.map(s => s.title),
      specializedFormattingEnabled,
      detectedSections: sections
    };
  }

  /**
   * Fast text-only PDF pre-scan immediately after PDF upload/crop (no canvas rendering).
   */
  async quickScanPdfFile(file: File, specializedFormattingEnabled = true): Promise<LayoutAnalysisReport> {
    let blobUrl: string | null = null;
    let pdf: pdfjsLib.PDFDocumentProxy | null = null;
    try {
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && file.size > 16 * 1024 * 1024) {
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
        const buffer = await file.arrayBuffer();
        pdf = await pdfjsLib.getDocument({
          data: new Uint8Array(buffer),
          useSystemFonts: true
        }).promise;
      }

      const sections: DetectedReferenceSection[] = [];
      const pagesSet = new Set<number>();
      const headingTitles: string[] = [];
      const collectedCitationTexts: string[] = [];

      let inReferenceSection = false;
      let currentSection: DetectedReferenceSection | null = null;
      let currentTexts: string[] = [];

      const closeSection = () => {
        if (currentSection && currentSection.entryCount > 0) {
          currentSection.style = this.classifyCitationStyle(currentTexts);
          sections.push(currentSection);
        }
        currentSection = null;
        currentTexts = [];
        inReferenceSection = false;
      };

      const unheadedRun: { pageNum: number; text: string }[] = [];
      const flushUnheaded = () => {
        if (unheadedRun.length >= 3) {
          const texts = unheadedRun.map(u => u.text);
          unheadedRun.forEach(u => pagesSet.add(u.pageNum));
          collectedCitationTexts.push(...texts);
          sections.push({
            id: `quick_ref_${sections.length + 1}`,
            title: 'Danh mục trích dẫn cuối tài liệu',
            pageNum: unheadedRun[0].pageNum,
            entryCount: texts.reduce((sum, t) => sum + this.countExpandedCitations(t), 0),
            style: this.classifyCitationStyle(texts),
            sampleText: texts[0].slice(0, 140)
          });
        }
        unheadedRun.length = 0;
      };

      for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
        let page: pdfjsLib.PDFPageProxy | null = null;
        try {
          page = await pdf.getPage(pageNum);
          const tc = await page.getTextContent();

          // Reconstruct rough visual lines by baseline Y
          interface QuickLine { y: number; x: number; text: string; fontSize: number; }
          const rawLines: QuickLine[] = [];
          for (const item of tc.items) {
            if (!('str' in item) || typeof item.str !== 'string' || !item.str.trim()) continue;
            const tr = item.transform as number[];
            if (!tr || tr.length < 6) continue;
            const y = tr[5];
            const x = tr[4];
            const fontSize = Math.max(6, Math.hypot(tr[0], tr[1]));
            const existing = rawLines.find(l => Math.abs(l.y - y) <= fontSize * 0.45 && Math.abs(l.x - x) < 280);
            if (existing) {
              existing.text += (existing.text.endsWith(' ') || item.str.startsWith(' ') ? '' : ' ') + item.str.trim();
            } else {
              rawLines.push({ y, x, text: item.str.trim(), fontSize });
            }
          }
          rawLines.sort((a, b) => b.y - a.y || a.x - b.x);

          for (const line of rawLines) {
            const clean = line.text.replace(/\s+/g, ' ').trim();
            if (!clean) continue;

            if (this.isReferenceHeadingText(clean)) {
              flushUnheaded();
              closeSection();
              inReferenceSection = true;
              headingTitles.push(clean);
              pagesSet.add(pageNum);
              currentSection = {
                id: `quick_ref_${sections.length + 1}`,
                title: clean,
                pageNum,
                entryCount: 0,
                style: 'general',
                sampleText: ''
              };
              continue;
            }

            if (inReferenceSection) {
              if (this.isEndOfReferenceHeadingText(clean) && !this.isLikelyCitationEntry(clean)) {
                closeSection();
                continue;
              }
              if (/^\d{1,4}$/.test(clean)) continue;

              if (
                NUMBERED_BRACKET_START_REGEX.test(clean) ||
                NUMBERED_DOT_START_REGEX.test(clean) ||
                this.isLikelyCitationEntry(clean)
              ) {
                pagesSet.add(pageNum);
                collectedCitationTexts.push(clean);
                if (currentSection) {
                  currentSection.entryCount += this.countExpandedCitations(clean);
                  currentTexts.push(clean);
                  if (!currentSection.sampleText) currentSection.sampleText = clean.slice(0, 140);
                }
              }
            } else if (this.isLikelyCitationEntry(clean)) {
              unheadedRun.push({ pageNum, text: clean });
            } else if (unheadedRun.length > 0 && clean.length > 20 && !CITATION_SIGNAL_REGEX.test(clean)) {
              // Allow 1 continuation line inside a citation entry; break if clearly prose
              if (clean.length > 130) {
                flushUnheaded();
              }
            }
          }
        } finally {
          try {
            page?.cleanup();
          } catch {
            // ignore
          }
        }
      }

      flushUnheaded();
      closeSection();

      const totalEntries = sections.reduce((sum, s) => sum + s.entryCount, 0);
      const overallStyle = this.classifyCitationStyle(collectedCitationTexts);

      return {
        sourceType: 'pdf',
        analyzedAt: Date.now(),
        scannedPageCount: pdf.numPages,
        hasReferences: sections.length > 0 && totalEntries > 0,
        referenceSectionCount: sections.length,
        referenceEntryCount: totalEntries,
        referencePages: Array.from(pagesSet).sort((a, b) => a - b),
        detectedStyleLabel: sections.length > 0 ? this.formatStyleLabel(overallStyle) : 'Không phát hiện mục tham khảo',
        detectedHeadingTitles: headingTitles.length ? headingTitles : sections.map(s => s.title),
        specializedFormattingEnabled,
        detectedSections: sections
      };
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

  /**
   * Analyzes an HTML string without mutating it.
   */
  analyzeHtmlString(html: string, specializedFormattingEnabled = true): LayoutAnalysisReport {
    return this.markAndFormatHtmlBibliography(html, false, specializedFormattingEnabled).report;
  }

  /**
   * Scans an HTML document for bibliographic/reference sections and optionally wraps + marks them
   * with semantic attributes and specialized typography classes (.bibliography-specialized, .bibliography-entry).
   */
  markAndFormatHtmlBibliography(
    html: string,
    applyFormatting = true,
    specializedFormattingEnabled = applyFormatting
  ): { html: string; report: LayoutAnalysisReport } {
    const emptyReport: LayoutAnalysisReport = {
      sourceType: 'html',
      analyzedAt: Date.now(),
      scannedPageCount: 1,
      hasReferences: false,
      referenceSectionCount: 0,
      referenceEntryCount: 0,
      referencePages: [],
      detectedStyleLabel: 'Không phát hiện mục tham khảo',
      detectedHeadingTitles: [],
      specializedFormattingEnabled,
      detectedSections: []
    };

    if (!html || typeof DOMParser === 'undefined') {
      return { html, report: emptyReport };
    }

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const root = doc.querySelector('.document-container') || doc.body;
    if (!root) {
      return { html, report: emptyReport };
    }

    const detectedSections: DetectedReferenceSection[] = [];
    const headingTitles: string[] = [];
    const allEntryTexts: string[] = [];
    const processedContainers = new Set<Element>();

    const formatCitationNode = (node: Element) => {
      if (node.closest('.doc-reader-toolbar, #doc-toc-drawer, pre, code')) return;
      node.classList.add('bibliography-entry');

      // Highlight leading citation index like [1] or 1. if not already wrapped
      if (!node.querySelector('.bib-index') && node.tagName.toLowerCase() !== 'li') {
        const firstChild = node.firstChild;
        if (firstChild && firstChild.nodeType === Node.TEXT_NODE && firstChild.textContent) {
          const text = firstChild.textContent;
          const idxMatch = text.match(/^(\s*(?:\[\d{1,4}\]|\d{1,4}[.)]))(\s+.*)$/s);
          if (idxMatch) {
            const badge = doc.createElement('span');
            badge.className = 'bib-index';
            badge.textContent = idxMatch[1].trim();
            const rest = doc.createTextNode(' ' + idxMatch[2].trimStart());
            node.replaceChild(rest, firstChild);
            node.insertBefore(badge, rest);
          }
        }
      }

      // Wrap bare DOI / PMID / PMCID / URL text tokens for crisp breakable styling
      const walker = doc.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const textNodes: Text[] = [];
      let curNode = walker.nextNode();
      while (curNode) {
        const parentEl = curNode.parentElement;
        if (parentEl && !parentEl.closest('a, .bib-meta-token, .bib-index, code, script, style')) {
          textNodes.push(curNode as Text);
        }
        curNode = walker.nextNode();
      }

      const tokenRegex = /(\b(?:doi\s*:\s*10\.\d{4,9}\/[^\s,;<>)\]]+|PMID\s*:\s*\d+|PMCID\s*:\s*PMC\d+|https?:\/\/[^\s<>)\]]+))/gi;
      for (const tn of textNodes) {
        const val = tn.nodeValue || '';
        if (!tokenRegex.test(val)) continue;
        tokenRegex.lastIndex = 0;

        const frag = doc.createDocumentFragment();
        let lastIdx = 0;
        let match: RegExpExecArray | null;
        while ((match = tokenRegex.exec(val)) !== null) {
          if (match.index > lastIdx) {
            frag.appendChild(doc.createTextNode(val.slice(lastIdx, match.index)));
          }
          const matchedText = match[0];
          const span = doc.createElement('span');
          span.className = 'bib-meta-token';
          span.textContent = matchedText;
          frag.appendChild(span);
          lastIdx = tokenRegex.lastIndex;
        }
        if (lastIdx < val.length) {
          frag.appendChild(doc.createTextNode(val.slice(lastIdx)));
        }
        tn.parentNode?.replaceChild(frag, tn);
      }
    };

    const decorateSectionContainer = (
      container: Element,
      headingEl: Element | null,
      titleText: string,
      entryElements: Element[]
    ) => {
      if (processedContainers.has(container)) return;
      processedContainers.add(container);

      const texts = entryElements.map(el => (el.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
      const style = this.classifyCitationStyle(texts);
      allEntryTexts.push(...texts);
      if (titleText) headingTitles.push(titleText);

      const secId = `bib-sec-${detectedSections.length + 1}`;
      detectedSections.push({
        id: secId,
        title: titleText || 'Tài liệu tham khảo',
        entryCount: texts.length,
        style,
        sampleText: texts[0]?.slice(0, 140) || ''
      });

      if (!applyFormatting) return;

      container.setAttribute('data-layout-role', 'bibliography-section');
      container.setAttribute('data-ref-style', style);
      container.classList.add('bibliography-specialized');
      if (!container.id) container.id = secId;

      if (headingEl) {
        headingEl.classList.add('bibliography-heading');
      }

      // Remove old injected subheader if re-upgrading
      const existingBanner = container.querySelector('.bibliography-section-banner');
      if (existingBanner) existingBanner.remove();

      const banner = doc.createElement('div');
      banner.className = 'bibliography-section-banner';
      banner.innerHTML = `<span class="bib-banner-pill">Layout Analysis · Chuẩn hóa Tài liệu tham khảo</span><span class="bib-banner-meta">${texts.length} trích dẫn · ${this.formatStyleLabel(style)}</span>`;

      if (headingEl && headingEl.parentElement === container) {
        headingEl.insertAdjacentElement('afterend', banner);
      } else {
        container.insertBefore(banner, container.firstChild);
      }

      for (const entryEl of entryElements) {
        formatCitationNode(entryEl);
      }
    };

    // 1. Check explicitly tagged bibliography/reference containers first
    const explicitContainers = Array.from(
      root.querySelectorAll('section#references, section.references, div.references-section, div.references, div.bibliography, section.bibliography, section[data-layout-role="bibliography-section"]')
    );

    for (const container of explicitContainers) {
      if (processedContainers.has(container)) continue;
      const headingEl = container.querySelector('h1, h2, h3, h4');
      const titleText = (headingEl?.textContent || 'Tài liệu tham khảo').replace(/\s+/g, ' ').trim();
      const liEntries = Array.from(container.querySelectorAll('ol > li, ul > li'));
      const pEntries = liEntries.length === 0
        ? Array.from(container.querySelectorAll('p, div.reference-item')).filter(p => !p.classList.contains('bibliography-section-banner') && (p.textContent || '').trim().length >= 15)
        : [];
      const entries = liEntries.length > 0 ? liEntries : pEntries;
      if (entries.length > 0) {
        decorateSectionContainer(container, headingEl, titleText, entries);
      }
    }

    // 2. Scan headings inside root for reference headings not yet wrapped in a specialized container
    const allHeadings = Array.from(root.querySelectorAll('h1, h2, h3, h4, p > strong:only-child'));
    for (const candidate of allHeadings) {
      const headingEl = candidate.tagName.toLowerCase() === 'strong' && candidate.parentElement
        ? candidate.parentElement
        : candidate;
      if (processedContainers.has(headingEl) || headingEl.closest('.bibliography-specialized')) continue;

      const titleText = (headingEl.textContent || '').replace(/\s+/g, ' ').trim();
      if (!this.isReferenceHeadingText(titleText)) continue;

      // Collect following sibling elements until next same/higher heading or end-of-references heading
      const parent = headingEl.parentElement;
      if (!parent) continue;

      const siblingsToWrap: Element[] = [];
      const entryElements: Element[] = [];
      let next = headingEl.nextElementSibling;
      while (next) {
        if (next.classList.contains('doc-reader-toolbar') || next.id === 'doc-toc-drawer' || next.id === 'doc-toc-overlay') {
          break;
        }
        const tag = next.tagName.toLowerCase();
        const nextText = (next.textContent || '').replace(/\s+/g, ' ').trim();
        if (/^h[1-3]$/.test(tag) || this.isEndOfReferenceHeadingText(nextText)) {
          break;
        }
        siblingsToWrap.push(next);
        if (tag === 'ol' || tag === 'ul') {
          entryElements.push(...Array.from(next.querySelectorAll(':scope > li')));
        } else if (tag === 'p' || tag === 'div') {
          const nestedLis = Array.from(next.querySelectorAll('li'));
          if (nestedLis.length > 0) {
            entryElements.push(...nestedLis);
          } else if (nextText.length >= 15) {
            entryElements.push(next);
          }
        }
        next = next.nextElementSibling;
      }

      if (entryElements.length === 0) continue;

      if (applyFormatting) {
        // If headingEl is NOT already inside its own dedicated <section>, wrap heading + siblings cleanly
        const parentTag = parent.tagName.toLowerCase();
        const isAlreadyDedicatedParent =
          (parentTag === 'section' || parent.classList.contains('references') || parent.classList.contains('references-section')) &&
          parent !== root;

        if (isAlreadyDedicatedParent) {
          decorateSectionContainer(parent, headingEl, titleText, entryElements);
        } else {
          const sectionWrap = doc.createElement('section');
          sectionWrap.id = `tai-lieu-tham-khao-${detectedSections.length + 1}`;
          parent.insertBefore(sectionWrap, headingEl);
          sectionWrap.appendChild(headingEl);
          for (const sib of siblingsToWrap) {
            sectionWrap.appendChild(sib);
          }
          decorateSectionContainer(sectionWrap, headingEl, titleText, entryElements);
        }
      } else {
        decorateSectionContainer(headingEl, headingEl, titleText, entryElements);
      }
    }

    // 3. Fallback: Detect unwrapped trailing cluster of 3+ citation <p>/<li> elements if no heading found
    if (detectedSections.length === 0) {
      const candidates = Array.from(root.querySelectorAll('ol, ul, p')).filter(
        el => !el.closest('.bibliography-specialized, .abstract-box, .key-takeaways, table, #doc-toc-drawer')
      );

      // Check numbered <ol> lists at the tail of document containing citation entries
      for (const listEl of candidates.filter(c => c.tagName.toLowerCase() === 'ol')) {
        const items = Array.from(listEl.querySelectorAll(':scope > li'));
        const citationHits = items.filter(li => this.isLikelyCitationEntry(li.textContent || ''));
        if (items.length >= 3 && citationHits.length >= Math.ceil(items.length * 0.6)) {
          if (applyFormatting && listEl.parentElement) {
            const wrapper = doc.createElement('section');
            wrapper.id = `tai-lieu-tham-khao-auto-${detectedSections.length + 1}`;
            listEl.parentElement.insertBefore(wrapper, listEl);
            wrapper.appendChild(listEl);
            decorateSectionContainer(wrapper, null, 'Danh mục trích dẫn tự động nhận diện', items);
          } else {
            decorateSectionContainer(listEl, null, 'Danh mục trích dẫn tự động nhận diện', items);
          }
          break;
        }
      }
    }

    const totalEntries = detectedSections.reduce((sum, s) => sum + s.entryCount, 0);
    const overallStyle = this.classifyCitationStyle(allEntryTexts);

    const report: LayoutAnalysisReport = {
      sourceType: 'html',
      analyzedAt: Date.now(),
      scannedPageCount: 1,
      hasReferences: detectedSections.length > 0 && totalEntries > 0,
      referenceSectionCount: detectedSections.length,
      referenceEntryCount: totalEntries,
      referencePages: detectedSections.length > 0 ? [1] : [],
      detectedStyleLabel: detectedSections.length > 0 ? this.formatStyleLabel(overallStyle) : 'Không phát hiện mục tham khảo',
      detectedHeadingTitles: headingTitles.length ? headingTitles : detectedSections.map(s => s.title),
      specializedFormattingEnabled,
      detectedSections
    };

    if (!applyFormatting) {
      return { html, report };
    }

    const serialized = doc.documentElement
      ? `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`
      : html;

    return { html: serialized, report };
  }

  /**
   * Reverts specialized bibliography markup while preserving all underlying text and links.
   */
  stripBibliographyFormatting(html: string): string {
    if (!html || typeof DOMParser === 'undefined') return html;

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    doc.querySelectorAll('.bibliography-section-banner').forEach(el => el.remove());

    doc.querySelectorAll('.bibliography-specialized').forEach(el => {
      el.classList.remove('bibliography-specialized');
      el.removeAttribute('data-layout-role');
      el.removeAttribute('data-ref-style');
    });

    doc.querySelectorAll('.bibliography-heading').forEach(el => {
      el.classList.remove('bibliography-heading');
    });

    doc.querySelectorAll('.bibliography-entry').forEach(el => {
      el.classList.remove('bibliography-entry');
    });

    doc.querySelectorAll('.bib-index, .bib-meta-token').forEach(span => {
      const textNode = doc.createTextNode(span.textContent || '');
      span.parentNode?.replaceChild(textNode, span);
    });

    return doc.documentElement
      ? `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`
      : html;
  }
}
