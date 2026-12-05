// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import {
  PdfPageViewerComponent,
  clampPdfPage,
  computeFitWidthScale,
  isPageWithinCropRange
} from './pdf-page-viewer.component';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import * as pdfjsLib from 'pdfjs-dist';

beforeAll(() => {
  try {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  } catch {
    // Test environment may already be initialized
  }
});

describe('PdfPageViewerComponent & PDF page viewing helpers', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [PdfPageViewerComponent],
      providers: [provideZonelessChangeDetection()]
    });
  });

  it('clamps page numbers safely within [1, totalPages]', () => {
    expect(clampPdfPage(0, 10)).toBe(1);
    expect(clampPdfPage(-5, 10)).toBe(1);
    expect(clampPdfPage(3.9, 10)).toBe(3);
    expect(clampPdfPage(15, 10)).toBe(10);
    expect(clampPdfPage(Number.NaN, 10)).toBe(1);
    expect(clampPdfPage(4, 0)).toBe(1);
  });

  it('computes fit-to-width zoom scale within [0.45, 2.6]', () => {
    const normalFit = computeFitWidthScale(900, 595);
    expect(normalFit).toBeGreaterThan(0.9);
    expect(normalFit).toBeLessThan(1.2);

    expect(computeFitWidthScale(100, 800)).toBe(0.45);
    expect(computeFitWidthScale(4000, 300)).toBe(2.6);
  });

  it('identifies whether a page falls inside the selected crop range', () => {
    expect(isPageWithinCropRange(1, 2, 5)).toBe(false);
    expect(isPageWithinCropRange(2, 2, 5)).toBe(true);
    expect(isPageWithinCropRange(4, 2, 5)).toBe(true);
    expect(isPageWithinCropRange(5, 2, 5)).toBe(true);
    expect(isPageWithinCropRange(6, 2, 5)).toBe(false);
    expect(isPageWithinCropRange(2, 5, 2)).toBe(false);
  });

  it('supports single/grid/continuous navigation, zoom, rotation, and page change events', () => {
    const fixture = TestBed.createComponent(PdfPageViewerComponent);
    const viewer = fixture.componentInstance;

    const emittedPages: number[] = [];
    viewer.currentPageChange.subscribe(p => emittedPages.push(p));

    viewer.totalPages.set(12);
    viewer.selectedStartPage = 3;
    viewer.selectedEndPage = 7;

    expect(viewer.pageNumbers()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(viewer.hasActiveCropRange()).toBe(true);
    expect(viewer.isInSelectedRange(2)).toBe(false);
    expect(viewer.isInSelectedRange(5)).toBe(true);

    viewer.nextPage();
    expect(viewer.currentPage()).toBe(2);

    viewer.goToPage(99);
    expect(viewer.currentPage()).toBe(12);

    viewer.prevPage();
    expect(viewer.currentPage()).toBe(11);

    viewer.openPageFromGrid(4);
    expect(viewer.viewMode()).toBe('single');
    expect(viewer.currentPage()).toBe(4);
    expect(emittedPages).toEqual([2, 12, 11, 4]);

    viewer.setViewMode('continuous');
    expect(viewer.viewMode()).toBe('continuous');

    viewer.zoomIn();
    expect(viewer.zoomScale()).toBe(1.15);
    viewer.zoomOut();
    expect(viewer.zoomScale()).toBe(1.0);

    viewer.rotateClockwise();
    expect(viewer.rotation()).toBe(90);
    viewer.rotateClockwise();
    viewer.rotateClockwise();
    viewer.rotateClockwise();
    expect(viewer.rotation()).toBe(0);

    const preventDefault = vi.fn();
    viewer.onDocumentKeydown({
      key: 'ArrowRight',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      target: document.createElement('div'),
      preventDefault
    } as unknown as KeyboardEvent);
    expect(viewer.currentPage()).toBe(5);
    expect(preventDefault).toHaveBeenCalledTimes(1);

    fixture.destroy();
  });

  it('loads a PDF exactly once without re-triggering an effect loop when pdfDoc updates', async () => {
    const fakePage = {
      getViewport: () => ({ width: 595, height: 842 }),
      render: () => ({ promise: Promise.resolve(), cancel: vi.fn() })
    };
    const fakeDoc = {
      numPages: 3,
      getPage: vi.fn(async () => fakePage),
      destroy: vi.fn(async () => undefined)
    };

    const fixture = TestBed.createComponent(PdfPageViewerComponent);
    const viewer = fixture.componentInstance;

    const viewerInternal = viewer as unknown as {
      loadPdf: (d: Blob) => Promise<void>;
      disposeDoc: () => void;
    };
    const loadPdfSpy = vi.spyOn(viewerInternal, 'loadPdf').mockImplementation(async () => {
      // Call real disposeDoc() synchronously to verify reading/cleaning active doc inside effect stays untracked
      viewerInternal.disposeDoc();
      viewer.pdfDoc.set(fakeDoc as unknown as pdfjsLib.PDFDocumentProxy);
      viewer.totalPages.set(3);
      viewer.currentPage.set(viewer.initialPage);
      viewer.isLoading.set(false);
    });

    const blob = new Blob([new Uint8Array([37, 80, 68, 70])], { type: 'application/pdf' });
    viewer.initialPage = 2;
    viewer.fileData = blob;
    fixture.detectChanges();

    await new Promise(resolve => setTimeout(resolve, 40));
    fixture.detectChanges();
    await new Promise(resolve => setTimeout(resolve, 40));

    expect(loadPdfSpy).toHaveBeenCalledTimes(1);
    expect(viewer.totalPages()).toBe(3);
    expect(viewer.currentPage()).toBe(2);

    // Navigating to page 3 must NOT reload the PDF or reset currentPage back to 2
    viewer.goToPage(3);
    fixture.detectChanges();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(loadPdfSpy).toHaveBeenCalledTimes(1);
    expect(viewer.currentPage()).toBe(3);

    loadPdfSpy.mockRestore();
    fixture.destroy();
  });
});
