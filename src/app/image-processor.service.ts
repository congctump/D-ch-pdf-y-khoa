import { Injectable } from '@angular/core';

export interface ExtractedImage {
  id: string;
  dataUrl: string;
}

@Injectable({
  providedIn: 'root'
})
export class ImageProcessorService {
  extractImagesFromHtml(html: string): { cleanHtml: string; extractedImages: ExtractedImage[] } {
    const extractedImages: ExtractedImage[] = [];
    
    const regex = /(?:src|href|data)=(['"])(data:image\/.*?)\1|url\((['"]?)(data:image\/.*?)\3\)/gi;
    
    const cleanHtml = html.replace(regex, (match, q1, g1, q2, g2) => {
      const dataUrl = g1 || g2;
      const id = `img_placeholder_${crypto.randomUUID()}`;
      extractedImages.push({ id, dataUrl });
      return match.replace(dataUrl, id);
    });

    return { cleanHtml, extractedImages };
  }

  extractHtml(text: string): string {
    const match = text.match(/```[a-zA-Z]*\s*([\s\S]*?)\s*```/);
    return match ? match[1] : text;
  }

  postProcessHtml(html: string, extractedImages: ExtractedImage[]): string {
    if (!html) return html;
    let processedHtml = html;

    if (extractedImages && extractedImages.length > 0) {
      const usedImageIds = new Set<string>();

      // 1. Precise and flexible replacement per extracted image
      for (let index = 0; index < extractedImages.length; index++) {
        const img = extractedImages[index];
        const num = index + 1;
        const rawId = img.id;
        const escapedId = rawId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

        // Pattern 1: Exact ID in src/href/data attribute e.g. src="img_1", src="[img_1]", src="...img_1", src="images/img_1.jpg"
        const exactSrcRegex = new RegExp(`(?:src|href|data-src)=["'](?:[^"']*[\\/_-])?\\[?${escapedId}\\]?(?:\\.[a-zA-Z0-9]+)?["']`, 'gi');
        if (exactSrcRegex.test(processedHtml)) {
          processedHtml = processedHtml.replace(exactSrcRegex, `src="${img.dataUrl}"`);
          usedImageIds.add(rawId);
        }

        // Pattern 2: Numerical variations e.g. img1, image_1, image1, fig_1, figure_1, img-1, img_01
        const paddedNum = num < 10 ? `0${num}` : `${num}`;
        const variants = [
          `img_${num}`,
          `img_${paddedNum}`,
          `img${num}`,
          `img${paddedNum}`,
          `image_${num}`,
          `image_${paddedNum}`,
          `image${num}`,
          `image${paddedNum}`,
          `fig_${num}`,
          `fig_${paddedNum}`,
          `figure_${num}`,
          `figure_${paddedNum}`,
          `fig${num}`,
          `fig${paddedNum}`,
          `img-${num}`,
          `image-${num}`
        ];

        for (const variant of variants) {
          const varRegex = new RegExp(`(?:src|href|data-src)=["'](?:[^"']*[\\/_-])?\\[?${variant}\\]?(?:\\.[a-zA-Z0-9]+)?["']`, 'gi');
          if (varRegex.test(processedHtml)) {
            processedHtml = processedHtml.replace(varRegex, `src="${img.dataUrl}"`);
            usedImageIds.add(rawId);
          }
        }

        // Pattern 3: Markdown image syntax ![alt](img_1) or ![alt](img_1.png)
        const mdRegex = new RegExp(`!\\[([^\\]]*)\\]\\(\\s*(?:[^\\)]*[\\/_-])?\\[?${escapedId}\\]?(?:\\.[a-zA-Z0-9]+)?\\s*\\)`, 'gi');
        if (mdRegex.test(processedHtml)) {
          processedHtml = processedHtml.replace(mdRegex, `<figure class="document-figure"><img src="${img.dataUrl}" alt="$1"><figcaption>$1</figcaption></figure>`);
          usedImageIds.add(rawId);
        }

        // Pattern 4: Fallback placeholder text [IMAGE: img_1] or <!-- img_1 -->
        const fallbackRegex = new RegExp(`(?:\\[IMAGE:\\s*${escapedId}\\]|<!--\\s*${escapedId}\\s*-->)`, 'gi');
        if (fallbackRegex.test(processedHtml)) {
          processedHtml = processedHtml.replace(fallbackRegex, `<figure class="document-figure"><img src="${img.dataUrl}" alt="Hình ảnh tài liệu"><figcaption>Hình ${num}: Hình ảnh từ tài liệu gốc</figcaption></figure>`);
          usedImageIds.add(rawId);
        }
      }

      // 2. Secondary pass: Any remaining <img src="img_X"> tags that might have used 0-based indexing
      for (let i = 0; i < extractedImages.length; i++) {
        const img = extractedImages[i];
        const zeroIndexPattern = new RegExp(`(?:src|href|data-src)=["']\\[?(?:img|image|fig)_?0*${i}\\]?(?:\\.[a-zA-Z0-9]+)?["']`, 'gi');
        if (zeroIndexPattern.test(processedHtml) && !usedImageIds.has(img.id)) {
          processedHtml = processedHtml.replace(zeroIndexPattern, `src="${img.dataUrl}"`);
          usedImageIds.add(img.id);
        }
      }

      // 3. 100% Image Retention Safety Net: If any image from original was missed by AI, append to ensure NO original images are lost
      const missedImages = extractedImages.filter(img => !usedImageIds.has(img.id));
      if (missedImages.length > 0) {
        const supplementarySection = `
<!-- Hình ảnh bổ sung từ tài liệu gốc được tự động bảo toàn 100% -->
<section class="supplementary-original-figures" style="margin-top: 3rem; padding-top: 2rem; border-top: 2px dashed #cbd5e1;">
  <h3 style="font-size: 1.25rem; font-weight: 700; color: #1e293b; margin-bottom: 1.25rem;">Hình ảnh từ tài liệu gốc (Bảo toàn 100%)</h3>
  <div style="display: flex; flex-direction: column; gap: 2rem;">
    ${missedImages.map(img => `
      <figure class="document-figure" style="text-align: center; margin: 1.5rem 0;">
        <img src="${img.dataUrl}" alt="Hình ảnh từ tài liệu gốc ${img.id}" style="max-width: 100%; height: auto; border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.08); display: inline-block;">
        <figcaption style="font-size: 0.95rem; color: #64748b; margin-top: 0.5rem; font-style: italic;">Hình ảnh gốc: ${img.id}</figcaption>
      </figure>
    `).join('')}
  </div>
</section>`;

        if (processedHtml.includes('</body>')) {
          processedHtml = processedHtml.replace('</body>', `${supplementarySection}\n</body>`);
        } else if (processedHtml.includes('</html>')) {
          processedHtml = processedHtml.replace('</html>', `${supplementarySection}\n</html>`);
        } else {
          processedHtml += supplementarySection;
        }
      }
    }

    return processedHtml;
  }
}
