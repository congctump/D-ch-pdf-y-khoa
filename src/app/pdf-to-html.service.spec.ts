// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect } from 'vitest';
import { Injector } from '@angular/core';
import { PdfToHtmlService } from './pdf-to-html.service';
import { PdfLayoutService } from './pdf-layout.service';
import { LayoutAnalysisService } from './layout-analysis.service';
import { ImageProcessorService } from './image-processor.service';
import { HtmlParagraphSegmenterService } from './html-paragraph-segmenter.service';
import { LayoutBlock, PageInventory } from './pdf-layout.types';

function createPdfToHtmlService(): PdfToHtmlService {
  const injector = Injector.create({
    providers: [
      { provide: LayoutAnalysisService, useClass: LayoutAnalysisService },
      { provide: HtmlParagraphSegmenterService, useClass: HtmlParagraphSegmenterService },
      { provide: ImageProcessorService, useClass: ImageProcessorService },
      { provide: PdfLayoutService, useClass: PdfLayoutService },
      { provide: PdfToHtmlService, useClass: PdfToHtmlService }
    ]
  });
  return injector.get(PdfToHtmlService);
}

function makePage(pageNum = 1, width = 595, height = 842): PageInventory {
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
    spanCount: 20,
    blockCount: 6,
    imageCount: 0,
    linkCount: 0,
    referenceImageUrl: '',
    links: []
  };
}

