/**
 * Utility to safely render markdown summaries to HTML with complete support for:
 * - Special characters (<, >, &, ", ', %, °, ±, ≤, ≥, etc.) without HTML corruption
 * - Mathematical inequalities (p < 0.05, n > 100)
 * - Section headers (Overview, Key Takeaways, Methodology, Conclusion, Keywords)
 * - Lists (bulleted & numbered)
 * - Inline formatting (bold, italic, code)
 */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function extractTextFromHtml(html: string): string {
  if (!html) return '';
  try {
    if (typeof DOMParser !== 'undefined') {
      const parser = new DOMParser();
      const doc = parser.parseFromString(html, 'text/html');

      const removeSelectors = ['script', 'style', 'svg', 'noscript', 'template', 'iframe', 'canvas'];
      removeSelectors.forEach(sel => {
        doc.querySelectorAll(sel).forEach(el => el.remove());
      });

      // Replace image tags with short descriptions
      doc.querySelectorAll('img').forEach(img => {
        const alt = img.getAttribute('alt') || '[Hình ảnh]';
        img.replaceWith(doc.createTextNode(` ${alt} `));
      });

      let text = doc.body.innerText || doc.body.textContent || '';
      text = text
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s*\n\s*\n+/g, '\n\n')
        .trim();
      return text;
    }
  } catch (err) {
    console.warn('DOMParser failed, falling back to regex text extraction:', err);
  }

  // Fallback
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '')
    .replace(/data:image\/[^;]+;base64,[a-zA-Z0-9+/=]+/g, '[IMAGE]')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function renderMarkdownToSafeHtml(markdown: string, isForInjectedHtml = false): string {
  if (!markdown || !markdown.trim()) return '';

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const output: string[] = [];
  
  let inBulletList = false;
  let inNumberedList = false;

  const closeLists = () => {
    if (inBulletList) {
      output.push(isForInjectedHtml 
        ? '</ul>' 
        : '</ul>');
      inBulletList = false;
    }
    if (inNumberedList) {
      output.push(isForInjectedHtml 
        ? '</ol>' 
        : '</ol>');
      inNumberedList = false;
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (!trimmed) {
      closeLists();
      continue;
    }

    // Check for Headings: #, ##, ###, ####
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      closeLists();
      const headingText = headingMatch[2].trim();

      // Detect section category for specific visual theme
      const lower = headingText.toLowerCase();
      let category = 'general';
      let icon = '📌';

      if (lower.includes('tổng quan') || lower.includes('mục tiêu') || lower.includes('overview')) {
        category = 'overview';
        icon = '📌';
      } else if (lower.includes('luận điểm') || lower.includes('phát hiện') || lower.includes('takeaway') || lower.includes('key')) {
        category = 'key';
        icon = '🔑';
      } else if (lower.includes('phương pháp') || lower.includes('kết quả') || lower.includes('method') || lower.includes('result')) {
        category = 'method';
        icon = '🔬';
      } else if (lower.includes('kết luận') || lower.includes('ứng dụng') || lower.includes('thực tiễn') || lower.includes('conclusion')) {
        category = 'conclusion';
        icon = '🚀';
      } else if (lower.includes('từ khóa') || lower.includes('thuật ngữ') || lower.includes('keyword')) {
        category = 'tags';
        icon = '🏷️';
      }

      // Format inline styles for headingText (bold, etc.)
      const safeHeadingText = formatInlineMarkdown(escapeHtml(headingText));

      if (isForInjectedHtml) {
        let headerColor = '#1e293b';
        let bgHeader = '#f1f5f9';
        let borderColor = '#64748b';

        if (category === 'overview') {
          headerColor = '#166534';
          bgHeader = '#f0fdf4';
          borderColor = '#22c55e';
        } else if (category === 'key') {
          headerColor = '#3730a3';
          bgHeader = '#eef2ff';
          borderColor = '#6366f1';
        } else if (category === 'method') {
          headerColor = '#6b21a8';
          bgHeader = '#faf5ff';
          borderColor = '#a855f7';
        } else if (category === 'conclusion') {
          headerColor = '#9a3412';
          bgHeader = '#fff7ed';
          borderColor = '#f97316';
        } else if (category === 'tags') {
          headerColor = '#334155';
          bgHeader = '#f8fafc';
          borderColor = '#64748b';
        }

        output.push(
          `<h4 style="margin: 1.5rem 0 0.6rem 0; padding: 0.6rem 0.85rem; background: ${bgHeader}; color: ${headerColor}; border-left: 4px solid ${borderColor}; border-radius: 0.5rem; font-size: 1rem; font-weight: 700; display: flex; align-items: center; gap: 0.5rem; letter-spacing: -0.01em;">` +
          `<span>${icon}</span> <span>${safeHeadingText}</span>` +
          `</h4>`
        );
      } else {
        output.push(
          `<div class="summary-section-header summary-header-${category}">` +
          `<span>${icon}</span>` +
          `<h4 class="font-bold text-sm sm:text-base">${safeHeadingText}</h4>` +
          `</div>`
        );
      }
      continue;
    }

    // Check for Bullet Lists: - item, * item
    const bulletMatch = trimmed.match(/^[-*•]\s+(.*)$/);
    if (bulletMatch) {
      if (inNumberedList) {
        output.push(isForInjectedHtml ? '</ol>' : '</ol>');
        inNumberedList = false;
      }
      if (!inBulletList) {
        output.push(isForInjectedHtml 
          ? '<ul style="margin: 0.5rem 0 1rem 1.25rem; padding: 0; list-style-type: disc;">' 
          : '<ul class="list-disc pl-5 my-2 space-y-1.5">');
        inBulletList = true;
      }
      const itemContent = formatInlineMarkdown(escapeHtml(bulletMatch[1]));
      output.push(isForInjectedHtml
        ? `<li style="margin-bottom: 0.4rem; line-height: 1.6; color: #334155;">${itemContent}</li>`
        : `<li class="text-slate-700 leading-relaxed text-sm py-0.5">${itemContent}</li>`);
      continue;
    }

    // Check for Numbered Lists: 1. item, 2. item
    const numberedMatch = trimmed.match(/^(\d+)\.\s+(.*)$/);
    if (numberedMatch) {
      if (inBulletList) {
        output.push(isForInjectedHtml ? '</ul>' : '</ul>');
        inBulletList = false;
      }
      if (!inNumberedList) {
        output.push(isForInjectedHtml 
          ? '<ol style="margin: 0.5rem 0 1rem 1.25rem; padding: 0; list-style-type: decimal;">' 
          : '<ol class="list-decimal pl-5 my-2 space-y-1.5">');
        inNumberedList = true;
      }
      const itemContent = formatInlineMarkdown(escapeHtml(numberedMatch[2]));
      output.push(isForInjectedHtml
        ? `<li style="margin-bottom: 0.4rem; line-height: 1.6; color: #334155;">${itemContent}</li>`
        : `<li class="text-slate-700 leading-relaxed text-sm py-0.5">${itemContent}</li>`);
      continue;
    }

    // Check for Blockquote: > quote
    const quoteMatch = trimmed.match(/^&gt;\s*(.*)$/) || trimmed.match(/^>\s*(.*)$/);
    if (quoteMatch) {
      closeLists();
      const quoteContent = formatInlineMarkdown(escapeHtml(quoteMatch[1]));
      output.push(isForInjectedHtml
        ? `<blockquote style="margin: 0.75rem 0; padding: 0.75rem 1rem; border-left: 3px solid #cbd5e1; background: #f8fafc; color: #475569; font-style: italic; border-radius: 0 0.5rem 0.5rem 0;">${quoteContent}</blockquote>`
        : `<blockquote class="my-2 p-3 border-l-4 border-slate-300 bg-slate-50 text-slate-600 italic rounded-r-lg">${quoteContent}</blockquote>`);
      continue;
    }

    // Regular paragraph line
    closeLists();
    const pContent = formatInlineMarkdown(escapeHtml(trimmed));
    output.push(isForInjectedHtml
      ? `<p style="margin: 0.4rem 0 0.75rem 0; line-height: 1.65; color: #334155;">${pContent}</p>`
      : `<p class="text-slate-700 text-sm leading-relaxed my-1.5">${pContent}</p>`);
  }

  closeLists();
  return output.join('\n');
}

