import { Injectable } from '@angular/core';

export interface ParagraphSegmentationResult {
  segmentedHtml: string;
  scannedParagraphs: number;
  splitParagraphs: number;
  createdParagraphsCount: number;
  joinedLineWrapsCount: number;
  lineEndBreaksDetected: number;
  transitionBreaksDetected: number;
}

interface SentenceUnit {
  nodes: Node[];
  text: string;
  hardBreakAfter: boolean;
}

interface LogicalLineChunk {
  nodes: Node[];
  text: string;
  visualWidthPx?: number;
}

const EXCLUDED_ANCESTOR_SELECTOR = [
  'pre',
  'code',
  'script',
  'style',
  'svg',
  'math',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'figcaption',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'nav',
  'header',
  'footer',
  '.references-section',
  '.bibliography-specialized',
  '.doc-bibliography-list',
  '[data-layout-role="bibliography-section"]',
  '#doc-masthead-bar',
  '#doc-executive-summary-card',
  '#doc-lightbox',
  '#doc-reader-bar',
  '#doc-toc-drawer',
  '.math-display',
  '.mjx-container',
  '.katex',
  '.fig-badge',
  '.figure-schematic-header',
  '.figure-caption-text',
  '.figure-schematic-note'
].join(', ');

const BLOCK_CHILD_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DETAILS', 'DIALOG', 'DD', 'DIV',
  'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2',
  'H3', 'H4', 'H5', 'H6', 'HEADER', 'HGROUP', 'HR', 'LI', 'MAIN', 'NAV', 'OL',
  'P', 'PRE', 'SECTION', 'TABLE', 'UL'
]);

const NON_SPLIT_ABBREVIATIONS = new Set([
  'fig', 'figs', 'tab', 'tabs', 'table', 'eq', 'eqs', 'sec', 'secs', 'ch', 'chap',
  'vol', 'vols', 'no', 'nos', 'p', 'pp', 'dr', 'mr', 'mrs', 'ms', 'prof', 'sr', 'jr',
  'st', 'vs', 'etc', 'al', 'approx', 'ca', 'eg', 'ie', 'e.g', 'i.e', 'u.s', 'u.k',
  'inc', 'ltd', 'corp', 'co', 'dept', 'est', 'ref', 'refs', 'rev', 'ed', 'eds',
  'ts', 'ths', 'gs', 'pgs', 'bs', 'ks', 'cn', 'tp', 'vd', 'tr', 'đ/c', 'hình',
  'bảng', 'mục', 'trang', 'tập', 'số', 'điều', 'chương', 'phụ', 'phụ lục'
]);

const DISCOURSE_TRANSITION_REGEX = /^(?:tuy nhiên|ngược lại|mặt khác|bên cạnh đó|ngoài ra|hơn nữa|thêm vào đó|đáng chú ý|đặc biệt|tóm lại|kết luận|nhìn chung|tổng kết|do đó|vì vậy|chính vì vậy|theo đó|trong khi đó|cụ thể là|cụ thể|ví dụ|thứ nhất|thứ hai|thứ ba|cuối cùng|về mặt|đối với|trong trường hợp|một nghiên cứu|các nghiên cứu|kết quả cho thấy|phân tích cho thấy|dữ liệu cho thấy|however|in contrast|on the other hand|furthermore|moreover|additionally|notably|importantly|in summary|in conclusion|taken together|overall|therefore|consequently|meanwhile|specifically|for example|for instance|first|second|third|finally)(?:[\s,:;—–-]|$)/i;

