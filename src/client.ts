import { computeFingerprint } from './fingerprint.js';
import { fetchSender, nodeSender } from './http.js';
import { describeRequest, type RequestLike } from './request.js';
import { DEFAULT_SCRUB_KEYS, sanitize } from './sanitize.js';
import { currentScope, newScope, runWithScope, type Scope } from './scope.js';
import { Transport } from './transport.js';
import type { CaptureOptions, EventType, Level, MonitoringEvent, MonitoringOptions, User } from './types.js';

// Límites del servidor (docs/api.md): se recorta aquí para que un mensaje largo no haga rechazar el evento.
const MAX_MESSAGE = 20_000;
const MAX_SHORT = 50;
const MAX_FINGERPRINT = 191;
const MAX_BATCH = 20;

/**
 * Cliente del servicio de monitoreo de errores. **Nunca lanza**: si algo falla (configuración
 * incompleta, red, servidor caído), el error va a `onError` y tu aplicación
 * sigue funcionando.
 */
export class MonitoringClient {
  readonly options: Required<Pick<MonitoringOptions, 'platform' | 'captureBody' | 'maxBodyBytes' | 'dedupeWindowMs'>> & MonitoringOptions;
  private readonly transport: Transport | undefined;
  private readonly scrubKeys: string[];
  private readonly globalScope: Scope = newScope();
  private readonly recent = new Map<string, number>();
  private uncaughtHandlers: { uncaught: (e: unknown) => void; rejection: (e: unknown) => void } | undefined;

  constructor(options: MonitoringOptions) {
    this.options = {
      ...options,
      platform: options.platform ?? 'javascript',
      captureBody: options.captureBody ?? true,
      maxBodyBytes: options.maxBodyBytes ?? 8192,
      dedupeWindowMs: options.dedupeWindowMs ?? 0,
    };
    this.scrubKeys = options.scrubKeys ?? DEFAULT_SCRUB_KEYS;

    // sin URL o clave no se puede enviar: el cliente queda inerte en vez de lanzar
    if (!options.url || !options.apiKey) {
      this.report(new Error('Monitoring: faltan `url` o `apiKey`; el cliente quedó desactivado.'));
      return;
    }

    // `fetch` (el inyectado o el global de Node 18+); sin él, http/https de Node (hasta Node 14)
    const send = options.fetch ? fetchSender(options.fetch) : typeof fetch === 'function' ? fetchSender(fetch) : nodeSender();

    this.transport = new Transport({
      baseUrl: options.url.replace(/\/+$/, ''),
      apiKey: options.apiKey,
      timeoutMs: options.timeoutMs ?? 5000,
      batchSize: Math.min(MAX_BATCH, Math.max(1, options.batchSize ?? MAX_BATCH)),
      flushIntervalMs: options.flushIntervalMs ?? 2000,
      maxQueueSize: Math.max(1, options.maxQueueSize ?? 100),
      maxRetries: options.maxRetries ?? 3,
      send,
      onError: (error) => this.report(error),
    });

    if (options.captureUncaught) this.installUncaughtHandlers();
  }

  get enabled(): boolean {
    return this.transport !== undefined;
  }

  /** Eventos esperando envío y eventos descartados (cola llena o rechazados por el servidor). */
  get stats(): { pending: number; dropped: number } {
    return { pending: this.transport?.pending ?? 0, dropped: this.transport?.dropped ?? 0 };
  }

  /** Reporta una excepción (o cualquier valor lanzado). */
  captureException(error: unknown, options: CaptureOptions = {}): void {
    try {
      const { name, message, stack, extra } = describeError(error, this.scrubKeys);
      const type: EventType = options.type ?? 'exception';
      const level: Level = options.level ?? 'error';

      this.enqueue({
        type,
        level,
        message: `${name}: ${message}`.slice(0, MAX_MESSAGE),
        fingerprint: options.fingerprint ?? computeFingerprint(name, message, stack),
        context: { name, ...(stack ? { stack } : {}), ...extra },
      }, options);
    } catch (e) {
      this.report(e);
    }
  }

