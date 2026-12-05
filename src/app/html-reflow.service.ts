import { Injectable } from '@angular/core';

export interface HtmlReflowAdjustment {
  selector: string;
  tagName: string;
  reason: 'horizontal_overflow' | 'vertical_overflow' | 'page_margin';
  fontSizeBeforePx: number;
  fontSizeAfterPx: number;
  paddingBefore: string;
  paddingAfter: string;
}

export interface HtmlReflowResult {
  reflowedHtml: string;
  detectedPageCount: number;
  pageBoundaryWidthPx: number;
  scannedElementsCount: number;
  adjustedContainersCount: number;
  initialOverflowCount: number;
  remainingOverflowCount: number;
  baseFontSizeBeforePx: number;
  baseFontSizeAfterPx: number;
  adjustments: HtmlReflowAdjustment[];
}

interface DetectedPageBoundary {
  element: HTMLElement;
  isExplicitPage: boolean;
  hasFixedHeight: boolean;
  borderLeft: number;
  borderRight: number;
  borderTop: number;
  borderBottom: number;
  left: number;
  right: number;
  innerLeft: number;
  innerRight: number;
  innerBottom: number;
  innerWidth: number;
  innerHeight: number;
}

interface TrackedAdjustment {
  selector: string;
  tagName: string;
  reason: 'horizontal_overflow' | 'vertical_overflow' | 'page_margin';
  fontSizeBeforePx: number;
  fontSizeAfterPx: number;
  paddingBefore: string;
  paddingAfter: string;
}

const CONTAINER_SELECTOR = [
  'section',
  'article',
  'aside',
  'header',
  'footer',
  'main',
  'div',
  'blockquote',
  'figure',
  'figcaption',
  'pre',
  'ul',
  'ol',
  'li',
  'dl',
  'details',
  'summary',
  'table',
  'th',
  'td',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p'
].join(', ');

const EXPLICIT_PAGE_SELECTOR = [
  '.page',
  '.pdf-page',
  '.page-container',
  '.document-page',
  '.sheet',
  '.a4-page',
  '[data-page]',
  '[data-page-number]'
].join(', ');

const IGNORED_CHROME_IDS = new Set([
  'doc-reader-bar',
  'doc-toc-drawer',
  'doc-toc-overlay'
]);