@Injectable({
  providedIn: 'root'
})
export class HtmlParagraphSegmenterService {
  /**
   * Synchronous DOM + linguistic + <br> line-end paragraph segmentation.
   * Safe to run automatically inside HTML post-processing pipelines.
   */
  segmentHtmlParagraphs(html: string): ParagraphSegmentationResult {
    if (!html || !html.trim() || typeof DOMParser === 'undefined') {
      return {
        segmentedHtml: html,
        scannedParagraphs: 0,
        splitParagraphs: 0,
        createdParagraphsCount: 0,
        joinedLineWrapsCount: 0,
        lineEndBreaksDetected: 0,
        transitionBreaksDetected: 0
      };
    }

    const isFullDoc = /<!doctype|<html\b/i.test(html);
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    if (!doc || !doc.body) {
      return {
        segmentedHtml: html,
        scannedParagraphs: 0,
        splitParagraphs: 0,
        createdParagraphsCount: 0,
        joinedLineWrapsCount: 0,
        lineEndBreaksDetected: 0,
        transitionBreaksDetected: 0
      };
    }

    const stats = this.processDocumentParagraphs(doc, false);
    const serialized = isFullDoc
      ? '<!DOCTYPE html>\n' + doc.documentElement.outerHTML
      : doc.body.innerHTML;

    return {
      segmentedHtml: serialized,
      ...stats
    };
  }

  /**
   * Live rendered DOM line-end analysis + sentence-structure segmentation inside an isolated iframe.
   * Uses actual Range.getClientRects() / line pixel widths to distinguish visual short-line ends from soft wraps.
   */
  async segmentHtmlWithRenderedLineAnalysis(
    html: string,
    viewportWidth = 940,
    viewportHeight = 1120
  ): Promise<ParagraphSegmentationResult> {
    if (!html || !html.trim()) {
      return this.segmentHtmlParagraphs(html);
    }

    const safeWidth = Math.max(320, Math.round(viewportWidth));
    const safeHeight = Math.max(480, Math.round(viewportHeight));

    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.left = '-99999px';
    iframe.style.top = '0';
    iframe.style.width = `${safeWidth}px`;
    iframe.style.height = `${safeHeight}px`;
    iframe.style.border = '0';
    iframe.style.visibility = 'hidden';
    iframe.style.pointerEvents = 'none';
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('sandbox', 'allow-same-origin');

    try {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        iframe.addEventListener('load', finish, { once: true });
        iframe.srcdoc = html;
        document.body.appendChild(iframe);
        setTimeout(finish, 550);
      });

      const doc = iframe.contentDocument;
      const win = iframe.contentWindow;
      if (!doc || !win || !doc.body) {
        return this.segmentHtmlParagraphs(html);
      }

      if (doc.fonts?.ready) {
        await Promise.race([
          doc.fonts.ready.then(() => undefined),
          new Promise<void>(r => setTimeout(r, 300))
        ]);
      }

      const stats = this.processDocumentParagraphs(doc, true, win);
      const isFullDoc = /<!doctype|<html\b/i.test(html);
      const serialized = isFullDoc
        ? '<!DOCTYPE html>\n' + doc.documentElement.outerHTML
        : doc.body.innerHTML;