  /** Reporta un mensaje (aviso, hecho relevante). */
  captureMessage(message: string, level: Level = 'info', options: CaptureOptions = {}): void {
    try {
      const type: EventType = options.type ?? (level === 'warning' ? 'warning' : level === 'error' || level === 'critical' ? 'error' : 'log');

      this.enqueue({
        type,
        level,
        message: String(message).slice(0, MAX_MESSAGE),
        fingerprint: options.fingerprint ?? computeFingerprint('message', String(message)),
        context: {},
      }, options);
    } catch (e) {
      this.report(e);
    }
  }

  /** Datos que acompañan a todo lo que se capture desde ahora (o, dentro de una petición, solo en ella). */
  setUser(user: User | null): void {
    this.activeScope().user = user ?? undefined;
  }

  setTag(key: string, value: string | number | boolean): void {
    this.activeScope().tags[key] = value;
  }

  /** Agrega un valor propio al contexto (`extra`) de lo que se capture. */
  setContext(name: string, value: unknown): void {
    this.activeScope().extra[name] = value;
  }

  /** Abre el contexto de una petición: lo capturado dentro de `fn` lleva sus datos (descritos al capturar). */
  runWithRequest<T>(request: RequestLike, fn: () => T): T {
    return runWithScope(newScope({ source: request }), fn);
  }

  /** ¿Hay una petición en curso en este contexto asíncrono? */
  get inRequest(): boolean {
    return currentScope()?.source !== undefined;
  }

  /** Envía lo pendiente (con `timeoutMs`, sin esperar más que eso). */
  async flush(timeoutMs?: number): Promise<void> {
    try {
      await this.transport?.flush(timeoutMs);
    } catch (e) {
      this.report(e);
    }
  }

  /** Envía lo pendiente y deja de aceptar eventos. */
  async close(timeoutMs = 5000): Promise<void> {
    exitClients.delete(this);
    this.removeUncaughtHandlers();
    try {
      await this.transport?.close(timeoutMs);
    } catch (e) {
      this.report(e);
    }
  }

  // ── interno ──────────────────────────────────────────────────────────────

  private activeScope(): Scope {
    return currentScope() ?? this.globalScope;
  }

  private enqueue(event: MonitoringEvent, capture: CaptureOptions): void {
    if (!this.transport) return;

    const scope = currentScope();
    const user = capture.user ?? scope?.user ?? this.globalScope.user;
    const tags = { ...this.globalScope.tags, ...scope?.tags, ...capture.tags };
    const extra = { ...this.globalScope.extra, ...scope?.extra, ...capture.extra };
    const clean = (value: unknown) => sanitize(value, { keys: this.scrubKeys });

    const request = scope?.source
      ? describeRequest(scope.source, { keys: this.scrubKeys, captureBody: this.options.captureBody, maxBodyBytes: this.options.maxBodyBytes })
      : undefined;

    const context: Record<string, unknown> = {
      ...event.context,
      ...(this.options.environment ? { environment: this.options.environment } : {}),
      ...(request ? { request, request_id: request.id } : {}),
      ...(user ? { user: clean(user) } : {}),
      ...(Object.keys(tags).length > 0 ? { tags } : {}),
      ...(Object.keys(extra).length > 0 ? { extra: clean(extra) } : {}),
      runtime: runtimeInfo(),
    };

    let payload: MonitoringEvent | null = {
      ...event,
      platform: this.options.platform.slice(0, MAX_SHORT),
      ...(this.options.version ? { version: this.options.version.slice(0, MAX_SHORT) } : {}),
      fingerprint: event.fingerprint?.slice(0, MAX_FINGERPRINT),
      context,
    };

    if (this.isDuplicate(payload.fingerprint)) return;

    if (this.options.beforeSend) {
      payload = this.options.beforeSend(payload);
      if (!payload) return;
    }

    this.transport.enqueue(payload);

    if (this.options.flushOnExit !== false) {
      exitClients.add(this);
      ensureExitHook();
    }
  }

