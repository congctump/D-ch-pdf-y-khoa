const GUARD_INSTALLED_KEY = '__sila_ios_webkit_guard_installed__';

function extractErrorText(value: unknown, depth = 0): string {
  if (depth > 3 || value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (value instanceof Error) {
    return `${value.name || ''} ${value.message || ''} ${value.stack || ''}`;
  }
  if (Array.isArray(value)) {
    return value.map(item => extractErrorText(item, depth + 1)).join(' ');
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of ['message', 'stack', 'filename', 'reason', 'error']) {
      if (key in obj && obj[key] !== undefined) {
        parts.push(extractErrorText(obj[key], depth + 1));
      }
    }
    if (parts.length > 0) return parts.join(' ');
    try {
      return String(value);
    } catch {
      return '';
    }
  }
  try {
    return String(value);
  } catch {
    return '';
  }
}

export function isExternalWebKitExtensionError(err: unknown, filename?: string): boolean {
  if (typeof filename === 'string' && filename.startsWith('webkit-masked-url://')) {
    return true;
  }

  const text = extractErrorText(err);
  if (!text) return false;

  if (text.includes('[ios-webRequest]')) {
    return true;
  }

  if (
    text.includes('webkit-masked-url://') &&
    (text.includes('restore native fetch') || text.includes('ios-webRequest'))
  ) {
    return true;
  }

  return false;
}

export function installIosWebKitErrorGuard(): void {
  if (typeof window === 'undefined') return;
  const win = window as unknown as Record<string, unknown>;
  if (win[GUARD_INSTALLED_KEY]) return;
  win[GUARD_INSTALLED_KEY] = true;

  window.addEventListener(
    'error',
    (event: ErrorEvent) => {
      if (isExternalWebKitExtensionError(event.error ?? event.message, event.filename)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true
  );

  window.addEventListener(
    'unhandledrejection',
    (event: PromiseRejectionEvent) => {
      if (isExternalWebKitExtensionError(event.reason)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true
  );

  if (typeof console !== 'undefined' && typeof console.error === 'function') {
    const originalConsoleError = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      if (isExternalWebKitExtensionError(args)) {
        return;
      }
      originalConsoleError(...args);
    };
  }
}