      return {
        segmentedHtml: serialized,
        ...stats
      };
    } finally {
      iframe.remove();
    }
  }

  private processDocumentParagraphs(
    doc: Document,
    useVisualWidths: boolean,
    win?: Window
  ): Omit<ParagraphSegmentationResult, 'segmentedHtml'> {
    let scannedParagraphs = 0;
    let splitParagraphs = 0;
    let createdParagraphsCount = 0;
    let joinedLineWrapsCount = 0;
    let lineEndBreaksDetected = 0;
    let transitionBreaksDetected = 0;

    // Step 1: Convert prose-only <div> blocks that contain <br> line breaks or long multi-sentence prose into <p> children
    const candidateDivs = Array.from(doc.body.querySelectorAll<HTMLElement>('div'));
    for (const div of candidateDivs) {
      if (this.shouldSkipElement(div)) continue;
      if (this.isProseOnlyDivCandidate(div)) {
        const hasBr = Boolean(div.querySelector('br'));
        const textLen = (div.textContent || '').trim().length;
        if (hasBr || textLen >= 420) {
          const p = doc.createElement('p');
          while (div.firstChild) {
            p.appendChild(div.firstChild);
          }
          div.appendChild(p);
        }
      }
    }

    // Step 2: Analyze & segment all eligible <p> elements
    const paragraphs = Array.from(doc.body.querySelectorAll<HTMLParagraphElement>('p'));
    for (const p of paragraphs) {
      if (this.shouldSkipElement(p)) continue;
      if (this.hasBlockDescendants(p)) continue;
      if (p.querySelector('img, svg, canvas, picture, video')) continue;

      const rawText = (p.textContent || '').replace(/\s+/g, ' ').trim();
      if (rawText.length < 40) continue;
      if (/\$\$|\\\[/.test(rawText)) continue;

      scannedParagraphs++;

      const containerInnerWidthPx = useVisualWidths && win
        ? this.measureInnerWidthPx(p, win)
        : undefined;

      const lineAnalysis = this.extractLogicalLineChunks(p, doc, containerInnerWidthPx);
      joinedLineWrapsCount += lineAnalysis.joinedWraps;
      lineEndBreaksDetected += lineAnalysis.lineEndBreaks;

      // Build SentenceUnits from logical line chunks
      const allSentences: SentenceUnit[] = [];
      for (let cIdx = 0; cIdx < lineAnalysis.chunks.length; cIdx++) {
        const chunk = lineAnalysis.chunks[cIdx];
        const chunkSentences = this.splitNodesIntoSentences(chunk.nodes, doc);
        if (chunkSentences.length > 0 && cIdx < lineAnalysis.chunks.length - 1) {
          chunkSentences[chunkSentences.length - 1].hardBreakAfter = true;
        }
        allSentences.push(...chunkSentences);
      }

      if (allSentences.length === 0) continue;

      const grouped = this.groupSentencesIntoParagraphs(allSentences);
      transitionBreaksDetected += grouped.transitionBreaks;

      const needsRewrite = grouped.groups.length > 1 || lineAnalysis.joinedWraps > 0;
      if (!needsRewrite) continue;

      if (grouped.groups.length === 1) {
        // Same single <p>, just healed mid-sentence <br> wraps
        p.replaceChildren(...grouped.groups[0].flatMap(s => s.nodes));
        this.trimEdgeWhitespace(p);
        continue;
      }

      // Split into multiple <p> elements preserving styling attributes
      const parent = p.parentNode;
      if (!parent) continue;

      const fragment = doc.createDocumentFragment();
      grouped.groups.forEach((sentGroup, gIdx) => {
        const nextP = doc.createElement('p');
        for (const attr of Array.from(p.attributes)) {
          if (attr.name === 'id' && gIdx > 0) continue;
          nextP.setAttribute(attr.name, attr.value);
        }
        for (const sent of sentGroup) {
          for (const node of sent.nodes) {
            nextP.appendChild(node);
          }
          if (sent !== sentGroup[sentGroup.length - 1]) {
            nextP.appendChild(doc.createTextNode(' '));
          }
        }
        this.trimEdgeWhitespace(nextP);
        if ((nextP.textContent || '').trim().length > 0) {
          fragment.appendChild(nextP);
        }
      });

      const insertedCount = fragment.childNodes.length;
      if (insertedCount > 1) {
        parent.replaceChild(fragment, p);
        splitParagraphs++;
        createdParagraphsCount += insertedCount;
      }
    }

    return {
      scannedParagraphs,
      splitParagraphs,
      createdParagraphsCount,
      joinedLineWrapsCount,
      lineEndBreaksDetected,
      transitionBreaksDetected
    };
  }

  private shouldSkipElement(el: HTMLElement): boolean {
    if (el.closest(EXCLUDED_ANCESTOR_SELECTOR)) return true;
    const cls = (el.className || '').toString().toLowerCase();
    if (
      cls.includes('masthead') ||
      cls.includes('badge') ||
      cls.includes('toolbar') ||
      cls.includes('bib') ||
      cls.includes('reference') ||
      cls.includes('caption') ||
      cls.includes('math')
    ) {
      return true;
    }
    return false;
  }

  private hasBlockDescendants(el: HTMLElement): boolean {
    for (const child of Array.from(el.querySelectorAll('*'))) {
      if (BLOCK_CHILD_TAGS.has(child.tagName)) return true;
    }
    return false;
  }

  private isProseOnlyDivCandidate(div: HTMLElement): boolean {
    if (div.querySelector('img, svg, canvas, picture, video')) {
      return false;
    }
    if (div.children.length === 0 && (div.textContent || '').trim().length >= 80) {
      return true;
    }
    if (this.hasBlockDescendants(div)) return false;
    const cls = (div.className || '').toString().toLowerCase();
    if (
      cls.includes('container') ||
      cls.includes('wrapper') ||
      cls.includes('grid') ||
      cls.includes('flex') ||
      cls.includes('header') ||
      cls.includes('footer') ||
      cls.includes('card') ||
      cls.includes('meta') ||
      cls.includes('toc') ||
      cls.includes('btn')
    ) {
      return false;
    }
    return (div.textContent || '').trim().length >= 80;
  }

  private measureInnerWidthPx(el: HTMLElement, win: Window): number | undefined {
    const cs = win.getComputedStyle(el);
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    const w = el.clientWidth - padL - padR;
    return w > 80 ? w : undefined;
  }

  /**
   * Splits a <p> at <br> tags, analyzing each line's visual width (or character length)
   * and terminal punctuation to decide whether each <br> is a true paragraph end or a soft wrap.
   */
  private extractLogicalLineChunks(
    p: HTMLElement,
    doc: Document,
    containerInnerWidthPx?: number
  ): { chunks: LogicalLineChunk[]; joinedWraps: number; lineEndBreaks: number } {
    const hasBr = Boolean(p.querySelector('br'));
    if (!hasBr) {
      return {
        chunks: [{
          nodes: Array.from(p.childNodes).map(n => n.cloneNode(true)),
          text: (p.textContent || '').trim()
        }],
        joinedWraps: 0,
        lineEndBreaks: 0
      };
    }

    // Group raw childNodes into visual lines separated by <br>
    const rawLines: { nodes: Node[]; text: string; visualWidthPx?: number }[] = [];
    let currentNodes: Node[] = [];
    let lineStartNode: Node | null = null;

    const finalizeLine = (brNode?: Element) => {
      const text = currentNodes.map(n => n.textContent || '').join('').replace(/\s+/g, ' ').trim();
      let visualWidthPx: number | undefined;
      if (containerInnerWidthPx && brNode && lineStartNode) {
        try {
          const range = doc.createRange();
          range.setStartBefore(lineStartNode);
          range.setEndBefore(brNode);
          const rects = Array.from(range.getClientRects());
          if (rects.length > 0) {
            visualWidthPx = Math.max(...rects.map(r => r.width));
          }
        } catch {
          visualWidthPx = undefined;
        }
      }
      if (text.length > 0) {
        rawLines.push({
          nodes: currentNodes.map(n => n.cloneNode(true)),
          text,
          visualWidthPx
        });
      }
      currentNodes = [];
      lineStartNode = null;
    };

    for (const child of Array.from(p.childNodes)) {
      if (child.nodeType === Node.ELEMENT_NODE && (child as Element).tagName === 'BR') {
        finalizeLine(child as Element);
      } else {
        if (!lineStartNode) lineStartNode = child;
        currentNodes.push(child);
      }
    }
    finalizeLine();

    if (rawLines.length <= 1) {
      return {
        chunks: [{
          nodes: rawLines[0]?.nodes ?? Array.from(p.childNodes).map(n => n.cloneNode(true)),
          text: rawLines[0]?.text ?? (p.textContent || '').trim()
        }],
        joinedWraps: hasBr ? 1 : 0,
        lineEndBreaks: 0
      };
    }

    const maxCharLine = Math.max(...rawLines.map(l => l.text.length));
    const chunks: LogicalLineChunk[] = [];
    let activeChunkNodes: Node[] = [...rawLines[0].nodes];
    let activeChunkChars = rawLines[0].text.length;
    let joinedWraps = 0;
    let lineEndBreaks = 0;

    for (let i = 0; i < rawLines.length - 1; i++) {
      const line = rawLines[i];
      const nextLine = rawLines[i + 1];

      const endsWithTerminal = /[.!?…]["”’')\]]*(?:\[\d+(?:[,\-–]\s*\d+)*\])?$/.test(line.text) ||
        this.endsWithSentencePlusCitation(line.nodes);
      const nextStartsNewSentence = /^[“"'(<[]?[\p{Lu}\d•●▪-]/u.test(nextLine.text);
      const nextIsTransition = DISCOURSE_TRANSITION_REGEX.test(nextLine.text);

      const isShortVisualLine =
        containerInnerWidthPx !== undefined && line.visualWidthPx !== undefined
          ? line.visualWidthPx <= containerInnerWidthPx * 0.78
          : maxCharLine >= 36 && line.text.length <= maxCharLine * 0.78;

      const shouldBreakParagraph =
        endsWithTerminal &&
        nextStartsNewSentence &&
        (isShortVisualLine || nextIsTransition || (activeChunkChars >= 180 && line.text.length >= 24));

      if (shouldBreakParagraph) {
        chunks.push({
          nodes: activeChunkNodes,
          text: activeChunkNodes.map(n => n.textContent || '').join('').replace(/\s+/g, ' ').trim()
        });
        activeChunkNodes = [...nextLine.nodes];
        activeChunkChars = nextLine.text.length;
        lineEndBreaks++;
      } else {
        // Join mid-sentence wrapped line cleanly with a space (unless ends with non-word hyphen wrap? Keep hyphen if alphanumeric)
        const endsWithSpace = /\s$/.test(line.text);
        const nextStartsWithSpace = /^\s/.test(nextLine.text);
        if (!endsWithSpace && !nextStartsWithSpace) {
          activeChunkNodes.push(doc.createTextNode(' '));
        }
        activeChunkNodes.push(...nextLine.nodes);
        activeChunkChars += 1 + nextLine.text.length;
        joinedWraps++;
      }
    }

    chunks.push({
      nodes: activeChunkNodes,
      text: activeChunkNodes.map(n => n.textContent || '').join('').replace(/\s+/g, ' ').trim()
    });

    return { chunks, joinedWraps, lineEndBreaks };
  }

  private endsWithSentencePlusCitation(nodes: Node[]): boolean {
    const nonEmpty = nodes.filter(n => (n.textContent || '').trim().length > 0);
    if (nonEmpty.length < 2) return false;
    const last = nonEmpty[nonEmpty.length - 1];
    const prev = nonEmpty[nonEmpty.length - 2];
    if (this.isCitationNode(last)) {
      const prevText = (prev.textContent || '').trim();
      return /[.!?…]["”’')\]]*$/.test(prevText);
    }
    return false;
  }

  private isCitationNode(node: Node): boolean {
    if (node.nodeType !== Node.ELEMENT_NODE) return false;
    const el = node as Element;
    const tag = el.tagName;
    const txt = (el.textContent || '').trim();
    if (tag === 'SUP') return true;
    if ((tag === 'A' || tag === 'SPAN') && /^[(\s[]*\d+(?:[,\-–\s]+\d+)*[\])\s]*$/.test(txt)) {
      return true;
    }
    return false;
  }

  /**
   * Splits inline DOM nodes into intact SentenceUnits without ever corrupting HTML tags or math delimiters.
   */
  private splitNodesIntoSentences(nodes: Node[], doc: Document): SentenceUnit[] {
    const sentences: SentenceUnit[] = [];
    let curNodes: Node[] = [];
    let curContext = '';

    const flushSentence = () => {
      const cloneNodes = curNodes;
      curNodes = [];
      const text = cloneNodes.map(n => n.textContent || '').join('').replace(/\s+/g, ' ').trim();
      if (text.length > 0) {
        sentences.push({ nodes: cloneNodes, text, hardBreakAfter: false });
      }
      curContext = '';
    };

    for (let idx = 0; idx < nodes.length; idx++) {
      const node = nodes[idx];
      const nextSibling = nodes[idx + 1] ?? null;
      const nextSiblingText = nextSibling?.textContent || '';

      if (node.nodeType === Node.TEXT_NODE) {
        const rawText = node.textContent || '';
        const splitOffsets = this.findSentenceSplitOffsets(curContext, rawText, nextSiblingText, Boolean(nextSibling));

        let trailingText = '';
        if (splitOffsets.length === 0) {
          curNodes.push(node);
          curContext += rawText;
          trailingText = rawText;
        } else {
          let sliceStart = 0;
          for (const splitAt of splitOffsets) {
            const part = rawText.slice(sliceStart, splitAt).replace(/\s+$/, '');
            if (part.length > 0) {
              const trimmedPart = curNodes.length === 0 ? part.replace(/^\s+/, '') : part;
              if (trimmedPart.length > 0) {
                curNodes.push(doc.createTextNode(trimmedPart));
              }
            }
            flushSentence();
            sliceStart = splitAt;
            while (sliceStart < rawText.length && /\s/.test(rawText[sliceStart])) {
              sliceStart++;
            }
          }

          const tail = rawText.slice(sliceStart);
          if (tail.length > 0) {
            const cleanTail = curNodes.length === 0 ? tail.replace(/^\s+/, '') : tail;
            if (cleanTail.length > 0) {
              curNodes.push(doc.createTextNode(cleanTail));
              curContext += cleanTail;
              trailingText = cleanTail;
            }
          }
        }

        const trimmedTrailing = trailingText.trimEnd();
        if (
          nextSibling &&
          curNodes.length > 0 &&
          /[.!?…]["”’')\]]*$/.test(trimmedTrailing) &&
          this.countUnescapedDollars(curContext) % 2 === 0 &&
          !this.endsWithKnownAbbreviation(curContext.trimEnd())
        ) {
          if (this.isCitationNode(nextSibling)) {
            const afterCit = nodes[idx + 2]?.textContent || '';
            if (/^\s+[“"'(<[]?[\p{Lu}\d]/u.test(afterCit)) {
              curNodes.push(nextSibling);
              idx++;
              flushSentence();
            }
          } else if (
            (/\s$/.test(trailingText) || /^\s/.test(nextSiblingText)) &&
            /^[“"'(<[]?[\p{Lu}\d]/u.test(nextSiblingText.trimStart())
          ) {
            flushSentence();
          }
        }
      } else {
        // Element node (e.g. <strong>, <em>, <a>, <sup>, <span>, <code>)
        const elText = node.textContent || '';
        const trimmedElText = elText.trim();
        curNodes.push(node);
        curContext += elText;

        const elEndsSentence =
          trimmedElText.length >= 6 &&
          /[.!?…]["”’')\]]*$/.test(trimmedElText) &&
          !this.endsWithKnownAbbreviation(trimmedElText);

        if (elEndsSentence && nextSibling) {
          if (this.isCitationNode(nextSibling)) {
            const afterCit = nodes[idx + 2]?.textContent || '';
            if (/^\s+[“"'(<[]?[\p{Lu}\d]/u.test(afterCit)) {
              curNodes.push(nextSibling);
              idx++;
              flushSentence();
            }
          } else if (/^\s+[“"'(<[]?[\p{Lu}\d]/u.test(nextSiblingText)) {
            flushSentence();
          }
        }
      }
    }

    if (curNodes.length > 0) {
      flushSentence();
    }

    return sentences;
  }

  /**
   * Identifies valid sentence-ending offsets within `text` while guarding abbreviations,
   * decimals, single-letter initials, URLs, and inline TeX math ($...$).
   */
  private findSentenceSplitOffsets(
    prefixContext: string,
    text: string,
    nextSiblingText: string,
    hasNextSibling: boolean
  ): number[] {
    const offsets: number[] = [];
    let inInlineMath = this.countUnescapedDollars(prefixContext) % 2 === 1;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];

      if (ch === '$' && (i === 0 || text[i - 1] !== '\\')) {
        inInlineMath = !inInlineMath;
        continue;
      }
      if (inInlineMath) continue;

      if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '…') continue;

      // Advance over repeated dots / ellipsis
      let endPunct = i;
      while (endPunct + 1 < text.length && (text[endPunct + 1] === '.' || text[endPunct + 1] === '!' || text[endPunct + 1] === '?')) {
        endPunct++;
      }

      // Skip decimals or dotted version numbers / URLs (e.g., 3.5, v1.0, jamanetwork.com)
      if (ch === '.' && endPunct + 1 < text.length && !/[\s"'”’)\][]/.test(text[endPunct + 1])) {
        i = endPunct;
        continue;
      }

      // Consume trailing closing quotes/brackets or inline bracket citations [1, 2]
      let cursor = endPunct + 1;
      while (cursor < text.length && /["”’')\]]/.test(text[cursor])) {
        cursor++;
      }
      const citMatch = text.slice(cursor).match(/^\s*\[\d+(?:[,\-–\s]+\d+)*\]/);
      if (citMatch) {
        cursor += citMatch[0].length;
      }

      // Determine what follows `cursor`
      const restInNode = text.slice(cursor);
      let afterWs = '';
      if (restInNode.length > 0) {
        const wsMatch = restInNode.match(/^\s+([\s\S]*)/);
        if (!wsMatch) {
          i = endPunct;
          continue;
        }
        afterWs = wsMatch[1] || (hasNextSibling ? nextSiblingText.trimStart() : '');
      } else if (hasNextSibling) {
        const wsMatch = nextSiblingText.match(/^\s*([\s\S]*)/);
        afterWs = wsMatch ? wsMatch[1] : '';
        if (!/^\s/.test(nextSiblingText)) {
          // Next sibling is likely an inline tag right against punctuation (handled by caller for <sup>)
          i = endPunct;
          continue;
        }
      } else {
        i = endPunct;
        continue;
      }

      if (!afterWs) {
        i = endPunct;
        continue;
      }

      // Check that the following token actually starts a new sentence
      if (!/^[“"'(<[]?[\p{Lu}\d]/u.test(afterWs)) {
        i = endPunct;
        continue;
      }

      // Guard abbreviations & initials before '.'
      const fullLeft = prefixContext + text.slice(0, endPunct + 1);
      if (ch === '.' && this.endsWithKnownAbbreviation(fullLeft)) {
        i = endPunct;
        continue;
      }

      // Guard very short opener fragments (< 12 chars)
      const prevSplit = offsets.length > 0 ? offsets[offsets.length - 1] : 0;
      const curSpanLen = (prefixContext.length > 0 && offsets.length === 0 ? prefixContext.length : 0) + (cursor - prevSplit);
      if (curSpanLen < 12) {
        i = endPunct;
        continue;
      }

      offsets.push(cursor);
      i = cursor - 1;
    }

    return offsets;
  }

  private countUnescapedDollars(s: string): number {
    let count = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '$' && (i === 0 || s[i - 1] !== '\\')) {
        count++;
      }
    }
    return count;
  }

  private endsWithKnownAbbreviation(leftWithDot: string): boolean {
    const trimmed = leftWithDot.trimEnd().replace(/\.+$/, '');
    const tokenMatch = trimmed.match(/([^\s(["'“‘]+)$/);
    if (!tokenMatch) return false;
    const token = tokenMatch[1];
    const cleanLower = token.toLowerCase();

    if (NON_SPLIT_ABBREVIATIONS.has(cleanLower)) return true;

    // Multi-dot acronyms like U.S. / e.g. / i.e. / Ph.D. / M.D.
    if (/^(?:[a-zA-Z]{1,3}\.)+[a-zA-Z]{1,3}$/.test(token)) return true;

    // Single uppercase initial (e.g. "J.", "A.", "Đ.")
    if (/^\p{Lu}$/u.test(token)) return true;

    // Numbered list marker at start of short string (e.g. "1.", "2.")
    if (/^\d{1,2}$/.test(token) && trimmed.length <= 4) return true;

    return false;
  }

  private groupSentencesIntoParagraphs(
    sentences: SentenceUnit[]
  ): { groups: SentenceUnit[][]; transitionBreaks: number } {
    if (sentences.length <= 1) {
      return { groups: [sentences], transitionBreaks: 0 };
    }

    const totalChars = sentences.reduce((sum, s) => sum + s.text.length, 0);
    const hasExplicitLineEndBreak = sentences.some(s => s.hardBreakAfter);

    if (!hasExplicitLineEndBreak && totalChars < 360 && sentences.length <= 3) {
      return { groups: [sentences], transitionBreaks: 0 };
    }

    const groups: SentenceUnit[][] = [];
    let curGroup: SentenceUnit[] = [];
    let curChars = 0;
    let transitionBreaks = 0;

    for (let i = 0; i < sentences.length; i++) {
      const sent = sentences[i];
      curGroup.push(sent);
      curChars += sent.text.length;

      if (i === sentences.length - 1) break;

      const nextSent = sentences[i + 1];
      let remainingChars = 0;
      for (let j = i + 1; j < sentences.length; j++) {
        remainingChars += sentences[j].text.length;
      }

      const startsWithTransition = DISCOURSE_TRANSITION_REGEX.test(nextSent.text.trim());
      const curCount = curGroup.length;

      let shouldBreak = false;
      if (sent.hardBreakAfter && curChars >= 45 && remainingChars >= 25) {
        shouldBreak = true;
      } else if (startsWithTransition && (curCount >= 2 || curChars >= 165) && remainingChars >= 80) {
        shouldBreak = true;
        transitionBreaks++;
      } else if (curCount >= 3 && curChars >= 340 && remainingChars >= 110) {
        shouldBreak = true;
      } else if (curCount >= 4 && curChars >= 260 && remainingChars >= 90) {
        shouldBreak = true;
      } else if (curChars >= 500 && remainingChars >= 70) {
        shouldBreak = true;
      }

      if (shouldBreak) {
        groups.push(curGroup);
        curGroup = [];
        curChars = 0;
      }
    }

    if (curGroup.length > 0) {
      groups.push(curGroup);
    }

    return { groups, transitionBreaks };
  }

  private trimEdgeWhitespace(el: HTMLElement) {
    while (el.firstChild && el.firstChild.nodeType === Node.TEXT_NODE && !(el.firstChild.textContent || '').trim()) {
      el.removeChild(el.firstChild);
    }
    if (el.firstChild && el.firstChild.nodeType === Node.TEXT_NODE && el.firstChild.textContent) {
      el.firstChild.textContent = el.firstChild.textContent.replace(/^\s+/, '');
    }
    while (el.lastChild && el.lastChild.nodeType === Node.TEXT_NODE && !(el.lastChild.textContent || '').trim()) {
      el.removeChild(el.lastChild);
    }
    if (el.lastChild && el.lastChild.nodeType === Node.TEXT_NODE && el.lastChild.textContent) {
      el.lastChild.textContent = el.lastChild.textContent.replace(/\s+$/, '');
    }
  }
}
