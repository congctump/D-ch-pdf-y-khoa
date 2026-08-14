import { Injectable, inject } from '@angular/core';
import { GoogleGenAI, HarmCategory, HarmBlockThreshold } from '@google/genai';
import { PdfService } from './pdf.service';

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

  private async callOpenAiChatProxy(
    systemInstruction: string,
    userContents: { type: string; text?: string; image_url?: { url: string } }[],
    modelName: string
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

    const payload: Record<string, unknown> = {
      model: targetModel,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: formattedUserContent }
      ]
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
    const finalText = text || reasoning;
    if (!finalText) {
      throw new Error('Proxy không trả về nội dung bản dịch.');
    }

    return typeof finalText === 'string' ? finalText : JSON.stringify(finalText);
  }

  async translate(
    fileData: string,
    mimeType: string,
    prompt: string,
    systemInstruction: string,
    useGoogleSearch = false,
    modelName = 'gemini-3.6-flash-high',
    images: {id: string, dataUrl: string}[] = []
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
        const ids = images.map(img => img.id).join(', ');
        userContents.push({
          type: 'text',
          text: `[YÊU CẦU BẢO TOÀN HÌNH ẢNH & BỐ CỤC]:
1. Tài liệu này chứa các hình ảnh/sơ đồ trích xuất có ID: [${ids}]. Bạn BẮT BUỘC phải giữ lại 100% tất cả các hình ảnh này và chèn vào đúng vị trí ngữ cảnh trong mã HTML kết quả bằng cấu trúc:
<figure class="document-figure"><img src="ID_ẢNH" alt="Mô tả chi tiết bằng tiếng Việt"><figcaption>Hình X: [Chú thích dịch sang tiếng Việt]</figcaption></figure>
2. Bảo toàn cấu trúc bố cục gốc: Giữ nguyên các phần 2 cột (.grid-2col), bảng biểu (.table-wrapper), hộp thông tin / thẻ tóm tắt (.callout-box / .info-card) tương tự tài liệu gốc.`
        });
      }

      userContents.push({ type: 'text', text: prompt });

      return this.callOpenAiChatProxy(systemInstruction, userContents, modelName);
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
        data: cleanFileData,
        mimeType: mimeType
      }
    });

    if (images && images.length > 0) {
      const ids = images.map(img => img.id).join(', ');
      parts.push({
        text: `[YÊU CẦU BẢO TOÀN HÌNH ẢNH & BỐ CỤC]:
1. Tài liệu này chứa ${images.length} hình ảnh/sơ đồ có ID sau: [${ids}]. Bạn BẮT BUỘC phải chèn đầy đủ tất cả các hình ảnh này vào đúng vị trí ngữ cảnh trong mã HTML bằng thẻ:
<figure class="document-figure"><img src="ID_ẢNH" alt="Mô tả chi tiết bằng tiếng Việt"><figcaption>Hình X: [Chú thích dịch sang tiếng Việt]</figcaption></figure>
2. Bảo toàn bố cục thị giác: Nếu tài liệu gốc có bài báo 2 cột, bảng so sánh, hộp thông tin/thẻ tóm tắt, hãy tái tạo bằng CSS Grid (.grid-2col) / Flexbox để bản dịch tiếng Việt có cấu trúc trực quan đẹp và chuẩn mực như tài liệu gốc.`
      });
    }

    parts.push({ text: prompt });

    try {
      const response = await ai.models.generateContent({
        model: actualModel,
        contents: [{ parts: parts }],
        config
      });

      return this.extractTextFromResponse(response);
    } catch (e: unknown) {
      if (e instanceof Error) {
        throw new Error(e.message);
      }
      throw new Error('Lỗi không xác định khi dịch tài liệu');
    }
  }

  async translateHtml(
    htmlContent: string,
    prompt: string,
    systemInstruction: string,
    useGoogleSearch = false,
    modelName = 'gemini-3.6-flash-high',
    images: {id: string, dataUrl: string}[] = []
  ): Promise<string> {
    const cleanHtmlContent = htmlContent.includes(',') ? htmlContent.split(',')[1] : htmlContent;

    // Route to OpenAI-compatible Proxy if applicable
    if (this.isOpenAiCompatibleProxy()) {
      let decodedHtml = cleanHtmlContent;
      try {
        const raw = atob(cleanHtmlContent);
        decodedHtml = new TextDecoder('utf-8').decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
      } catch {
        decodedHtml = cleanHtmlContent;
      }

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

      return this.callOpenAiChatProxy(systemInstruction, userContents, modelName);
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
        data: cleanHtmlContent,
        mimeType: 'text/html'
      }
    });

    if (images && images.length > 0) {
      const ids = images.map(img => img.id).join(', ');
      parts.push({ text: `Tài liệu HTML này chứa các hình ảnh có ID sau: [${ids}]. Nhiệm vụ của bạn là giữ nguyên các thẻ <img> và thuộc tính src tương ứng của chúng trong mã HTML kết quả.` });
    }

    parts.push({ text: prompt });

    try {
      const response = await ai.models.generateContent({
        model: actualModel,
        contents: [{ parts: parts }],
        config
      });

      return this.extractTextFromResponse(response);
    } catch (e: unknown) {
      if (e instanceof Error) {
        throw new Error(e.message);
      }
      throw new Error('Lỗi khi dịch HTML');
    }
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


