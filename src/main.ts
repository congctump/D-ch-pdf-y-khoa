import {bootstrapApplication} from '@angular/platform-browser';
import {App} from './app/app';
import {appConfig} from './app/app.config';
import {installIosWebKitErrorGuard} from './app/ios-error-guard.util';

installIosWebKitErrorGuard();

bootstrapApplication(App, appConfig).catch((err) => console.error(err));
