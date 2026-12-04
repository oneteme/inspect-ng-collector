import { dispatchTraces, dispatchReport, WIN, dispatchLog } from './event-bus';
import {
  dateNow,
  MainSession,
  MainSessionCallBack,
  Mask,
  SessionMaskUpdate,
  TRACE_TYPE_MAIN_SESSION,
  TRACE_TYPE_MAIN_SESSION_CALLBACK,
  TRACE_TYPE_SESSION_MASK_UPDATE, UUID
} from "./trace.model";
import {getOrCall, TechnicalConf} from "./configuration";

export class SessionManager {

   private static currentInstance?: SessionManager;

   static get _instance(): SessionManager {
     return SessionManager.currentInstance!;
   }

   constructor(private readonly _techConfig: TechnicalConf) {
   }

  currentSession?: MainSession;
  currentSessionCallBack?: MainSessionCallBack;
  private readonly validatedSessions = new WeakSet<MainSession>();
  private validateSessionCalled = false;

  static get instance(): SessionManager {
    return SessionManager.currentInstance!;
  }

  static initialize(tech: TechnicalConf): SessionManager {
    const instance = new SessionManager(tech);
    SessionManager.currentInstance = instance;
    return instance;
  }

  navigate(url?: string): MainSession | undefined  {
    const now = dateNow();
    if(this.currentSessionCallBack){
      if (this.currentSession) {
        this.updateSession(this.currentSession, true);
      }
      this.endSession(now);
    }
    this.validateSessionCalled = false;
    if (url) {
      const id = crypto.randomUUID();
      this.currentSession = {
        '@type': TRACE_TYPE_MAIN_SESSION,
        id: id,
        type: "VIEW",
        user: getOrCall<string>(this._techConfig.user),
        start: now,
        location: url,
        eventMask: 0,
        status: 200,
      };
      this.currentSessionCallBack = {
        '@type': TRACE_TYPE_MAIN_SESSION_CALLBACK,
        id: id,
        eventMask: 0,
        status: 200
      }
    }
    return this.currentSession
  }

  private endSession(end : number){
    this.getCurrentSessionCallBack(call =>{
      call.end = end;
      dispatchTraces(call);
    });
    this.currentSessionCallBack = undefined;
  }

  validateSession(update: boolean = true, timeout: number = Number.NaN) {
    const s = this.currentSession;
    if (Number.isNaN(timeout)) {
      this.updateSession(s, false);
    } else {
      setTimeout(() => this.updateSession(s, true), 0);
    }
  }

  hasValidateSessionBeenCalled(): boolean {
    return this.validateSessionCalled;
  }

    private updateSession(session: MainSession | undefined, update: boolean = true) {
    if (session) {
      if (this.validatedSessions.has(session)) return;
      this.validatedSessions.add(session);
      if(update){
        session.name = document.title;
        session.location = document.URL;
      }else {
        session.name = '<startup>';
      }
      if (!this._techConfig.exclude?.some((e: any) => e.test(session?.location))) {
        session.user = getOrCall<string>(this._techConfig.user)// retriying the user in case we didint have it at the start of the session
        dispatchTraces(session)
        this.validateSessionCalled = true;
      }
      if(session === this.currentSession){
        this.currentSession = undefined;
      }
    }
    else{
      dispatchReport('Unable to update the session: no active session is available.', "session-manager.SessionManager.updateSession");
    }
  }

  getCurrentSessionCallBack(fn: (s: MainSessionCallBack) => any) {
    if (this.currentSessionCallBack) {
      return fn(this.currentSessionCallBack);
    }
    dispatchReport('Unable to execute the session callback: no active session is available.', 'session-manager.SessionManager.getCurrentSessionCallBack');
    return undefined;
  }

  currentSessionID(): UUID | undefined {
    return this.getCurrentSessionCallBack(s=> s.id);
  }
  markSessionFailed(){
    return this.getCurrentSessionCallBack(s => {
      s.status = 400;
      return s.id
    })
  }
  traceSessionMaskUpdate(mask: Mask){
    const req = this.getCurrentSessionCallBack(s=>{
      if ((s.eventMask & mask) !== mask) {
        s.eventMask |= mask;
        if(this.hasValidateSessionBeenCalled()){
          dispatchTraces({
            "@type": TRACE_TYPE_SESSION_MASK_UPDATE,
            id: s.id,
            main: true,
            mask: s.eventMask
          } as SessionMaskUpdate);
        }
      }
      return {sessionId:s.id};
    });
    return req || {};
  }



  info(message: string) {
    this.log("INFO", message);
  }

  warn(message: string) {
    this.log("WARN", message);
  }

  error(message: string) {
    this.log("ERROR", message);
  }

  private log(type: string, message: string){
    if (message) {

      this.getCurrentSessionCallBack(s=> dispatchLog(type, message, this.traceSessionMaskUpdate(Mask.EVENT).sessionId)); // update mask
    }
  }
}

export function sessionlogger(): SessionManager {
  return SessionManager.instance;
}

export function sessionManager(tech: TechnicalConf){
  const instance = SessionManager.initialize(tech);
  WIN["inspect-session-manager"] = instance;
}
