import {
  dateNow,
  HttpRequestStage,
  RestRequest,
  RestRequestCallBack,
  Mask,
  TRACE_TYPE_HTTP_REQUEST_STAGE,
  TRACE_TYPE_REST_REQUEST,
  TRACE_TYPE_REST_REQUEST_CALLBACK,
  UUID, ExceptionTrace, TraceType,
} from "./trace.model";
import { dispatchTraces, dispatchReport } from "./event-bus";
import { HttpErrorResponse, HttpHeaders, HttpRequest, HttpResponse, HttpResponseBase } from "@angular/common/http";
import { SessionManager } from "./session-manager.service";
import {createException} from "./configuration";

export const TRACE_HEADER = 'Inspect-Trace-Id';

export type ExecutionTiming = { start: number; end: number };

export class RestRequestMonitor {

  readonly id: UUID;
  readonly start: number;

  constructor(id: UUID = crypto.randomUUID(), start = dateNow()) {
    this.start = start;
    this.id = id;
  }

  preProcess(restRequest: HttpRequest<any>) {
    const url = new URL(restRequest.urlWithParams, globalThis.location.origin);
    const auth_user = extractAuthSchemeAnduser(restRequest.headers);
    dispatchTraces({...SessionManager.instance.traceSessionMaskUpdate(Mask.REST),
      "@type": TRACE_TYPE_REST_REQUEST,
      id: this.id,
      method: restRequest.method,
      protocol: url.protocol.slice(0, -1),
      host: url.hostname,
      port: url.port? Number(url.port) : 0,
      path: url.pathname,
      query: url.search.slice(1, url.search.length),
      contentType: restRequest.responseType,
      authScheme: auth_user.authScheme,
      user: auth_user.user,
      dataSize: sizeOf(restRequest.body),
      start: this.start,
    } as RestRequest);
  }

  postProcess(
    response: HttpResponseBase | null,
    error: HttpErrorResponse | null,
    end: number,
    attemptStart = this.start,
    executionTiming: ExecutionTiming = { start: attemptStart, end }
  ) {
    const callback: RestRequestCallBack = {
      "@type": TRACE_TYPE_REST_REQUEST_CALLBACK,
      id: this.id,
      dataSize: -1,
      linked: false,
      end: end
    }
    let status: number = 0, exception!: ExceptionTrace | undefined;

    // HttpResponseBase couvre à la fois HttpResponse (succès) et HttpErrorResponse (erreur HTTP)
    if (response) {
      status = response.status;
      callback.dataSize = response instanceof HttpResponse ? sizeOf(response.body) : -1;
      callback.contentType = extractContentType(response.headers);
      callback.linked = assertSessionID(this.id, response.headers);
    }

    // Erreur réseau/annulation
    if (error) {
      status = retrieveStatus(error);
      exception = createException(error, this.id, TraceType.HTTP_REQ, false);
      if(error.error){
        callback.bodyContent =  JSON.stringify(error.error);
      }
      callback.dataSize = sizeOf(error.error);
      callback.contentType = extractContentType(error.headers);
      callback.linked = assertSessionID(this.id, error.headers);
      if(exception){
        dispatchTraces(exception)
      }
    }

    callback.status = status;
    const stages = [{ name: "EXECUTION", ...executionTiming }];
    if (attemptStart < executionTiming.start) {
      stages.unshift({ name: "INITIALISATION", start: attemptStart, end: executionTiming.start });
    }
    if (executionTiming.end < end) {
      stages.push({ name: "DIGESTION", start: executionTiming.end, end });
    }
    dispatchTraces(callback, ...stages.map((stage, order) => ({
      "@type": TRACE_TYPE_HTTP_REQUEST_STAGE,
      ...stage,
      order,
      exception: order === stages.length - 1 ? exception : undefined,
      requestId: this.id
    } satisfies HttpRequestStage & { order: number; exception?: ExceptionTrace })));
  }
}

function retrieveStatus(error: any): number {
  if(!error.status){
    if(error.name === 'TimeoutError')
      return 4;
  }
  return error.status || 0 ;
}

function assertSessionID(id: string, headers: HttpHeaders) { //browser cache !?
  return headers?.get(TRACE_HEADER) == id;
}

function extractAuthSchemeAnduser(headers: any): { user: string | null, authScheme: string | null } {
  const authHeader = headers?.get('authorization');
  if (!authHeader) {
    return { authScheme: null, user: null };
  }

  const [scheme, credentials] = authHeader.split(' ');

  if (!scheme || !credentials || !['Basic', 'Bearer'].includes(scheme)) {
    return { authScheme: null, user: null };
  }

  return {
    authScheme: scheme,
    user: extractUser(scheme as 'Basic' | 'Bearer', credentials) ?? null
  };
}

function extractUser(scheme: 'Basic' | 'Bearer', authorization: string) {
  try {
    switch (scheme) {
      case "Basic":
        return atob(authorization).split(':')[0] || undefined;
      case "Bearer": {
        const payloadMatch = new RegExp(/^[^.]+\.([^.]+)\.[^.]+$/).exec(authorization);
        if (payloadMatch?.[1]) {
          return JSON.parse(atob(payloadMatch[1])).sub;
        }
        dispatchReport('Invalid Bearer token format', 'rest-request.monitor.extractUser');
        return undefined;
      }
      default:
        dispatchReport(`Unable to extract the user identifier: unsupported authentication scheme "${scheme}".`, 'rest-request.monitor.extractUser');
    }
  } catch (e) {
    dispatchReport('Unable to extract the user identifier from the request.', 'rest-request.monitor.extractUser', e);
  }
  return undefined;
}

function extractContentType(headers: any): string | undefined {
  try {
    if (headers?.has('Content-Type')) {
      return headers.get('Content-Type');
    }
  } catch (err) {
    dispatchReport('Unable to extract the request Content-Type header.', 'rest-request.monitor.extractContentType', err);
  }
  return undefined;
}

function sizeOf(body: any): number {
  if (body) {
    try {
      return new Blob([JSON.stringify(body)]).size;
    }
    catch (e) {
      dispatchReport('Unable to calculate the request body size.', 'rest-request.monitor.sizeOf', e);
    }
  }
  return -1;
}