@Injectable({
  providedIn: 'root'
})
export class HtmlReflowService {
  async reflowAndScaleHtml(
    html: string,
    viewportWidth = 940,
    viewportHeight = 1120
  ): Promise<HtmlReflowResult> {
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
    // Isolate measurement with same-origin DOM access only (no script execution needed)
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
        setTimeout(finish, 600);
      });

      const doc = iframe.contentDocument;
      const win = iframe.contentWindow;
      if (!doc || !win || !doc.body) {
        return {
          reflowedHtml: html,
          detectedPageCount: 1,
          pageBoundaryWidthPx: safeWidth,
          scannedElementsCount: 0,
          adjustedContainersCount: 0,
          initialOverflowCount: 0,
          remainingOverflowCount: 0,
          baseFontSizeBeforePx: 17.5,
          baseFontSizeAfterPx: 17.5,
          adjustments: []
        };
      }

      if (doc.fonts?.ready) {
        await Promise.race([
          doc.fonts.ready.then(() => undefined),
          new Promise<void>(r => setTimeout(r, 350))
        ]);
      }

      const rootEl = doc.documentElement;
      const rootComputedBefore = win.getComputedStyle(rootEl);
      const baseFontSizeBeforePx = this.round1(parseFloat(rootComputedBefore.fontSize) || 17.5);

      const pageElements = this.detectPageRootElements(doc);
      const docClientW = Math.max(280, rootEl.clientWidth || safeWidth);

      const tracked = new Map<HTMLElement, TrackedAdjustment>();
      const scannedSet = new Set<HTMLElement>();

      const initialOverflowCount = this.countOverflowsAcrossPages(
        pageElements,
        win,
        docClientW,
        scannedSet
      );

      const maxPasses = 8;
      for (let pass = 0; pass < maxPasses; pass++) {
        let changedInPass = false;

        for (const pageEl of pageElements) {
          const isExplicitPage = pageEl !== doc.body && pageEl.matches(EXPLICIT_PAGE_SELECTOR);
          const pageBoundaryBefore = this.measurePageBoundary(pageEl, win, docClientW, isExplicitPage);

          // Step 1: Ensure the page container itself (and generous page margins when children overflow) fit boundaries
          const hasChildOverflow = this.hasAnyChildOverflow(pageEl, win, pageBoundaryBefore);
          if (
            this.adjustPageContainerIfNeeded(
              pageEl,
              doc,
              win,
              pageBoundaryBefore,
              docClientW,
              hasChildOverflow,
              tracked
            )
          ) {
            changedInPass = true;
          }

          // Re-measure page boundary after potential page container clamping/padding update
          const boundary = this.measurePageBoundary(pageEl, win, docClientW, isExplicitPage);
          const containers = this.collectContainerElements(pageEl, win);
          for (const c of containers) {
            scannedSet.add(c);
          }

          // Process from outermost to innermost so parent width/padding fixes propagate cleanly
          for (const el of containers) {
            if (this.adjustContainerToFitBoundary(el, win, boundary, pass, tracked)) {
              changedInPass = true;
            }
          }

          // If a fixed-height page still overflows vertically, gently step down root/page font-size
          if (boundary.hasFixedHeight && pageEl.scrollHeight > pageEl.clientHeight + 2) {
            if (this.scaleDownPageRootFont(pageEl, doc, win, tracked)) {
              changedInPass = true;
            }
          }
        }

        const currentOverflows = this.countOverflowsAcrossPages(
          pageElements,
          win,
          docClientW,
          scannedSet
        );
        if (currentOverflows === 0 || !changedInPass) {
          break;
        }
      }

      const remainingOverflowCount = this.countOverflowsAcrossPages(
        pageElements,
        win,
        docClientW,
        scannedSet
      );

      const finalPageBoundary = this.measurePageBoundary(
        pageElements[0],
        win,
        docClientW,
        pageElements[0] !== doc.body && pageElements[0].matches(EXPLICIT_PAGE_SELECTOR)
      );
      const baseFontSizeAfterPx = this.round1(
        parseFloat(win.getComputedStyle(rootEl).fontSize) || baseFontSizeBeforePx
      );

      const adjustments: HtmlReflowAdjustment[] = Array.from(tracked.values());
      const reflowedHtml = '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;

      return {
        reflowedHtml,
        detectedPageCount: pageElements.length,
        pageBoundaryWidthPx: Math.round(finalPageBoundary.right - finalPageBoundary.left),
        scannedElementsCount: scannedSet.size,
        adjustedContainersCount: adjustments.length,
        initialOverflowCount,
        remainingOverflowCount,
        baseFontSizeBeforePx,
        baseFontSizeAfterPx,
        adjustments
      };
    } finally {
      iframe.remove();
    }
  }

  private detectPageRootElements(doc: Document): HTMLElement[] {
    const explicitMatches = Array.from(
      doc.querySelectorAll<HTMLElement>(EXPLICIT_PAGE_SELECTOR)
    ).filter(el => !this.isIgnoredChrome(el));

    // Keep top-level explicit pages (not nested inside another matched page)
    const topLevelPages = explicitMatches.filter(
      el => !explicitMatches.some(other => other !== el && other.contains(el))
    );

    if (topLevelPages.length > 0) {
      return topLevelPages;
    }

    const docContainer = doc.querySelector<HTMLElement>('.document-container');
    if (docContainer && !this.isIgnoredChrome(docContainer)) {
      return [docContainer];
    }

    const mainEl = doc.querySelector<HTMLElement>('main, article');
    if (mainEl && !this.isIgnoredChrome(mainEl)) {
      return [mainEl];
    }

    return [doc.body];
  }

  private measurePageBoundary(
    pageEl: HTMLElement,
    win: Window,
    docClientW: number,
    isExplicitPage: boolean
  ): DetectedPageBoundary {
    const rect = pageEl.getBoundingClientRect();
    const cs = win.getComputedStyle(pageEl);

    const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
    const borderRight = parseFloat(cs.borderRightWidth) || 0;
    const borderTop = parseFloat(cs.borderTopWidth) || 0;
    const borderBottom = parseFloat(cs.borderBottomWidth) || 0;

    const padLeft = parseFloat(cs.paddingLeft) || 0;
    const padRight = parseFloat(cs.paddingRight) || 0;
    const padTop = parseFloat(cs.paddingTop) || 0;
    const padBottom = parseFloat(cs.paddingBottom) || 0;

    const left = Math.max(0, rect.left + borderLeft);
    const right = Math.min(docClientW, rect.right - borderRight);
    const innerLeft = left + padLeft;
    const innerRight = Math.max(innerLeft + 40, right - padRight);

    const inlineHeight = pageEl.style.height;
    const inlineMaxHeight = pageEl.style.maxHeight;
    const hasFixedHeight = Boolean(
      cs.maxHeight !== 'none' ||
      cs.aspectRatio !== 'auto' ||
      cs.overflowY === 'hidden' ||
      cs.overflowY === 'clip' ||
      (inlineHeight && inlineHeight !== 'auto') ||
      (inlineMaxHeight && inlineMaxHeight !== 'none') ||
      (isExplicitPage && rect.height > 200 && cs.minHeight !== '0px' && pageEl.scrollHeight > pageEl.clientHeight + 2)
    );

    const innerTop = rect.top + borderTop + padTop;
    const innerBottom = rect.bottom - borderBottom - padBottom;

    return {
      element: pageEl,
      isExplicitPage,
      hasFixedHeight,
      borderLeft,
      borderRight,
      borderTop,
      borderBottom,
      left,
      right,
      innerLeft,
      innerRight,
      innerBottom,
      innerWidth: Math.max(40, innerRight - innerLeft),
      innerHeight: Math.max(40, innerBottom - innerTop)
    };
  }

  private collectContainerElements(pageEl: HTMLElement, win: Window): HTMLElement[] {
    const raw = Array.from(pageEl.querySelectorAll<HTMLElement>(CONTAINER_SELECTOR));
    return raw.filter(el => {
      if (el === pageEl || this.isIgnoredChrome(el)) return false;
      const cs = win.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      return true;
    });
  }

  private countOverflowsAcrossPages(
    pageElements: HTMLElement[],
    win: Window,
    docClientW: number,
    scannedSet: Set<HTMLElement>
  ): number {
    let count = 0;

    for (const pageEl of pageElements) {
      const isExplicitPage = pageEl.matches(EXPLICIT_PAGE_SELECTOR);
      const boundary = this.measurePageBoundary(pageEl, win, docClientW, isExplicitPage);
      const pageRect = pageEl.getBoundingClientRect();

      if (
        pageRect.right > docClientW + 1.5 ||
        pageRect.left < -1.5 ||
        pageEl.scrollWidth > pageEl.clientWidth + 2 ||
        (boundary.hasFixedHeight && pageEl.scrollHeight > pageEl.clientHeight + 2)
      ) {
        count++;
      }

      const containers = this.collectContainerElements(pageEl, win);
      for (const el of containers) {
        scannedSet.add(el);
        const state = this.evaluateOverflow(el, win, boundary);
        if (state.exceedsHoriz || state.exceedsVert) {
          count++;
        }
      }
    }

    return count;
  }

  private evaluateOverflow(
    el: HTMLElement,
    win: Window,
    boundary: DetectedPageBoundary
  ): {
    exceedsHoriz: boolean;
    exceedsVert: boolean;
    overflowHorizPx: number;
    overflowVertPx: number;
    rect: DOMRect;
  } {
    const rect = el.getBoundingClientRect();
    const cs = win.getComputedStyle(el);

    if (rect.width === 0 && rect.height === 0) {
      return {
        exceedsHoriz: false,
        exceedsVert: false,
        overflowHorizPx: 0,
        overflowVertPx: 0,
        rect
      };
    }

      const rightOverflow = rect.right - boundary.innerRight;
      const leftOverflow = boundary.innerLeft - rect.left;
      const isScrollWrapper =
        el.classList.contains('table-wrapper') ||
        cs.overflowX === 'auto' ||
        cs.overflowX === 'scroll' ||
        Boolean(el.closest('.table-wrapper'));
      const internalScrollOverflow = isScrollWrapper ? 0 : (el.scrollWidth - el.clientWidth);

      const overflowHorizPx = isScrollWrapper && el.tagName !== 'TABLE'
        ? Math.max(0, rightOverflow, leftOverflow)
        : (el.closest('.table-wrapper') && el.tagName !== 'TABLE'
          ? 0
          : Math.max(0, rightOverflow, leftOverflow, internalScrollOverflow));
      const exceedsHoriz = overflowHorizPx > 1.5;

    let overflowVertPx = 0;
    if (boundary.hasFixedHeight) {
      const bottomOverflow = rect.bottom - boundary.innerBottom;
      const internalVertOverflow = el.scrollHeight - el.clientHeight;
      overflowVertPx = Math.max(0, bottomOverflow, internalVertOverflow > 2 && cs.overflowY === 'hidden' ? internalVertOverflow : 0);
    }

    const exceedsVert = overflowVertPx > 2;
    return { exceedsHoriz, exceedsVert, overflowHorizPx, overflowVertPx, rect };
  }

  private hasAnyChildOverflow(
    pageEl: HTMLElement,
    win: Window,
    boundary: DetectedPageBoundary
  ): boolean {
    const containers = this.collectContainerElements(pageEl, win);
    for (const el of containers) {
      const state = this.evaluateOverflow(el, win, boundary);
      if (state.exceedsHoriz || state.exceedsVert) {
        return true;
      }
    }
    return false;
  }

  private adjustPageContainerIfNeeded(
    pageEl: HTMLElement,
    doc: Document,
    win: Window,
    boundary: DetectedPageBoundary,
    docClientW: number,
    hasChildOverflow: boolean,
    tracked: Map<HTMLElement, TrackedAdjustment>
  ): boolean {
    const rect = pageEl.getBoundingClientRect();
    const cs = win.getComputedStyle(pageEl);
    const exceedsViewport = rect.right > docClientW + 1.5 || rect.left < -1.5 || rect.width > docClientW + 1.5;
    const hasInternalHorizOverflow = pageEl.scrollWidth > pageEl.clientWidth + 2;
    const hasVertOverflow = boundary.hasFixedHeight && pageEl.scrollHeight > pageEl.clientHeight + 2;

    const padLeft = parseFloat(cs.paddingLeft) || 0;
    const padRight = parseFloat(cs.paddingRight) || 0;
    const padTop = parseFloat(cs.paddingTop) || 0;
    const padBottom = parseFloat(cs.paddingBottom) || 0;
    const hasGenerousMarginsWithChildOverflow =
      hasChildOverflow && (padLeft + padRight > Math.max(40, docClientW * 0.08));

    if (!exceedsViewport && !hasInternalHorizOverflow && !hasVertOverflow && !hasGenerousMarginsWithChildOverflow) {
      return false;
    }

    const beforeFont = this.round1(parseFloat(cs.fontSize) || 17.5);
    const beforePad = this.formatPadding(cs);
    let mutated = false;

    if (cs.boxSizing !== 'border-box') {
      pageEl.style.boxSizing = 'border-box';
      mutated = true;
    }
    if (exceedsViewport) {
      pageEl.style.maxWidth = '100%';
      if (parseFloat(cs.width) > docClientW) {
        pageEl.style.width = '100%';
      }
      if (parseFloat(cs.minWidth) > docClientW) {
        pageEl.style.minWidth = '0px';
      }
      mutated = true;
    }

    // Reduce page horizontal padding when viewport is tight or content overflows page boundaries
    const minHorizPad = docClientW < 520 ? 10 : 14;
    if (
      (exceedsViewport || hasInternalHorizOverflow || hasGenerousMarginsWithChildOverflow) &&
      (padLeft > minHorizPad || padRight > minHorizPad)
    ) {
      const nextLeft = Math.max(minHorizPad, Math.round(padLeft * 0.72));
      const nextRight = Math.max(minHorizPad, Math.round(padRight * 0.72));
      if (nextLeft < padLeft || nextRight < padRight) {
        pageEl.style.paddingLeft = `${nextLeft}px`;
        pageEl.style.paddingRight = `${nextRight}px`;
        mutated = true;
      }
    }

    const minVertPad = 12;
    if (hasVertOverflow && (padTop > minVertPad || padBottom > minVertPad)) {
      const nextTop = Math.max(minVertPad, Math.round(padTop * 0.75));
      const nextBottom = Math.max(minVertPad, Math.round(padBottom * 0.75));
      if (nextTop < padTop || nextBottom < padBottom) {
        pageEl.style.paddingTop = `${nextTop}px`;
        pageEl.style.paddingBottom = `${nextBottom}px`;
        mutated = true;
      }
    }

    // Slightly scale base font-size if page still overflows horizontally or vertically
    if (hasInternalHorizOverflow || hasVertOverflow || exceedsViewport) {
      const rootEl = doc.documentElement;
      const curRootFont = parseFloat(win.getComputedStyle(rootEl).fontSize) || 17.5;
      const targetScale = hasVertOverflow
        ? Math.max(0.8, Math.min(0.93, Math.sqrt(pageEl.clientHeight / Math.max(1, pageEl.scrollHeight))))
        : Math.max(0.84, Math.min(0.94, pageEl.clientWidth / Math.max(1, pageEl.scrollWidth)));
      const nextRootFont = Math.max(12, this.round1(curRootFont * targetScale));
      if (nextRootFont < curRootFont - 0.1) {
        rootEl.style.setProperty('--base-font-size', `${nextRootFont}px`);
        if (!pageEl.style.fontSize && parseFloat(cs.fontSize) > nextRootFont) {
          rootEl.style.fontSize = `${nextRootFont}px`;
        }
        mutated = true;
      }
    }

    if (mutated) {
      const afterCs = win.getComputedStyle(pageEl);
      const afterFont = this.round1(parseFloat(afterCs.fontSize) || beforeFont);
      const afterPad = this.formatPadding(afterCs);
      this.recordAdjustment(
        tracked,
        pageEl,
        hasVertOverflow ? 'vertical_overflow' : 'page_margin',
        beforeFont,
        afterFont,
        beforePad,
        afterPad
      );
    }

    return mutated;
  }

  private adjustContainerToFitBoundary(
    el: HTMLElement,
    win: Window,
    boundary: DetectedPageBoundary,
    pass: number,
    tracked: Map<HTMLElement, TrackedAdjustment>
  ): boolean {
    const overflow = this.evaluateOverflow(el, win, boundary);
    if (!overflow.exceedsHoriz && !overflow.exceedsVert) {
      return false;
    }

    const cs = win.getComputedStyle(el);
    const beforeFont = this.round1(parseFloat(cs.fontSize) || 16);
    const beforePad = this.formatPadding(cs);
    let mutated = false;

    if (cs.boxSizing !== 'border-box') {
      el.style.boxSizing = 'border-box';
      mutated = true;
    }

    // Prevent rigid pixel widths/min-widths from pinning a container outside the page boundary
    if (overflow.exceedsHoriz) {
      el.style.maxWidth = '100%';
      const minW = parseFloat(cs.minWidth);
      if (!Number.isNaN(minW) && minW > boundary.innerWidth * 0.9) {
        el.style.minWidth = '0px';
      }
      const inlineW = parseFloat(el.style.width);
      if (!Number.isNaN(inlineW) && inlineW > boundary.innerWidth) {
        el.style.width = '100%';
      }

      // Allow multi-column grids/flex columns to reflow if they exceed page boundary
      if (
        el.classList.contains('grid-2col') ||
        el.classList.contains('grid-3col') ||
        el.classList.contains('grid-4col') ||
        cs.display === 'grid'
      ) {
        if (pass >= 1) {
          el.style.gridTemplateColumns = `repeat(auto-fit, minmax(min(100%, ${Math.max(160, Math.floor(boundary.innerWidth / 2) - 20)}px), 1fr))`;
          el.style.rowGap = '1.15rem';
          el.style.columnGap = '1.75rem';
        }
      }

      // Ensure wide tables fit cleanly inside page width by enabling fixed layout + cell wrapping
      if (el.tagName === 'TABLE' && pass >= 1) {
        el.style.width = '100%';
        el.style.tableLayout = 'fixed';
      }

      // Ensure long unbroken tokens/URLs/table cells can wrap inside container bounds
      if (el.scrollWidth > el.clientWidth + 2 && el.tagName !== 'PRE') {
        el.style.overflowWrap = 'anywhere';
        el.style.wordBreak = 'break-word';
      }

      // On table cells with ws-nowrap that still overflow after shrinking font, allow wrapping
      if ((el.tagName === 'TH' || el.tagName === 'TD') && cs.whiteSpace === 'nowrap') {
        el.style.whiteSpace = 'normal';
      }

      if (el.tagName === 'PRE' || el.classList.contains('math-display')) {
        el.style.maxWidth = '100%';
        el.style.overflowX = 'auto';
      }

      mutated = true;
    }

    // Adjust padding proportionally on container elements
    const padTop = parseFloat(cs.paddingTop) || 0;
    const padRight = parseFloat(cs.paddingRight) || 0;
    const padBottom = parseFloat(cs.paddingBottom) || 0;
    const padLeft = parseFloat(cs.paddingLeft) || 0;

    const isCellOrInline = el.tagName === 'TH' || el.tagName === 'TD' || el.tagName === 'LI';
    const minPadH = isCellOrInline ? 4 : 8;
    const minPadV = isCellOrInline ? 4 : 6;

    if (overflow.exceedsHoriz && (padLeft > minPadH || padRight > minPadH)) {
      const factor = overflow.overflowHorizPx > 40 ? 0.65 : 0.78;
      const nextLeft = Math.max(minPadH, Math.round(padLeft * factor));
      const nextRight = Math.max(minPadH, Math.round(padRight * factor));
      if (nextLeft < padLeft || nextRight < padRight) {
        el.style.paddingLeft = `${nextLeft}px`;
        el.style.paddingRight = `${nextRight}px`;
        mutated = true;
      }
    }

    if (overflow.exceedsVert && (padTop > minPadV || padBottom > minPadV)) {
      const nextTop = Math.max(minPadV, Math.round(padTop * 0.75));
      const nextBottom = Math.max(minPadV, Math.round(padBottom * 0.75));
      if (nextTop < padTop || nextBottom < padBottom) {
        el.style.paddingTop = `${nextTop}px`;
        el.style.paddingBottom = `${nextBottom}px`;
        mutated = true;
      }
    }

    // Clamp excessive negative/wide horizontal margins pushing element outside page edges
    const marginLeft = parseFloat(cs.marginLeft) || 0;
    const marginRight = parseFloat(cs.marginRight) || 0;
    if (overflow.exceedsHoriz && (marginLeft < 0 || marginRight < 0 || marginLeft > 24 || marginRight > 24)) {
      if (marginLeft !== 0) el.style.marginLeft = '0px';
      if (marginRight !== 0) el.style.marginRight = '0px';
      mutated = true;
    }

    // Scale font-size proportionally while respecting readable role minimums
    const minReadableFont = this.getMinReadableFontPx(el.tagName);
    if (beforeFont > minReadableFont) {
      let scaleRatio = 0.9;
      if (overflow.exceedsHoriz) {
        const effectiveSpan = Math.max(el.scrollWidth, overflow.rect.width, 1);
        const targetSpan = Math.max(40, boundary.innerWidth - 4);
        scaleRatio = Math.max(0.75, Math.min(0.92, targetSpan / effectiveSpan));
      } else if (overflow.exceedsVert && boundary.innerHeight > 0) {
        const vertRatio = boundary.innerHeight / (boundary.innerHeight + overflow.overflowVertPx);
        scaleRatio = Math.max(0.78, Math.min(0.92, Math.sqrt(vertRatio)));
      }

      const nextFont = Math.max(minReadableFont, this.round1(beforeFont * scaleRatio));
      if (nextFont < beforeFont - 0.1) {
        el.style.fontSize = `${nextFont}px`;
        mutated = true;
      }
    }

    // Also constrain media elements inside overflowing figure/containers
    if (overflow.exceedsHoriz && (el.tagName === 'FIGURE' || el.tagName === 'DIV' || el.tagName === 'SECTION')) {
      const media = el.querySelectorAll<HTMLElement>('img, svg, canvas');
      for (const item of media) {
        item.style.maxWidth = '100%';
        item.style.height = 'auto';
      }
    }

    if (mutated) {
      const afterCs = win.getComputedStyle(el);
      const afterFont = this.round1(parseFloat(afterCs.fontSize) || beforeFont);
      const afterPad = this.formatPadding(afterCs);
      const reason = overflow.exceedsHoriz ? 'horizontal_overflow' : 'vertical_overflow';
      this.recordAdjustment(tracked, el, reason, beforeFont, afterFont, beforePad, afterPad);
    }

    return mutated;
  }

  private scaleDownPageRootFont(
    pageEl: HTMLElement,
    doc: Document,
    win: Window,
    tracked: Map<HTMLElement, TrackedAdjustment>
  ): boolean {
    const cs = win.getComputedStyle(pageEl);
    const curFont = this.round1(parseFloat(cs.fontSize) || 16);
    if (curFont <= 11.5) return false;

    const beforePad = this.formatPadding(cs);
    const ratio = Math.max(0.82, Math.min(0.93, Math.sqrt(pageEl.clientHeight / Math.max(1, pageEl.scrollHeight))));
    const nextFont = Math.max(11.5, this.round1(curFont * ratio));
    if (nextFont >= curFont - 0.1) return false;

    pageEl.style.fontSize = `${nextFont}px`;
    doc.documentElement.style.setProperty('--base-font-size', `${nextFont}px`);
    this.recordAdjustment(
      tracked,
      pageEl,
      'vertical_overflow',
      curFont,
      nextFont,
      beforePad,
      beforePad
    );
    return true;
  }

  private getMinReadableFontPx(tagName: string): number {
    switch (tagName.toUpperCase()) {
      case 'H1':
        return 17;
      case 'H2':
        return 14.5;
      case 'H3':
      case 'H4':
      case 'H5':
      case 'H6':
        return 12.5;
      case 'TABLE':
      case 'TH':
      case 'TD':
      case 'PRE':
      case 'FIGCAPTION':
        return 10;
      default:
        return 11.5;
    }
  }

  private isIgnoredChrome(el: HTMLElement): boolean {
    let cur: HTMLElement | null = el;
    while (cur) {
      if (cur.id && IGNORED_CHROME_IDS.has(cur.id)) {
        return true;
      }
      if (cur.classList?.contains('doc-reader-toolbar')) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  private describeSelector(el: HTMLElement): string {
    const tag = el.tagName.toLowerCase();
    if (el.id) return `${tag}#${el.id}`;
    const cls = Array.from(el.classList).slice(0, 2).join('.');
    return cls ? `${tag}.${cls}` : tag;
  }

  private formatPadding(cs: CSSStyleDeclaration): string {
    const pt = Math.round(parseFloat(cs.paddingTop) || 0);
    const pr = Math.round(parseFloat(cs.paddingRight) || 0);
    const pb = Math.round(parseFloat(cs.paddingBottom) || 0);
    const pl = Math.round(parseFloat(cs.paddingLeft) || 0);
    return `${pt}px ${pr}px ${pb}px ${pl}px`;
  }

  private recordAdjustment(
    tracked: Map<HTMLElement, TrackedAdjustment>,
    el: HTMLElement,
    reason: 'horizontal_overflow' | 'vertical_overflow' | 'page_margin',
    beforeFont: number,
    afterFont: number,
    beforePad: string,
    afterPad: string
  ) {
    const existing = tracked.get(el);
    if (existing) {
      existing.fontSizeAfterPx = afterFont;
      existing.paddingAfter = afterPad;
      return;
    }
    tracked.set(el, {
      selector: this.describeSelector(el),
      tagName: el.tagName.toLowerCase(),
      reason,
      fontSizeBeforePx: beforeFont,
      fontSizeAfterPx: afterFont,
      paddingBefore: beforePad,
      paddingAfter: afterPad
    });
  }

  private round1(val: number): number {
    return Math.round(val * 10) / 10;
  }
}
