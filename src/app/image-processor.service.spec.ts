// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect } from 'vitest';
import { Injector } from '@angular/core';
import { ImageProcessorService } from './image-processor.service';
import { LayoutAnalysisService } from './layout-analysis.service';
import { HtmlParagraphSegmenterService } from './html-paragraph-segmenter.service';

function createImageProcessorService(): ImageProcessorService {
  const injector = Injector.create({
    providers: [
      { provide: LayoutAnalysisService, useClass: LayoutAnalysisService },
      { provide: HtmlParagraphSegmenterService, useClass: HtmlParagraphSegmenterService },
      { provide: ImageProcessorService, useClass: ImageProcessorService }
    ]
  });
  return injector.get(ImageProcessorService);
}

describe('ImageProcessorService - Heading Fidelity & Two-Column Spacing', () => {
  const service = createImageProcessorService();

  it('uses zero-specificity :where() on headings and inherits strong color so source heading colors win', () => {
    const inputHtml = `<!DOCTYPE html>
<html lang="vi">
<head>
  <style>
    h2.section-title { color: #0284c7; font-weight: 700; }
  </style>
</head>
<body>
  <div class="document-container">
    <h1 style="color: #0f766e;"><strong>Tiêu đề chính có màu</strong></h1>
    <h2 class="section-title">Tiêu đề mục phụ</h2>
    <div class="grid-2col">
      <div>Cột bên trái</div>
      <div>Cột bên phải</div>
    </div>
  </div>
</body>
</html>`;

    const result = service.postProcessHtml(inputHtml, []);
    expect(result).toContain(':where(h1, h2, h3, h4, h5, h6)');
    expect(result).toMatch(/strong,\s*b\s*\{[^}]*color:\s*inherit;/);
    expect(result).toContain('color: #0f766e;');
    expect(result).toContain('h2.section-title { color: #0284c7; font-weight: 700; }');
  });

  it('enforces wide horizontal column-gap across 2-column and bilingual layouts', () => {
    const inputHtml = `<!DOCTYPE html><html><head></head><body><div class="document-container"><p>Nội dung thử nghiệm.</p></div></body></html>`;
    const result = service.postProcessHtml(inputHtml, []);

    expect(result).toMatch(/\.grid-2col\s*\{[^}]*column-gap:\s*clamp\(2rem,\s*3\.6vw,\s*3rem\);/);
    expect(result).toMatch(/\.flex-columns\s*\{[^}]*column-gap:\s*clamp\(2rem,\s*3\.6vw,\s*3rem\);/);
    expect(result).toMatch(/\.bilingual-block\s*\{[^}]*column-gap:\s*1\.75rem;/);
    expect(result).toContain('.cell-num');
    expect(result).toContain('font-variant-numeric: tabular-nums');
  });

  it('resolves chunk-local extracted images inline via resolveImagesInHtmlFragment without dumping them into another chunk', () => {
    const usedIds = new Set<string>();
    const chunk1Html = `
      <section class="pdf-chunk-1">
        <p>Đoạn văn trang 1.</p>
        <img src="fig_p1" alt="Biểu đồ trang 1" />
      </section>
    `;
    const chunk2Html = `
      <section class="pdf-chunk-2">
        <p>Đoạn văn trang 5.</p>
      </section>
    `;

    const chunk1Resolved = service.resolveImagesInHtmlFragment(
      chunk1Html,
      [{ id: 'fig_p1', dataUrl: 'data:image/png;base64,PAGE1IMG', pageNum: 1, aliases: ['fig_p1'] }],
      usedIds
    );
    const chunk2Resolved = service.resolveImagesInHtmlFragment(
      chunk2Html,
      [{ id: 'fig_p5', dataUrl: 'data:image/png;base64,PAGE5IMG', pageNum: 5, aliases: ['fig_p5'] }],
      usedIds
    );

    expect(chunk1Resolved).toContain('data:image/png;base64,PAGE1IMG');
    expect(chunk1Resolved).not.toContain('PAGE5IMG');
    expect(chunk2Resolved).toContain('data:image/png;base64,PAGE5IMG');
    expect(chunk2Resolved).toContain('document-supplementary-figures');
  });
});

