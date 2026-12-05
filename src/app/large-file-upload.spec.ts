// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import {
  encodeUtf8ToBase64,
  decodeBase64ToUtf8,
  splitLargeHtmlForTranslation
} from './gemini.service';
import { PdfService, MAX_INLINE_BASE64_BYTES } from './pdf.service';
import { TranslationState } from './translation.state';
import { DbService } from './db.service';

beforeAll(() => {
  try {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
  } catch {
    // Already initialized
  }
});

describe('Large file upload capacity & chunking helpers', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: DbService,
          useValue: {
            saveImage: async () => undefined,
            getImagesByPdf: async () => [],
            clearImagesByPdf: async () => undefined
          }
        }
      ]
    });
  });

  it('encodes and decodes large UTF-8 strings with Vietnamese accents without stack overflow', () => {
    const sample = '<h1>Nghiên cứu lâm sàng — Đánh giá hiệu quả điều trị</h1><p>Tỷ lệ đáp ứng 94,5% (p &lt; 0,001).</p>';
    const largeText = sample.repeat(2500); // ~260KB
    const encoded = encodeUtf8ToBase64(largeText);
    const decoded = decodeBase64ToUtf8(encoded);
    expect(decoded).toBe(largeText);
  });

  it('splits large HTML documents cleanly at block boundaries while keeping document shell', () => {
    const block = '<section class="sec"><h2>Mục chuyên đề</h2><p>Nội dung nghiên cứu y khoa chi tiết.</p></section>';
    const body = block.repeat(300);
    const fullHtml = `<!DOCTYPE html><html><head><title>Test</title></head><body class="doc">${body}</body></html>`;

    const plan = splitLargeHtmlForTranslation(fullHtml, 5000);
    expect(plan).not.toBeNull();
    expect(plan!.shellPrefix).toContain('<body class="doc">');
    expect(plan!.shellSuffix).toBe('</body></html>');
    expect(plan!.chunks.length).toBeGreaterThan(3);
    for (const chunk of plan!.chunks) {
      expect(chunk.length).toBeLessThanOrEqual(5200);
      expect(chunk).toContain('<section class="sec">');
    }
  });

  it('skips pdf-lib full-document cloning and eager base64 when uncropped large PDF exceeds inline threshold', async () => {
    const pdfService = new PdfService();
    const fakeLargeBuffer = new Uint8Array(MAX_INLINE_BASE64_BYTES + 1024);
    const largeFile = new File([fakeLargeBuffer], 'large_textbook.pdf', { type: 'application/pdf' });

    const res = await pdfService.cropPdf(largeFile, 1, 20, 20);
    expect(res.croppedFile).toBe(largeFile);
    expect(res.fileBase64).toBe('');
  });

  it('configures raised 250MB PDF / 50MB HTML upload limits and allows processing without eager base64', () => {
    const state = TestBed.inject(TranslationState);

    expect(state.MAX_FILE_SIZE).toBe(250 * 1024 * 1024);
    expect(state.MAX_FILE_SIZE_HTML).toBe(50 * 1024 * 1024);
    expect(state.MAX_PDF_TOKENS).toBe(500000);
    expect(state.MAX_HTML_TOKENS).toBe(400000);

    const bigPdf = new File([new Uint8Array([37, 80, 68, 70])], 'big_report.pdf', { type: 'application/pdf' });
    state.selectedFile.set(bigPdf);
    state.croppedFile.set(bigPdf);
    state.mimeType.set('application/pdf');
    state.fileBase64.set(null);
    state.tokenCount.set(320000);

    expect(state.hasSourcePayload()).toBe(true);
    expect(state.canProcess()).toBe(true);
  });
});
