import {
  ApplicationConfig,
  ErrorHandler,
  Injectable,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import {provideRouter} from '@angular/router';
import { provideHttpClient } from '@angular/common/http';

import {routes} from './app.routes';
import { isExternalWebKitExtensionError } from './ios-error-guard.util';

@Injectable()
export class IosSafeErrorHandler implements ErrorHandler {
  handleError(error: unknown): void {
    if (isExternalWebKitExtensionError(error)) {
      return;
    }
    console.error(error);
  }
}

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    { provide: ErrorHandler, useClass: IosSafeErrorHandler },
    provideRouter(routes),
    provideHttpClient(),
  ],
};
