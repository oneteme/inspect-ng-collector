import { EnvironmentInjector, ErrorHandler, Injector, NgZone, runInInjectionContext } from '@angular/core';
import type {} from 'zone.js';
import { addTraceListener, configureReporter } from './event-bus';
import { GlobalErrorHandler, installUnhandledRejectionListener } from './global-error-handler.service';
import { SessionManager } from './session-manager.service';
import { EventTrace, TRACE_TYPE_EXCEPTION, TRACE_TYPE_LOG, TraceType } from './trace.model';

describe('GlobalErrorHandler', () => {
  const sessionId = '00000000-0000-4000-8000-000000000001';
  let session: jasmine.SpyObj<SessionManager>;
  let traces: EventTrace[];
  let unsubscribe: () => void;

  function installBrowserListener(zone: NgZone) {
    const injector = Injector.create({
      providers: [
        { provide: NgZone, useValue: zone },
        { provide: ErrorHandler, useClass: GlobalErrorHandler }
      ]
    });
    if (!(injector instanceof EnvironmentInjector)) throw new Error('Expected an environment injector');
    runInInjectionContext(injector, installUnhandledRejectionListener);
    return injector;
  }

  beforeEach(() => {
    session = jasmine.createSpyObj<SessionManager>('SessionManager', ['markSessionFailed']);
    session.markSessionFailed.and.returnValue(sessionId);
    spyOnProperty(SessionManager, 'instance').and.returnValue(session);
    traces = [];
    unsubscribe = addTraceListener(event => traces.push(...(event as CustomEvent<{ traces: EventTrace[] }>).detail.traces));
  });

  afterEach(() => {
    unsubscribe();
    configureReporter(false);
  });

  it('marks the active session as failed, emits a correlated exception and rethrows the original error', () => {
    const error = new TypeError('unexpected');
    error.stack = 'TypeError: unexpected\n at render (app.js:12:3)';
    expect(() => new GlobalErrorHandler().handleError(error)).toThrow(error);

    expect(session.markSessionFailed).toHaveBeenCalledTimes(1);
    expect(traces).toEqual([jasmine.objectContaining({
      '@type': TRACE_TYPE_EXCEPTION, type: 'TypeError', message: 'unexpected', traceId: sessionId,
      traceType: TraceType.MAIN_SES,
      stackTraceRows: [jasmine.objectContaining({ className: 'app.js', methodName: 'render', lineNumber: 12 })]
    })]);
  });

  it('emits and rethrows string errors even when no session ID is available', () => {
    session.markSessionFailed.and.returnValue(undefined);
    expect(() => new GlobalErrorHandler().handleError('unexpected')).toThrow('unexpected');

    expect(traces).toEqual([jasmine.objectContaining({
      '@type': TRACE_TYPE_EXCEPTION, message: 'unexpected', traceId: undefined, traceType: TraceType.MAIN_SES
    })]);
  });

  it('reports an internal handler failure and rethrows the original error instead of the internal error', () => {
    configureReporter(true);
    session.markSessionFailed.and.throwError('session unavailable');
    const error = new Error('original');
    expect(() => new GlobalErrorHandler().handleError(error)).toThrow(error);

    expect(traces).toEqual([jasmine.objectContaining({
      '@type': TRACE_TYPE_LOG, action: 'GlobalErrorHandlerService.handleError',
      message: jasmine.stringMatching(/^Unable to process an uncaught application error/)
    })]);
  });

  it('reports a real browser rejection from an unpatched promise', async () => {
    const zone = new NgZone({ enableLongStackTrace: false });
    const injector = installBrowserListener(zone);
    const handler = spyOn(injector.get(ErrorHandler), 'handleError').and.callThrough();
    const nativePromise: PromiseConstructor = Reflect.get(window, Zone.__symbol__('Promise'));
    const reason = new Error('native rejection');

    try {
      await jasmine.spyOnGlobalErrorsAsync(async () => {
        const event = await new Promise<PromiseRejectionEvent>((resolve, reject) => {
          function onRejection(event: PromiseRejectionEvent) {
            if (event.reason !== reason) return;
            clearTimeout(timeout);
            window.removeEventListener('unhandledrejection', onRejection);
            // Keep Jasmine's global error spy active through the listener's rethrow.
            setTimeout(() => resolve(event), 0);
          }
          const timeout = setTimeout(() => {
            window.removeEventListener('unhandledrejection', onRejection);
            reject(new Error('Expected a native unhandledrejection event'));
          }, 2000);
          window.addEventListener('unhandledrejection', onRejection);
          zone.runOutsideAngular(() => { void nativePromise.reject(reason); });
        });

        expect(event.isTrusted).toBeTrue();
        expect(handler).toHaveBeenCalledOnceWith(reason);
        expect(traces).toEqual([jasmine.objectContaining({
          '@type': TRACE_TYPE_EXCEPTION, message: reason.message, traceId: sessionId
        })]);
      });
    } finally {
      injector.destroy();
    }
  });

  it('reproduces the Zone.js 0.15 gap for an unhandled rejection outside Angular', async () => {
    const observeZoneError = jasmine.createSpy('observeZoneError');
    const outerZone = Zone.current.fork({
      name: 'observe-outside-angular-rejections',
      onHandleError(delegate, _current, target, error) {
        observeZoneError(error);
        return delegate.handleError(target, error);
      }
    });
    const zone = outerZone.run<NgZone>(() => new NgZone({ enableLongStackTrace: false }));
    const injector = installBrowserListener(zone);
    const reason = new Error('Zone-managed rejection');

    try {
      await new Promise<void>(resolve => zone.runOutsideAngular(() => {
        void Promise.reject(reason);
        setTimeout(resolve, 0);
      }));

      expect(observeZoneError).toHaveBeenCalledOnceWith(reason);
      expect(session.markSessionFailed).not.toHaveBeenCalled();
      expect(traces).toEqual([]);
    } finally {
      injector.destroy();
    }
  });
});
