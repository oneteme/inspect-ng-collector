import {
  NgModule,
  ModuleWithProviders,
  ENVIRONMENT_INITIALIZER,
  ErrorHandler,
  InjectionToken,
  Inject,
  Optional
} from '@angular/core';
import { HTTP_INTERCEPTORS } from '@angular/common/http';
import { HttpInterceptorService } from './http-interceptor.service';
import { GlobalErrorHandler, installUnhandledRejectionListener } from "./global-error-handler.service";
import {
  CollectorConfig,
  createInstance, refreshConfig,
  TechnicalConf,
  validateAndGetConfig
} from "./configuration";
import {
  eventTraceScheduledDispatcher,
} from "./event-trace-scheduled-dispatcher.service";

import { Router } from "@angular/router";
import { initUserActionMonitor } from "./user-action.monitor";
import { initNavigationMonitor } from './navigation.monitor';
import { initResourceUsageMonitor } from './resource-usage.monitor';
import { addReloadListener, configureReporter } from './event-bus';
import {sessionManager} from "./session-manager.service";
import {InstanceEnvironment} from "./trace.model";
import {installConsoleCapture} from "./log.monitor";

const COLLECTOR_CONFIG = new InjectionToken<CollectorConfig>('COLLECTOR_CONFIG');
const initializedConfigs = new WeakSet<TechnicalConf>();
let removeReloadListener: (() => void) | undefined;

@NgModule()
export class NgCollectorModule {

  constructor(
    @Optional() @Inject(COLLECTOR_CONFIG) config: { tech: TechnicalConf, instance: InstanceEnvironment } | null,
    @Optional() router: Router | null
  ) {
    if (config && router) {
      initializeEventsFactory(config, router)();
    }
  }

  static forRoot(configuration: CollectorConfig): ModuleWithProviders<NgCollectorModule> {
    const providers = [];
    if (configuration?.collector?.enabled) {
      try {
        let config  = initializeCollector(configuration);
        providers.push(
          { provide: COLLECTOR_CONFIG, useValue: config },
          { provide: HTTP_INTERCEPTORS, useClass: HttpInterceptorService, deps:[COLLECTOR_CONFIG], multi: true },
          { provide: ErrorHandler, useClass: GlobalErrorHandler }
         );
        if (configuration.collector.monitoring?.unhandledRejection?.enabled) {
          providers.push({
            provide: ENVIRONMENT_INITIALIZER,
            multi: true,
            useValue: installUnhandledRejectionListener
          });
        }
      } catch (e: any) {
        console.warn(`invalid Configuration, Ng-collector is disabled because of this ${e.message}`);
      }
    }
    return {ngModule: NgCollectorModule, providers : providers}
  }
}

export function initializeEventsFactory(config: {tech: TechnicalConf, instance: InstanceEnvironment }, router: Router) {
  return () => {
    configureReporter(config.tech.reporter);
    removeReloadListener?.();
    removeReloadListener = addReloadListener(() => reloadCollector(config));
    if (initializedConfigs.has(config.tech)) return;
    initializedConfigs.add(config.tech);
    initNavigationMonitor(router);
   if (config.tech.analytics) {
      initUserActionMonitor();
    }
    if (config.tech.resources) {
      initResourceUsageMonitor();
    }
    if(config.tech.logger){
      installConsoleCapture();
    }
  }
}

export function initializeCollector(config: CollectorConfig) {
  const id = crypto.randomUUID();
  const tech = validateAndGetConfig(config, id);
  configureReporter(tech.reporter);
  const dispatch = eventTraceScheduledDispatcher(tech);
  const instance = createInstance(config, id)
  dispatch.trace(instance);
  sessionManager(tech);
  return {tech: tech, instance: instance};
}

export function reloadCollector(config: {tech: TechnicalConf, instance: InstanceEnvironment }) {
  const id = crypto.randomUUID();
  refreshConfig(id, config.tech);
  const dispatch = eventTraceScheduledDispatcher(config.tech);
  config.instance.id= id;
  dispatch.trace(config.instance);
  sessionManager(config.tech);
}
