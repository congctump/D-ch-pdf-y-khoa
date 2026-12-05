// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect } from 'vitest';
import { Injector } from '@angular/core';
import { PdfLayoutService } from './pdf-layout.service';
import { LayoutAnalysisService } from './layout-analysis.service';
import { LayoutBlock, PageSafeZone } from './pdf-layout.types';

function createPdfLayoutService(): PdfLayoutService {
  const injector = Injector.create({
    providers: [
      { provide: LayoutAnalysisService, useClass: LayoutAnalysisService },
      { provide: PdfLayoutService, useClass: PdfLayoutService }
    ]
  });
  return injector.get(PdfLayoutService);
}

function makeBlock(
  id: string,
  columnIndex: number,
  x: number,
  topY: number,
  width: number,
  height: number,
  pageHeight = 842
): LayoutBlock {
  const bbox = { x, y: pageHeight - (topY + height), topY, width, height };
  return {
    id,
    pageNum: 1,
    columnIndex,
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
    fontSize: 10,
    leading: 12,
    targetFontSize: 10,
    targetLeading: 13,
    isBold: false,
    isItalic: false,
    isBadge: false,
    spans: [],
    sourceText: 'Sample source block text for layout fit verification.',
    targetText: 'Văn bản tiếng Việt mẫu dài hơn một chút để kiểm tra giới hạn cột.',
    overflowStatus: 'ok',
    adjustments: []
  };
}