describe('ImageProcessorService - AI Beautify Image Resolution & DOM Safety', () => {
  const service = createImageProcessorService();

  it('strips self-closing slash and duplicate style/width/height/loading attributes while resolving fig_ai tokens, data-src, unquoted src, and wrapped URLs', () => {
    const html = `
      <div class="document-container">
        <figure class="document-figure">
          <img class="diagram" src="fig_ai_1" style="width: 1200px;" width="1200" height="800" loading="eager" />
          <figcaption>Hình 1</figcaption>
        </figure>
        <img src="https://example.com/assets/fig_ai_2.png" alt="Bọc URL" />
        <img src="" data-src="fig_ai_3" alt="Lazy src" />
        <img src=fig_ai_4 alt="Unquoted src">
        <img src="https://cdn.example.org/real-photo.png" alt="Real external">
      </div>
    `;

    const resolved = service.resolveImagesInHtmlFragment(html, [
      { id: 'fig_ai_1', dataUrl: 'data:image/png;base64,AAA1', aliases: ['fig_ai_1'] },
      { id: 'fig_ai_2', dataUrl: 'data:image/png;base64,AAA2', aliases: ['fig_ai_2'] },
      { id: 'fig_ai_3', dataUrl: 'data:image/png;base64,AAA3', aliases: ['fig_ai_3'] },
      { id: 'fig_ai_4', dataUrl: 'data:image/png;base64,AAA4', aliases: ['fig_ai_4'] }
    ]);

    expect(resolved).toContain('data:image/png;base64,AAA1');
    expect(resolved).toContain('data:image/png;base64,AAA2');
    expect(resolved).toContain('data:image/png;base64,AAA3');
    expect(resolved).toContain('data:image/png;base64,AAA4');
    expect(resolved).toContain('https://cdn.example.org/real-photo.png');
    expect(resolved).not.toContain('width: 1200px');
    expect(resolved).not.toContain('width="1200"');
    expect(resolved).not.toContain('loading="eager"');
    expect(resolved).not.toContain('/ loading="lazy"');
    expect(resolved).not.toContain('document-supplementary-figures');

    const doc = new DOMParser().parseFromString(resolved, 'text/html');
    const imgs = Array.from(doc.querySelectorAll('img'));
    expect(imgs.length).toBe(5);
    expect(imgs[0].getAttribute('style')).toContain('max-width: 100%');
    expect(imgs[0].className).toBe('diagram');
  });

  it('replaces standalone unresolved fig_ai tokens with schematic cards when extractedImages is empty', () => {
    const html = `<div class="document-container"><img src="fig_ai_9" alt="Sơ đồ khối"></div>`;
    const resolved = service.resolveImagesInHtmlFragment(html, []);

    expect(resolved).not.toContain('<img');
    expect(resolved).toContain('figure-schematic-card');
    expect(resolved).toContain('Sơ đồ khối');
  });

  it('preserves inline images inside <p> during paragraph segmentation and does not leave orphan </div> when upgrading editorial layout', () => {
    const rawHtml = `
      <p><img src="fig_ai_1" alt="Hình nội tuyến"><br>Câu thứ nhất giải thích biểu đồ rất rõ ràng. Câu thứ hai phân tích thêm số liệu chi tiết hơn nữa.</p>
    `;

    const firstPass = service.postProcessHtml(rawHtml, [
      { id: 'fig_ai_1', dataUrl: 'data:image/png;base64,INLINE1', aliases: ['fig_ai_1'] }
    ]);
    expect(firstPass).toContain('data:image/png;base64,INLINE1');

    const upgraded = service.upgradeHtmlEditorialLayout(firstPass, 'editorial_serif', true);
    expect(upgraded).toContain('data:image/png;base64,INLINE1');

    const containerCloseCount = (upgraded.match(/<\/div>/g) || []).length;
    const containerOpenCount = (upgraded.match(/<div\b/g) || []).length;
    expect(containerOpenCount).toBe(containerCloseCount);
  });
});


