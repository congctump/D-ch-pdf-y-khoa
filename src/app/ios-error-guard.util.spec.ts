// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  isExternalWebKitExtensionError,
  installIosWebKitErrorGuard,
} from './ios-error-guard.util';
import { IosSafeErrorHandler } from './app.config';

describe('ios-error-guard', () => {
  const originalConsoleError = console.error;

  beforeEach(() => {
    delete (window as unknown as Record<string, unknown>)[
      '__sila_ios_webkit_guard_installed__'
    ];
  });

  afterEach(() => {
    console.error = originalConsoleError;
    vi.restoreAllMocks();
  });

  it('matches exact [ios-webRequest] restore native fetch failed string and Error objects', () => {
    const exactMessage =
      '[ios-webRequest] restore native fetch failed Sc@webkit-masked-url://hidden/:6:57340\ne@webkit-masked-url://hidden/:6:62541\n@webkit-masked-url://hidden/:6:62735';

    expect(isExternalWebKitExtensionError(exactMessage)).toBe(true);

    const err = new Error('[ios-webRequest] restore native fetch failed');
    err.stack = 'Sc@webkit-masked-url://hidden/:6:57340';
    expect(isExternalWebKitExtensionError(err)).toBe(true);

    const maskedErr = new Error('restore native fetch failed');
    maskedErr.stack = 'Sc@webkit-masked-url://hidden/:6:57340';
    expect(isExternalWebKitExtensionError(maskedErr)).toBe(true);
  });

  it('matches errors originating from webkit-masked-url:// filenames', () => {
    expect(
      isExternalWebKitExtensionError(
        new Error('Script error.'),
        'webkit-masked-url://hidden/'
      )
    ).toBe(true);
  });

  it('does not match genuine application errors', () => {
    expect(
      isExternalWebKitExtensionError(
        new TypeError("Cannot read properties of undefined (reading 'pageNum')")
      )
    ).toBe(false);
    expect(
      isExternalWebKitExtensionError(
        new Error('Gemini API 429: Resource exhausted')
      )
    ).toBe(false);
    expect(
      isExternalWebKitExtensionError(
        new TypeError('Failed to fetch'),
        'https://localhost:3000/main.js'
      )
    ).toBe(false);
  });

  it('IosSafeErrorHandler suppresses WebKit extension noise and forwards real errors', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const handler = new IosSafeErrorHandler();

    handler.handleError(
      '[ios-webRequest] restore native fetch failed Sc@webkit-masked-url://hidden/:6:57340'
    );
    expect(consoleSpy).not.toHaveBeenCalled();

    const appError = new Error('Real PDF parse failure');
    handler.handleError(appError);
    expect(consoleSpy).toHaveBeenCalledTimes(1);
    expect(consoleSpy).toHaveBeenCalledWith(appError);
  });

  it('installIosWebKitErrorGuard blocks matching ErrorEvent and console.error noise while allowing real errors', () => {
    const baseConsoleSpy = vi.fn();
    console.error = baseConsoleSpy;

    installIosWebKitErrorGuard();

    // Suppresses matching console.error
    console.error(
      '[ios-webRequest] restore native fetch failed Sc@webkit-masked-url://hidden/:6:57340'
    );
    expect(baseConsoleSpy).not.toHaveBeenCalled();

    // Allows real console.error
    console.error('Genuine app error', 500);
    expect(baseConsoleSpy).toHaveBeenCalledTimes(1);
    expect(baseConsoleSpy).toHaveBeenCalledWith('Genuine app error', 500);

    // Captures and stops matching ErrorEvent before downstream listeners
    const downstreamListener = vi.fn();
    window.addEventListener('error', downstreamListener);

    const extEvent = new ErrorEvent('error', {
      message: '[ios-webRequest] restore native fetch failed',
      filename: 'webkit-masked-url://hidden/',
      cancelable: true,
    });
    window.dispatchEvent(extEvent);
    expect(extEvent.defaultPrevented).toBe(true);
    expect(downstreamListener).not.toHaveBeenCalled();

    // Allows genuine ErrorEvent through
    const appEvent = new ErrorEvent('error', {
      message: 'Uncaught ReferenceError: foo is not defined',
      filename: 'http://localhost:3000/main.js',
      cancelable: true,
    });
    window.dispatchEvent(appEvent);
    expect(appEvent.defaultPrevented).toBe(false);
    expect(downstreamListener).toHaveBeenCalledTimes(1);

    window.removeEventListener('error', downstreamListener);
  });
});
