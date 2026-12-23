import {
  HttpErrorResponse,
  HttpEvent,
  HttpEventType,
  HttpHandler,
  HttpHeaders,
  HttpHeaderResponse,
  HttpRequest,
  HttpResponse
} from '@angular/common/http';
import { defer, EMPTY, NEVER, Observable, of, retry, throwError } from 'rxjs';
import { mockPerformanceClock } from '../../test-utils/performance-clock';
import { addTraceListener } from './event-bus';
import { HttpInterceptorService } from './http-interceptor.service';
import { SessionManager } from './session-manager.service';
import { TechnicalConf } from './configuration';
import {
  InstanceEnvironment,
  TRACE_TYPE_EXCEPTION,
  TRACE_TYPE_HTTP_REQUEST_STAGE,
  TRACE_TYPE_REST_REQUEST,
  TRACE_TYPE_REST_REQUEST_CALLBACK
} from './trace.model';
import { TRACE_HEADER } from './rest-request.monitor';

describe('HttpInterceptorService', () => {
  interface CapturedTrace {
    '@type'?: string;
    id?: string;
    start?: number;
    end?: number;
    status?: number;
    requestId?: string;
    name?: string;
  }

  const sessionId = '00000000-0000-4000-8000-000000000001';
  const instance: InstanceEnvironment = {
    id: '00000000-0000-4000-8000-000000000002',
    resource: {},
    namespace: 'team'
  };
  let capturedTraces: CapturedTrace[];
  let removeTraceListener: () => void;
  let resourceEntries: jasmine.Spy<typeof performance.getEntriesByName>;

  function createService(hostExcludes?: string[]): HttpInterceptorService {
    const tech: TechnicalConf = {
      queueCapacity: 1,
      interval: 1,
      instanceApi: 'https://collector.example/instance',
      sessionApi: 'https://collector.example/session',
      hostExcludes,
      debugMode: false,
      analytics: false,
      resources: false,
      storage: false,
      logger: false,
      reporter: false,
      namespaceHeader: '',
      enabled: true
    };
    return new HttpInterceptorService({ tech, instance });
  }

  function request(url = '/api/items'): HttpRequest<unknown> {
    return new HttpRequest('GET', url, {
      headers: new HttpHeaders({ 'X-Test': 'present' })
    });
  }

  function trace(type: string): CapturedTrace | undefined {
    return capturedTraces.find(item => item['@type'] === type);
  }

  function stages(): CapturedTrace[] {
    return capturedTraces.filter(item => item['@type'] === TRACE_TYPE_HTTP_REQUEST_STAGE);
  }

  function resourceTiming(startTime: number, responseEnd: number): PerformanceEntry {
    return { startTime, responseEnd, initiatorType: 'xmlhttprequest' } as PerformanceResourceTiming;
  }

  beforeEach(() => {
    resourceEntries = spyOn(performance, 'getEntriesByName').and.returnValue([]);
    capturedTraces = [];
    SessionManager.initialize({
      queueCapacity: 1,
      interval: 1,
      instanceApi: 'https://collector.example/instance',
      sessionApi: 'https://collector.example/session',
      debugMode: false,
      analytics: false,
      resources: false,
      storage: false,
      logger: false,
      reporter: false,
      namespaceHeader: '',
      enabled: true
    });
    spyOn(SessionManager.instance, 'traceSessionMaskUpdate').and.returnValue({ sessionId });
    removeTraceListener = addTraceListener(event => {
      const detail = (event as CustomEvent<{ traces: CapturedTrace[] }>).detail;
      capturedTraces.push(...detail.traces);
    });
  });

  afterEach(() => {
    removeTraceListener();
  });

  it('adds a trace header while preserving existing headers', () => {
    const original = request();
    const handle = jasmine.createSpy('handle').and.returnValue(
      of(new HttpResponse({ status: 200, body: { ok: true } }))
    );

    createService().intercept(original, { handle }).subscribe();

    const forwarded = handle.calls.mostRecent().args[0] as HttpRequest<unknown>;
    expect(forwarded).not.toBe(original);
    expect(forwarded.reportProgress).toBeFalse();
    expect(forwarded.headers.get('X-Test')).toBe('present');
    expect(forwarded.headers.get(TRACE_HEADER)).toEqual(jasmine.any(String));
    expect(forwarded.headers.get(TRACE_HEADER)).not.toBe('');
  });

  it('does not add a trace header for an excluded host', () => {
    const handle = jasmine.createSpy('handle').and.returnValue(
      of(new HttpResponse({ status: 200 }))
    );

    createService(['api.example']).intercept(request('https://api.example/items'), { handle }).subscribe();

    const forwarded = handle.calls.mostRecent().args[0] as HttpRequest<unknown>;
    expect(forwarded.headers.has(TRACE_HEADER)).toBeFalse();
  });

  it('forwards a successful response and emits request and completion traces', () => {
    const response = new HttpResponse({
      status: 200,
      body: { result: 'ok' },
      headers: new HttpHeaders({ 'Content-Type': 'application/json' })
    });
    const handle = jasmine.createSpy('handle').and.returnValue(of(response));
    let received: HttpEvent<unknown> | undefined;

    createService().intercept(request(), { handle }).subscribe(event => received = event);

    expect(received).toBe(response);
    expect(trace(TRACE_TYPE_REST_REQUEST)).toBeDefined();
    expect(trace(TRACE_TYPE_REST_REQUEST_CALLBACK)?.status).toBe(200);
    expect(stages()).toEqual([
      jasmine.objectContaining({ name: 'EXECUTION' })
    ]);
  });

  it('ignores progress events when building the completion trace', () => {
    const progress: HttpEvent<unknown> = {
      type: HttpEventType.DownloadProgress,
      loaded: 10,
      total: 20
    };
    const response = new HttpResponse({ status: 204 });
    const handle = jasmine.createSpy('handle').and.returnValue(of(progress, response));

    createService().intercept(request(), { handle }).subscribe();

    expect(trace(TRACE_TYPE_REST_REQUEST_CALLBACK)?.status).toBe(204);
    expect(capturedTraces.filter(item => item['@type'] === TRACE_TYPE_REST_REQUEST_CALLBACK)).toHaveSize(1);
  });

  it('forwards response headers without completing the request before the body arrives', () => {
    const headers = new HttpHeaderResponse({ status: 200 });
    const response = new HttpResponse({ status: 200, body: { ok: true } });
    const handle: HttpHandler = { handle: () => of(headers, response) };
    const received: HttpEvent<unknown>[] = [];

    createService().intercept(request(), handle).subscribe(event => {
      received.push(event);
      expect(trace(TRACE_TYPE_REST_REQUEST_CALLBACK)).toBeUndefined();
    });

    expect(received).toEqual([headers, response]);
    expect(trace(TRACE_TYPE_REST_REQUEST_CALLBACK)?.status).toBe(200);
  });

  it('records cancellation after headers instead of treating headers as a complete response', () => {
    const handle: HttpHandler = {
      handle: () => new Observable(subscriber => {
        subscriber.next(new HttpHeaderResponse({ status: 200 }));
      })
    };
    const subscription = createService().intercept(request(), handle).subscribe();
    expect(trace(TRACE_TYPE_REST_REQUEST_CALLBACK)).toBeUndefined();
    subscription.unsubscribe();
    expect(trace(TRACE_TYPE_REST_REQUEST_CALLBACK)?.status).toBe(10);
  });

  it('rethrows HTTP errors and emits an error completion trace', () => {
    const clock = mockPerformanceClock(500, 1000);
    resourceEntries.and.returnValue([resourceTiming(510, 540)]);
    const error = new HttpErrorResponse({
      status: 500,
      statusText: 'Server Error',
      error: { message: 'failure' },
      url: '/api/items'
    });
    const handle = jasmine.createSpy('handle').and.returnValue(
      throwError(() => {
        clock.and.returnValue(550);
        return error;
      })
    );
    let receivedError: unknown;

    createService().intercept(request(), { handle }).subscribe({
      error: received => receivedError = received
    });

    expect(receivedError).toBe(error);
    expect(trace(TRACE_TYPE_EXCEPTION)).toBeDefined();
    expect(trace(TRACE_TYPE_REST_REQUEST_CALLBACK)?.status).toBe(500);
    expect(stages()).toEqual([
      jasmine.objectContaining({ name: 'INITIALISATION', start: 1.5, end: 1.51, exception: undefined }),
      jasmine.objectContaining({ name: 'EXECUTION', end: 1.54, exception: undefined }),
      jasmine.objectContaining({ name: 'DIGESTION', start: 1.54, end: 1.55, exception: trace(TRACE_TYPE_EXCEPTION) })
    ]);
  });

  it('records an empty response as a cancelled request', () => {
    const handle = jasmine.createSpy('handle').and.returnValue(EMPTY);

    createService().intercept(request(), { handle }).subscribe();

    expect(trace(TRACE_TYPE_REST_REQUEST_CALLBACK)?.status).toBe(10);
  });

  it('records an unsubscribed request as cancelled', () => {
    const clock = mockPerformanceClock(1500);
    resourceEntries.and.returnValue([resourceTiming(1505, 1510)]);
    const handle = jasmine.createSpy('handle').and.returnValue(NEVER);
    const subscription = createService().intercept(request(), { handle }).subscribe();

    clock.and.returnValue(1545);
    subscription.unsubscribe();

    expect(trace(TRACE_TYPE_REST_REQUEST_CALLBACK)).toEqual(jasmine.objectContaining({ status: 10, end: 1.545 }));
    expect(stages()).toEqual([
      jasmine.objectContaining({ name: 'EXECUTION', start: 1.5, end: 1.545 })
    ]);
    expect(resourceEntries).not.toHaveBeenCalled();
  });

  it('handles a missing host exclusion list', () => {
    const handle = jasmine.createSpy('handle').and.returnValue(
      of(new HttpResponse({ status: 200 }))
    );

    createService().intercept(request(), { handle }).subscribe();

    const forwarded = handle.calls.mostRecent().args[0] as HttpRequest<unknown>;
    expect(forwarded.headers.has(TRACE_HEADER)).toBeTrue();
  });

  it('starts REST timing at subscription and uses the single Resource Timing entry to split the stages', () => {
    const clock = mockPerformanceClock(400, 1000);
    resourceEntries.and.returnValue([resourceTiming(510, 540)]);
    const handle = jasmine.createSpy<HttpHandler['handle']>('handle').and.returnValue(
      new Observable<HttpEvent<unknown>>(subscriber => {
        clock.and.returnValue(550);
        subscriber.next(new HttpResponse({ status: 200 }));
        subscriber.complete();
      })
    );

    const url = '/api/items?sort=name#top';
    const events = createService().intercept(request(url), { handle });
    expect(handle).toHaveBeenCalledTimes(1);
    expect(trace(TRACE_TYPE_REST_REQUEST)).toBeUndefined();
    const id = handle.calls.mostRecent().args[0].headers.get(TRACE_HEADER);
    expect(id).toEqual(jasmine.any(String));

    clock.and.returnValue(500);
    events.subscribe();

    expect(resourceEntries).toHaveBeenCalledOnceWith(new URL('/api/items?sort=name', document.baseURI).href, 'resource');
    expect(trace(TRACE_TYPE_REST_REQUEST)).toEqual(jasmine.objectContaining({ id, start: 1.5 }));
    expect(trace(TRACE_TYPE_REST_REQUEST_CALLBACK)).toEqual(jasmine.objectContaining({ id, end: 1.55 }));
    expect(stages()).toEqual([
      jasmine.objectContaining({ name: 'INITIALISATION', start: 1.5, end: 1.51, requestId: id, order: 0 }),
      jasmine.objectContaining({ name: 'EXECUTION', start: 1.51, end: 1.54, requestId: id, order: 1 }),
      jasmine.objectContaining({ name: 'DIGESTION', start: 1.54, end: 1.55, requestId: id, order: 2 })
    ]);
  });

  for (const [label, entries, retryStages] of [
    ['with', [resourceTiming(5510, 5540)], [
      { name: 'INITIALISATION', start: 6.5, end: 6.51 },
      { name: 'EXECUTION', start: 6.51, end: 6.54 },
      { name: 'DIGESTION', start: 6.54, end: 6.55 }
    ]],
    ['without', [], [
      { name: 'EXECUTION', start: 6.5, end: 6.55 }
    ]]
  ] as const) {
    it(`excludes retry backoff from the stages ${label} Resource Timing`, () => {
      const clock = mockPerformanceClock(500, 1000);
      let attempts = 0;
      const response = new HttpResponse({ status: 200 });
      const handle: HttpHandler = {
        handle: () => defer(() => {
          if (++attempts === 1) return throwError(() => new HttpErrorResponse({ status: 503 }));
          resourceEntries.and.returnValue([...entries]);
          clock.and.returnValue(5550);
          return of(response);
        })
      };
      const received = jasmine.createSpy('received');

      createService().intercept(request(), handle).pipe(retry({
        count: 1,
        delay: () => {
          clock.and.returnValue(5500);
          return of(undefined);
        }
      })).subscribe(received);

      expect(received).toHaveBeenCalledOnceWith(response);
      expect(capturedTraces.filter(item => item['@type'] === TRACE_TYPE_REST_REQUEST))
        .toEqual([jasmine.objectContaining({ start: 1.5 })]);
      expect(stages().map(({ name, start, end }) => ({ name, start, end }))).toEqual([
        { name: 'EXECUTION', start: 1.5, end: 1.5 },
        ...retryStages
      ]);
    });
  }

  it('omits INITIALISATION if the monitor and browser start timestamps are equal', () => {
    const clock = mockPerformanceClock(500, 1000);
    resourceEntries.and.returnValue([resourceTiming(500, 540)]);
    const handle: HttpHandler = {
      handle: () => new Observable(subscriber => {
        clock.and.returnValue(550);
        subscriber.next(new HttpResponse({ status: 200 }));
        subscriber.complete();
      })
    };

    createService().intercept(request(), handle).subscribe();

    expect(stages()).toEqual([
      jasmine.objectContaining({ name: 'EXECUTION', start: 1.5, end: 1.54, order: 0 }),
      jasmine.objectContaining({ name: 'DIGESTION', start: 1.54, end: 1.55, order: 1 })
    ]);
  });

  it('omits DIGESTION if the browser and Angular end timestamps are equal', () => {
    const clock = mockPerformanceClock(500, 1000);
    resourceEntries.and.returnValue([resourceTiming(510, 550)]);
    const handle: HttpHandler = {
      handle: () => new Observable(subscriber => {
        clock.and.returnValue(550);
        subscriber.next(new HttpResponse({ status: 200 }));
        subscriber.complete();
      })
    };

    createService().intercept(request(), handle).subscribe();

    expect(stages()).toEqual([
      jasmine.objectContaining({ name: 'INITIALISATION', start: 1.5, end: 1.51 }),
      jasmine.objectContaining({ name: 'EXECUTION', start: 1.51, end: 1.55 })
    ]);
  });

  for (const [label, entries] of [
    ['missing', []],
    ['multiple', [resourceTiming(480, 490), resourceTiming(510, 540)]],
    ['from an earlier request', [resourceTiming(480, 490)]]
  ] as const) {
    it(`uses REST timestamps for EXECUTION when the browser timing is ${label}`, () => {
      const clock = mockPerformanceClock(500, 1000);
      resourceEntries.and.returnValue([...entries]);
      const handle: HttpHandler = {
        handle: () => new Observable(subscriber => {
          clock.and.returnValue(550);
          subscriber.next(new HttpResponse({ status: 200 }));
          subscriber.complete();
        })
      };

      createService().intercept(request(), handle).subscribe();

      expect(stages()).toEqual([
        jasmine.objectContaining({ name: 'EXECUTION', start: 1.5, end: 1.55 })
      ]);
    });
  }
});
