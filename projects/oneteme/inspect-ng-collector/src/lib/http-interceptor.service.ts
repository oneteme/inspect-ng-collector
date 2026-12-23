import { Injectable, Inject, InjectionToken } from '@angular/core';
import {
  HttpInterceptor, HttpEvent, HttpHandler, HttpRequest, HttpResponse, HttpErrorResponse, HttpResponseBase
} from '@angular/common/http';
import { defer, finalize, Observable } from 'rxjs';
import { tap } from 'rxjs/operators'
import { ExecutionTiming, RestRequestMonitor, TRACE_HEADER } from "./rest-request.monitor";
import { TechnicalConf} from "./configuration";
import {dateNow, InstanceEnvironment} from "./trace.model";

export const COLLECTOR_CONFIG = new InjectionToken<TechnicalConf>('COLLECTOR_CONFIG');

@Injectable({ providedIn: 'root' })
export class HttpInterceptorService implements HttpInterceptor {

  constructor(@Inject(COLLECTOR_CONFIG) private readonly techConfig: {tech: TechnicalConf, instance: InstanceEnvironment}) {}

  intercept(req: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
    const id = crypto.randomUUID();
    const originalRequest = req;

    const host = new URL(req.urlWithParams, window.location.origin).host;
    if (!this.techConfig.tech.hostExcludes?.some((e: any) => e == host)) { // exclude les hôtes qui ne permet pas la modification des headers
      req = req.clone({ headers: req.headers.set(TRACE_HEADER, id) });
    }

    const events = next.handle(req);
    let requestMonitor: RestRequestMonitor | undefined;
    return defer(() => {
      const subscribedAt = performance.now();
      const attemptStart = toEpochSeconds(subscribedAt);
      if (!requestMonitor) {
        requestMonitor = new RestRequestMonitor(id, attemptStart);
        requestMonitor.preProcess(originalRequest);
      }
      const monitor = requestMonitor;
      let response: HttpResponseBase | null = null;
      let error: HttpErrorResponse | null = null;
      let end: number = 0;
      return events.pipe(
        tap({
          next: event => {
            if (event instanceof HttpResponse) {
              response = event;
              end = dateNow();
            }
          },
          error: (err: HttpErrorResponse) => {
            error = err;
            end = dateNow();
          }
        }),
        finalize(() => {
          // Si pas de réponse et pas d'erreur capturé, la requête a été annulée
          if (!response && !error) {
            error = new HttpErrorResponse({
              error: 'The request was cancelled before completion',
              status: 10,
              statusText: 'Cancelled',
              url: req.url
            });
          }
          const executionTiming = end ? getExecutionTiming(req.urlWithParams, subscribedAt, end) : undefined;
          monitor.postProcess(response, error, end || dateNow(), attemptStart, executionTiming);
        }));
    });
  }
}

function toEpochSeconds(timestamp: number): number {
  return (performance.timeOrigin + timestamp) / 1_000;
}

function getExecutionTiming(
  requestUrl: string, subscribedAt: number, completedAt: number
): ExecutionTiming | undefined {
  const url = new URL(requestUrl, document.baseURI);
  url.hash = '';
  const entries = performance.getEntriesByName(url.href, 'resource') as PerformanceResourceTiming[];
  if (entries.length !== 1) return undefined;

  const { initiatorType, startTime, responseEnd } = entries[0];
  if (initiatorType !== 'fetch' && initiatorType !== 'xmlhttprequest') return undefined;

  const end = toEpochSeconds(responseEnd);
  if (startTime >= subscribedAt && responseEnd > startTime && end <= completedAt) {
    return { start: toEpochSeconds(startTime), end };
  }
  return undefined;
}
