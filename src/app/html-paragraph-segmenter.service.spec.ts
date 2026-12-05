// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { HtmlParagraphSegmenterService } from './html-paragraph-segmenter.service';

describe('HtmlParagraphSegmenterService', () => {
  const service = new HtmlParagraphSegmenterService();

  it('splits long wall-of-text paragraphs at discourse transitions while guarding abbreviations and decimals', () => {
    const html = `<!DOCTYPE html><html><body><div class="document-container">
      <p>Nghiên cứu theo dõi 1.250 bệnh nhân (xem Fig. 1 và e.g. nhóm đối chứng) trong thời gian 3.5 năm tại bệnh viện trung ương. Tỷ lệ biến cố tim mạch chính đạt 12.4% ở nhóm can thiệp so với 18.7% ở nhóm chứng (p &lt; 0.01).<sup>1,2</sup> Tuy nhiên, phân tích dưới nhóm ở người cao tuổi cho thấy đáp ứng thuốc có sự khác biệt rõ rệt theo chức năng thận nền. Dữ liệu lâm sàng ghi nhận mức lọc cầu thận dưới 45 mL/phút làm tăng nguy cơ tích lũy thuốc. Ngoài ra, việc phối hợp thêm thuốc lợi tiểu quai giúp kiểm soát triệu chứng sung huyết hiệu quả hơn trong giai đoạn cấp.</p>
    </div></body></html>`;

    const res = service.segmentHtmlParagraphs(html);
    expect(res.splitParagraphs).toBe(1);
    expect(res.createdParagraphsCount).toBeGreaterThanOrEqual(2);
    expect(res.segmentedHtml).toContain('Fig. 1');
    expect(res.segmentedHtml).toContain('3.5 năm');
    expect(res.segmentedHtml).toContain('<sup>1,2</sup></p>');
    expect(res.segmentedHtml).toContain('<p>Tuy nhiên, phân tích dưới nhóm');
  });

  it('distinguishes short line-end <br> paragraph breaks from mid-sentence <br> wraps', () => {
    const html = `<!DOCTYPE html><html><body><div class="document-container">
      <p>Bệnh nhân nhập viện trong tình trạng khó thở kịch phát về đêm và phù<br>hai chi dưới mức độ vừa kèm tĩnh mạch cổ nổi rõ trên lâm sàng.<br>Tuy nhiên, kết quả siêu âm tim ghi nhận phân suất tống máu bảo tồn.<br>Các bác sĩ chỉ định điều trị lợi tiểu đường tĩnh mạch ngay lập tức.</p>
    </div></body></html>`;

    const res = service.segmentHtmlParagraphs(html);
    expect(res.joinedLineWrapsCount).toBeGreaterThanOrEqual(1);
    expect(res.splitParagraphs).toBe(1);
    expect(res.segmentedHtml).toContain('và phù hai chi dưới');
    expect(res.segmentedHtml).toContain('<p>Tuy nhiên, kết quả siêu âm tim');
  });

  it('does not split sentences inside inline TeX math, tables, or bibliography sections', () => {
    const html = `<!DOCTYPE html><html><body><div class="document-container">
      <p>Giá trị ngưỡng được tính theo công thức $E = m \\cdot c^2. A = B$ trong điều kiện chuẩn, và sau đó được hiệu chỉnh theo tuổi bệnh nhân để đảm bảo độ chính xác lâm sàng.</p>
      <table><tr><td><p>Hàng 1. Giá trị 2.5. Tuy nhiên không tách trong bảng. Một câu khác dài hơn nữa để kiểm tra.</p></td></tr></table>
      <section class="bibliography-specialized"><p>Smith J. A. Title of paper. J Med. 2024;12(3):10-20. Tuy nhiên đây là tài liệu tham khảo rất dài không được phép tách đoạn tự động.</p></section>
    </div></body></html>`;

    const res = service.segmentHtmlParagraphs(html);
    expect(res.splitParagraphs).toBe(0);
  });
});