function makeBlock(overrides: Partial<LayoutBlock> & { id: string }): LayoutBlock {
  const topY = overrides.bbox?.topY ?? 100;
  const height = overrides.bbox?.height ?? 24;
  const pageHeight = 842;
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

describe('PdfToHtmlService', () => {
  const service = createPdfToHtmlService();

  it('preserves chromatic heading colors & bold weights, while letting neutral black adapt to themes', () => {
    const page = makePage(1);
    const titleBlock = makeBlock({
      id: 'b_title',
      blockType: 'heading1',
      fontSize: 18,
      isBold: true,
      textColor: { r: 2 / 255, g: 132 / 255, b: 199 / 255 }, // #0284c7
      bbox: { x: 40, y: 740, topY: 70, width: 510, height: 32 },
      sourceText: '**Nghiên cứu lâm sàng về điều trị tăng huyết áp**'
    });
    const subHeading = makeBlock({
      id: 'b_h2',
      blockType: 'heading2',
      fontSize: 13,
      isBold: true,
      textColor: { r: 15 / 255, g: 118 / 255, b: 110 / 255 }, // #0f766e
      bbox: { x: 40, y: 660, topY: 160, width: 510, height: 22 },
      sourceText: 'Phương pháp nghiên cứu'
    });
    const neutralPara = makeBlock({
      id: 'b_p1',
      blockType: 'paragraph',
      textColor: { r: 0.08, g: 0.09, b: 0.11 }, // neutral black
      bbox: { x: 40, y: 610, topY: 200, width: 510, height: 30 },
      sourceText: 'Đây là đoạn văn bản thông thường đã dịch sang tiếng Việt.'
    });

    const html = service.convertBlocksToEditorialHtml({
      title: 'sample.pdf',
      pages: [page],
      blocks: [titleBlock, subHeading, neutralPara],
      useTargetText: false
    });

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    const h1 = doc.querySelector('header.pdf-doc-header h1');
    expect(h1).not.toBeNull();
    expect(h1?.textContent).toContain('Nghiên cứu lâm sàng về điều trị tăng huyết áp');
    expect(h1?.getAttribute('style')).toContain('color: #0284c7');
    expect(h1?.getAttribute('style')).toContain('font-weight: 800');

    // Should not duplicate title heading inside main body
    expect(doc.querySelectorAll('h1').length).toBe(1);

    const h2 = doc.querySelector('h2');
    expect(h2?.textContent).toContain('Phương pháp nghiên cứu');
    expect(h2?.getAttribute('style')).toContain('color: #0f766e');
    expect(h2?.getAttribute('style')).toContain('font-weight: 700');

    // Neutral black paragraph shouldn't hardcode inline black color so dark/sepia themes work cleanly
    const p = Array.from(doc.querySelectorAll('p')).find(el => el.textContent?.includes('thông thường'));
    expect(p?.getAttribute('style') ?? '').not.toContain('color:');
  });

  it('reconstructs 2-column PDF bands with generous column-gap and excludes watermarks/ignored blocks', () => {
    const page = makePage(1);
    const blocks: LayoutBlock[] = [
      makeBlock({
        id: 'hdr',
        blockType: 'heading1',
        fontSize: 16,
        isBold: true,
        bbox: { x: 40, y: 740, topY: 70, width: 510, height: 28 },
        sourceText: 'Báo cáo chuyên đề hai cột'
      }),
      makeBlock({
        id: 'wm',
        blockType: 'header_footer',
        bbox: { x: 40, y: 20, topY: 810, width: 420, height: 14 },
        sourceText: 'Downloaded from https://jamanetwork.com by Guest'
      }),
      makeBlock({
        id: 'l1',
        columnIndex: 0,
        bbox: { x: 40, y: 600, topY: 160, width: 235, height: 40 },
        sourceText: 'Cột trái đoạn một trình bày cơ chế bệnh sinh.'
      }),
      makeBlock({
        id: 'l2',
        columnIndex: 0,
        bbox: { x: 40, y: 540, topY: 220, width: 235, height: 40 },
        sourceText: 'Cột trái đoạn hai phân tích chỉ số lâm sàng.'
      }),
      makeBlock({
        id: 'r1',
        columnIndex: 1,
        bbox: { x: 315, y: 600, topY: 160, width: 235, height: 40 },
        sourceText: 'Cột phải đoạn một đánh giá hiệu quả điều trị.'
      }),
      makeBlock({
        id: 'r2',
        columnIndex: 1,
        bbox: { x: 315, y: 540, topY: 220, width: 235, height: 40 },
        sourceText: 'Cột phải đoạn hai khuyến nghị theo dõi định kỳ.'
      }),
      makeBlock({
        id: 'ign',
        ignored: true,
        bbox: { x: 40, y: 460, topY: 320, width: 200, height: 20 },
        sourceText: 'KHỐI BỊ ẨN KHÔNG ĐƯỢC HIỂN THỊ'
      })
    ];

    const html = service.convertBlocksToEditorialHtml({
      title: 'two_col.pdf',
      pages: [page],
      blocks,
      useTargetText: false
    });

    expect(html).toContain('column-gap: clamp(2.25rem, 4vw, 3.25rem)');
    expect(html).not.toContain('jamanetwork.com');
    expect(html).not.toContain('KHỐI BỊ ẨN');

    const doc = new DOMParser().parseFromString(html, 'text/html');
    const twoCol = doc.querySelector('.pdf-editorial-2col');
    expect(twoCol).not.toBeNull();
    const cols = twoCol?.querySelectorAll('.pdf-col') || [];
    expect(cols.length).toBe(2);
    expect(cols[0].textContent).toContain('Cột trái đoạn một');
    expect(cols[0].textContent).toContain('Cột trái đoạn hai');
    expect(cols[1].textContent).toContain('Cột phải đoạn một');
    expect(cols[1].textContent).toContain('Cột phải đoạn hai');
  });

  it('reconstructs bullets, tables, figures, bibliography sections, and escapes untrusted HTML/script tags', () => {
    const page = makePage(1);
    const blocks: LayoutBlock[] = [
      makeBlock({
        id: 'h1',
        blockType: 'heading1',
        fontSize: 16,
        isBold: true,
        bbox: { x: 40, y: 740, topY: 70, width: 510, height: 26 },
        sourceText: 'Tổng hợp kết quả & bảng số liệu',
        targetText: 'Tổng hợp kết quả đã chỉnh sửa'
      }),
      makeBlock({
        id: 'bul1',
        blockType: 'bullet',
        bbox: { x: 48, y: 660, topY: 150, width: 490, height: 18 },
        targetText: '• Tiêu chí chính: giảm biến cố tim mạch <script>alert(1)</script>.'
      }),
      makeBlock({
        id: 'bul2',
        blockType: 'bullet',
        bbox: { x: 48, y: 635, topY: 175, width: 490, height: 18 },
        targetText: '- Tiêu chí phụ: cải thiện chất lượng sống.'
      }),
      makeBlock({
        id: 't_h1',
        blockType: 'table_cell',
        isBold: true,
        bbox: { x: 45, y: 580, topY: 230, width: 160, height: 20 },
        targetText: 'Nhóm nghiên cứu'
      }),
      makeBlock({
        id: 't_h2',
        blockType: 'table_cell',
        isBold: true,
        bbox: { x: 240, y: 580, topY: 230, width: 160, height: 20 },
        targetText: 'Tỷ lệ đáp ứng'
      }),
      makeBlock({
        id: 't_r1c1',
        blockType: 'table_cell',
        bbox: { x: 45, y: 552, topY: 258, width: 160, height: 20 },
        targetText: 'Can thiệp'
      }),
      makeBlock({
        id: 't_r1c2',
        blockType: 'table_cell',
        bbox: { x: 240, y: 552, topY: 258, width: 160, height: 20 },
        targetText: '78.4%'
      }),
      makeBlock({
        id: 'cap1',
        blockType: 'caption',
        bbox: { x: 45, y: 420, topY: 390, width: 460, height: 20 },
        targetText: 'Hình 1. Biểu đồ sống còn Kaplan-Meier.'
      }),
      makeBlock({
        id: 'ref_h',
        blockType: 'reference_heading',
        isBold: true,
        bbox: { x: 45, y: 340, topY: 470, width: 320, height: 22 },
        targetText: 'Tài liệu tham khảo'
      }),
      makeBlock({
        id: 'ref_1',
        blockType: 'reference_entry',
        bbox: { x: 45, y: 300, topY: 505, width: 500, height: 24 },
        targetText: '[1] Nguyen et al. Clinical outcomes. Lancet 2025. https://doi.org/10.1016/example'
      })
    ];

    const html = service.convertBlocksToEditorialHtml({
      title: 'edited.pdf',
      pages: [page],
      blocks,
      extractedImages: [
        {
          id: 'fig_1',
          dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
          pageNum: 1,
          aliases: ['fig_1']
        },
        {
          id: 'page_1',
          dataUrl: 'data:image/png;base64,FULLPAGE',
          pageNum: 1,
          aliases: ['page_1']
        }
      ],
      useTargetText: true
    });

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelector('header h1')?.textContent).toContain('Tổng hợp kết quả đã chỉnh sửa');

    const listItems = doc.querySelectorAll('ul li');
    expect(listItems.length).toBe(2);
    expect(listItems[0].textContent?.trim().startsWith('•')).toBe(false);

    const table = doc.querySelector('.table-wrapper table');
    expect(table).not.toBeNull();
    expect(table?.querySelectorAll('thead th').length).toBe(2);
    expect(table?.querySelectorAll('tbody td').length).toBe(2);

    // Only real fig_1 should be rendered; page_1 fallback should be suppressed when text blocks exist
    const figs = doc.querySelectorAll('figure.document-figure');
    expect(figs.length).toBe(1);
    expect(figs[0].querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(figs[0].querySelector('figcaption')?.textContent).toContain('Kaplan-Meier');

    const bib = doc.querySelector('.bibliography-specialized');
    expect(bib).not.toBeNull();
    expect(bib?.textContent).toContain('https://doi.org/10.1016/example');
  });

  it('prepares draft HTML for AI layout by tokenizing images & splitting page sections with nested bibliography safely', () => {
    const page1 = makePage(1);
    const page2 = makePage(2);
    const blocks: LayoutBlock[] = [
      makeBlock({
        id: 'p1_h1',
        pageNum: 1,
        blockType: 'heading1',
        fontSize: 17,
        isBold: true,
        textColor: { r: 2 / 255, g: 132 / 255, b: 199 / 255 },
        bbox: { x: 40, y: 740, topY: 60, width: 500, height: 28 },
        sourceText: 'Hướng dẫn chẩn đoán & điều trị'
      }),
      makeBlock({
        id: 'p1_cap',
        pageNum: 1,
        blockType: 'caption',
        bbox: { x: 45, y: 400, topY: 410, width: 460, height: 20 },
        sourceText: 'Hình 1. Phác đồ tiếp cận.'
      }),
      makeBlock({
        id: 'p2_ref_h',
        pageNum: 2,
        blockType: 'reference_heading',
        isBold: true,
        bbox: { x: 45, y: 700, topY: 110, width: 320, height: 22 },
        sourceText: 'Tài liệu tham khảo'
      }),
      makeBlock({
        id: 'p2_ref_1',
        pageNum: 2,
        blockType: 'reference_entry',
        bbox: { x: 45, y: 650, topY: 150, width: 490, height: 22 },
        sourceText: '[1] Tran et al. Guideline update 2025.'
      })
    ];

    const draftHtml = service.convertBlocksToEditorialHtml({
      title: 'guideline.pdf',
      pages: [page1, page2],
      blocks,
      extractedImages: [
        {
          id: 'fig_1',
          dataUrl: 'data:image/png;base64,AAAA1111',
          pageNum: 1,
          aliases: ['fig_1']
        }
      ],
      useTargetText: false
    });

    const prepared = service.prepareDraftHtmlForAiLayout(draftHtml);
    expect(prepared.tokenizedImages.length).toBe(1);
    expect(prepared.tokenizedImages[0].id).toBe('fig_ai_1');
    expect(prepared.tokenizedImages[0].dataUrl).toBe('data:image/png;base64,AAAA1111');
    expect(prepared.cleanBodyHtml).toContain('src="fig_ai_1"');
    expect(prepared.cleanBodyHtml).not.toContain('data:image/png;base64,AAAA1111');
    expect(prepared.cleanBodyHtml).not.toContain('master-publication-styles');
    // header + page 1 + page 2 (with nested bibliography section intact inside page 2 chunk)
    expect(prepared.pageSectionChunks.length).toBe(3);
    expect(prepared.pageSectionChunks[2]).toContain('bibliography-specialized');
    expect(prepared.pageSectionChunks[2]).toContain('Tran et al.');
  });

  it('assembles AI-restructured HTML, restores tokenized images, strips untrusted scripts, and keeps editorial styles', () => {
    const aiRawResponse = `\`\`\`html
<header class="pdf-doc-header">
  <div class="pdf-doc-meta-line">Hướng dẫn lâm sàng · 2 trang</div>
  <h1 style="color: #0284c7; font-weight: 800;">Hướng dẫn chẩn đoán</h1>
  <p class="pdf-lead-deck">Tổng hợp khuyến nghị cập nhật.</p>
</header>
<div class="abstract-box">
  <p>Tóm tắt điểm nhấn quan trọng.</p>
</div>
<div class="pdf-editorial-2col">
  <div class="pdf-col"><h3>Cột 1</h3><p>Nội dung cột trái.</p></div>
  <div class="pdf-col"><h3>Cột 2</h3><p>Nội dung cột phải.</p></div>
</div>
<figure class="document-figure">
  <img src="fig_ai_1" alt="Phác đồ">
  <figcaption><span class="fig-badge">Hình 1</span> Sơ đồ xử trí.</figcaption>
</figure>
<script>window.evil=true;</script>
\`\`\``;

    const finalHtml = service.assembleAndFinalizeAiHtml(
      aiRawResponse,
      [
        { id: 'fig_ai_1', dataUrl: 'data:image/png;base64,IMGDATA1', aliases: ['fig_ai_1'] },
        { id: 'fig_ai_2', dataUrl: 'data:image/png;base64,IMGDATA2', aliases: ['fig_ai_2'] }
      ],
      'Hướng dẫn chẩn đoán',
      'editorial_serif',
      true
    );

    expect(finalHtml).not.toContain('window.evil=true');
    expect(finalHtml).toContain('data-font="serif"');
    expect(finalHtml).toContain('id="master-publication-styles"');
    expect(finalHtml).toContain('id="pdf-editorial-structure-styles"');
    // Restores fig_ai_1 in place and retains fig_ai_2 without losing any extracted image
    expect(finalHtml).toContain('data:image/png;base64,IMGDATA1');
    expect(finalHtml).toContain('data:image/png;base64,IMGDATA2');

    const doc = new DOMParser().parseFromString(finalHtml, 'text/html');
    expect(doc.querySelector('header.pdf-doc-header h1')?.getAttribute('style')).toContain('color: #0284c7');
    expect(doc.querySelector('.pdf-editorial-2col')).not.toBeNull();
    expect(doc.querySelector('.abstract-box')).not.toBeNull();
  });

  it('aligns sparse table rows into consistent column slots, right-aligns numeric columns, and suppresses repeating multi-page running headers/footers', () => {
    const pages = [makePage(1), makePage(2), makePage(3), makePage(4)];
    const blocks: LayoutBlock[] = [];

    for (const p of [1, 2, 3, 4]) {
      // Repeating top running header & bottom running footer across all 4 pages
      blocks.push(
        makeBlock({
          id: `run_hdr_${p}`,
          pageNum: p,
          blockType: 'paragraph',
          bbox: { x: 40, y: 805, topY: 18, width: 300, height: 14 },
          targetText: 'Tạp chí Y học Lâm sàng Quốc tế — Số chuyên đề'
        }),
        makeBlock({
          id: `run_ftr_${p}`,
          pageNum: p,
          blockType: 'paragraph',
          bbox: { x: 40, y: 18, topY: 814, width: 220, height: 14 },
          targetText: `Bản quyền © 2026 Hội Tim mạch | ${p}`
        }),
        makeBlock({
          id: `body_${p}`,
          pageNum: p,
          blockType: 'paragraph',
          bbox: { x: 40, y: 690, topY: 110, width: 510, height: 28 },
          targetText: `Nội dung chính trang ${p} vẫn được giữ nguyên vẹn.`
        })
      );
    }

    // 3-column table on page 1 where row 2 omits the middle column
    blocks.push(
      makeBlock({
        id: 'th1',
        pageNum: 1,
        blockType: 'table_cell',
        isBold: true,
        bbox: { x: 40, y: 560, topY: 250, width: 140, height: 18 },
        targetText: 'Phác đồ'
      }),
      makeBlock({
        id: 'th2',
        pageNum: 1,
        blockType: 'table_cell',
        isBold: true,
        bbox: { x: 210, y: 560, topY: 250, width: 150, height: 18 },
        targetText: 'Ghi chú'
      }),
      makeBlock({
        id: 'th3',
        pageNum: 1,
        blockType: 'table_cell',
        isBold: true,
        bbox: { x: 400, y: 560, topY: 250, width: 110, height: 18 },
        targetText: 'Tỷ lệ'
      }),
      makeBlock({
        id: 'r1c1',
        pageNum: 1,
        blockType: 'table_cell',
        bbox: { x: 40, y: 534, topY: 276, width: 140, height: 18 },
        targetText: 'Nhóm can thiệp'
      }),
      makeBlock({
        id: 'r1c2',
        pageNum: 1,
        blockType: 'table_cell',
        bbox: { x: 210, y: 534, topY: 276, width: 150, height: 18 },
        targetText: 'Chuẩn hóa'
      }),
      makeBlock({
        id: 'r1c3',
        pageNum: 1,
        blockType: 'table_cell',
        bbox: { x: 400, y: 534, topY: 276, width: 110, height: 18 },
        targetText: '82.5%'
      }),
      // Sparse row: omits middle column x=210
      makeBlock({
        id: 'r2c1',
        pageNum: 1,
        blockType: 'table_cell',
        bbox: { x: 40, y: 508, topY: 302, width: 140, height: 18 },
        targetText: 'Nhóm đối chứng'
      }),
      makeBlock({
        id: 'r2c3',
        pageNum: 1,
        blockType: 'table_cell',
        bbox: { x: 400, y: 508, topY: 302, width: 110, height: 18 },
        targetText: '41.0%'
      })
    );

    const html = service.convertBlocksToEditorialHtml({
      title: 'multipage_table.pdf',
      pages,
      blocks,
      useTargetText: true
    });

    expect(html).not.toContain('Tạp chí Y học Lâm sàng Quốc tế');
    expect(html).not.toContain('Bản quyền © 2026 Hội Tim mạch');
    expect(html).toContain('Nội dung chính trang 1');
    expect(html).toContain('Nội dung chính trang 4');

    const doc = new DOMParser().parseFromString(html, 'text/html');
    const ths = doc.querySelectorAll('.table-wrapper table thead th');
    expect(ths.length).toBe(3);

    const rows = doc.querySelectorAll('.table-wrapper table tbody tr');
    expect(rows.length).toBe(2);

    const row2Cells = rows[1].querySelectorAll('td');
    expect(row2Cells.length).toBe(3);
    expect(row2Cells[0].textContent?.trim()).toBe('Nhóm đối chứng');
    expect(row2Cells[1].textContent?.trim()).toBe('');
    expect(row2Cells[2].textContent?.trim()).toBe('41.0%');
    expect(row2Cells[2].classList.contains('cell-num')).toBe(true);
  });

  it('preserves table captions attached to tables, pairs diagram images & notes accurately, keeps shaded table headers, and hides duplicate diagram-internal labels', () => {
    const page = makePage(1);
    page.imageBoxes = [
      { x: 50, y: 480, topY: 100, width: 490, height: 180 },
      { x: 50, y: 120, topY: 560, width: 490, height: 140 }
    ];

    const blocks: LayoutBlock[] = [
      // Diagram 1 internal text label (already inside cropped diagram box 1 -> should not duplicate as loose <p>)
      makeBlock({
        id: 'diag_inner_1',
        bbox: { x: 110, y: 580, topY: 160, width: 120, height: 18 },
        targetText: 'Nhánh can thiệp nội khoa'
      }),
      // Diagram 1 caption + Ghi chú follower
      makeBlock({
        id: 'cap_diag_1',
        blockType: 'caption',
        bbox: { x: 50, y: 450, topY: 290, width: 490, height: 18 },
        targetText: 'Sơ đồ 1. Quy trình sàng lọc bệnh nhân.'
      }),
      makeBlock({
        id: 'note_diag_1',
        blockType: 'label',
        bbox: { x: 50, y: 430, topY: 310, width: 460, height: 16 },
        targetText: 'Ghi chú: Áp dụng cho bệnh nhân nội trú.'
      }),
      // Table caption ("Bảng 1...") must NEVER be stolen for an image!
      makeBlock({
        id: 'cap_table_1',
        blockType: 'caption',
        isBold: true,
        bbox: { x: 45, y: 390, topY: 350, width: 480, height: 20 },
        targetText: 'Bảng 1. Kết quả so sánh hai nhóm nghiên cứu.'
      }),
      // Shaded table header row + 1 body row
      makeBlock({
        id: 't_h1',
        blockType: 'table_cell',
        isBold: true,
        isDarkBg: true,
        bgColor: { r: 15 / 255, g: 118 / 255, b: 110 / 255 },
        textColor: { r: 1, g: 1, b: 1 },
        bbox: { x: 45, y: 360, topY: 380, width: 220, height: 22 },
        targetText: 'Chỉ số'
      }),
      makeBlock({
        id: 't_h2',
        blockType: 'table_cell',
        isBold: true,
        isDarkBg: true,
        bgColor: { r: 15 / 255, g: 118 / 255, b: 110 / 255 },
        textColor: { r: 1, g: 1, b: 1 },
        bbox: { x: 280, y: 360, topY: 380, width: 220, height: 22 },
        targetText: 'Giá trị p'
      }),
      makeBlock({
        id: 't_r1c1',
        blockType: 'table_cell',
        bbox: { x: 45, y: 330, topY: 410, width: 220, height: 22 },
        targetText: 'Biến cố chính'
      }),
      makeBlock({
        id: 't_r1c2',
        blockType: 'table_cell',
        bbox: { x: 280, y: 330, topY: 410, width: 220, height: 22 },
        targetText: 'p < 0.001'
      }),
      // Second figure caption at bottom (non-matching token IDs -> tests spatial bbox pairing)
      makeBlock({
        id: 'cap_chart_2',
        blockType: 'caption',
        bbox: { x: 50, y: 95, topY: 710, width: 490, height: 18 },
        targetText: 'Biểu đồ 2. Đường cong sống còn toàn bộ.'
      })
    ];

    const html = service.convertBlocksToEditorialHtml({
      title: 'diagrams_and_tables.pdf',
      pages: [page],
      blocks,
      extractedImages: [
        {
          id: 'crop_p1_chart_b',
          dataUrl: 'data:image/png;base64,CHARTBOTTOM',
          pageNum: 1,
          bbox: { x: 50, topY: 560, width: 490, height: 140 },
          sourceKind: 'diagram_crop'
        },
        {
          id: 'crop_p1_diag_a',
          dataUrl: 'data:image/png;base64,DIAGTOP',
          pageNum: 1,
          bbox: { x: 50, topY: 100, width: 490, height: 180 },
          sourceKind: 'diagram_crop'
        }
      ],
      useTargetText: true
    });

    const doc = new DOMParser().parseFromString(html, 'text/html');

    // Table caption stays inside .table-wrapper, NOT inside <figcaption>
    const tableWrapper = doc.querySelector('.table-wrapper');
    expect(tableWrapper?.querySelector('.pdf-table-caption')?.textContent).toContain('Bảng 1. Kết quả so sánh hai nhóm nghiên cứu.');
    expect(tableWrapper?.querySelector('thead th')?.getAttribute('style')).toContain('background-color: #0f766e');

    // Both diagram/chart figures kept in exact spatial order with their matching captions + absorbed note
    const figs = Array.from(doc.querySelectorAll('figure.document-figure'));
    expect(figs.length).toBe(2);
    expect(figs[0].querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,DIAGTOP');
    expect(figs[0].querySelector('figcaption')?.textContent).toContain('Sơ đồ 1. Quy trình sàng lọc bệnh nhân.');
    expect(figs[0].querySelector('figcaption')?.textContent).toContain('Ghi chú: Áp dụng cho bệnh nhân nội trú.');

    expect(figs[1].querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,CHARTBOTTOM');
    expect(figs[1].querySelector('figcaption')?.textContent).toContain('Biểu đồ 2. Đường cong sống còn toàn bộ.');

    // Tiny internal label inside Diag 1 shouldn't be emitted as a stray duplicate <p>
    const paragraphs = Array.from(doc.querySelectorAll('p')).map(p => p.textContent || '');
    expect(paragraphs.some(t => t.includes('Nhánh can thiệp nội khoa'))).toBe(false);
  });

  it('safely strips lightbox DOM, tokenizes padded/data-src data URLs, and unwraps oversized wrapper divs into balanced AI chunks', () => {
    const bigParagraphs = Array.from({ length: 220 }, (_, i) =>
      `<p>Đoạn văn dài số ${i + 1}: phân tích chi tiết các tham số lâm sàng và cơ chế sinh lý bệnh học.</p>`
    ).join('\n');

    const bloatedHtml = `<!DOCTYPE html>
<html lang="vi">
<head><style id="master-publication-styles">body{}</style></head>
<body>
  <div id="doc-lightbox" class="no-print"><button id="doc-lightbox-close">&times;</button><img id="doc-lightbox-img" alt="x"><div id="doc-lightbox-caption"></div></div>
  <div class="document-container">
    <div class="giant-wrapper">
      <p>Giới thiệu chung.</p>
      <figure class="document-figure">
        <img src="" data-src="  data:image/png;base64,FIRSTIMG  " style="width:900px" width="900" />
        <figcaption>Hình 1. Phác đồ đầu.</figcaption>
      </figure>
      ${bigParagraphs}
      <figure class="document-figure">
        <img src="data:image/jpeg;base64,SECONDIMG">
        <figcaption>Hình 2. Phác đồ cuối.</figcaption>
      </figure>
    </div>
  </div>
</body>
</html>`;

    const prepared = service.prepareDraftHtmlForAiLayout(bloatedHtml);
    expect(prepared.tokenizedImages.length).toBe(2);
    expect(prepared.tokenizedImages[0].id).toBe('fig_ai_1');
    expect(prepared.tokenizedImages[0].dataUrl).toBe('data:image/png;base64,FIRSTIMG');
    expect(prepared.tokenizedImages[1].id).toBe('fig_ai_2');
    expect(prepared.tokenizedImages[1].dataUrl).toBe('data:image/jpeg;base64,SECONDIMG');
    expect(prepared.cleanBodyHtml).not.toContain('doc-lightbox');

    // Oversized generic wrapper must be unwrapped so no single chunk exceeds safe batch limits
    expect(prepared.pageSectionChunks.length).toBeGreaterThan(1);
    const openDivs = (prepared.cleanBodyHtml.match(/<div\b/g) || []).length;
    const closeDivs = (prepared.cleanBodyHtml.match(/<\/div>/g) || []).length;
    expect(openDivs).toBe(closeDivs);
  });

  it('normalizes AI image tokens and recovers missing figures or captions without cross-figure duplication', async () => {
    const { vi } = await import('vitest');
    const { GeminiService } = await import('./gemini.service');
    const { PdfService } = await import('./pdf.service');

    const injector = Injector.create({
      providers: [
        { provide: PdfService, useValue: {} },
        { provide: GeminiService, useClass: GeminiService }
      ]
    });
    const gemini = injector.get(GeminiService);

    const draftBody = `
      <div class="document-container">
        <section class="pdf-page-section">
          <p>Đoạn mở đầu trước hình một.</p>
          <figure class="document-figure">
            <img src="fig_ai_1" alt="Biểu đồ một">
            <figcaption><span class="fig-badge">Hình 1</span> Kết quả nhóm A.</figcaption>
          </figure>
          <p>Đoạn văn giữa hai hình không được lặp lại.</p>
          <figure class="document-figure">
            <img src="fig_ai_2" alt="Biểu đồ hai">
            <figcaption><span class="fig-badge">Hình 2</span> Kết quả nhóm B.</figcaption>
          </figure>
          <figure class="document-figure">
            <img src="fig_ai_3" alt="Biểu đồ ba">
            <figcaption><span class="fig-badge">Hình 3</span> Kết quả nhóm C.</figcaption>
          </figure>
          <figure class="document-figure">
            <img src="fig_ai_4" alt="Biểu đồ bốn">
            <figcaption><span class="fig-badge">Hình 4</span> Kết quả nhóm D.</figcaption>
          </figure>
        </section>
      </div>
    `;

    vi.spyOn(
      gemini as unknown as { runAiHtmlLayoutBatch: (...args: unknown[]) => Promise<string> },
      'runAiHtmlLayoutBatch'
    ).mockResolvedValue(`
      <p>Đoạn mở đầu trước hình một.</p>
      <figure class="document-figure">
        <img src="https://example.com/fig_ai_1.png" alt="Biểu đồ một">
        <figcaption><span class="fig-badge">Hình 1</span> Kết quả nhóm A.</figcaption>
      </figure>
      <p>Đoạn văn giữa hai hình không được lặp lại.</p>
      <figure class="document-figure">
        <img src="" data-src="fig_ai_2" alt="fig_ai_2">
      </figure>
      <div alt="fig_ai_3">AI dropped img tag but wrote alt text</div>
      [IMAGE: fig_ai_4]
    `);

    const beautified = await gemini.beautifyHtmlLayoutWithAi(
      draftBody,
      [draftBody],
      ['fig_ai_1', 'fig_ai_2', 'fig_ai_3', 'fig_ai_4'],
      'Báo cáo thử nghiệm'
    );

    const doc = new DOMParser().parseFromString(beautified, 'text/html');
    const imgs = Array.from(doc.querySelectorAll('img')).map(el => el.getAttribute('src'));

    expect(imgs).toContain('fig_ai_1');
    expect(imgs).toContain('fig_ai_2');
    expect(imgs).toContain('fig_ai_3');
    expect(imgs).toContain('fig_ai_4');

    // Exactly one occurrence of each token and intermediate text not duplicated across figures
    expect(imgs.filter(s => s === 'fig_ai_1').length).toBe(1);
    expect(imgs.filter(s => s === 'fig_ai_2').length).toBe(1);
    expect(beautified.match(/Đoạn văn giữa hai hình không được lặp lại\./g)?.length).toBe(1);

    // fig_ai_2's omitted figcaption was restored cleanly
    const fig2 = Array.from(doc.querySelectorAll('figure')).find(f => f.querySelector('img')?.getAttribute('src') === 'fig_ai_2');
    expect(fig2?.querySelector('figcaption')?.textContent).toContain('Kết quả nhóm B');
  });
});




