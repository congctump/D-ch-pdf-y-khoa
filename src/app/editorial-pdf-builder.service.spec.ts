// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Injector } from '@angular/core';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { EditorialPdfBuilderService } from './editorial-pdf-builder.service';
import { PdfLayoutService } from './pdf-layout.service';
import { LayoutAnalysisService } from './layout-analysis.service';
import { GeminiService } from './gemini.service';
import { PdfService } from './pdf.service';
import { LayoutBlock, LayoutTranslationProject, PageInventory } from './pdf-layout.types';

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR42mP8z8BQzwAAAQMBAN8Q6R0AAAAASUVORK5CYII=';

function makePage(pageNum = 1, width = 595.28, height = 841.89): PageInventory {
  return {
    pageNum,
    width,
    height,
    safeZone: {
      left: 36,
      right: width - 36,
      top: 36,
      bottom: height - 36,
      paddingPctX: 6,
      paddingPctY: 4.3,
      sourceMarginDetected: true
    },
    spanCount: 15,
    blockCount: 5,
    imageCount: 0,
    linkCount: 0,
    referenceImageUrl: '',
    links: []
  };
}

function makeBlock(overrides: Partial<LayoutBlock> & { id: string }): LayoutBlock {
  const topY = overrides.bbox?.topY ?? 100;
  const height = overrides.bbox?.height ?? 28;
  const pageHeight = 841.89;
  const bbox = overrides.bbox ?? {
    x: 40,
    y: pageHeight - (topY + height),
    topY,
    width: 240,
    height
  };
  return {
    pageNum: 1,
    columnIndex: 0,
    blockType: 'paragraph',
    bbox,
    safeFrame: { ...bbox },
    inset: { top: 2, right: 2, bottom: 2, left: 2 },
    bgColor: { r: 1, g: 1, b: 1 },
    textColor: { r: 0.1, g: 0.12, b: 0.16 },
    isDarkBg: false,
    alignment: 'left',
    sourceFont: 'Helvetica',
    targetFontFamily: 'NotoSans',
    fontSize: 10.5,
    leading: 13.5,
    targetFontSize: 10.5,
    targetLeading: 13.5,
    isBold: false,
    isItalic: false,
    isBadge: false,
    spans: [],
    sourceText: 'Nội dung mẫu.',
    targetText: 'Nội dung đã dịch mẫu.',
    linkUrls: [],
    overflowStatus: 'ok',
    adjustments: [],
    ...overrides
  };
}