/**
 * Parses inline markdown: bold, italic, code, tags, math notations
 * Expects input to already be HTML-escaped so characters like < and > are safe!
 */
function formatInlineMarkdown(text: string): string {
  if (!text) return '';

  return text
    // Inline code: `code`
    .replace(/`([^`]+)`/g, '<code class="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-xs text-indigo-700 font-semibold" style="padding: 0.15rem 0.35rem; background: #f1f5f9; border: 1px solid #e2e8f0; border-radius: 0.25rem; font-family: monospace; font-size: 0.85em; color: #4338ca;">$1</code>')
    // Bold: **text** or __text__
    .replace(/\*\*(.*?)\*\*/g, '<strong class="font-semibold text-slate-900" style="color: #0f172a; font-weight: 600;">$1</strong>')
    .replace(/__(.*?)__/g, '<strong class="font-semibold text-slate-900" style="color: #0f172a; font-weight: 600;">$1</strong>')
    // Italic: *text* or _text_
    .replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '<em class="italic text-slate-800" style="font-style: italic;">$1</em>')
    .replace(/(?<!_)_([^_]+)_(?!_)/g, '<em class="italic text-slate-800" style="font-style: italic;">$1</em>')
    // Highlight LaTeX / Math expressions in inline summary: \( ... \) or $ ... $
    .replace(/\\\((.*?)\\\)/g, '<span class="font-mono text-indigo-800 bg-indigo-50/70 px-1 py-0.5 rounded text-xs" style="font-family: monospace; color: #3730a3; background: #eef2ff; padding: 0.1rem 0.3rem; border-radius: 0.25rem;">$1</span>')
    .replace(/\$([^$]+)\$/g, '<span class="font-mono text-indigo-800 bg-indigo-50/70 px-1 py-0.5 rounded text-xs" style="font-family: monospace; color: #3730a3; background: #eef2ff; padding: 0.1rem 0.3rem; border-radius: 0.25rem;">$1</span>');
}
