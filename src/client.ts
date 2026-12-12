import { computeFingerprint } from './fingerprint.js';
import { fetchSender, nodeSender } from './http.js';
import { describeRequest, type RequestLike } from './request.js';
import { DEFAULT_SCRUB_KEYS, sanitize } from './sanitize.js';
import { currentScope, newScope, runWithScope, type Scope } from './scope.js';
import { Transport } from './transport.js';
import type { CaptureOptions, EventType, Level, MonitoringEvent, MonitoringOptions, User } from './types.js';

// Server limits (docs/api.md): values are truncated here so a long message doesn't get the event rejected.
const MAX_MESSAGE = 20_000;
const MAX_SHORT = 50;
const MAX_FINGERPRINT = 191;
const MAX_BATCH = 20;

/**
 * Error-monitoring client. **Never throws**: if anything fails (incomplete
 * configuration, network, server down), the error goes to `onError` and your
 * application keeps running.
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

    // without a URL or key nothing can be sent: the client stays inert instead of throwing
    if (!options.url || !options.apiKey) {
      this.report(new Error('Monitoring: `url` or `apiKey` is missing; the client is disabled.'));
      return;
    }

    // `fetch` (the injected one or Node 18+'s global); without it, Node's http/https (down to Node 14)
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

  /** Events waiting to be sent and events dropped (queue full or rejected by the server). */
  get stats(): { pending: number; dropped: number } {
    return { pending: this.transport?.pending ?? 0, dropped: this.transport?.dropped ?? 0 };
  }

  /** Reports an exception (or any thrown value). */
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

  /** Reports a message (warning, noteworthy event). */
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

  /** Data attached to everything captured from now on (or, inside a request, only to that request). */
  setUser(user: User | null): void {
    this.activeScope().user = user ?? undefined;
  }

  setTag(key: string, value: string | number | boolean): void {
    this.activeScope().tags[key] = value;
  }

  /** Adds a custom value to the context (`extra`) of whatever is captured. */
  setContext(name: string, value: unknown): void {
    this.activeScope().extra[name] = value;
  }

  /** Opens a request context: whatever is captured inside `fn` carries its data (described at capture time). */
  runWithRequest<T>(request: RequestLike, fn: () => T): T {
    return runWithScope(newScope({ source: request }), fn);
  }

  /** Is there a request in progress in this async context? */
  get inRequest(): boolean {
    return currentScope()?.source !== undefined;
  }

  /** Sends what is pending (with `timeoutMs`, waiting no longer than that). */
  async flush(timeoutMs?: number): Promise<void> {
    try {
      await this.transport?.flush(timeoutMs);
    } catch (e) {
      this.report(e);
    }
  }

  /** Sends what is pending and stops accepting events. */
  async close(timeoutMs = 5000): Promise<void> {
    exitClients.delete(this);
    this.removeUncaughtHandlers();
    try {
      await this.transport?.close(timeoutMs);
    } catch (e) {
      this.report(e);
    }
  }

  // ── internal ─────────────────────────────────────────────────────────────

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

    // cleaned up now and then so the map doesn't grow forever
    if (this.recent.size > 500) {
      for (const [key, time] of this.recent) if (now - time > window) this.recent.delete(key);
    }

    return last !== undefined && now - last < window;
  }

  private installUncaughtHandlers(): void {
    const finish = (error: unknown, event: 'uncaughtException' | 'unhandledRejection'): void => {
      this.captureException(error, { type: 'crash', level: 'critical' });

      void this.flush(3000).finally(() => {
        // with the listener installed Node no longer exits on its own: its behavior is replicated
        // unless the application has its own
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
      // a faulty onError must not break anything
    }
  }
}

/**
 * A single `beforeExit` listener for all clients: when the process runs out of
 * work, whatever is still pending is sent before it exits.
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

/** Name, message, stack and causes of whatever was thrown (accepts values that are not `Error`). */
function describeError(error: unknown, keys: string[]): { name: string; message: string; stack?: string; extra: Record<string, unknown> } {
  if (error instanceof Error) {
    const extra: Record<string, unknown> = {};
    const cause = (error as { cause?: unknown }).cause;

    if (cause !== undefined) extra.cause = causeChain(cause, keys, 0);

    // the error's own properties (code, status...) help with diagnosis
    const own = sanitize({ ...error }, { keys });
    if (own && typeof own === 'object' && Object.keys(own).length > 0) extra.error_properties = own;

    return { name: error.name || 'Error', message: error.message, stack: error.stack, extra };
  }

  const value = sanitize(error, { keys });
  const message = typeof value === 'string' ? value : safeStringify(value);

  return { name: 'NonErrorThrown', message, extra: { thrown: value } };
}

function causeChain(cause: unknown, keys: string[], depth: number): unknown {
  if (depth >= 3) return '[cause omitted]';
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