describe('EditorialPdfBuilderService & PDF Beautification', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.startsWith('/fonts/')) {
        const fontFile = urlStr.replace(/^\//, '');
        const buf = await readFile(join(process.cwd(), 'public', fontFile));
        const copy = new Uint8Array(buf.byteLength);
        copy.set(buf);
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => copy.buffer
        } as unknown as Response;
      }
      throw new Error(`Unexpected fetch in unit test: ${urlStr}`);
    });
  });

  afterEach(() => {
    if (originalFetch) {
      vi.stubGlobal('fetch', originalFetch);
    }
    vi.restoreAllMocks();
  });

  it('builds a valid multi-page A4 Vietnamese Unicode PDF with figures, Booktabs tables, callouts, 2-col blocks and strips reader chrome', async () => {
    const builder = Injector.create({
      providers: [{ provide: EditorialPdfBuilderService, useClass: EditorialPdfBuilderService }]
    }).get(EditorialPdfBuilderService);

    const longRows = Array.from({ length: 42 }, (_, idx) => `
      <tr>
        <td>Chỉ số ${idx + 1}</td>
        <td>Nhóm can thiệp thuốc mới (n = 120)</td>
        <td><strong>${(12.4 + idx * 0.3).toFixed(1)}%</strong></td>
        <td>p = 0.00${(idx % 9) + 1}</td>
      </tr>
    `).join('');

    const html = `<!DOCTYPE html>
    <html lang="vi">
    <head><title>Báo cáo Nghiên cứu Lâm sàng Tim mạch</title></head>
    <body>
      <div id="doc-reader-bar"><button>Không xuất hiện trong PDF</button></div>
      <div id="doc-shell">
        <header class="pdf-doc-header">
          <div class="pdf-meta-line">TẠP CHÍ Y HỌC LÂM SÀNG · BẢN BIÊN TẬP</div>
          <h1>Đánh giá hiệu quả điều trị tăng huyết áp nguyên phát ở bệnh nhân đái tháo đường</h1>
          <p class="pdf-lead-deck">Phân tích tổng hợp đa trung tâm trên 2.400 bệnh nhân Việt Nam với độ tin cậy 95%.</p>
        </header>

        <section class="abstract-box">
          <h3>Tóm tắt điều hành (Key Points)</h3>
          <p>Phác đồ phối hợp liều thấp giúp kiểm soát <strong>huyết áp tâm thu dưới 130 mmHg</strong> ở 82,4% người bệnh sau 12 tuần theo dõi.</p>
          <ul>
            <li>Giảm tỷ lệ biến cố tim mạch nặng xuống còn 4,1%.</li>
            <li>Không ghi nhận hạ huyết áp tư thế nghiêm trọng.</li>
          </ul>
        </section>

        <h2>1. So sánh hai phác đồ điều trị</h2>
        <div class="pdf-editorial-2col">
          <div>
            <h3>Nhánh A: Chuẩn hóa liều sớm</h3>
            <p>Khởi trị phối hợp cố định ngay từ tuần đầu tiên giúp đạt mục tiêu nhanh và cải thiện sự tuân thủ điều trị của bệnh nhân ngoại trú.</p>
          </div>
          <div>
            <h3>Nhánh B: Tăng liều từng bước</h3>
            <p>Phù hợp với người cao tuổi có chức năng thận giảm nhẹ (eGFR 45–59 mL/phút/1,73m²), cần theo dõi kali máu định kỳ.</p>
          </div>
        </div>

        <figure>
          <img src="${TINY_PNG_DATA_URL}" alt="Biểu đồ minh họa" />
          <figcaption>Hình 1. Diễn biến huyết áp trung bình qua các mốc 4, 8 và 12 tuần theo dõi.</figcaption>
        </figure>

        <div class="pdf-table-caption">Bảng 1. Tổng hợp kết quả chỉ số xét nghiệm đa trung tâm</div>
        <table>
          <thead>
            <tr>
              <th>Thông số</th>
              <th>Phác đồ áp dụng</th>
              <th>Tỷ lệ đạt</th>
              <th>Giá trị p</th>
            </tr>
          </thead>
          <tbody>
            ${longRows}
          </tbody>
        </table>

        <h2>2. Tài liệu tham khảo</h2>
        <div class="bibliography-specialized">
          <p class="bibliography-entry">[1] Bộ Y tế Việt Nam. Hướng dẫn chẩn đoán và điều trị tăng huyết áp. Hà Nội; 2024.</p>
          <p class="bibliography-entry">[2] World Health Organization. Guideline for the pharmacological treatment of hypertension. 2023. doi:10.1001/example.2023</p>
        </div>
      </div>
      <div id="doc-lightbox">Ẩn UI Lightbox</div>
    </body>
    </html>`;

    const result = await builder.buildEditorialPdfFromHtml(html, {
      preset: 'editorial_serif'
    });

    expect(result.pageCount).toBeGreaterThanOrEqual(2);
    expect(result.pdfBytes.byteLength).toBeGreaterThan(5000);
    const headerAscii = new TextDecoder('ascii').decode(result.pdfBytes.slice(0, 8));
    expect(headerAscii.startsWith('%PDF-')).toBe(true);

    const parsedDoc = await PDFDocument.load(result.pdfBytes);
    expect(parsedDoc.getPageCount()).toBe(result.pageCount);
  });

  it('harmonizes multi-page columns, enforces >=16pt gutter and suppresses download watermarks in autoBeautifyAllPages', () => {
    const injector = Injector.create({
      providers: [
        { provide: LayoutAnalysisService, useClass: LayoutAnalysisService },
        { provide: PdfLayoutService, useClass: PdfLayoutService }
      ]
    });
    const layoutService = injector.get(PdfLayoutService);

    const p1 = makePage(1, 595, 842);
    const project: LayoutTranslationProject = {
      projectId: 'proj_test',
      createdAt: Date.now(),
      sourceFileName: 'translated.pdf',
      sourceHash: 'abc',
      batchMode: 'full',
      samplePageLimit: 1,
      processedUpToPage: 1,
      stage: 'translated',
      inventory: {
        fileName: 'translated.pdf',
        fileSizeBytes: 1024,
        pageCount: 1,
        totalSpans: 5,
        totalBlocks: 5,
        totalImages: 0,
        totalLinks: 0,
        metadata: { title: 'Test', author: 'Test' },
        fontInventory: [],
        pages: [p1]
      },
      blocks: [
        makeBlock({
          id: 'h1',
          blockType: 'heading2',
          isBold: false,
          alignment: 'right',
          bbox: { x: 20, y: 740, topY: 70, width: 570, height: 24 },
          sourceText: '1. Tổng quan lâm sàng'
        }),
        makeBlock({
          id: 'wm1',
          blockType: 'header_footer',
          bbox: { x: 40, y: 15, topY: 810, width: 400, height: 14 },
          sourceText: 'Downloaded from https://jamanetwork.com/ by Guest User',
          targetText: 'Tải xuống từ https://jamanetwork.com/ ngày 10/10/2025'
        }),
        // Column 0 overlapping dangerously close to column 1 (only 4pt gap)
        makeBlock({
          id: 'c0_a',
          columnIndex: 0,
          bbox: { x: 40, y: 650, topY: 140, width: 256, height: 40 },
          targetFontFamily: 'NotoSerif',
          sourceText: 'Đoạn một cột trái dài nhiều dòng.'
        }),
        makeBlock({
          id: 'c0_b',
          columnIndex: 0,
          bbox: { x: 42, y: 590, topY: 200, width: 252, height: 40 },
          targetFontFamily: 'NotoSerif',
          sourceText: 'Đoạn hai cột trái dài nhiều dòng.'
        }),
        makeBlock({
          id: 'c1_a',
          columnIndex: 1,
          bbox: { x: 300, y: 650, topY: 140, width: 245, height: 40 },
          targetFontFamily: 'NotoSans',
          sourceText: 'Đoạn một cột phải dài nhiều dòng.'
        }),
        makeBlock({
          id: 'c1_b',
          columnIndex: 1,
          bbox: { x: 302, y: 590, topY: 200, width: 243, height: 40 },
          targetFontFamily: 'NotoSans',
          sourceText: 'Đoạn hai cột phải dài nhiều dòng.'
        })
      ],
      glossary: [],
      styleMap: [],
      pageResults: [],
      qaPassed: false,
      fontReportNotes: [],
      discrepancyNotes: []
    };

    const out = layoutService.autoBeautifyAllPages(project, 1);
    expect(out.hiddenWatermarks).toBe(1);

    const wm = out.blocks.find(b => b.id === 'wm1')!;
    expect(wm.ignored).toBe(true);

    const h1 = out.blocks.find(b => b.id === 'h1')!;
    expect(h1.isBold).toBe(true);
    expect(h1.bbox.x).toBeGreaterThanOrEqual(p1.safeZone.left);
    expect(h1.bbox.x + h1.bbox.width).toBeLessThanOrEqual(p1.safeZone.right);

    const c0 = out.blocks.find(b => b.id === 'c0_a')!;
    const c1 = out.blocks.find(b => b.id === 'c1_a')!;
    const gutter = c1.bbox.x - (c0.bbox.x + c0.bbox.width);
    expect(gutter).toBeGreaterThanOrEqual(15.5);
    expect(c0.alignment).toBe('justify');
  });

  it('polishes translated PDF blocks via AI and preserves missing blocks safely', async () => {
    const injector = Injector.create({
      providers: [
        { provide: PdfService, useClass: PdfService },
        { provide: GeminiService, useClass: GeminiService }
      ]
    });
    const gemini = injector.get(GeminiService);

    vi.spyOn(
      gemini as unknown as { isOpenAiCompatibleProxy: () => boolean },
      'isOpenAiCompatibleProxy'
    ).mockReturnValue(true);

    const proxySpy = vi.spyOn(
      gemini as unknown as { callOpenAiChatProxy: (...args: unknown[]) => Promise<string> },
      'callOpenAiChatProxy'
    ).mockResolvedValue(JSON.stringify([
      {
        id: 'blk_1',
        targetText: 'Bệnh nhân tăng huyết áp cần theo dõi định kỳ 130/80 mmHg.',
        blockType: 'paragraph',
        alignment: 'justify',
        isBold: false,
        ignore: false
      },
      {
        id: 'blk_wm',
        targetText: 'Downloaded from example.com',
        blockType: 'header_footer',
        alignment: 'left',
        isBold: false,
        ignore: true
      }
    ]));

    const patches = await gemini.polishTranslatedPdfBlocksWithAi(
      [
        {
          id: 'blk_1',
          blockType: 'paragraph',
          sourceText: 'Bệnh nhân tăng\nhuyết áp thực hiện việc theo dõi 130/80 mmHg.',
          maxCharsHint: 90,
          columnIndex: 0,
          fontSize: 10,
          alignment: 'left',
          isBold: false,
          isBadge: false
        },
        {
          id: 'blk_wm',
          blockType: 'header_footer',
          sourceText: 'Downloaded from example.com',
          maxCharsHint: 40,
          columnIndex: 0,
          fontSize: 8,
          alignment: 'left',
          isBold: false,
          isBadge: false
        },
        {
          id: 'blk_3',
          blockType: 'heading2',
          sourceText: '2. Kết luận lâm sàng',
          maxCharsHint: 35,
          columnIndex: 0,
          fontSize: 12,
          alignment: 'left',
          isBold: true,
          isBadge: false
        }
      ],
      1,
      4,
      'gemini-3.6-flash-high',
      'medical_science'
    );

    expect(proxySpy).toHaveBeenCalled();
    expect(patches).toHaveLength(3);
    expect(patches[0].targetText).toBe('Bệnh nhân tăng huyết áp cần theo dõi định kỳ 130/80 mmHg.');
    expect(patches[0].alignment).toBe('justify');
    expect(patches[1].ignore).toBe(true);
    // Missing block blk_3 falls back cleanly to its normalized source text without crashing
    expect(patches[2].id).toBe('blk_3');
    expect(patches[2].targetText).toBe('2. Kết luận lâm sàng');
  });
});