  private isDuplicate(fingerprint: string | undefined): boolean {
    const window = this.options.dedupeWindowMs;
    if (window <= 0 || !fingerprint) return false;

    const now = Date.now();
    const last = this.recent.get(fingerprint);
    this.recent.set(fingerprint, now);

    // se limpia de vez en cuando para que el mapa no crezca sin fin
    if (this.recent.size > 500) {
      for (const [key, time] of this.recent) if (now - time > window) this.recent.delete(key);
    }

    return last !== undefined && now - last < window;
  }

  private installUncaughtHandlers(): void {
    const finish = (error: unknown, event: 'uncaughtException' | 'unhandledRejection'): void => {
      this.captureException(error, { type: 'crash', level: 'critical' });

      void this.flush(3000).finally(() => {
        // con el listener instalado Node ya no termina solo: se replica su comportamiento
        // salvo que la aplicación tenga el suyo propio
        const others = (process as NodeJS.EventEmitter).listeners(event).filter((l) => l !== handler && l !== rejection);
        if (others.length === 0) {
          console.error(error);
          process.exit(1);
        }
      });
    };

    const handler = (error: unknown) => finish(error, 'uncaughtException');
    const rejection = (reason: unknown) => finish(reason, 'unhandledRejection');

    this.uncaughtHandlers = { uncaught: handler, rejection };
    process.on('uncaughtException', handler);
    process.on('unhandledRejection', rejection);
  }

  private removeUncaughtHandlers(): void {
    if (!this.uncaughtHandlers) return;

    process.off('uncaughtException', this.uncaughtHandlers.uncaught);
    process.off('unhandledRejection', this.uncaughtHandlers.rejection);
    this.uncaughtHandlers = undefined;
  }

  private report(error: unknown): void {
    try {
      this.options.onError?.(error);
    } catch {
      // un onError defectuoso no puede romper nada
    }
  }
}

/**
 * Un único listener de `beforeExit` para todos los clientes: al quedarse sin
 * trabajo el proceso, se envía lo que quede pendiente antes de terminar.
 */
const exitClients = new Set<MonitoringClient>();
let exitHookInstalled = false;

function ensureExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;

  process.on('beforeExit', () => {
    for (const client of exitClients) {
      if (client.stats.pending > 0) void client.flush(5000);
    }
  });
}

/** Nombre, mensaje, stack y causas de lo que se haya lanzado (acepta valores que no son `Error`). */
function describeError(error: unknown, keys: string[]): { name: string; message: string; stack?: string; extra: Record<string, unknown> } {
  if (error instanceof Error) {
    const extra: Record<string, unknown> = {};
    const cause = (error as { cause?: unknown }).cause;

    if (cause !== undefined) extra.cause = causeChain(cause, keys, 0);

    // propiedades propias del error (code, status...) ayudan a diagnosticar
    const own = sanitize({ ...error }, { keys });
    if (own && typeof own === 'object' && Object.keys(own).length > 0) extra.error_properties = own;

    return { name: error.name || 'Error', message: error.message, stack: error.stack, extra };
  }

  const value = sanitize(error, { keys });
  const message = typeof value === 'string' ? value : safeStringify(value);

  return { name: 'NonErrorThrown', message, extra: { thrown: value } };
}

function causeChain(cause: unknown, keys: string[], depth: number): unknown {
  if (depth >= 3) return '[causa omitida]';
  if (cause instanceof Error) {
    const next = (cause as { cause?: unknown }).cause;
    return { name: cause.name, message: cause.message, stack: cause.stack, ...(next !== undefined ? { cause: causeChain(next, keys, depth + 1) } : {}) };
  }

  return sanitize(cause, { keys });
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function runtimeInfo(): Record<string, unknown> {
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    pid: process.pid,
    uptime_s: Math.round(process.uptime()),
    memory_mb: Math.round(process.memoryUsage().rss / 1024 / 1024),
  };
}
