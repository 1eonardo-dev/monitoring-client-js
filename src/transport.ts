import type { MonitoringEvent } from './types.js';

export interface TransportOptions {
  /** URL base ya sin barra final. */
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  batchSize: number;
  flushIntervalMs: number;
  maxQueueSize: number;
  maxRetries: number;
  fetch: typeof fetch;
  onError: (error: unknown) => void;
}

type Outcome =
  | { kind: 'ok'; consumed: number }
  | { kind: 'drop'; consumed: number; dropped: number; reason: string }
  | { kind: 'retry'; consumed: number; retryAfterMs?: number; reason: string }
  | { kind: 'no-batch' };

const MAX_BACKOFF_MS = 30_000;

/**
 * Cola en memoria con envío por lotes. Nunca lanza: los fallos van a `onError`.
 * Un envío fallido por red, 429 o 5xx se reintenta con espera creciente
 * (respetando `Retry-After`); un 4xx (clave inválida, payload inválido) se
 * descarta porque reintentarlo no cambiaría nada.
 */
export class Transport {
  private queue: MonitoringEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private draining: Promise<void> | undefined;
  private batchSupported = true;
  private closed = false;
  dropped = 0;

  constructor(private readonly options: TransportOptions) {}

  get pending(): number {
    return this.queue.length;
  }

  enqueue(event: MonitoringEvent): void {
    if (this.closed) return;

    if (this.queue.length >= this.options.maxQueueSize) {
      this.queue.shift(); // se pierde el más viejo, no el que acaba de ocurrir
      this.dropped++;
    }

    this.queue.push(event);

    if (this.queue.length >= this.options.batchSize) {
      void this.flush();
    } else {
      this.schedule();
    }
  }

  /** Envía lo pendiente. Con `timeoutMs`, no espera más de eso (para apagar el proceso sin colgarlo). */
  async flush(timeoutMs?: number): Promise<void> {
    this.clearTimer();
    this.draining = (this.draining ?? Promise.resolve()).then(() => this.drain()).catch((e) => this.options.onError(e));

    const done = this.draining;

    if (timeoutMs === undefined) return done;

    let timeout: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      done,
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, timeoutMs);
      }),
    ]);
    if (timeout) clearTimeout(timeout);
  }

  async close(timeoutMs = 5000): Promise<void> {
    await this.flush(timeoutMs);
    this.closed = true;
    this.clearTimer();
  }

  private schedule(): void {
    if (this.timer) return;

    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, this.options.flushIntervalMs);
    // un temporizador pendiente no debe mantener vivo el proceso
    this.timer.unref?.();
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0) {
      const batch = this.queue.splice(0, this.options.batchSize);
      await this.deliver(batch);
    }
  }

  /** Envía un lote con reintentos; lo que no se pueda entregar se descarta con aviso a `onError`. */
  private async deliver(batch: MonitoringEvent[]): Promise<void> {
    let remaining = batch;

    for (let attempt = 0; remaining.length > 0; attempt++) {
      const outcome = await this.send(remaining);

      if (outcome.kind === 'no-batch') {
        this.batchSupported = false; // servidor sin /events/batch: se envían de a uno
        continue;
      }

      remaining = remaining.slice(outcome.consumed);

      if (outcome.kind === 'ok') {
        if (remaining.length === 0) return;
        attempt = -1;
        continue;
      }

      if (outcome.kind === 'drop') {
        this.dropped += outcome.dropped;
        this.options.onError(new Error(`Monitoring: lote descartado (${outcome.reason})`));
        if (remaining.length === 0) return;
        attempt = -1;
        continue;
      }

      // retry
      if (attempt >= this.options.maxRetries) {
        this.dropped += remaining.length;
        this.options.onError(new Error(`Monitoring: ${remaining.length} evento(s) descartado(s) tras ${attempt + 1} intentos (${outcome.reason})`));
        return;
      }

      await sleep(outcome.retryAfterMs ?? Math.min(MAX_BACKOFF_MS, 500 * 2 ** attempt));
    }
  }

  private async send(events: MonitoringEvent[]): Promise<Outcome> {
    if (this.batchSupported) {
      return this.post('/api/v1/events/batch', { events }, events.length, true);
    }

    // sin lote: se envían de a uno; ante el primer fallo se informa cuántos se entregaron
    let consumed = 0;
    for (const event of events) {
      const outcome = await this.post('/api/v1/events', event, 1, false);

      if (outcome.kind === 'drop') {
        // el evento que falló sale de la cola junto con los ya entregados
        return { kind: 'drop', consumed: consumed + 1, dropped: 1, reason: outcome.reason };
      }
      if (outcome.kind === 'retry') {
        return { ...outcome, consumed };
      }
      if (outcome.kind === 'no-batch') {
        return { kind: 'drop', consumed: consumed + 1, dropped: 1, reason: 'HTTP 404' };
      }
      consumed++;
    }

    return { kind: 'ok', consumed };
  }

  private async post(path: string, body: unknown, count: number, isBatch: boolean): Promise<Outcome> {
    let response: Response;

    try {
      response = await this.options.fetch(`${this.options.baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-API-KEY': this.options.apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch (error) {
      return { kind: 'retry', consumed: 0, reason: error instanceof Error ? error.message : 'error de red' };
    }

    const status = response.status;
    // no hace falta el cuerpo; se descarta para liberar la conexión
    void response.body?.cancel().catch(() => undefined);

    if (status >= 200 && status < 300) return { kind: 'ok', consumed: count };
    if (isBatch && status === 404) return { kind: 'no-batch' };
    if (status === 429 || status >= 500) {
      return { kind: 'retry', consumed: 0, reason: `HTTP ${status}`, retryAfterMs: retryAfter(response) };
    }

    // 401/403 (clave o app inactiva), 422 (payload inválido): reintentar no lo arregla
    return { kind: 'drop', consumed: count, dropped: count, reason: `HTTP ${status}` };
  }
}

function retryAfter(response: Response): number | undefined {
  const header = response.headers.get('retry-after');
  if (!header) return undefined;

  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.min(MAX_BACKOFF_MS, Math.max(0, seconds * 1000));

  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.min(MAX_BACKOFF_MS, Math.max(0, date - Date.now()));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
