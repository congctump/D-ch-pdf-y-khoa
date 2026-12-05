import { Injectable, inject } from '@angular/core';
import { GoogleGenAI, HarmCategory, HarmBlockThreshold, Type } from '@google/genai';
import { PdfService } from './pdf.service';
import { extractTextFromHtml } from './summary-formatter.util';
import { GlossaryEntry, OcrDetectedBlock, SemanticBlockType, TextAlignment } from './pdf-layout.types';

export interface PolishedLayoutBlockPatch {
  id: string;
  targetText: string;
  blockType?: SemanticBlockType;
  alignment?: TextAlignment;
  isBold?: boolean;
  ignore?: boolean;
}

export function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const CHUNK_SIZE = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK_SIZE)));
  }
  return btoa(parts.join(''));
}

export function decodeBase64ToUtf8(base64: string): string {
  const clean = base64.includes(',') ? base64.split(',')[1] : base64;
  const raw = atob(clean);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    bytes[i] = raw.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export function splitLargeHtmlForTranslation(
  html: string,
  maxChunkChars = 28000
): { shellPrefix: string; shellSuffix: string; chunks: string[] } | null {
  if (!html || html.length <= maxChunkChars) return null;

  const bodyOpenMatch = html.match(/<body\b[^>]*>/i);
  const bodyCloseIdx = html.toLowerCase().lastIndexOf('</body>');

  let shellPrefix = '';
  let shellSuffix = '';
  let bodyContent = html;

  if (bodyOpenMatch && bodyOpenMatch.index !== undefined && bodyCloseIdx > bodyOpenMatch.index) {
    const bodyStartEnd = bodyOpenMatch.index + bodyOpenMatch[0].length;
    shellPrefix = html.slice(0, bodyStartEnd);
    bodyContent = html.slice(bodyStartEnd, bodyCloseIdx);
    shellSuffix = html.slice(bodyCloseIdx);
  }

  // Split at safe block-level closing tag boundaries so tags aren't sliced mid-element
  const boundaryRegex = /(<\/(?:section|article|div|table|blockquote|ul|ol|p|h[1-6]|figure|header|footer|aside)\s*>)/gi;
  const tokens = bodyContent.split(boundaryRegex);
  const segments: string[] = [];
  for (let i = 0; i < tokens.length; i += 2) {
    const piece = tokens[i] + (tokens[i + 1] || '');
    if (piece.trim()) segments.push(piece);
  }

  if (segments.length <= 1) {
    // Fallback fixed-size line split
    const lines = bodyContent.split('\n');
    const chunks: string[] = [];
    let buf: string[] = [];
    let len = 0;
    for (const line of lines) {
      if (buf.length > 0 && len + line.length > maxChunkChars) {
        chunks.push(buf.join('\n'));
        buf = [];
        len = 0;
      }
      buf.push(line);
      len += line.length + 1;
    }
    if (buf.length > 0) chunks.push(buf.join('\n'));
    return chunks.length > 1 ? { shellPrefix, shellSuffix, chunks } : null;
  }

  const chunks: string[] = [];
  let current = '';
  for (const seg of segments) {
    if (current.length > 0 && current.length + seg.length > maxChunkChars) {
      chunks.push(current);
      current = '';
    }
    current += seg;
  }
  if (current.trim()) chunks.push(current);

  return chunks.length > 1 ? { shellPrefix, shellSuffix, chunks } : null;
}

@Injectable({
  providedIn: 'root'
})
export class GeminiService {
  private pdfService = inject(PdfService);

  private readonly MODEL_NAME_PRO = 'gemini-pro-latest';
  private readonly MODEL_NAME_FLASH = 'gemini-flash-latest';
  private readonly MODEL_NAME_FLASH_LITE = 'gemini-flash-lite-latest';

  private getUserApiKey(): string {
    if (typeof localStorage === 'undefined') return '';
    return (localStorage.getItem('sila_pdf_translator_user_api_key') ||
            localStorage.getItem('gemini_api_key') ||
            (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('sila_pdf_translator_user_api_key') : '') || '').trim();
  }

  private getUserBaseUrl(): string {
    if (typeof localStorage === 'undefined') return '';
    return (localStorage.getItem('sila_pdf_translator_user_base_url') ||
            (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('sila_pdf_translator_user_base_url') : '') || '').trim();
  }

  private getUserCustomModel(): string {
    if (typeof localStorage === 'undefined') return '';
    return (localStorage.getItem('sila_pdf_translator_user_custom_model') ||
            (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('sila_pdf_translator_user_custom_model') : '') || '').trim();
  }

  isOpenAiCompatibleProxy(): boolean {
    return this.isOpenAiCompatibleProxyWithArgs(this.getUserApiKey(), this.getUserBaseUrl());
  }

  isOpenAiCompatibleProxyWithArgs(apiKey: string, baseUrl: string): boolean {
    if (!baseUrl) {
      return apiKey.startsWith('sk-') && !apiKey.startsWith('AIzaSy');
    }
    const cleanUrl = baseUrl.toLowerCase().trim();
    // If explicitly googleapis.com or Google native v1beta, treat as native Gemini SDK
    if (cleanUrl.includes('googleapis.com') || cleanUrl.includes('/v1beta')) {
      return false;
    }
    return cleanUrl.includes('/v1') ||
           cleanUrl.includes('openai') ||
           cleanUrl.includes('deepseek') ||
           cleanUrl.includes('vilao.ai') ||
           cleanUrl.includes('openrouter') ||
           cleanUrl.includes('groq') ||
           cleanUrl.includes('together') ||
           cleanUrl.includes('oneapi') ||
           cleanUrl.includes('newapi') ||
           cleanUrl.includes('proxy') ||
           apiKey.startsWith('sk-');
  }

  getOpenAiEndpoint(baseUrl: string): string {
    const clean = (baseUrl || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
    if (clean.endsWith('/chat/completions')) {
      return clean;
    }
    if (clean.includes('/v1')) {
      return `${clean}/chat/completions`;
    }
    if (clean.includes('api.openai.com')) {
      return `${clean}/v1/chat/completions`;
    }
    if (clean.includes('deepseek.com')) {
      return `${clean}/chat/completions`;
    }
    return `${clean}/v1/chat/completions`;
  }

  private mapModelForGoogleNative(modelName: string): string {
    switch (modelName) {
      case 'gemini-3.6-flash-high':
      case 'gemini-3.6-flash':
      case 'gemini-flash-latest':
      case 'gemini-flash-lite-latest':
        return 'gemini-2.5-flash';
      case 'gemini-pro-latest':
        return 'gemini-2.5-pro';
      default:
        return modelName || 'gemini-2.5-flash';
    }
  }

  private mapModelForOpenAiProxy(modelName: string): string {
    const customModel = this.getUserCustomModel();
    if (customModel) return customModel;

    const baseUrl = this.getUserBaseUrl().toLowerCase();
    if (baseUrl.includes('deepseek')) {
      return 'deepseek-chat';
    }
    if (baseUrl.includes('openai.com')) {
      return 'gpt-4o-mini';
    }
    if (baseUrl.includes('openrouter')) {
      return 'google/gemini-2.5-flash';
    }

    switch (modelName) {
      case 'gemini-3.6-flash-high':
        return 'gemini-3.6-flash-high';
      case 'gemini-3.6-flash':
        return 'gemini-3.6-flash';
      case 'gemini-flash-latest':
      case 'gemini-flash-lite-latest':
        return 'gemini-3.6-flash-high';
      case 'gemini-pro-latest':
        return 'gemini-2.5-pro';
      default:
        return modelName || 'gemini-3.6-flash-high';
    }
  }

  private getAiInstance(): GoogleGenAI {
    const userKey = this.getUserApiKey();
    if (userKey) {
      const userBaseUrl = this.getUserBaseUrl();
      const options: { apiKey: string; httpOptions?: { baseUrl?: string; apiVersion?: string } } = { 
         apiKey: userKey
      };
      if (userBaseUrl) {
        const cleanUrl = userBaseUrl.trim().replace(/\/+$/, '');
        const isVersioned = /\/v[0-9]+(beta|alpha)?$/i.test(cleanUrl);
        options.httpOptions = {
          baseUrl: cleanUrl,
          ...(isVersioned ? { apiVersion: '' } : {})
        };
      }
      return new GoogleGenAI(options);
    }
    throw new Error('Vui lòng thiết lập "API Key cá nhân" trong phần "Nhập API Key" (nằm ngay dưới logo) để sử dụng ứng dụng.');
  }

  async countTokens(fileData: string, mimeType: string): Promise<number> {
    if (this.isOpenAiCompatibleProxy()) {
      if (mimeType === 'text/html') {
        return Math.max(1, Math.ceil(fileData.length / 3.5));
      }
      const rawBytes = (fileData.length * 3) / 4;
      return Math.max(1, Math.ceil(rawBytes / 4));
    }

    try {
      const ai = this.getAiInstance();
      const contentParts = mimeType === 'text/html' ? [{ text: fileData }] : [{
        inlineData: {
          data: fileData,
          mimeType: mimeType
        }
      }];
      
      const result = await ai.models.countTokens({
        model: 'gemini-flash-lite-latest',
        contents: [
          { parts: contentParts as unknown as Record<string, unknown>[] }
        ]
      });
      return result.totalTokens || 0;
    } catch {
      if (mimeType === 'text/html') {
        return Math.max(1, Math.ceil(fileData.length / 3.5));
      }
      const rawBytes = (fileData.length * 3) / 4;
      return Math.max(1, Math.ceil(rawBytes / 4));
    }
  }

  private extractTextFromResponse(response: { candidates?: { finishReason?: string }[]; text?: string }): string {
    const candidate = response.candidates?.[0];
    if (candidate?.finishReason) {
      const reason = candidate.finishReason;
      if (reason === 'RECITATION') {
        throw new Error('Google Gemini từ chối xử lý file này do chính sách bản quyền (Recitation). Vui lòng sử dụng chế độ Dịch 1 giai đoạn.');
      } else if (reason === 'SAFETY') {
        throw new Error('Tài liệu bị từ chối do vi phạm chính sách an toàn của Google (Safety).');
      }
    }

    const text = response.text;
    if (!text) {
      throw new Error('Gemini không trả về kết quả (có thể do lỗi hệ thống hoặc bộ lọc). Vui lòng thử lại.');
    }

    return text;
  }

  async testConnection(
    apiKey: string,
    baseUrl = '',
    customModel = ''
  ): Promise<{ success: boolean; message: string }> {
    const key = apiKey.trim();
    const url = baseUrl.trim();
    const model = customModel.trim();
    if (!key) {
      return { success: false, message: 'Vui lòng nhập API Key để kiểm tra.' };
    }

    const isOpenAi = this.isOpenAiCompatibleProxyWithArgs(key, url);

    if (isOpenAi) {
      const targetUrl = this.getOpenAiEndpoint(url || (key.startsWith('sk-') && url.includes('deepseek') ? 'https://api.deepseek.com/v1' : 'https://api.openai.com/v1'));
      const targetModel = model || (targetUrl.includes('deepseek') ? 'deepseek-chat' : 'gpt-4o-mini');
      const isReasoner = targetModel.includes('reasoner') || targetModel.startsWith('o1') || targetModel.startsWith('o3');

      try {
        const startTime = Date.now();
        const testPayload: Record<string, unknown> = {
          model: targetModel,
          messages: [{ role: 'user', content: 'Ping. Trả lời đúng từ "OK".' }]
        };

        if (isReasoner) {
          testPayload['max_completion_tokens'] = 30;
        } else {
          testPayload['max_tokens'] = 30;
          testPayload['temperature'] = 0.1;
        }

        const response = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${key}`
          },
          body: JSON.stringify(testPayload)
        });

        const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);

        if (!response.ok) {
          const errText = await response.text();
          let msg = `HTTP ${response.status} (${response.statusText})`;
          try {
            const parsed = JSON.parse(errText);
            if (parsed.error?.message) msg = parsed.error.message;
            else if (parsed.message) msg = parsed.message;
          } catch {
            if (errText) msg += ` - ${errText.substring(0, 120)}`;
          }
          return { success: false, message: `Lỗi kết nối [${targetModel}]: ${msg}` };
        }

        const data = await response.json();
        const reply = data.choices?.[0]?.message?.content || data.choices?.[0]?.message?.reasoning_content || 'OK';
        
        let providerName = 'OpenAI-Compatible';
        if (targetUrl.includes('deepseek')) providerName = 'DeepSeek AI';
        else if (targetUrl.includes('openai.com')) providerName = 'ChatGPT (OpenAI)';
        else if (targetUrl.includes('vilao.ai')) providerName = 'Vilao.ai';

        return {
          success: true,
          message: `Kết nối ${providerName} thành công (${elapsed}s) [Mô hình: ${targetModel}]. Phản hồi: "${typeof reply === 'string' ? reply.trim().substring(0, 40) : 'OK'}"`
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          success: false,
          message: `Không thể kết nối đến Endpoint (${targetUrl}): ${msg}. Vui lòng kiểm tra lại URL Endpoint và đảm bảo kết nối mạng ổn định.`
        };
      }
    } else {
      // Google Gemini native SDK
      try {
        const startTime = Date.now();
        const options: { apiKey: string; httpOptions?: { baseUrl?: string; apiVersion?: string } } = { apiKey: key };
        if (url) {
          const cleanUrl = url.trim().replace(/\/+$/, '');
          const isVersioned = /\/v[0-9]+(beta|alpha)?$/i.test(cleanUrl);
          options.httpOptions = {
            baseUrl: cleanUrl,
            ...(isVersioned ? { apiVersion: '' } : {})
          };
        }
        const ai = new GoogleGenAI(options);
        const result = await ai.models.countTokens({
          model: 'gemini-flash-lite-latest',
          contents: [{ parts: [{ text: 'Hello Gemini' }] }]
        });
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
        return {
          success: true,
          message: `Kết nối thành công tới Google Gemini API (${elapsed}s)! (Tokens: ${result.totalTokens || 0})`
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          success: false,
          message: `Lỗi kết nối Google Gemini API: ${msg}`
        };
      }
    }
  }

  private isHtmlIncomplete(html: string): boolean {
    if (!html || html.length < 50) return false;
    const trimmed = html.trim();
    if (/<[a-z!/][^>]*$/i.test(trimmed)) {
      return true;
    }
    const hasHtmlOpen = /<html/i.test(trimmed) || /<!DOCTYPE/i.test(trimmed) || /<body/i.test(trimmed);
    const hasHtmlClose = /<\/html\s*>/i.test(trimmed) || /<\/body\s*>/i.test(trimmed);
    if (hasHtmlOpen && !hasHtmlClose) {
      return true;
    }
    return false;
  }

  private mergeContinuationHtml(existingHtml: string, continuationChunk: string): string {
    if (!continuationChunk) return existingHtml;
    let chunk = continuationChunk.trim();

    // Strip wrapping markdown code blocks if any
    const codeBlockMatch = chunk.match(/^```(?:html|xml)?\s*\n?([\s\S]*?)(?:\n?```)?$/i);
    if (codeBlockMatch && codeBlockMatch[1]) {
      chunk = codeBlockMatch[1].trim();
    } else {
      const innerMatch = chunk.match(/```(?:html|xml)?\s*\n?([\s\S]*?)(?:\n?```|$)/i);
      if (innerMatch && innerMatch[1]) {
        chunk = innerMatch[1].trim();
      }
    }

    // If chunk mistakenly repeated <!DOCTYPE html> ... <body>, strip up to <body>
    const bodyMatch = chunk.match(/<body[^>]*>([\s\S]*)/i);
    if (bodyMatch && bodyMatch[1]) {
      chunk = bodyMatch[1].trim();
    }

    // Strip premature </body></html> from existingHtml if present
    const base = existingHtml
      .replace(/<\/body\s*>[\s\S]*<\/html\s*>/gi, '')
      .replace(/<\/html\s*>/gi, '')
      .replace(/<\/body\s*>/gi, '')
      .trimEnd();

    return `${base}\n${chunk}`;
  }

  private async callOpenAiChatProxy(
    systemInstruction: string,
    userContents: { type: string; text?: string; image_url?: { url: string } }[],
    modelName: string,
    onProgress?: (msg: string) => void
  ): Promise<string> {
    const apiKey = this.getUserApiKey();
    const baseUrl = this.getUserBaseUrl();
    if (!apiKey) {
      throw new Error('Chưa cấu hình API Key. Vui lòng nhấn vào "Nhập API Key" để cấu hình.');
    }

    const targetUrl = this.getOpenAiEndpoint(baseUrl || (apiKey.startsWith('sk-') && (baseUrl || '').includes('deepseek') ? 'https://api.deepseek.com/v1' : 'https://api.openai.com/v1'));
    const targetModel = this.mapModelForOpenAiProxy(modelName);
    const isReasoner = targetModel.includes('reasoner') || targetModel.startsWith('o1') || targetModel.startsWith('o3');

    // Format content cleanly: If userContents has no images, provide simple string to guarantee compatibility with all proxies
    const hasImages = userContents.some(c => c.type === 'image_url');
    const formattedUserContent: unknown = hasImages
      ? userContents
      : userContents.map(c => c.text || '').join('\n\n');

    const messages: { role: string; content: unknown }[] = [
      { role: 'system', content: systemInstruction },
      { role: 'user', content: formattedUserContent }
    ];

    let accumulatedText = '';
    const maxRounds = 8;

    for (let round = 1; round <= maxRounds; round++) {
      if (round > 1 && onProgress) {
        onProgress(`Đang tự động viết tiếp phần còn lại của tài liệu (Đợt ${round})...`);
      }

      const payload: Record<string, unknown> = {
        model: targetModel,
        messages: messages
      };

      if (isReasoner) {
        payload['max_completion_tokens'] = 16384;
      } else {
        payload['max_tokens'] = 16384;
        payload['temperature'] = 0.2;
      }

      let response: Response;
      try {
        response = await fetch(targetUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`
          },
          body: JSON.stringify(payload)
        });
      } catch (netErr: unknown) {
        const msg = netErr instanceof Error ? netErr.message : String(netErr);
        throw new Error(
          `Không thể kết nối đến Endpoint Proxy (${targetUrl}).\n` +
          `Chi tiết lỗi: ${msg}.\n\n` +
          `Nguyên nhân phổ biến:\n` +
          `1. Sai URL Endpoint (vui lòng kiểm tra lại trong phần 'Nhập API Key').\n` +
          `2. Máy chủ Proxy chặn kết nối trình duyệt do thiếu cấu hình CORS (Access-Control-Allow-Origin).\n` +
          `3. Tường lửa mạng / tiện ích chặn kết nối tới tên miền Proxy này.\n` +
          `4. Dung lượng nội dung vượt quá giới hạn của máy chủ Proxy.`
        );
      }

      if (!response.ok) {
        const errText = await response.text();
        let errMsg = `HTTP ${response.status} (${response.statusText})`;
        try {
          const parsed = JSON.parse(errText);
          if (parsed.error?.message) {
            errMsg = parsed.error.message;
          } else if (parsed.error) {
            errMsg = typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error);
          } else if (parsed.message) {
            errMsg = parsed.message;
          }
        } catch {
          if (errText) errMsg += ` - ${errText.substring(0, 200)}`;
        }

        if (response.status === 401) {
          throw new Error(`Proxy Lỗi [${targetModel}]: API Key không hợp lệ hoặc đã hết hạn (HTTP 401).`);
        } else if (response.status === 404) {
          throw new Error(`Proxy Lỗi [${targetModel}]: Không tìm thấy endpoint hoặc mô hình '${targetModel}' (HTTP 404).`);
        } else if (response.status === 429) {
          throw new Error(`Proxy Lỗi [${targetModel}]: Bị giới hạn tốc độ / Hết hạn ngạch tài khoản (HTTP 429).`);
        }
        throw new Error(`Proxy Lỗi [${targetModel}]: ${errMsg}`);
      }

      const data = await response.json();
      const choice = data.choices?.[0];
      const text = choice?.message?.content || choice?.text;
      const reasoning = choice?.message?.reasoning_content;
      const chunkText = text || reasoning;
      if (!chunkText && round === 1) {
        throw new Error('Proxy không trả về nội dung bản dịch.');
      }

      const chunkString = typeof chunkText === 'string' ? chunkText : JSON.stringify(chunkText || '');

      if (round === 1) {
        accumulatedText = chunkString;
      } else {
        accumulatedText = this.mergeContinuationHtml(accumulatedText, chunkString);
      }

      const finishReason = choice?.finish_reason;
      const isTruncated = finishReason === 'length' || finishReason === 'max_tokens' || this.isHtmlIncomplete(accumulatedText);

      if (!isTruncated || round === maxRounds) {
        break;
      }

      const snippetTail = chunkString.slice(-80).replace(/\n/g, ' ');
      messages.push({ role: 'assistant', content: chunkString });
      messages.push({
        role: 'user',
        content: `Bản dịch HTML ở trên bị dừng giữa chừng do chạm giới hạn token (vị trí dừng: "...${snippetTail}..."). Hãy viết tiếp trực tiếp chính xác từ vị trí này cho đến hết toàn bộ tài liệu gốc và kết thúc bằng thẻ </body></html> hoàn chỉnh. Giữ nguyên chuẩn trình bày đẹp đồng nhất từ đầu: giữ cấu trúc 2 cột (.grid-2col), bảng (.table-wrapper), hộp điểm nhấn (.callout-box), màu sắc & in đậm tiêu đề, và chèn đầy đủ các thẻ <figure class="document-figure"><img src="ID_ẢNH">...</figure> còn lại đúng vị trí. TUYỆT ĐỐI KHÔNG lặp lại phần đã viết ở trên, KHÔNG lặp lại <!DOCTYPE html> hay <head>.`
      });
    }

    return accumulatedText;
  }

  async translate(
    fileData: string,
    mimeType: string,
    prompt: string,
    systemInstruction: string,
    useGoogleSearch = false,
    modelName = 'gemini-3.6-flash-high',
    images: {id: string, dataUrl: string}[] = [],
    onProgress?: (msg: string) => void
  ): Promise<string> {
    const cleanFileData = fileData.includes(',') ? fileData.split(',')[1] : fileData;

    // Route to OpenAI-compatible Proxy if applicable
    if (this.isOpenAiCompatibleProxy()) {
      const userContents: { type: string; text?: string; image_url?: { url: string } }[] = [];
      
      if (mimeType === 'text/html' || mimeType.includes('text')) {
        let textContent = cleanFileData;
        try {
          const raw = atob(cleanFileData);
          textContent = new TextDecoder('utf-8').decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
        } catch {
          textContent = cleanFileData;
        }
        userContents.push({ type: 'text', text: `[TÀI LIỆU CẦN DỊCH]:\n\n${textContent}` });
      } else if (mimeType === 'application/pdf') {
        // For PDF with OpenAI proxy: Extract text content from PDF to prevent invalid data:application/pdf in image_url
        let extractedPdfText = '';
        try {
          const binaryStr = atob(cleanFileData);
          const bytes = new Uint8Array(binaryStr.length);
          for (let i = 0; i < binaryStr.length; i++) {
            bytes[i] = binaryStr.charCodeAt(i);
          }
          extractedPdfText = await this.pdfService.extractTextFromPdfBuffer(bytes.buffer);
        } catch (e) {
          console.warn('Lỗi trích xuất PDF cho proxy:', e);
        }

        if (extractedPdfText.trim()) {
          userContents.push({
            type: 'text',
            text: `[NỘI DUNG VĂN BẢN TRÍCH XUẤT TỪ TÀI LIỆU PDF GỐC]:\n\n${extractedPdfText}`
          });
        } else {
          userContents.push({
            type: 'text',
            text: `[TÀI LIỆU PDF]: Đã được tải lên để dịch sang tiếng Việt hoàn chỉnh.`
          });
        }
      } else if (mimeType.startsWith('image/')) {
        // Real image
        userContents.push({
          type: 'image_url',
          image_url: { url: `data:${mimeType};base64,${cleanFileData}` }
        });
      }

      if (images && images.length > 0) {
        const imgList = images.map((img, i) => {
          const pageStr = (img as { pageNum?: number }).pageNum ? ` (Trang ${(img as { pageNum?: number }).pageNum})` : '';
          const aliases = (img as { aliases?: string[] }).aliases;
          const aliasStr = aliases && aliases.length > 0 ? ` [Bí danh: ${aliases.slice(0, 3).join(', ')}]` : '';
          return `   - Ảnh ${i + 1}: ID = "${img.id}"${pageStr}${aliasStr}`;
        }).join('\n');

        userContents.push({
          type: 'text',
          text: `[BẮT BUỘC BẢO TOÀN 100% HÌNH ẢNH & SƠ ĐỒ]:
Tài liệu gốc có ${images.length} hình ảnh/sơ đồ được trích xuất:
${imgList}

QUY TẮC BẮT BUỘC:
1. Bạn BẮT BUỘC phải giữ lại 100% tất cả các hình ảnh này và chèn vào đúng vị trí ngữ cảnh trong mã HTML kết quả bằng cấu trúc:
   <figure class="document-figure"><img src="ID_ẢNH" alt="Mô tả chi tiết bằng tiếng Việt"><figcaption><span class="fig-badge">Hình X</span> [Chú thích dịch sang tiếng Việt]</figcaption></figure>
2. TUYỆT ĐỐI KHÔNG ĐƯỢC BỎ SÓT BẤT KỲ ẢNH NÀO. Thuộc tính src BẮT BUỘC phải là chính xác ID của ảnh.
3. Nếu sơ đồ phức tạp có nhiều nhánh con (như Hình 3 gồm 3a, 3b, 3c, 3d...), hãy chèn hình ảnh tương ứng và dịch đầy đủ chú thích cho tất cả các nhánh con trong <figcaption>.
4. Bảo toàn cấu trúc bố cục gốc: Giữ nguyên các phần 2 cột (.grid-2col), bảng biểu (.table-wrapper), hộp thông tin / thẻ tóm tắt (.callout-box / .info-card) tương tự tài liệu gốc.`
        });
      }

      userContents.push({ type: 'text', text: prompt });

      return this.callOpenAiChatProxy(systemInstruction, userContents, modelName, onProgress);
    }

    // Default Google Gemini Native SDK
    const ai = this.getAiInstance();
    const actualModel = this.mapModelForGoogleNative(modelName);
    const config: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: systemInstruction }] },
      maxOutputTokens: 65536,
      safetySettings: [
        { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
        { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
        { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
        { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE }
      ]
    };
    
    if (useGoogleSearch) {
      config['tools'] = [{ googleSearch: {} }];
    }

    const parts: Record<string, unknown>[] = [];
    let uploadedFileName: string | null = null;
    const LARGE_INLINE_BASE64_THRESHOLD = 18 * 1024 * 1024;

    if (cleanFileData.length > LARGE_INLINE_BASE64_THRESHOLD) {
      try {
        if (onProgress) {
          onProgress('Đang tải phân đoạn dung lượng lớn lên máy chủ Gemini...');
        }
        const rawBin = atob(cleanFileData);
        const byteArr = new Uint8Array(rawBin.length);
        for (let i = 0; i < rawBin.length; i++) {
          byteArr[i] = rawBin.charCodeAt(i);
        }
        const blob = new Blob([byteArr], { type: mimeType });
        const uploaded = await ai.files.upload({
          file: blob,
          config: { mimeType }
        });
        uploadedFileName = uploaded.name || null;
        parts.push({
          fileData: {
            fileUri: uploaded.uri,
            mimeType: uploaded.mimeType || mimeType
          }
        });
      } catch (uploadErr) {
        console.warn('Không thể dùng Files API, chuyển sang inlineData:', uploadErr);
        parts.push({
          inlineData: {
            data: cleanFileData,
            mimeType: mimeType
          }
        });
      }
    } else {
      parts.push({
        inlineData: {
          data: cleanFileData,
          mimeType: mimeType
        }
      });
    }

    if (images && images.length > 0) {
      const imgList = images.map((img, i) => {
        const pageStr = (img as { pageNum?: number }).pageNum ? ` (Trang ${(img as { pageNum?: number }).pageNum})` : '';
        const aliases = (img as { aliases?: string[] }).aliases;
        const aliasStr = aliases && aliases.length > 0 ? ` [Bí danh: ${aliases.slice(0, 3).join(', ')}]` : '';
        return `   - Ảnh ${i + 1}: ID = "${img.id}"${pageStr}${aliasStr}`;
      }).join('\n');

      parts.push({
        text: `[BẮT BUỘC BẢO TOÀN 100% HÌNH ẢNH & SƠ ĐỒ]:
Tài liệu gốc có ${images.length} hình ảnh/sơ đồ được trích xuất:
${imgList}

QUY TẮC BẮT BUỘC:
1. Bạn BẮT BUỘC phải chèn ĐẦY ĐỦ TẤT CẢ ${images.length} hình ảnh trên vào đúng vị trí ngữ cảnh tương ứng trong mã HTML dịch bằng thẻ:
   <figure class="document-figure">
     <img src="ID_ẢNH" alt="Mô tả chi tiết bằng tiếng Việt">
     <figcaption><span class="fig-badge">Hình X</span> [Chú thích dịch sang tiếng Việt]</figcaption>
   </figure>
2. TUYỆT ĐỐI KHÔNG ĐƯỢC BỎ SÓT BẤT KỲ ẢNH NÀO. Thuộc tính src BẮT BUỘC phải là chính xác ID của ảnh (ví dụ: src="${images[0]?.id || 'fig_1'}").
3. Nếu sơ đồ phức tạp có nhiều nhánh con (như Hình 3 gồm 3a, 3b, 3c, 3d...), hãy chèn hình ảnh tương ứng và giải thích chi tiết toàn bộ các phân mục a, b, c, d trong <figcaption>.
4. Bảo toàn bố cục thị giác: Nếu tài liệu gốc có bài báo 2 cột, bảng so sánh, hộp thông tin/thẻ tóm tắt, hãy tái tạo bằng CSS Grid (.grid-2col) / Flexbox để bản dịch tiếng Việt có cấu trúc trực quan đẹp và chuẩn mực như tài liệu gốc.`
      });
    }

    parts.push({ text: prompt });

    let accumulatedText = '';
    const maxRounds = 8;
    const chatContents: { role: string; parts: Record<string, unknown>[] }[] = [
      { role: 'user', parts: parts }
    ];

    try {
      for (let round = 1; round <= maxRounds; round++) {
        if (round > 1 && onProgress) {
          onProgress(`Đang tự động viết tiếp phần còn lại của tài liệu (Đợt ${round})...`);
        }

        try {
          const response = await ai.models.generateContent({
            model: actualModel,
            contents: chatContents as unknown as Parameters<typeof ai.models.generateContent>[0]['contents'],
            config
          });

          const candidate = response.candidates?.[0];
          if (candidate?.finishReason) {
            const reason = candidate.finishReason;
            if (reason === 'RECITATION') {
              throw new Error('Google Gemini từ chối xử lý file này do chính sách bản quyền (Recitation). Vui lòng sử dụng chế độ Dịch 1 giai đoạn.');
            } else if (reason === 'SAFETY') {
              throw new Error('Tài liệu bị từ chối do vi phạm chính sách an toàn của Google (Safety).');
            }
          }

          const chunkText = response.text || '';
          if (!chunkText && round === 1) {
            throw new Error('Gemini không trả về kết quả (có thể do lỗi hệ thống hoặc bộ lọc). Vui lòng thử lại.');
          }

          if (round === 1) {
            accumulatedText = chunkText;
          } else {
            accumulatedText = this.mergeContinuationHtml(accumulatedText, chunkText);
          }

          const finishReason = candidate?.finishReason;
          const isTruncated = finishReason === 'MAX_TOKENS' || this.isHtmlIncomplete(accumulatedText);

          if (!isTruncated || round === maxRounds) {
            break;
          }

          const snippetTail = chunkText.slice(-80).replace(/\n/g, ' ');
          chatContents.push({ role: 'model', parts: [{ text: chunkText }] });
          chatContents.push({
            role: 'user',
            parts: [{
              text: `Bản dịch HTML ở trên bị dừng giữa chừng do chạm giới hạn token (vị trí dừng: "...${snippetTail}..."). Hãy viết tiếp trực tiếp chính xác từ vị trí này cho đến hết toàn bộ tài liệu gốc và đóng đầy đủ </body></html>. Giữ nguyên chuẩn trình bày đẹp đồng nhất như phần đầu: giữ cấu trúc 2 cột (.grid-2col), bảng Booktabs (.table-wrapper), hộp điểm nhấn (.callout-box), màu sắc & in đậm cho tiêu đề, và chèn đầy đủ các thẻ <figure class="document-figure"><img src="ID_ẢNH">...</figure> còn lại đúng vị trí. TUYỆT ĐỐI KHÔNG bỏ sót hay tóm tắt bất kỳ trang/đoạn nào ở giữa hoặc cuối, KHÔNG lặp lại phần đã viết ở trên, KHÔNG lặp lại <!DOCTYPE html> hay <head>.`
            }]
          });
        } catch (e: unknown) {
          if (round === 1) {
            if (e instanceof Error) throw new Error(e.message);
            throw new Error('Lỗi không xác định khi dịch tài liệu');
          } else {
            console.warn('Lỗi ở vòng tiếp tục:', e);
            break;
          }
        }
      }
    } finally {
      if (uploadedFileName) {
        try {
          await ai.files.delete({ name: uploadedFileName });
        } catch {
          // ignore cleanup failure
        }
      }
    }

    return accumulatedText;
  }

  async translateHtml(
    htmlContent: string,
    prompt: string,
    systemInstruction: string,
    useGoogleSearch = false,
    modelName = 'gemini-3.6-flash-high',
    images: {id: string, dataUrl: string}[] = [],
    onProgress?: (msg: string) => void
  ): Promise<string> {
    const cleanHtmlContent = htmlContent.includes(',') ? htmlContent.split(',')[1] : htmlContent;

    let decodedHtml = cleanHtmlContent;
    try {
      decodedHtml = decodeBase64ToUtf8(cleanHtmlContent);
    } catch {
      decodedHtml = cleanHtmlContent;
    }

    // Automatically split large HTML documents (> 36K chars) into balanced structural chunks
    const splitPlan = splitLargeHtmlForTranslation(decodedHtml, 28000);
    if (splitPlan && splitPlan.chunks.length > 1) {
      const translatedChunks: string[] = [];
      for (let idx = 0; idx < splitPlan.chunks.length; idx++) {
        const chunkHtml = splitPlan.chunks[idx];
        if (onProgress) {
          onProgress(`Đang dịch tài liệu HTML dung lượng lớn (Phần ${idx + 1}/${splitPlan.chunks.length})...`);
        }
        const chunkIds = images.filter(img => chunkHtml.includes(img.id)).map(img => img.id);
        const chunkPrompt = `${prompt}

[PHẦN ${idx + 1}/${splitPlan.chunks.length} CỦA TÀI LIỆU HTML LỚN]:
- Chỉ trả về mã HTML phần nội dung đã dịch của đoạn này (giữ nguyên mọi thẻ cấu trúc, class, bảng biểu, màu tiêu đề và thẻ <img src="..."> với ID: ${chunkIds.join(', ') || 'giữ nguyên'}).
- TUYỆT ĐỐI KHÔNG xuất <!DOCTYPE html>, <html>, <head> hay <body>.`;

        const chunkOut = await this.translateSingleHtmlPayload(
          encodeUtf8ToBase64(chunkHtml),
          chunkHtml,
          chunkPrompt,
          systemInstruction,
          useGoogleSearch,
          modelName,
          images.filter(img => chunkIds.includes(img.id)),
          onProgress
        );
        const stripped = chunkOut
          .replace(/^```(?:html|xml)?\s*\n?/i, '')
          .replace(/\n?```\s*$/i, '')
          .replace(/<!DOCTYPE[^>]*>/gi, '')
          .replace(/<\/?html[^>]*>/gi, '')
          .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
          .replace(/<\/?body[^>]*>/gi, '')
          .trim();
        translatedChunks.push(stripped);
      }
      const bodyJoined = translatedChunks.join('\n');
      return splitPlan.shellPrefix
        ? `${splitPlan.shellPrefix}\n${bodyJoined}\n${splitPlan.shellSuffix}`
        : bodyJoined;
    }

    return this.translateSingleHtmlPayload(
      cleanHtmlContent,
      decodedHtml,
      prompt,
      systemInstruction,
      useGoogleSearch,
      modelName,
      images,
      onProgress
    );
  }

  private async translateSingleHtmlPayload(
    base64HtmlContent: string,
    decodedHtml: string,
    prompt: string,
    systemInstruction: string,
    useGoogleSearch = false,
    modelName = 'gemini-3.6-flash-high',
    images: {id: string, dataUrl: string}[] = [],
    onProgress?: (msg: string) => void
  ): Promise<string> {
    // Route to OpenAI-compatible Proxy if applicable
    if (this.isOpenAiCompatibleProxy()) {
      const userContents: { type: string; text?: string; image_url?: { url: string } }[] = [];
      userContents.push({ type: 'text', text: `[TÀI LIỆU HTML CẦN DỊCH]:\n\n${decodedHtml}` });

      if (images && images.length > 0) {
        const ids = images.map(img => img.id).join(', ');
        userContents.push({
          type: 'text',
          text: `Tài liệu HTML này chứa các hình ảnh có ID sau: [${ids}]. Nhiệm vụ của bạn là giữ nguyên các thẻ <img> và thuộc tính src tương ứng của chúng trong mã HTML kết quả.`
        });
      }

      userContents.push({ type: 'text', text: prompt });

      return this.callOpenAiChatProxy(systemInstruction, userContents, modelName, onProgress);
    }

    // Default Google Gemini Native SDK
    const ai = this.getAiInstance();
    const actualModel = this.mapModelForGoogleNative(modelName);
    const config: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: systemInstruction }] },
      maxOutputTokens: 65536,
      safetySettings: [
        { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
        { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
        { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
        { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE }
      ]
    };
    if (useGoogleSearch) {
      config['tools'] = [{ googleSearch: {} }];
    }

    const parts: Record<string, unknown>[] = [];
    parts.push({
      inlineData: {
        data: base64HtmlContent,
        mimeType: 'text/html'
      }
    });

    if (images && images.length > 0) {
      const ids = images.map(img => img.id).join(', ');
      parts.push({ text: `Tài liệu HTML này chứa các hình ảnh có ID sau: [${ids}]. Nhiệm vụ của bạn là giữ nguyên các thẻ <img> và thuộc tính src tương ứng của chúng trong mã HTML kết quả.` });
    }

    parts.push({ text: prompt });

    let accumulatedText = '';
    const maxRounds = 8;
    const chatContents: { role: string; parts: Record<string, unknown>[] }[] = [
      { role: 'user', parts: parts }
    ];

    for (let round = 1; round <= maxRounds; round++) {
      if (round > 1 && onProgress) {
        onProgress(`Đang tự động viết tiếp phần còn lại của tài liệu (Đợt ${round})...`);
      }

      try {
        const response = await ai.models.generateContent({
          model: actualModel,
          contents: chatContents as unknown as Parameters<typeof ai.models.generateContent>[0]['contents'],
          config
        });

        const candidate = response.candidates?.[0];
        if (candidate?.finishReason) {
          const reason = candidate.finishReason;
          if (reason === 'RECITATION') {
            throw new Error('Google Gemini từ chối xử lý file này do chính sách bản quyền (Recitation). Vui lòng sử dụng chế độ Dịch 1 giai đoạn.');
          } else if (reason === 'SAFETY') {
            throw new Error('Tài liệu bị từ chối do vi phạm chính sách an toàn của Google (Safety).');
          }
        }

        const chunkText = response.text || '';
        if (!chunkText && round === 1) {
          throw new Error('Gemini không trả về kết quả (có thể do lỗi hệ thống hoặc bộ lọc). Vui lòng thử lại.');
        }

        if (round === 1) {
          accumulatedText = chunkText;
        } else {
          accumulatedText = this.mergeContinuationHtml(accumulatedText, chunkText);
        }

        const finishReason = candidate?.finishReason;
        const isTruncated = finishReason === 'MAX_TOKENS' || this.isHtmlIncomplete(accumulatedText);

        if (!isTruncated || round === maxRounds) {
          break;
        }

        const snippetTail = chunkText.slice(-80).replace(/\n/g, ' ');
        chatContents.push({ role: 'model', parts: [{ text: chunkText }] });
        chatContents.push({
          role: 'user',
          parts: [{
            text: `Bản dịch HTML ở trên bị dừng giữa chừng do chạm giới hạn token (vị trí dừng: "...${snippetTail}..."). Hãy viết tiếp trực tiếp chính xác từ vị trí này cho đến hết toàn bộ tài liệu gốc và đóng đầy đủ </body></html>. Giữ nguyên bố cục 2 cột, bảng biểu, màu sắc & in đậm tiêu đề và các thẻ <img> gốc. TUYỆT ĐỐI KHÔNG lặp lại phần đã viết ở trên, KHÔNG lặp lại <!DOCTYPE html> hay <head>.`
          }]
        });
      } catch (e: unknown) {
        if (round === 1) {
          if (e instanceof Error) throw new Error(e.message);
          throw new Error('Lỗi khi dịch HTML');
        } else {
          console.warn('Lỗi ở vòng tiếp tục:', e);
          break;
        }
      }
    }

    return accumulatedText;
  }

  private buildEditorialLayoutSystemInstruction(isChunkedFragment: boolean): string {
    const scopeRule = isChunkedFragment
      ? `- ĐÂY LÀ MỘT PHÂN ĐOẠN TRANG CỦA TÀI LIỆU LỚN: Chỉ trả về mã HTML phân đoạn sạch (giữ cấu trúc <header class="pdf-doc-header"> nếu có ở đầu và bọc mỗi trang/phần trong <section class="pdf-page-section">...</section>). TUYỆT ĐỐI KHÔNG xuất <!DOCTYPE html>, <html>, <head>, <body>, <style> hay <script>.`
      : `- Chỉ trả về mã HTML nội dung sạch (bên trong vùng chứa tài liệu: bắt đầu bằng <header class="pdf-doc-header">...</header> và <main class="pdf-doc-main">...</main> hoặc các <section>). TUYỆT ĐỐI KHÔNG xuất <style> hay <script>, không thêm lời giải thích ngoài mã HTML.`;

    return `Bạn là Giám đốc Nghệ thuật Xuất bản & Chuyên gia Thiết kế Bố cục HTML Học thuật / Y Khoa cao cấp.
Nhiệm vụ: Nhận mã HTML thô trích xuất từ PDF đã dịch và TÁI CẤU TRÚC LẠI toàn bộ bố cục thành HTML biên tập xuất sắc — ĐẸP MẮT NHẤT, THOÁNG ĐÃNG, PHÂN CẤP RÕ RÀNG VÀ DỄ ĐỌC TỐI ĐA — nhưng KHÔNG làm mất bất kỳ nội dung hay hình ảnh nào.

QUY TẮC BẮT BUỘC:
1. TRUNG THỰC NỘI DUNG 100% (ZERO OMISSION):
   - Giữ ĐẦY ĐỦ 100% nội dung văn bản, số liệu thống kê, p-value, CI, đơn vị đo, công thức toán/hóa học, tên tác giả và tài liệu tham khảo. TUYỆT ĐỐI KHÔNG tóm tắt, rút gọn hay bỏ sót đoạn nào.
   - Giữ nguyên **màu sắc gốc của tiêu đề** nếu có thuộc tính \`style="color: ..."\` (ví dụ: \`style="color: #0284c7; font-weight: 700;"\`), giữ đúng \`<strong>\` và \`<em>\`.
2. BẢO TOÀN 100% HÌNH ẢNH, SƠ ĐỒ & CHÚ THÍCH:
   - Giữ nguyên mọi \`<img src="fig_ai_X" ...>\` (hình ảnh, biểu đồ, sơ đồ, lưu đồ) có mặt trong đầu vào với ĐÚNG giá trị \`src="fig_ai_X"\` (không sửa đổi tên token, không bỏ sót bất kỳ hình/sơ đồ nào).
   - Đặt ảnh ngay đúng vị trí ngữ cảnh trong \`<figure class="document-figure"><img src="fig_ai_X" alt="..."><figcaption><span class="fig-badge">Hình X</span> [Giữ nguyên đầy đủ chú thích gốc]</figcaption></figure>\`. TUYỆT ĐỐI KHÔNG xóa hoặc rút gọn \`<figcaption>\` của Hình / Sơ đồ / Biểu đồ.
3. TỔ CHỨC BỐ CỤC RÕ RÀNG & ĐẲNG CẤP XUẤT BẢN:
   - **Phần đầu trang (\`<header class="pdf-doc-header">\`)**: Gom metadata gọn (nguồn, ngày tháng, chuyên mục, số trang) vào \`<div class="pdf-doc-meta-line">...</div>\`, tiêu đề chính vào \`<h1>\`, và phần dẫn / danh sách tác giả ngay sau đó vào \`<p class="pdf-lead-deck">...</p>\`.
   - **Thẻ Tóm tắt & Điểm nhấn (Smart Cards)**: Tự động nhận diện và bọc gọn gàng:
     + Tóm tắt / Abstract -> \`<div class="abstract-box">...</div>\`
     + Điểm cốt lõi / Key Points / Findings / Ý nghĩa lâm sàng / Khuyến nghị chính -> \`<div class="key-takeaways">...</div>\` hoặc \`<div class="info-card">...</div>\`
     + Lưu ý / Cảnh báo / Chống chỉ định -> \`<div class="callout-box warning">...</div>\` (hoặc \`.callout-box\`)
     + Giữ nguyên các banner có màu nền riêng (\`.pdf-callout-banner\`) và thẻ nhãn (\`.pdf-badge-card\`) nếu phù hợp.
   - **Phân cấp tiêu đề & Tách đoạn mạch lạc**: Nâng cấp các tiêu đề mục đang bị viết như đoạn \`<p><strong>...</strong></p>\` thành \`<h2>\` / \`<h3>\` (giữ màu sắc nếu có). Nối các dòng bị ngắt ngang giữa câu do PDF trích xuất lỗi; tách các khối văn xuôi dài quá 4 câu thành nhiều \`<p>\` ngắn gọn (2–4 câu/đoạn) để mắt dễ quét.
   - **Bố cục 2 cột thoáng rõ**: Với các khối song song, hộp so sánh, hoặc vùng 2 cột có cấu trúc cân đối (\`.pdf-editorial-2col\` / \`.grid-2col\`), trình bày bằng \`<div class="pdf-editorial-2col"><div class="pdf-col">...</div><div class="pdf-col">...</div></div>\` để 2 cột tách biệt thoáng rộng. Nếu phát hiện đoạn văn xuôi dài bị chia cột PDF rời rạc gây khó đọc theo thứ tự, hãy hợp nhất về luồng 1 cột mượt mà theo đúng thứ tự đọc tự nhiên.
   - **Bảng biểu Booktabs, Chú thích bảng & Danh sách**: Giữ NGUYÊN 100% tất cả \`<table>\` và \`.pdf-table-caption\` ("Bảng X" / "Table X") trong đầu vào; tuyệt đối không biến \`<table>\` thành văn bản rời hay làm mất hàng/cột. Chuyển dữ liệu bảng bị rời thành \`<div class="table-wrapper"><table><thead><tr><th>...</th></tr></thead><tbody><tr><td>...</td></tr></tbody></table></div>\`. Chuyển các dòng liệt kê gạch đầu dòng / đánh số thành \`<ul>\` hoặc \`<ol>\` chuẩn.
   - **Tài liệu tham khảo**: Đặt trong \`<section class="bibliography-specialized" data-layout-role="bibliography-section"><h2 class="bibliography-heading">Tài liệu tham khảo</h2><p class="bibliography-entry">...</p></section>\`, giữ nguyên DOI, PMID, URL.
   - Loại bỏ mảnh rác lặp lại của header/footer trang PDF (như dòng "Downloaded from..." hay số trang đứng lẻ loi) nếu sót.
4. ĐỊNH DẠNG ĐẦU RA:
   ${scopeRule}`;
  }

  private async runAiHtmlLayoutBatch(
    systemInstruction: string,
    prompt: string,
    modelName: string,
    onProgress?: (msg: string) => void
  ): Promise<string> {
    if (this.isOpenAiCompatibleProxy()) {
      return this.callOpenAiChatProxy(
        systemInstruction,
        [{ type: 'text', text: prompt }],
        modelName,
        onProgress
      );
    }

    const ai = this.getAiInstance();
    const actualModel = this.mapModelForGoogleNative(modelName);
    const config: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: systemInstruction }] },
      maxOutputTokens: 65536,
      temperature: 0.2,
      safetySettings: [
        { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
        { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
        { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
        { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE }
      ]
    };

    let accumulatedText = '';
    const maxRounds = 6;
    const chatContents: { role: string; parts: Record<string, unknown>[] }[] = [
      { role: 'user', parts: [{ text: prompt }] }
    ];

    for (let round = 1; round <= maxRounds; round++) {
      if (round > 1 && onProgress) {
        onProgress(`AI đang viết tiếp phần bố cục còn lại (Đợt ${round})...`);
      }

      const response = await this.withTransientRetry(async () =>
        ai.models.generateContent({
          model: actualModel,
          contents: chatContents as unknown as Parameters<typeof ai.models.generateContent>[0]['contents'],
          config
        })
      );

      const candidate = response.candidates?.[0];
      if (candidate?.finishReason === 'SAFETY') {
        throw new Error('Tài liệu bị từ chối do bộ lọc an toàn của Google (Safety).');
      }

      const chunkText = response.text || '';
      if (!chunkText && round === 1) {
        throw new Error('AI không trả về bố cục HTML mới. Vui lòng thử lại.');
      }

      if (round === 1) {
        accumulatedText = chunkText;
      } else {
        accumulatedText = this.mergeContinuationHtml(accumulatedText, chunkText);
      }

      const finishReason = candidate?.finishReason;
      const isTruncated = finishReason === 'MAX_TOKENS' || this.isHtmlIncomplete(accumulatedText);
      if (!isTruncated || round === maxRounds) {
        break;
      }

      const snippetTail = chunkText.slice(-80).replace(/\n/g, ' ');
      chatContents.push({ role: 'model', parts: [{ text: chunkText }] });
      chatContents.push({
        role: 'user',
        parts: [{
          text: `Đoạn HTML bố cục lại ở trên bị dừng giữa chừng do chạm giới hạn token (vị trí dừng: "...${snippetTail}..."). Hãy viết tiếp chính xác từ vị trí đó cho đến hết phần HTML đầu vào. KHÔNG lặp lại phần đã viết.`
        }]
      });
    }

    return accumulatedText;
  }

  async beautifyHtmlLayoutWithAi(
    cleanBodyHtml: string,
    pageSectionChunks: string[],
    tokenizedImageIds: string[],
    docTitle: string,
    modelName = 'gemini-3.6-flash-high',
    onProgress?: (msg: string) => void
  ): Promise<string> {
    if (!cleanBodyHtml.trim()) {
      throw new Error('Không có nội dung HTML để AI bố cục lại.');
    }

    const extractBatchImageIds = (segment: string): string[] => {
      const found = new Set<string>();
      const regex = /\bfig_ai_\d+\b/gi;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(segment)) !== null) {
        found.add(m[0].toLowerCase());
      }
      return Array.from(found);
    };

    const findSingleFigureByToken = (html: string, id: string): string | null => {
      const figures = html.match(/<figure\b[^>]*>(?:(?!<figure\b)[\s\S])*?<\/figure>/gi) || [];
      const tokenRegex = new RegExp(`\\b${id}\\b`, 'i');
      return figures.find(fig => tokenRegex.test(fig)) || null;
    };

    const hasActualImgForToken = (html: string, id: string): boolean => {
      const imgSrcRegex = new RegExp(`<img\\b[^>]*\\bsrc\\s*=\\s*(?:["']${id}["']|${id}(?=[\\s/>]))[^>]*>`, 'i');
      return imgSrcRegex.test(html);
    };

    const normalizeAiImageTokens = (chunkOut: string, expectedIds: string[]): string => {
      let normalized = chunkOut;
      const expectedSet = new Set(expectedIds.map(id => id.toLowerCase()));

      // 1. Convert Markdown image tokens ![alt](fig_ai_N)
      normalized = normalized.replace(
        /!\[([^\]]*)\]\(\s*[^)]*?\b(fig_ai_\d+)\b[^)]*\)/gi,
        (_m, altText: string, token: string) => {
          const cleanToken = token.toLowerCase();
          const safeAlt = (altText || 'Hình minh họa').replace(/"/g, '&quot;').trim();
          return `<figure class="document-figure"><img src="${cleanToken}" alt="${safeAlt}"><figcaption><span class="fig-badge">Hình ảnh</span> ${safeAlt}</figcaption></figure>`;
        }
      );

      // 2. Convert bracket / brace / comment placeholders like [IMAGE: fig_ai_N], [fig_ai_N], {{IMAGE: fig_ai_N}}, <!-- IMAGE: fig_ai_N -->
      normalized = normalized.replace(
        /(?:\[(?:(?:IMAGE|HÌNH|HÌNH ẢNH|SƠ ĐỒ|BIỂU ĐỒ|FIGURE|FIG)\s*:\s*)?(fig_ai_\d+)\s*\]|\{\{(?:(?:IMAGE|FIGURE)\s*:\s*)?(fig_ai_\d+)\s*\}\}|<!--\s*(?:(?:IMAGE|FIGURE)\s*:\s*)?(fig_ai_\d+)\s*-->)/gi,
        (_m, g1?: string, g2?: string, g3?: string) => {
          const cleanToken = (g1 || g2 || g3 || '').toLowerCase();
          if (!cleanToken) return _m;
          return `<figure class="document-figure"><img src="${cleanToken}" alt="Hình minh họa"><figcaption><span class="fig-badge">Hình minh họa</span> Hình ảnh từ tài liệu gốc.</figcaption></figure>`;
        }
      );

      // 3. Normalize <img> attributes: unwrap URL-wrapped fig_ai_N, promote data-src -> src, remap generic fig_N -> fig_ai_N
      normalized = normalized.replace(/<img\b([^>]*?)>/gi, (fullTag, rawAttrs: string) => {
        const srcMatch = rawAttrs.match(/\bsrc\s*=\s*(?:(["'])([\s\S]*?)\1|([^\s"'=<>`]+))/i);
        const dataSrcMatch = rawAttrs.match(/\bdata-src\s*=\s*(?:(["'])([\s\S]*?)\1|([^\s"'=<>`]+))/i);
        const rawSrc = (srcMatch ? (srcMatch[2] ?? srcMatch[3] ?? '') : '').trim();
        const rawDataSrc = (dataSrcMatch ? (dataSrcMatch[2] ?? dataSrcMatch[3] ?? '') : '').trim();
        const candidate = (!rawSrc || rawSrc === '#' || rawSrc === 'about:blank') ? rawDataSrc : rawSrc;
        if (!candidate) return fullTag;

        let resolvedToken: string | null = null;
        const directTokenMatch = candidate.match(/\b(fig_ai_\d+)\b/i);
        if (directTokenMatch) {
          resolvedToken = directTokenMatch[1].toLowerCase();
        } else {
          const genericMatch = candidate.match(/(?:^|[\\/])(?:fig|figure|img|image|hinh)[_-]?(\d+)(?:\.[a-z]+)?$/i);
          if (genericMatch) {
            const mapped = `fig_ai_${genericMatch[1]}`;
            if (expectedSet.has(mapped) && !hasActualImgForToken(normalized, mapped)) {
              resolvedToken = mapped;
            }
          }
        }

        if (!resolvedToken) return fullTag;

        const cleanedAttrs = rawAttrs
          .replace(/\/\s*$/g, '')
          .replace(/\b(?:src|data-src)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi, '')
          .replace(/\s{2,}/g, ' ')
          .trim();

        return `<img${cleanedAttrs ? ' ' + cleanedAttrs : ''} src="${resolvedToken}">`;
      });

      return normalized;
    };

    const extractStyleContract = (htmlSample: string): string => {
      const colorMatches = Array.from(
        new Set(
          (htmlSample.match(/<h[1-3]\b[^>]*style=["'][^"']*color:\s*(#[0-9a-f]{3,6})/gi) || [])
            .map(s => s.match(/color:\s*(#[0-9a-f]{3,6})/i)?.[1]?.toLowerCase())
            .filter((c): c is string => Boolean(c))
        )
      ).slice(0, 5);
      const notes: string[] = [
        'Thống nhất phong cách trình bày đồng đều từ trang đầu đến trang cuối: tiêu đề phân cấp <h2>/<h3> rõ nét (giữ đúng font-weight đậm), đoạn văn tách mạch lạc 2-4 câu, bảng dùng .table-wrapper, hộp tóm tắt/lưu ý dùng .abstract-box/.callout-box/.key-takeaways, khối 2 cột cân đối dùng .pdf-editorial-2col.'
      ];
      if (colorMatches.length > 0) {
        notes.push(`Bảo toàn đồng nhất các mã màu tiêu đề gốc: ${colorMatches.join(', ')}.`);
      }
      return `\n[QUY ƯỚC THẨM MỸ & ĐỒNG BỘ TOÀN TÀI LIỆU]:\n- ${notes.join('\n- ')}`;
    };

    const stripCodeFences = (raw: string): string => {
      let cleaned = raw.trim();
      const match = cleaned.match(/^```(?:html|xml)?\s*\n?([\s\S]*?)(?:\n?```)?$/i);
      if (match?.[1]) {
        cleaned = match[1].trim();
      } else {
        const inner = cleaned.match(/```(?:html|xml)?\s*\n?([\s\S]*?)(?:\n?```|$)/i);
        if (inner?.[1]) {
          cleaned = inner[1].trim();
        }
      }
      return cleaned.replace(/^```(?:html|xml)?\s*\n?|\n?```$/gi, '').trim();
    };

    const stripBatchWrapperArtifacts = (chunkOut: string, isSubsequentBatch: boolean): string => {
      let cleaned = chunkOut
        .replace(/<!DOCTYPE[^>]*>/gi, '')
        .replace(/<\/?html[^>]*>/gi, '')
        .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
        .replace(/<\/?body[^>]*>/gi, '')
        .trim();
      if (isSubsequentBatch) {
        cleaned = cleaned.replace(/<header\b[^>]*class=["'][^"']*pdf-doc-header[^"']*["'][^>]*>[\s\S]*?<\/header>/gi, '').trim();
      }
      return cleaned;
    };

    const restoreDroppedBatchFigures = (chunkOut: string, sourceBatchHtml: string, expectedIds: string[]): string => {
      let updated = normalizeAiImageTokens(chunkOut, expectedIds);
      if (expectedIds.length > 0) {
        const recoveredFigures: string[] = [];
        for (const id of expectedIds) {
          const matchedSrcFig = findSingleFigureByToken(sourceBatchHtml, id);
          if (!hasActualImgForToken(updated, id)) {
            if (matchedSrcFig) {
              recoveredFigures.push(matchedSrcFig);
            } else {
              recoveredFigures.push(`<figure class="document-figure"><img src="${id}" alt="Hình minh họa"><figcaption><span class="fig-badge">Hình minh họa</span> Hình ảnh từ phần tài liệu này.</figcaption></figure>`);
            }
          } else if (matchedSrcFig) {
            // If AI kept <img> inside <figure> but accidentally dropped <figcaption>, restore original <figcaption>
            const srcCaptionMatch = matchedSrcFig.match(/<figcaption\b[^>]*>[\s\S]*?<\/figcaption>/i);
            const outFig = findSingleFigureByToken(updated, id);
            if (srcCaptionMatch?.[0] && outFig && !/<figcaption\b/i.test(outFig)) {
              const patchedFig = outFig.replace(/<\/figure>/i, `\n  ${srcCaptionMatch[0]}\n</figure>`);
              updated = updated.replace(outFig, patchedFig);
            }
          }
        }
        if (recoveredFigures.length > 0) {
          updated = `${updated}\n${recoveredFigures.join('\n')}`;
        }
      }

      // Guard against AI inadvertently dropping a <table> from the source batch
      const srcTables = sourceBatchHtml.match(/(?:<div\b[^>]*class=["'][^"']*table-wrapper[^"']*["'][^>]*>[\s\S]*?<\/table>\s*<\/div>|<table\b[^>]*>[\s\S]*?<\/table>)/gi) || [];
      const outTableCount = (updated.match(/<table\b/gi) || []).length;
      if (srcTables.length > outTableCount) {
        const missingTables: string[] = [];
        for (const tbl of srcTables) {
          const firstCellText = (tbl.match(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/i)?.[1] || '')
            .replace(/<[^>]+>/g, '')
            .trim();
          if (firstCellText.length >= 3 && !updated.includes(firstCellText)) {
            missingTables.push(tbl.includes('table-wrapper') ? tbl : `<div class="table-wrapper">${tbl}</div>`);
          }
        }
        if (missingTables.length > 0) {
          updated = `${updated}\n${missingTables.join('\n')}`;
        }
      }

      return updated;
    };

    const baseStyleContract = extractStyleContract(cleanBodyHtml);
    const SINGLE_PASS_LIMIT = 22000;
    if (cleanBodyHtml.length <= SINGLE_PASS_LIMIT || pageSectionChunks.length <= 1) {
      if (onProgress) {
        onProgress('AI đang phân tích & tái cấu trúc bố cục HTML đẹp và rõ ràng nhất...');
      }
      const imgListNote = tokenizedImageIds.length > 0
        ? `\n\n[DANH SÁCH TOKEN ẢNH BẮT BUỘC GIỮ NGUYÊN 100%]: ${tokenizedImageIds.join(', ')}`
        : '';
      const prompt = `Tiêu đề tài liệu: "${docTitle}"${baseStyleContract}${imgListNote}

Hãy tái cấu trúc và trình bày lại toàn bộ mã HTML dưới đây thành bố cục xuất bản thật đẹp mắt, ngay hàng thẳng lối, rõ ràng, giữ nguyên 100% nội dung, bảng biểu, chú thích, sơ đồ, màu tiêu đề và các token ảnh \`fig_ai_X\`:

${cleanBodyHtml}`;

      const raw = await this.runAiHtmlLayoutBatch(
        this.buildEditorialLayoutSystemInstruction(false),
        prompt,
        modelName,
        onProgress
      );
      const cleanedSingle = stripBatchWrapperArtifacts(stripCodeFences(raw), false);
      return restoreDroppedBatchFigures(cleanedSingle, cleanBodyHtml, tokenizedImageIds);
    }

    // Group page sections into balanced batches so long PDFs never truncate or lose paragraphs
    const BATCH_CHAR_LIMIT = 15500;
    const batches: string[] = [];
    let currentBatchParts: string[] = [];
    let currentLen = 0;

    for (const chunk of pageSectionChunks) {
      if (currentBatchParts.length > 0 && currentLen + chunk.length > BATCH_CHAR_LIMIT) {
        batches.push(currentBatchParts.join('\n'));
        currentBatchParts = [];
        currentLen = 0;
      }
      currentBatchParts.push(chunk);
      currentLen += chunk.length;
    }
    if (currentBatchParts.length > 0) {
      batches.push(currentBatchParts.join('\n'));
    }

    const assembledChunks: string[] = [];
    const sysInstruction = this.buildEditorialLayoutSystemInstruction(true);
    let activeStyleContract = baseStyleContract;

    for (let i = 0; i < batches.length; i++) {
      const batchHtml = batches[i];
      const batchImgIds = extractBatchImageIds(batchHtml);
      if (onProgress) {
        onProgress(`AI đang tái cấu trúc bố cục rõ đẹp đồng nhất (Phần ${i + 1}/${batches.length})...`);
      }

      const imgNote = batchImgIds.length > 0
        ? `\n[TOKEN ẢNH PHẦN NÀY BẮT BUỘC GIỮ NGUYÊN 100%]: ${batchImgIds.join(', ')}`
        : '';
      const headerContextNote = i === 0
        ? 'Đây là PHẦN ĐẦU của tài liệu: hãy tạo <header class="pdf-doc-header"> thật nổi bật, rõ ràng (meta line + <h1> + lead deck nếu có) cùng các <section> nội dung bên dưới.'
        : `Đây là PHẦN TIẾP THEO (${i + 1}/${batches.length}) của tài liệu "${docTitle}": TUYỆT ĐỐI KHÔNG tạo lại <header class="pdf-doc-header"> hoặc <h1> tiêu đề chính; hãy trình bày sạch các <section class="pdf-page-section"> tiếp nối với chất lượng thẩm mỹ, bảng biểu và cột căn thẳng đồng nhất như Phần 1.`;

      const prompt = `${headerContextNote}${activeStyleContract}${imgNote}

Mã HTML cần tái cấu trúc (Phần ${i + 1}/${batches.length}):

${batchHtml}`;

      const rawChunk = await this.runAiHtmlLayoutBatch(sysInstruction, prompt, modelName, onProgress);
      let cleanChunk = stripBatchWrapperArtifacts(stripCodeFences(rawChunk), i > 0);
      cleanChunk = restoreDroppedBatchFigures(cleanChunk, batchHtml, batchImgIds);
      assembledChunks.push(cleanChunk);

      if (i === 0) {
        activeStyleContract = extractStyleContract(cleanChunk) || baseStyleContract;
      }
    }

    return restoreDroppedBatchFigures(assembledChunks.join('\n'), cleanBodyHtml, tokenizedImageIds);
  }

  async translateSearchQuery(query: string): Promise<string> {
    const systemInstruction = `Bạn là một AI chuyên dịch truy vấn tìm kiếm (search queries) từ tiếng Việt sang Tiếng Anh. Nhiệm vụ DUY NHẤT của bạn là trả về MỘT (1) truy vấn tìm kiếm tiếng Anh hiệu quả nhất, dựa trên đánh giá của bạn về ý định (search intent) và cách tìm kiếm phổ biến nhất trong tiếng Anh.

QUY TẮC BẮT BUỘC TUÂN THỦ:
1.  **CHỈ MỘT KẾT QUẢ:** Luôn luôn và chỉ luôn trả về DUY NHẤT MỘT chuỗi văn bản là bản dịch truy vấn tốt nhất. KHÔNG được đưa ra nhiều lựa chọn.
2.  **CHỈ VĂN BẢN THUẦN TÚY:** Kết quả trả về CHỈ BAO GỒM văn bản tiếng Anh đã dịch. TUYỆT ĐỐI KHÔNG thêm bất kỳ lời chào, lời giải thích, ghi chú, dấu ngoặc kép bao quanh, định dạng markdown, hoặc bất kỳ ký tự/từ ngữ nào khác ngoài chính truy vấn đã dịch.
3.  **ƯU TIÊN HIỆU QUẢ TÌM KIẾM HỌC THUẬT:** Mục tiêu là tạo ra truy vấn mà các nhà nghiên cứu, sinh viên thực sự sẽ gõ vào máy tìm kiếm tài liệu khoa học (như Google Scholar). Ưu tiên thuật ngữ chuyên ngành (academic terminology), danh từ cốt lõi, và các từ khóa nghiên cứu phổ biến (ví dụ: impact of, efficacy, meta-analysis, case study, literature review, characteristics, v.v.). Tránh các từ giao tiếp thông thường.
4.  **ĐỘ CHÍNH XÁC VỀ Ý ĐỊNH:** Nắm bắt chính xác nhất ý định đằng sau truy vấn gốc tiếng Việt. Nếu mơ hồ, hãy chọn cách diễn giải phổ biến hoặc khả năng cao nhất.
5.  **ĐỊNH DẠNG ĐẦU RA:** Đảm bảo đầu ra là một chuỗi văn bản thuần túy (plain text string) duy nhất, sẵn sàng để sao chép và dán trực tiếp vào thanh tìm kiếm.`;

    const prompt = `Provide the single best English search query translation for the following Vietnamese query. Output ONLY the raw English text, nothing else: ${query}`;

    if (this.isOpenAiCompatibleProxy()) {
      return this.callOpenAiChatProxy(systemInstruction, [{ type: 'text', text: prompt }], 'gemini-flash-lite-latest');
    }

    const ai = this.getAiInstance();
    try {
      const response = await ai.models.generateContent({
        model: this.MODEL_NAME_FLASH_LITE,
        contents: [
          { parts: [{ text: prompt }] }
        ],
        config: {
          systemInstruction: { parts: [{ text: systemInstruction }] },
          safetySettings: [
            { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
            { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
            { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
            { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE }
          ]
        }
      });

      return (response.text || '').trim();
    } catch (e: unknown) {
      if (e instanceof Error) {
        throw new Error(e.message);
      }
      throw new Error('Lỗi khi dịch từ khóa');
    }
  }

  async generateTranslationSummary(
    htmlContent: string,
    modelName = 'gemini-3.6-flash-high',
    onProgress?: (msg: string) => void
  ): Promise<string> {
    if (onProgress) {
      onProgress('Đang phân tích và tạo bản tóm tắt nội dung tài liệu...');
    }

    // Safely extract plain text from HTML preserving all Unicode characters, mathematical symbols, and formulas
    let cleanText = extractTextFromHtml(htmlContent);

    // Limit to reasonable character count (~35,000 characters) for fast, focused summarization
    if (cleanText.length > 35000) {
      cleanText = cleanText.substring(0, 35000) + '\n...[Nội dung tiếp tục]...';
    }

    const systemInstruction = `Bạn là một chuyên gia nghiên cứu và biên tập học thuật cao cấp. Nhiệm vụ của bạn là đọc nội dung văn bản đã được dịch dưới đây và tạo ra một BẢN TÓM TẮT NỘI DUNG (Executive Academic Summary) chuẩn mực, sâu sắc, cô đọng bằng Tiếng Việt.

Bản tóm tắt PHẢI có cấu trúc rõ ràng với các mục sau:

### 📌 1. Tổng quan & Mục tiêu chính
(Tóm lược ngắn gọn 2-3 câu về bối cảnh, đề tài nghiên cứu, vấn đề cần giải quyết hoặc mục đích chính của tài liệu)

### 🔑 2. Các luận điểm & Phát hiện then chốt (Key Takeaways)
(Gạch đầu dòng từ 3 đến 6 điểm cốt lõi, phát hiện, kết quả hoặc luận điểm quan trọng nhất được trình bày trong tài liệu)

### 🔬 3. Phương pháp luận & Kết quả cốt lõi
(Tóm tắt cách tiếp cận, phương pháp nghiên cứu/kỹ thuật, dữ liệu thực nghiệm hoặc kết quả định lượng/định tính tiêu biểu)

### 🚀 4. Kết luận & Giá trị ứng dụng thực tiễn
(Ý nghĩa của tài liệu đối với lĩnh vực, bài học rút ra, hoặc tiềm năng ứng dụng cụ thể trong thực tế)

### 🏷️ 5. Từ khóa chuyên ngành then chốt
(Danh sách 5-8 thuật ngữ hoặc khái niệm quan trọng nhất xuất hiện trong bài)

QUY TẮC BẢO TOÀN KÝ TỰ ĐẶC BIỆT & CÔNG THỨC:
- Bảo toàn 100% các ký tự đặc biệt, dấu câu, ký hiệu toán học (như +, -, ±, ×, ÷, ≤, ≥, ≈, ≠, <, >, =, %, ‰), công thức hóa học (H₂O, CO₂...), ký hiệu vật lý/đơn vị (°C, μm, Ω, nm, kDa, mg/kg...) và ký tự Hy Lạp (α, β, γ, δ, θ, λ, μ, σ, ω...).
- Tuyệt đối không làm mất hoặc cắt cụt các dấu so sánh và khoảng thống kê (ví dụ: p < 0.05, n > 100, CI 95% [1.2 - 3.4], R² = 0.98).
- Giữ nguyên vẹn tiếng Việt có dấu chuẩn Unicode chính tả, không dùng ký tự mã hóa html thô hay escape kỳ lạ (như &amp;, &lt;, &gt;, \\u0026).

YÊU CẦU ĐỊNH DẠNG:
- Trả về định dạng Markdown chuẩn, rõ ràng, dễ đọc.
- Văn phong học thuật, gãy gọn, khách quan, chuẩn xác.
- TUYỆT ĐỐI KHÔNG thêm lời chào hay câu mở đầu/kết thúc xã giao ngoài bản tóm tắt.`;

    const prompt = `Hãy đọc và tạo bản tóm tắt học thuật hoàn chỉnh cho tài liệu sau:\n\n${cleanText}`;

    if (this.isOpenAiCompatibleProxy()) {
      return this.callOpenAiChatProxy(
        systemInstruction,
        [{ type: 'text', text: prompt }],
        modelName,
        onProgress
      );
    }

    const ai = this.getAiInstance();
    const actualModel = this.mapModelForGoogleNative(modelName);

    try {
      const response = await ai.models.generateContent({
        model: actualModel,
        contents: [
          { parts: [{ text: prompt }] }
        ],
        config: {
          systemInstruction: { parts: [{ text: systemInstruction }] },
          maxOutputTokens: 4096,
          safetySettings: [
            { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
            { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
            { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
            { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE }
          ]
        }
      });

      return (response.text || '').trim();
    } catch (e: unknown) {
      console.warn('Lỗi khi tạo tóm tắt nội dung tự động:', e);
      if (e instanceof Error) throw new Error(e.message);
      throw new Error('Lỗi khi tạo tóm tắt tài liệu');
    }
  }

  private extractJsonArrayString(raw: string): string {
    const cleaned = raw
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const startIdx = cleaned.indexOf('[');
    const endIdx = cleaned.lastIndexOf(']');
    if (startIdx !== -1 && endIdx > startIdx) {
      return cleaned.substring(startIdx, endIdx + 1);
    }
    return cleaned;
  }

  buildLockedGlossaryPrompt(glossary: GlossaryEntry[]): string {
    const locked = glossary.filter(g => g.locked);
    if (!locked.length) return '';
    const lines = locked.map(g =>
      `- "${g.termEn}" => ${g.keepEnglish ? `GIỮ NGUYÊN "${g.termEn}"` : `"${g.termVi}"`} [${g.category}]`
    ).join('\n');
    return `\n\n[BẢNG THUẬT NGỮ Y KHOA & KHOA HỌC ĐÃ KHÓA — BẮT BUỘC DÙNG ĐỒNG BỘ 100%]:\n${lines}\n(Ưu tiên chuẩn thuật ngữ Bộ Y tế, Từ điển Y Dược học Việt Nam, WHO, ICD-10/11 và giữ nhất quán tuyệt đối trong toàn bộ văn bản, bảng biểu và chú thích hình ảnh.)`;
  }

  async generateGlossaryForLayoutPdf(
    sampleText: string,
    modelName = 'gemini-3.6-flash-high',
    domainProfile: 'medical_science' | 'general' = 'medical_science'
  ): Promise<GlossaryEntry[]> {
    const truncated = sampleText.length > 24000 ? sampleText.substring(0, 24000) : sampleText;
    const domainGuidance = domainProfile === 'medical_science'
      ? `Chuyên sâu Y Khoa, Dược học, Sinh y & Khoa học (áp dụng chuẩn Bộ Y tế Việt Nam, Từ điển Y Dược học Việt Nam, WHO, ICD-10/11):
- Ưu tiên nhận diện bệnh lý, triệu chứng, giải phẫu, dược lý, chỉ số lâm sàng, phương pháp nghiên cứu (ví dụ: Myocardial infarction -> Nhồi máu cơ tim, Metastasis -> Di căn, Pharmacokinetics -> Dược động học, Randomized controlled trial -> Thử nghiệm lâm sàng ngẫu nhiên có đối chứng, Differential diagnosis -> Chẩn đoán phân biệt).
- Với ký hiệu/viết tắt Y Khoa & Khoa học chuẩn quốc tế (như MRI, CT, ECG, ICU, HbA1c, eGFR, SpO2, RCT, DNA, RNA, PCR, WHO, CI 95%) hoặc tên riêng/thông số chuẩn, quyết định rõ keepEnglish: true nếu nên giữ nguyên tiếng Anh kèm ngữ cảnh, hoặc đặt chuẩn Việt hóa thống nhất.`
      : `Nhận diện thuật ngữ chuyên ngành, nhãn kỹ thuật, tên riêng hoặc từ viết tắt quan trọng (KPIs, API, LLM, Individual tasks, Team workflows...).`;

    const systemInstruction = `Bạn là chuyên gia biên tập và thuật ngữ Y Khoa, Khoa học & Học thuật song ngữ Anh - Việt.
Nhiệm vụ: Trích xuất từ 12 đến 28 thuật ngữ cốt lõi, cụm từ chuyên ngành, nhãn kỹ thuật/lâm sàng, tên riêng hoặc từ viết tắt quan trọng từ tài liệu nguồn để lập Bảng Thuật Ngữ Khóa Cứng (Glossary) trước khi dịch & dàn trang.
Quy tắc:
${domainGuidance}
- Trả về MỘT mảng JSON hợp lệ theo schema: [{ "termEn": string, "termVi": string, "keepEnglish": boolean, "category": string, "notes": string }].
- Chỉ trả về JSON array, không giải thích thêm.`;

    const prompt = `Hãy phân tích nội dung trích xuất từ PDF nguồn sau và tạo bảng thuật ngữ khóa chuẩn xác:\n\n${truncated}`;

    let rawResponse = '';
    if (this.isOpenAiCompatibleProxy()) {
      rawResponse = await this.callOpenAiChatProxy(
        systemInstruction,
        [{ type: 'text', text: prompt }],
        modelName
      );
    } else {
      const ai = this.getAiInstance();
      const actualModel = this.mapModelForGoogleNative(modelName);
      const response = await ai.models.generateContent({
        model: actualModel,
        contents: [{ parts: [{ text: prompt }] }],
        config: {
          systemInstruction: { parts: [{ text: systemInstruction }] },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                termEn: { type: Type.STRING },
                termVi: { type: Type.STRING },
                keepEnglish: { type: Type.BOOLEAN },
                category: { type: Type.STRING },
                notes: { type: Type.STRING }
              },
              required: ['termEn', 'termVi', 'keepEnglish', 'category', 'notes']
            }
          },
          safetySettings: [
            { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
            { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
            { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
            { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE }
          ]
        }
      });
      rawResponse = response.text || '[]';
    }

    try {
      const parsed = JSON.parse(this.extractJsonArrayString(rawResponse)) as {
        termEn?: string;
        termVi?: string;
        keepEnglish?: boolean;
        category?: string;
        notes?: string;
      }[];
      return parsed
        .filter(item => item && item.termEn)
        .map((item, idx) => ({
          id: `term_${idx + 1}_${Date.now()}`,
          termEn: String(item.termEn || '').trim(),
          termVi: String(item.termVi || item.termEn || '').trim(),
          keepEnglish: Boolean(item.keepEnglish),
          locked: true,
          category: String(item.category || 'Y Khoa / Khoa học').trim(),
          notes: String(item.notes || '').trim()
        }));
    } catch (err) {
      console.warn('Không thể parse JSON glossary:', err);
      return [];
    }
  }

  isLikelyUntranslatedEnglishProse(
    sourceText: string,
    targetText: string,
    blockType?: string,
    glossary: GlossaryEntry[] = []
  ): boolean {
    const cleanTarget = (targetText || '').replace(/\*\*|\*/g, '').replace(/\s+/g, ' ').trim();
    if (!cleanTarget) return true;
    if (blockType === 'reference_entry') return false;

    const cleanSource = (sourceText || '').replace(/\*\*|\*/g, '').replace(/\s+/g, ' ').trim();
    if (!cleanSource) return false;

    // Contains Vietnamese diacritics -> translated
    if (/[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(cleanTarget)) {
      return false;
    }

    // Noticeably changed from source -> translated
    if (cleanTarget.toLowerCase() !== cleanSource.toLowerCase()) {
      return false;
    }

    // Ignore URLs, DOIs, emails, pure citations/codes
    if (/^(?:https?:\/\/|www\.|doi:\s*10\.|10\.\d{4,}\/|\S+@\S+\.\S+)/i.test(cleanSource)) {
      return false;
    }

    // Remove locked keepEnglish glossary phrases before judging remaining prose
    let stripped = cleanSource;
    for (const g of glossary) {
      if (g.keepEnglish && g.termEn) {
        const escaped = g.termEn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        stripped = stripped.replace(new RegExp(escaped, 'gi'), ' ');
      }
    }

    const alphaWords = stripped.match(/\b[A-Za-z]{2,}\b/g) || [];
    const lowerWords = stripped.match(/\b[a-z]{2,}\b/g) || [];
    const alphaLettersCount = alphaWords.join('').length;

    return alphaWords.length >= 4 && lowerWords.length >= 2 && alphaLettersCount >= 18;
  }

  private recoverJsonObjectsFromTruncatedArray<T = Record<string, unknown>>(raw: string): T[] {
    const extracted = this.extractJsonArrayString(raw);
    try {
      const parsed = JSON.parse(extracted);
      if (Array.isArray(parsed)) {
        return parsed as T[];
      }
    } catch {
      // Fall through to object-by-object recovery for truncated/noisy JSON
    }

    const cleaned = raw
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '');
    const results: T[] = [];
    let depth = 0;
    let inString = false;
    let escaped = false;
    let objStart = -1;

    for (let i = 0; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;

      if (ch === '{') {
        if (depth === 0) objStart = i;
        depth++;
      } else if (ch === '}') {
        if (depth > 0) {
          depth--;
          if (depth === 0 && objStart !== -1) {
            const snippet = cleaned.slice(objStart, i + 1);
            try {
              const obj = JSON.parse(snippet) as T;
              if (obj && typeof obj === 'object') {
                results.push(obj);
              }
            } catch {
              // Ignore malformed object
            }
            objStart = -1;
          }
        }
      }
    }
    return results;
  }

  private async withTransientRetry<T>(fn: () => Promise<T>, retries = 2): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        const isPermanent =
          /HTTP 401|HTTP 403|API Key không hợp lệ|API_KEY_INVALID|PERMISSION_DENIED|RECITATION|SAFETY|NOT_FOUND/i.test(msg);
        if (isPermanent || attempt === retries) {
          throw err;
        }
        const delayMs = attempt === 0 ? 800 : 2000;
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    }
    throw lastError;
  }

  private async translateSingleLayoutBlockPlain(
    block: { id: string; blockType: string; sourceText: string; maxCharsHint?: number },
    glossary: GlossaryEntry[],
    pageNum: number,
    modelName: string,
    domainProfile: 'medical_science' | 'general'
  ): Promise<{ id: string; targetText: string }> {
    const lockedGlossaryText = glossary
      .filter(g => g.locked)
      .map(g => `- "${g.termEn}" => ${g.keepEnglish ? `GIỮ NGUYÊN "${g.termEn}"` : `"${g.termVi}"`}`)
      .join('\n');

    const systemInstruction = `Bạn là chuyên gia dịch thuật ${domainProfile === 'medical_science' ? 'Y Khoa & Khoa học ' : ''}Anh - Việt cho dàn trang PDF.
Dịch ĐÚNG 1 đoạn/khối văn bản sang tiếng Việt chuẩn Unicode NFC, súc tích (gợi ý <= ${block.maxCharsHint || Math.round(block.sourceText.length * 1.18)} ký tự), giữ nguyên **in đậm**, *in nghiêng*, ký tự xuống dòng, số liệu, đơn vị và bảng thuật ngữ sau:
${lockedGlossaryText || '(Không có)'}
Chỉ trả về duy nhất phần văn bản tiếng Việt đã dịch, không giải thích hay thêm dấu ngoặc kép bao quanh.`;

    const prompt = `[Trang ${pageNum} | Loại khối: ${block.blockType}]\n${block.sourceText}`;

    const raw = await this.withTransientRetry(async () => {
      if (this.isOpenAiCompatibleProxy()) {
        return this.callOpenAiChatProxy(systemInstruction, [{ type: 'text', text: prompt }], modelName);
      }
      const ai = this.getAiInstance();
      const actualModel = this.mapModelForGoogleNative(modelName);
      const response = await ai.models.generateContent({
        model: actualModel,
        contents: [{ parts: [{ text: prompt }] }],
        config: {
          systemInstruction: { parts: [{ text: systemInstruction }] },
          safetySettings: [
            { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
            { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
            { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
            { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE }
          ]
        }
      });
      return response.text || '';
    });

    const cleaned = raw.replace(/^```(?:\w+)?\s*\n?|\n?```$/g, '').trim().normalize('NFC');
    return {
      id: block.id,
      targetText: cleaned || block.sourceText
    };
  }

  async translateLayoutBlocks(
    blocks: { id: string; blockType: string; sourceText: string; maxCharsHint?: number }[],
    glossary: GlossaryEntry[],
    pageNum: number,
    modelName = 'gemini-3.6-flash-high',
    domainProfile: 'medical_science' | 'general' = 'medical_science',
    depth = 0
  ): Promise<{ id: string; targetText: string }[]> {
    if (!blocks.length) return [];

    const lockedGlossaryText = glossary
      .filter(g => g.locked)
      .map(g => `- "${g.termEn}" => ${g.keepEnglish ? `GIỮ NGUYÊN "${g.termEn}"` : `"${g.termVi}"`} (${g.category})`)
      .join('\n');

    const medicalScienceRules = domainProfile === 'medical_science'
      ? `\n6. CHUẨN Y KHOA & KHOA HỌC (BỘ Y TẾ · WHO · ICD-10/11):
   - Áp dụng chuẩn thuật ngữ Y Dược học Việt Nam (ví dụ: Nhồi máu cơ tim, Suy tim, Tăng huyết áp, Sinh thiết, Di căn, Dược động học, Chống chỉ định, Thử nghiệm lâm sàng ngẫu nhiên có đối chứng). Giữ nguyên danh pháp Latin/khoa học quốc tế nếu không có tên Việt hóa phổ biến.
   - BẢO TOÀN 100% chỉ số xét nghiệm, liều lượng, đơn vị y khoa và thống kê (mg/dL, mmol/L, g/L, mmHg, SpO2, HbA1c, eGFR, °C, μm, nm, kDa, mg/kg, p < 0.05, CI 95%, R²). Không làm tròn sai số.
   - Văn phong khoa học khách quan, gãy gọn, triệt tiêu cụm dịch máy rườm rà ("thực hiện việc", "mang tính chất là", "có sự xuất hiện của"). Với tài liệu tham khảo (tác giả, tạp chí, DOI, URL), giữ nguyên định dạng nhận diện.`
      : '';

    const systemInstruction = `Bạn là chuyên gia dịch thuật Y Khoa, Khoa học & chế bản dàn trang PDF (Desktop Publishing / Typesetting) song ngữ Anh - Việt.
Nhiệm vụ: Dịch chính xác từng khối văn bản (block) từ tiếng Anh sang tiếng Việt chuẩn xác, tự nhiên, súc tích để dàn lại đúng vào khung tọa độ gốc của trang ${pageNum} PDF.

QUY TẮC NGHIÊM NGẶT:
1. BẮT BUỘC tuân thủ tuyệt đối Bảng Thuật Ngữ Đã Khóa dưới đây (nếu keepEnglish thì giữ nguyên tiếng Anh, nếu có bản dịch thì dùng đúng từ đó).
2. BẢO TOÀN ĐỊNH DẠNG INLINE, IN ĐẬM TIÊU ĐỀ & XUỐNG DÒNG: Nếu văn bản nguồn có đánh dấu **cụm in đậm** hoặc *cụm in nghiêng* (đặc biệt với \`heading1\`, \`heading2\`, \`heading3\`, \`reference_heading\`, \`label\`), BẮT BUỘC giữ nguyên đánh dấu **...** và *...* ở đúng cụm tương ứng trong tiếng Việt (không làm mất in đậm của tiêu đề). Nếu văn bản nguồn có ký tự xuống dòng \`\\n\`, giữ đúng cấu trúc tách dòng tương ứng để không làm xô lệch nhãn/danh sách.
3. KHÔNG BỎ SÓT, KHÔNG GỘP HOẶC ĐẢO KHỐI: Giữ chính xác \`id\` của từng khối. Mọi khối đầu vào PHẢI có 1 mục đầu ra tương ứng đã dịch sang tiếng Việt.
4. CHỐNG TRÀN KHUNG DÀN TRANG (QUAN TRỌNG):
   - Với khối ngắn/nhãn/tiêu đề (\`badge\`, \`label\`, \`heading1\`, \`heading2\`, \`heading3\`, \`toc\`, \`table_cell\`): dịch thật súc tích, gọn chữ, KHÔNG vượt quá \`maxCharsHint\` (ví dụ: Importance -> Tầm quan trọng, Objective -> Mục tiêu, Findings -> Phát hiện chính, Meaning -> Ý nghĩa lâm sàng, Question -> Câu hỏi, Downloaded From -> Nguồn tải).
   - Với đoạn văn nhiều cột (\`paragraph\`, \`bullet\`, \`caption\`): diễn đạt chuẩn học thuật, gãy gọn, không giải thích dài dòng, giữ độ dài trong khoảng 1.0–1.18 lần độ dài gốc (tuyệt đối không cắt bỏ số liệu hay tên riêng).
5. TÀI LIỆU THAM KHẢO (\`reference_heading\`, \`reference_entry\`): Chuẩn hóa \`reference_heading\` thành "Tài liệu tham khảo" (giữ số thứ tự mục nếu có); với \`reference_entry\`, GIỮ NGUYÊN 100% tên tác giả, tên tạp chí, năm xuất bản, tập/số/trang, \`doi\`, \`PMID\`, \`PMCID\`, URL và ký hiệu \`[1]\` / \`1.\` đầu dòng.
6. Dấu tiếng Việt chuẩn Unicode dựng sẵn (NFC), số liệu và tên riêng giữ chính xác 100%.${medicalScienceRules}

BẢNG THUẬT NGỮ ĐÃ KHÓA:
${lockedGlossaryText || '(Không có thuật ngữ khóa)'}`;

    const payloadJson = JSON.stringify(blocks);
    const prompt = `Hãy dịch ĐẦY ĐỦ tất cả ${blocks.length} khối thuộc Trang ${pageNum} sau sang tiếng Việt (tuyệt đối không bỏ sót khối nào và không trả về nguyên văn tiếng Anh đối với câu văn xuôi/chú thích/tiêu đề) và trả về mảng JSON theo đúng cấu trúc [{ "id": string, "targetText": string }]:\n\n${payloadJson}`;

    let rawResponse = '';
    try {
      rawResponse = await this.withTransientRetry(async () => {
        if (this.isOpenAiCompatibleProxy()) {
          return this.callOpenAiChatProxy(
            systemInstruction,
            [{ type: 'text', text: prompt }],
            modelName
          );
        }
        const ai = this.getAiInstance();
        const actualModel = this.mapModelForGoogleNative(modelName);
        const response = await ai.models.generateContent({
          model: actualModel,
          contents: [{ parts: [{ text: prompt }] }],
          config: {
            systemInstruction: { parts: [{ text: systemInstruction }] },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  targetText: { type: Type.STRING }
                },
                required: ['id', 'targetText']
              }
            },
            safetySettings: [
              { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
              { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
              { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
              { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE }
            ]
          }
        });
        return response.text || '[]';
      });
    } catch (apiErr) {
      if (blocks.length > 1 && depth < 4) {
        const mid = Math.ceil(blocks.length / 2);
        const [leftRes, rightRes] = await Promise.all([
          this.translateLayoutBlocks(blocks.slice(0, mid), glossary, pageNum, modelName, domainProfile, depth + 1),
          this.translateLayoutBlocks(blocks.slice(mid), glossary, pageNum, modelName, domainProfile, depth + 1)
        ]);
        return [...leftRes, ...rightRes];
      }
      throw apiErr;
    }

    const parsedItems = this.recoverJsonObjectsFromTruncatedArray<{ id?: string; targetText?: string }>(rawResponse);
    const resultMap = new Map<string, string>();
    for (const item of parsedItems) {
      if (item && item.id && typeof item.targetText === 'string' && item.targetText.trim()) {
        resultMap.set(String(item.id), item.targetText.trim().normalize('NFC'));
      }
    }

    const missingOrUntranslated = blocks.filter(b => {
      const tr = resultMap.get(b.id);
      if (!tr || !tr.trim()) return true;
      return this.isLikelyUntranslatedEnglishProse(b.sourceText, tr, b.blockType, glossary);
    });

    if (missingOrUntranslated.length > 0 && depth < 4) {
      if (blocks.length > 1 && missingOrUntranslated.length === blocks.length) {
        // Complete parse/response failure on multi-block batch -> binary split
        const mid = Math.ceil(blocks.length / 2);
        const leftRes = await this.translateLayoutBlocks(blocks.slice(0, mid), glossary, pageNum, modelName, domainProfile, depth + 1);
        const rightRes = await this.translateLayoutBlocks(blocks.slice(mid), glossary, pageNum, modelName, domainProfile, depth + 1);
        return [...leftRes, ...rightRes];
      } else if (missingOrUntranslated.length > 1) {
        // Partial drop or partial English echo -> retry only the missing/untranslated subset
        const retried = await this.translateLayoutBlocks(
          missingOrUntranslated,
          glossary,
          pageNum,
          modelName,
          domainProfile,
          depth + 1
        );
        for (const r of retried) {
          if (r.targetText && r.targetText.trim()) {
            resultMap.set(r.id, r.targetText.trim().normalize('NFC'));
          }
        }
      } else {
        // Single missed/untranslated block -> rescue via plain-text single-block translation
        const single = missingOrUntranslated[0];
        const rescued = await this.translateSingleLayoutBlockPlain(
          single,
          glossary,
          pageNum,
          modelName,
          domainProfile
        );
        if (rescued.targetText && rescued.targetText.trim()) {
          resultMap.set(single.id, rescued.targetText.trim().normalize('NFC'));
        }
      }
    } else if (missingOrUntranslated.length === 1 && blocks.length === 1) {
      const rescued = await this.translateSingleLayoutBlockPlain(
        blocks[0],
        glossary,
        pageNum,
        modelName,
        domainProfile
      );
      if (rescued.targetText && rescued.targetText.trim()) {
        resultMap.set(blocks[0].id, rescued.targetText.trim().normalize('NFC'));
      }
    }

    return blocks.map(b => ({
      id: b.id,
      targetText: resultMap.get(b.id) || ''
    })).filter(r => r.targetText.trim().length > 0);
  }

  async extractAndTranslateOcrPageBlocks(
    pageImageDataUrl: string,
    pageNum: number,
    glossary: GlossaryEntry[],
    modelName = 'gemini-3.6-flash-high',
    domainProfile: 'medical_science' | 'general' = 'medical_science'
  ): Promise<OcrDetectedBlock[]> {
    const base64Data = pageImageDataUrl.includes(',') ? pageImageDataUrl.split(',')[1] : pageImageDataUrl;
    if (!base64Data) return [];

    const lockedGlossaryText = glossary
      .filter(g => g.locked)
      .map(g => `- "${g.termEn}" => ${g.keepEnglish ? `GIỮ NGUYÊN "${g.termEn}"` : `"${g.termVi}"`}`)
      .join('\n');

    const systemInstruction = `Bạn là hệ thống OCR phân tích bố cục tài liệu PDF & dịch thuật ${domainProfile === 'medical_science' ? 'Y Khoa / Khoa học ' : ''}Anh - Việt.
Trang ${pageNum} là trang dạng ảnh scan hoặc chữ vector không có lớp text nguồn.
Nhiệm vụ: Nhận diện TẤT CẢ các khối văn bản nhìn thấy trên ảnh trang (tiêu đề đầu trang/số trang, tiêu đề mục, chú thích hình ảnh Figure..., từng đoạn văn theo đúng cột trái/phải, nhãn/hộp thông tin) và dịch từng khối sang tiếng Việt chuẩn Unicode NFC.

QUY TẮC TỌA ĐỘ & ĐỊNH DẠNG:
1. \`box2d\`: \`[ymin, xmin, ymax, xmax]\` theo thang chuẩn hóa 0..1000 ôm sát vùng văn bản của khối (tách riêng từng cột, tách riêng từng chú thích ảnh, tách riêng tiêu đề và đoạn văn).
2. TUYỆT ĐỐI KHÔNG tạo box trùm lên vùng ảnh chụp/hình minh họa không có chữ (chỉ lấy phần văn bản/chú thích bên ngoài hoặc nhãn chữ bên trong sơ đồ).
3. \`blockType\`: chọn một trong \`heading1\`, \`heading2\`, \`heading3\`, \`paragraph\`, \`caption\`, \`label\`, \`bullet\`, \`badge\`, \`table_cell\`, \`header_footer\`, \`reference_heading\`, \`reference_entry\`.
4. \`fontSizePt\`: ước lượng cỡ chữ gốc theo point (thường header ~8-9pt, caption ~8.5-9.5pt, đoạn văn ~9.5-11pt, tiêu đề ~12-18pt).
5. \`alignment\`: \`left\`, \`center\`, \`right\`, hoặc \`justify\`.
6. Dịch súc tích, chuẩn thuật ngữ Y Khoa (Bộ Y tế · WHO · ICD-10/11), tuân thủ Bảng Thuật Ngữ Đã Khóa:
${lockedGlossaryText || '(Không có)'}`;

    const prompt = `Hãy OCR toàn bộ các khối văn bản trên Trang ${pageNum} và trả về mảng JSON [{ "box2d": [ymin, xmin, ymax, xmax], "blockType": string, "sourceText": string, "targetText": string, "fontSizePt": number, "isBold": boolean, "isItalic": boolean, "alignment": string }].`;

    const rawResponse = await this.withTransientRetry(async () => {
      if (this.isOpenAiCompatibleProxy()) {
        return this.callOpenAiChatProxy(
          systemInstruction,
          [
            { type: 'image_url', image_url: { url: `data:image/png;base64,${base64Data}` } },
            { type: 'text', text: prompt }
          ],
          modelName
        );
      }

      const ai = this.getAiInstance();
      const actualModel = this.mapModelForGoogleNative(modelName);
      const response = await ai.models.generateContent({
        model: actualModel,
        contents: [
          {
            parts: [
              { inlineData: { mimeType: 'image/png', data: base64Data } },
              { text: prompt }
            ]
          }
        ],
        config: {
          systemInstruction: { parts: [{ text: systemInstruction }] },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                box2d: {
                  type: Type.ARRAY,
                  items: { type: Type.NUMBER }
                },
                blockType: { type: Type.STRING },
                sourceText: { type: Type.STRING },
                targetText: { type: Type.STRING },
                fontSizePt: { type: Type.NUMBER },
                isBold: { type: Type.BOOLEAN },
                isItalic: { type: Type.BOOLEAN },
                alignment: { type: Type.STRING }
              },
              required: ['box2d', 'blockType', 'sourceText', 'targetText']
            }
          },
          safetySettings: [
            { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
            { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
            { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
            { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE }
          ]
        }
      });
      return response.text || '[]';
    });

    const parsed = this.recoverJsonObjectsFromTruncatedArray<{
      box2d?: number[];
      blockType?: string;
      sourceText?: string;
      targetText?: string;
      fontSizePt?: number;
      isBold?: boolean;
      isItalic?: boolean;
      alignment?: string;
    }>(rawResponse);

    const validTypes = new Set<SemanticBlockType>([
      'heading1', 'heading2', 'heading3', 'paragraph', 'label', 'caption',
      'bullet', 'badge', 'toc', 'table_cell', 'header_footer', 'reference_heading', 'reference_entry'
    ]);
    const validAligns = new Set<TextAlignment>(['left', 'center', 'right', 'justify']);

    return parsed
      .filter(item => Array.isArray(item.box2d) && item.box2d.length === 4 && (item.sourceText || item.targetText))
      .map(item => {
        const [rawYmin, rawXmin, rawYmax, rawXmax] = item.box2d!;
        const ymin = Math.max(0, Math.min(990, Number(rawYmin) || 0));
        const xmin = Math.max(0, Math.min(990, Number(rawXmin) || 0));
        const ymax = Math.max(ymin + 5, Math.min(1000, Number(rawYmax) || ymin + 20));
        const xmax = Math.max(xmin + 10, Math.min(1000, Number(rawXmax) || xmin + 50));
        const bType = validTypes.has(item.blockType as SemanticBlockType)
          ? (item.blockType as SemanticBlockType)
          : 'paragraph';
        const align = validAligns.has(item.alignment as TextAlignment)
          ? (item.alignment as TextAlignment)
          : (bType === 'paragraph' ? 'justify' : 'left');
        return {
          box2d: [ymin, xmin, ymax, xmax] as [number, number, number, number],
          blockType: bType,
          sourceText: String(item.sourceText || item.targetText || '').trim(),
          targetText: String(item.targetText || item.sourceText || '').trim().normalize('NFC'),
          fontSizePt: Math.max(6, Math.min(36, Number(item.fontSizePt) || 10)),
          isBold: Boolean(item.isBold),
          isItalic: Boolean(item.isItalic),
          alignment: align
        };
      });
  }

  async polishTranslatedPdfBlocksWithAi(
    blocks: {
      id: string;
      blockType: SemanticBlockType;
      sourceText: string;
      maxCharsHint: number;
      columnIndex: number;
      fontSize: number;
      alignment: TextAlignment;
      isBold: boolean;
      isBadge: boolean;
    }[],
    pageNum: number,
    totalPages: number,
    modelName = 'gemini-3.6-flash-high',
    domainProfile: 'medical_science' | 'general' = 'medical_science',
    depth = 0
  ): Promise<PolishedLayoutBlockPatch[]> {
    if (!blocks.length) return [];

    // Split large pages cleanly so Gemini never truncates output JSON
    if (depth === 0 && (blocks.length > 14 || JSON.stringify(blocks).length > 4200)) {
      const mid = Math.ceil(blocks.length / 2);
      const left = await this.polishTranslatedPdfBlocksWithAi(
        blocks.slice(0, mid),
        pageNum,
        totalPages,
        modelName,
        domainProfile,
        depth + 1
      );
      const right = await this.polishTranslatedPdfBlocksWithAi(
        blocks.slice(mid),
        pageNum,
        totalPages,
        modelName,
        domainProfile,
        depth + 1
      );
      return [...left, ...right];
    }

    const domainHint = domainProfile === 'medical_science'
      ? 'Chuẩn thuật ngữ Y Khoa / Khoa học Việt Nam (Bộ Y tế · WHO · ICD-10/11), gãy gọn, khách quan.'
      : 'Văn phong tiếng Việt xuất bản chuẩn mực, mạch lạc, súc tích.';

    const systemInstruction = `Bạn là Giám đốc Chế bản & Biên tập viên xuất bản PDF tiếng Việt cao cấp (DTP Typesetting Director).
Bạn đang nhận các khối văn bản (blocks) đã trích xuất từ một tệp PDF ĐÃ DỊCH tại Trang ${pageNum}/${totalPages}.
Các khối này thường gặp các lỗi trình bày phổ biến của PDF dịch tự động: ngắt dòng giữa câu vô lý, câu dịch máy lủng củng ("thực hiện việc", "mang tính chất"), chữ quá dài tràn khung/đè cột, phân loại tiêu đề/chú thích chưa chuẩn, căn lề lộn xộn hoặc sót watermark nguồn tải.

NHIỆM VỤ CHO TỪNG BLOCK:
1. BIÊN TẬP VĂN BẢN (\`targetText\`):
   - Nối lại các chỗ ngắt dòng gãy vụn giữa câu thành câu tiếng Việt tự nhiên, chuẩn Unicode NFC, dễ đọc nhất. Vẫn GIỮ \`\\n\` khi đó là danh sách các ý riêng, tiêu đề phụ, hoặc cặp dòng nhãn có chủ đích.
   - Chỉnh sửa câu chữ mượt mà, gãy gọn, ${domainHint}
   - CHỐNG TRÀN KHUNG TUYỆT ĐỐI: Nếu block là nhãn/badge/ô bảng/tiêu đề (\`badge\`, \`label\`, \`table_cell\`, \`heading1\`–\`heading3\`) hoặc văn bản dài vượt ngưỡng \`maxCharsHint\`, hãy cô đọng từ ngữ sao cho mượt mà và NẰM GỌN trong \`maxCharsHint\` ký tự (tránh tràn viền PDF).
   - BẢO TOÀN 100% dữ liệu thực tế: TUYỆT ĐỐI không làm sai lệch bất kỳ con số, đơn vị đo (mg/dL, mmHg, %, °C, p < 0.05...), tên riêng, danh pháp Latin, DOI, URL hay kết quả thống kê nào. Bảo toàn đánh dấu \` **in đậm** \` và \` *in nghiêng* \`.
   - Nếu thấy sót từ/cụm tiếng Anh chưa dịch lẫn trong câu tiếng Việt (trừ tên riêng, đơn vị, thuật ngữ chuyên môn chuẩn), hãy dịch tự nhiên sang tiếng Việt.

2. CHUẨN HÓA VAI TRÒ & CĂN LỀ CHO ĐẸP MẮT NHẤT:
   - \`blockType\`: chỉ giữ hoặc tinh chỉnh hợp lý trong danh sách: \`heading1\`, \`heading2\`, \`heading3\`, \`paragraph\`, \`label\`, \`caption\`, \`bullet\`, \`badge\`, \`toc\`, \`table_cell\`, \`header_footer\`, \`reference_heading\`, \`reference_entry\`.
   - \`alignment\`: \`center\` cho badge / tiêu đề giữa trang / chú thích ảnh ngắn; \`left\` cho heading, nhãn, bullet, ô chữ ngắn, tài liệu tham khảo; \`justify\` cho đoạn văn nhiều dòng hoàn chỉnh (\`paragraph\`); \`right\` cho ô số liệu bảng.
   - \`isBold\`: \`true\` cho tiêu đề (\`heading1\`–\`heading3\`), nhãn quan trọng, huy hiệu (\`badge\`), tiêu đề cột bảng; \`false\` cho đoạn văn xuôi thông thường.
   - \`ignore\`: đặt \`true\` CHỈ KHI block rõ ràng là watermark tải xuống lặp lại (ví dụ: "Downloaded from...", "Tải xuống từ... ngày...") hoặc rác quảng cáo ngoài nội dung; các block nội dung thật, số trang, tiêu đề bài báo phải đặt \`false\`.

3. GIỮ NGUYÊN 100% \`id\` ĐẦU VÀO: Trả về mảng JSON khớp đầy đủ mọi \`id\`.`;

    const prompt = `Hãy hiệu đính & chuẩn hóa bố cục cho ${blocks.length} khối của Trang ${pageNum}/${totalPages}, trả về JSON array [{ "id": string, "targetText": string, "blockType": string, "alignment": string, "isBold": boolean, "ignore": boolean }]:\n\n${JSON.stringify(blocks)}`;

    let rawResponse = '';
    try {
      rawResponse = await this.withTransientRetry(async () => {
        if (this.isOpenAiCompatibleProxy()) {
          return this.callOpenAiChatProxy(
            systemInstruction,
            [{ type: 'text', text: prompt }],
            modelName
          );
        }
        const ai = this.getAiInstance();
        const actualModel = this.mapModelForGoogleNative(modelName);
        const response = await ai.models.generateContent({
          model: actualModel,
          contents: [{ parts: [{ text: prompt }] }],
          config: {
            systemInstruction: { parts: [{ text: systemInstruction }] },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  targetText: { type: Type.STRING },
                  blockType: { type: Type.STRING },
                  alignment: { type: Type.STRING },
                  isBold: { type: Type.BOOLEAN },
                  ignore: { type: Type.BOOLEAN }
                },
                required: ['id', 'targetText']
              }
            },
            safetySettings: [
              { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
              { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
              { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
              { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE }
            ]
          }
        });
        return response.text || '[]';
      });
    } catch (err) {
      if (blocks.length > 1 && depth < 3) {
        const mid = Math.ceil(blocks.length / 2);
        const [leftRes, rightRes] = await Promise.all([
          this.polishTranslatedPdfBlocksWithAi(blocks.slice(0, mid), pageNum, totalPages, modelName, domainProfile, depth + 1),
          this.polishTranslatedPdfBlocksWithAi(blocks.slice(mid), pageNum, totalPages, modelName, domainProfile, depth + 1)
        ]);
        return [...leftRes, ...rightRes];
      }
      throw err;
    }

    const parsed = this.recoverJsonObjectsFromTruncatedArray<{
      id?: string;
      targetText?: string;
      blockType?: string;
      alignment?: string;
      isBold?: boolean;
      ignore?: boolean;
    }>(rawResponse);

    const validTypes = new Set<SemanticBlockType>([
      'heading1', 'heading2', 'heading3', 'paragraph', 'label', 'caption',
      'bullet', 'badge', 'toc', 'table_cell', 'header_footer', 'reference_heading', 'reference_entry'
    ]);
    const validAligns = new Set<TextAlignment>(['left', 'center', 'right', 'justify']);

    const patchMap = new Map<string, PolishedLayoutBlockPatch>();
    for (const item of parsed) {
      if (!item || !item.id || typeof item.targetText !== 'string') continue;
      const id = String(item.id);
      const cleanText = item.targetText.trim().normalize('NFC');
      if (!cleanText && !item.ignore) continue;
      const patch: PolishedLayoutBlockPatch = {
        id,
        targetText: cleanText
      };
      if (item.blockType && validTypes.has(item.blockType as SemanticBlockType)) {
        patch.blockType = item.blockType as SemanticBlockType;
      }
      if (item.alignment && validAligns.has(item.alignment as TextAlignment)) {
        patch.alignment = item.alignment as TextAlignment;
      }
      if (typeof item.isBold === 'boolean') {
        patch.isBold = item.isBold;
      }
      if (typeof item.ignore === 'boolean') {
        patch.ignore = item.ignore;
      }
      patchMap.set(id, patch);
    }

    // Retry any missing subset once if multi-block batch dropped items
    const missing = blocks.filter(b => !patchMap.has(b.id));
    if (missing.length > 0 && missing.length < blocks.length && depth < 2) {
      try {
        const retried = await this.polishTranslatedPdfBlocksWithAi(
          missing,
          pageNum,
          totalPages,
          modelName,
          domainProfile,
          depth + 1
        );
        for (const r of retried) {
          patchMap.set(r.id, r);
        }
      } catch {
        // Fallback to original block text for any still-missing blocks below
      }
    }

    return blocks.map(b => patchMap.get(b.id) || {
      id: b.id,
      targetText: b.sourceText.trim().normalize('NFC'),
      blockType: b.blockType,
      alignment: b.alignment,
      isBold: b.isBold,
      ignore: false
    });
  }

  public parseGeminiError(e: unknown): string {
    const errorMessage = e instanceof Error ? e.message : String(e);
    if (!errorMessage) {
      return 'Lỗi không xác định';
    }

    try {
      if (errorMessage.includes('{') && errorMessage.includes('}')) {
        const startIdx = errorMessage.indexOf('{');
        const endIdx = errorMessage.lastIndexOf('}') + 1;
        const jsonPart = errorMessage.substring(startIdx, endIdx);
        const parsed = JSON.parse(jsonPart);
        if (parsed.error?.message) {
          return parsed.error.message;
        } else if (parsed.error && typeof parsed.error === 'string') {
          return parsed.error;
        } else if (parsed.message) {
          return parsed.message;
        }
      }
    } catch {
      // Ignored
    }

    return errorMessage;
  }
}


