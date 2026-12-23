import { DestroyRef, ErrorHandler, inject, Injectable, NgZone } from "@angular/core";
import { SessionManager } from "./session-manager.service";
import {dispatchReport, dispatchTraces} from "./event-bus";
import {createException} from "./configuration";
import {TraceType} from "./trace.model";

@Injectable({ providedIn: 'root' })
export class GlobalErrorHandler implements ErrorHandler {

  handleError(error: any) {
    try {
      let ex = createException(error, SessionManager.instance.markSessionFailed(), TraceType.MAIN_SES, true)
      if(ex){
        dispatchTraces(ex);
      }
    } catch (e) {
      dispatchReport("Unable to process an uncaught application error.",'GlobalErrorHandlerService.handleError', e);
    }
    throw error;
  }
}

export function installUnhandledRejectionListener(): void {
  if (typeof window === 'undefined') return;

  const errorHandler = inject(ErrorHandler);
  const destroyRef = inject(DestroyRef);
  const zone = inject(NgZone);
  const listener = ({ reason }: PromiseRejectionEvent) => {
    try {
      errorHandler.handleError(reason);
    }catch (e) {
      dispatchReport("Unable to process an unhandled promise rejection.",'GlobalErrorHandlerService.unhandledRejectionListener', e);}
    throw reason;
  };

  zone.runOutsideAngular(() => window.addEventListener('unhandledrejection', listener));
  destroyRef.onDestroy(() => window.removeEventListener('unhandledrejection', listener));
}