describe('PdfLayoutService - Heading Color & Two-Column Gutter Preservation', () => {
  const service = createPdfLayoutService();

  it('preserves chromatic heading colors on light background without crushing them to black', () => {
    const white = { r: 1, g: 1, b: 1 };
    const skyBlue = { r: 0x02 / 255, g: 0x84 / 255, b: 0xc7 / 255 };
    const teal = { r: 0x0d / 255, g: 0x94 / 255, b: 0x88 / 255 };
    const amber = { r: 0xd9 / 255, g: 0x77 / 255, b: 0x06 / 255 };

    const outBlue = service.ensureReadableTextColor(white, skyBlue, 4.5, true);
    const outTeal = service.ensureReadableTextColor(white, teal, 4.5, true);
    const outAmber = service.ensureReadableTextColor(white, amber, 4.5, true);

    expect(outBlue).toEqual(skyBlue);
    expect(outTeal).toEqual(teal);
    expect(outAmber.r).toBeGreaterThan(outAmber.b * 2);
    expect(outAmber.r - outAmber.b).toBeGreaterThan(0.4);
  });

  it('darkens pale washed-out neutral gray text on white background to crisp dark ink', () => {
    const white = { r: 1, g: 1, b: 1 };
    const paleGray = { r: 0.78, g: 0.78, b: 0.78 };
    const out = service.ensureReadableTextColor(white, paleGray, 4.5, true);

    expect(out.r).toBeLessThan(0.2);
    expect(out.g).toBeLessThan(0.2);
    expect(out.b).toBeLessThan(0.2);
  });

  it('detects 2-column gutter bands and reserves >= 16pt horizontal separation between columns', () => {
    const pageW = 595;
    const pageH = 842;
    const safeZone: PageSafeZone = {
      left: 48,
      right: 547,
      top: 48,
      bottom: 794,
      paddingPctX: 8.1,
      paddingPctY: 5.7,
      sourceMarginDetected: true
    };

    const blocks: LayoutBlock[] = [
      makeBlock('c0_1', 0, 48, 120, 237, 60),
      makeBlock('c0_2', 0, 48, 200, 237, 80),
      makeBlock('c0_3', 0, 48, 300, 237, 80),
      makeBlock('c1_1', 1, 305, 120, 240, 70),
      makeBlock('c1_2', 1, 305, 210, 240, 90),
      makeBlock('c1_3', 1, 305, 320, 240, 70)
    ];

    const bands = service.detectColumnGutterBands(blocks.map(b => b.bbox), pageW, pageH);
    expect(bands.length).toBe(1);
    expect(bands[0].center).toBeCloseTo(295, 1);

    const leftLimits = service.getBlockColumnGutterLimits(blocks[0], bands, safeZone, pageW);
    const rightLimits = service.getBlockColumnGutterLimits(blocks[3], bands, safeZone, pageW);

    expect(leftLimits.boundedByGutter).toBe(true);
    expect(rightLimits.boundedByGutter).toBe(true);
    expect(rightLimits.left - leftLimits.right).toBeGreaterThanOrEqual(16);
  });

  it('prevents fitBlockToSafeZone from bleeding a column block into the neighboring column gutter', () => {
    const pageW = 595;
    const pageH = 842;
    const safeZone: PageSafeZone = {
      left: 48,
      right: 547,
      top: 48,
      bottom: 794,
      paddingPctX: 8.1,
      paddingPctY: 5.7,
      sourceMarginDetected: true
    };

    // Column 0 block sits near a top edge and has longer Vietnamese text; Column 1 starts at x=305
    const blocks: LayoutBlock[] = [
      makeBlock('c0_top', 0, 48, 52, 237, 24),
      makeBlock('c0_2', 0, 48, 120, 237, 80),
      makeBlock('c0_3', 0, 48, 220, 237, 80),
      makeBlock('c1_1', 1, 305, 120, 240, 70),
      makeBlock('c1_2', 1, 305, 210, 240, 90),
      makeBlock('c1_3', 1, 305, 320, 240, 70)
    ];
    blocks[0].safeFrame = { ...blocks[0].bbox, width: 245 };

    const stubFont = {
      widthOfTextAtSize: (text: string, size: number) => text.length * size * 0.5
    };
    const stubPack = {
      regular: stubFont,
      bold: stubFont,
      italic: stubFont,
      boldItalic: stubFont
    } as unknown as Parameters<PdfLayoutService['fitBlockToSafeZone']>[3];

    const fit = service.fitBlockToSafeZone(
      blocks[0],
      blocks,
      safeZone,
      stubPack,
      [{ text: blocks[0].targetText, bold: false, italic: false }],
      0.95,
      [],
      true,
      { width: pageW, height: pageH }
    );

    expect(fit.frameRight).toBeLessThanOrEqual(305 - 16);
  });

  it('detects multi-row tabular grids as table_cell while leaving 2-column narrative prose untouched', () => {
    // 1) Genuine 3-column, 4-row table (Row 3 is sparse — omits middle column)
    const tableBlocks: LayoutBlock[] = [
      // Header row
      makeBlock('th_1', 0, 50, 120, 120, 16),
      makeBlock('th_2', 0, 220, 120, 110, 16),
      makeBlock('th_3', 0, 380, 120, 90, 16),
      // Row 1
      makeBlock('r1_1', 0, 50, 146, 120, 16),
      makeBlock('r1_2', 0, 220, 146, 110, 16),
      makeBlock('r1_3', 0, 380, 146, 90, 16),
      // Row 2 (sparse: middle column missing)
      makeBlock('r2_1', 0, 50, 172, 120, 16),
      makeBlock('r2_3', 0, 380, 172, 90, 16),
      // Row 3
      makeBlock('r3_1', 0, 50, 198, 120, 16),
      makeBlock('r3_2', 0, 220, 198, 110, 16),
      makeBlock('r3_3', 0, 380, 198, 90, 16)
    ];

    tableBlocks[0].sourceText = 'Phác đồ';
    tableBlocks[1].sourceText = 'Liều dùng';
    tableBlocks[2].sourceText = 'Tỷ lệ (%)';
    tableBlocks[3].sourceText = 'Nhóm A';
    tableBlocks[4].sourceText = '10 mg/ngày';
    tableBlocks[5].sourceText = '78.4%';
    tableBlocks[6].sourceText = 'Nhóm B';
    tableBlocks[7].sourceText = '64.2%';
    tableBlocks[8].sourceText = 'Đối chứng';
    tableBlocks[9].sourceText = 'Giả dược';
    tableBlocks[10].sourceText = '31.0%';

    const classifiedTable = service.detectAndClassifyTableCells(tableBlocks, [], 595);
    expect(classifiedTable.every(b => b.blockType === 'table_cell')).toBe(true);
    // Numeric cells should get right alignment
    const numericCell = classifiedTable.find(b => b.id === 'r1_3');
    expect(numericCell?.alignment).toBe('right');

    // 2) Two-column academic narrative prose with long multi-sentence paragraphs on aligned topY rows
    const proseLeft1 = makeBlock('p_l1', 0, 48, 120, 240, 88);
    proseLeft1.sourceText = 'High blood pressure remains one of the leading modifiable risk factors for cardiovascular morbidity and mortality across adult populations. Early lifestyle modification combined with targeted pharmacotherapy reduces long-term vascular events significantly.';
    const proseRight1 = makeBlock('p_r1', 1, 307, 120, 240, 88);
    proseRight1.sourceText = 'Recent randomized clinical trials demonstrate that intensive systolic blood pressure control lowers stroke incidence across diverse patient cohorts. Clinicians should monitor renal function and serum electrolytes regularly during dose titration.';
    const proseLeft2 = makeBlock('p_l2', 0, 48, 224, 240, 88);
    proseLeft2.sourceText = 'Patient adherence improves substantially when fixed-dose combination regimens are prescribed alongside structured home blood pressure monitoring programs. Multidisciplinary follow-up further supports sustained clinical benefit.';
    const proseRight2 = makeBlock('p_r2', 1, 307, 224, 240, 88);
    proseRight2.sourceText = 'Additional subgroup analyses indicate consistent efficacy regardless of baseline diabetes status or age bracket. Further long-term observational studies are warranted to evaluate cost-effectiveness across primary care settings.';

    const classifiedProse = service.detectAndClassifyTableCells(
      [proseLeft1, proseRight1, proseLeft2, proseRight2],
      [],
      595
    );
    expect(classifiedProse.every(b => b.blockType === 'paragraph')).toBe(true);
  });

  it('keeps multi-line translated Vietnamese table cells (>165 chars) and vertically centered cells classified as table_cell', () => {
    // Header row
    const th1 = makeBlock('vh1', 0, 45, 100, 260, 18);
    th1.sourceText = 'Tiêu chí đánh giá lâm sàng';
    const th2 = makeBlock('vh2', 0, 340, 100, 140, 18);
    th2.sourceText = 'Tỷ lệ (%)';

    // Multi-line translated cell (>165 chars, ~50pt tall) + vertically centered metric cell in same row
    const r1c1 = makeBlock('vr1c1', 0, 45, 130, 260, 52);
    r1c1.sourceText =
      'Tỷ lệ sống còn không tiến triển bệnh sau hai mươi bốn tháng theo dõi tích cực ở nhóm bệnh nhân có đột biến nhạy cảm được điều trị bằng phác đồ phối hợp chuẩn hóa đa trung tâm quốc tế.';
    const r1c2 = makeBlock('vr1c2', 0, 340, 148, 140, 16); // vertically centered inside [130..182]
    r1c2.sourceText = '84.6%';

    const r2c1 = makeBlock('vr2c1', 0, 45, 195, 260, 20);
    r2c1.sourceText = 'Biến cố bất lợi mức độ 3–4';
    const r2c2 = makeBlock('vr2c2', 0, 340, 195, 140, 20);
    r2c2.sourceText = '12.1%';

    const result = service.detectAndClassifyTableCells([th1, th2, r1c1, r1c2, r2c1, r2c2], [], 595);
    expect(result.every(b => b.blockType === 'table_cell')).toBe(true);
    expect(result.find(b => b.id === 'vr1c2')?.alignment).toBe('right');
  });
});


