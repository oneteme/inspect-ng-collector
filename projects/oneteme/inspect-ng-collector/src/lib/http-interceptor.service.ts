import { Injectable, Inject, InjectionToken } from '@angular/core';
import { HttpInterceptor, HttpEvent, HttpHandler, HttpRequest, HttpResponse, HttpErrorResponse, HttpResponseBase } from '@angular/common/http';
import { finalize, Observable } from 'rxjs';
import { tap } from 'rxjs/operators'
import { RestRequestMonitor, TRACE_HEADER } from "./rest-request.monitor";
import { TechnicalConf} from "./configuration";
import {dateNow, InstanceEnvironment} from "./trace.model";

export const COLLECTOR_CONFIG = new InjectionToken<TechnicalConf>('COLLECTOR_CONFIG');

@Injectable({ providedIn: 'root' })
export class HttpInterceptorService implements HttpInterceptor {

  constructor(@Inject(COLLECTOR_CONFIG) private readonly techConfig: {tech: TechnicalConf, instance: InstanceEnvironment}) {}

  intercept(req: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
    const monitor = new RestRequestMonitor();
    monitor.preProcess(req);

    const host = new URL(req.url, window.location.origin).host;
    if (!this.techConfig.tech.hostExcludes?.some((e: any) => e == host)) { // exclude les hôtes qui ne permet pas la modification des headers
      req = req.clone({ headers: req.headers.set(TRACE_HEADER, monitor.id) });
    }

    let response: HttpResponseBase | null = null;
    let error: HttpErrorResponse | null = null;
    let end: number = 0;
    return next.handle(req).pipe(tap({
      next: (event: HttpEvent<any>) => {
        if (event instanceof HttpResponse) {
          response = event;
          end = dateNow();
        }
        // Other event types (UploadProgress, DownloadProgress, etc.) are ignored for traces.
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
        monitor.postProcess(response, error, end || dateNow());
      }));
  }
}
