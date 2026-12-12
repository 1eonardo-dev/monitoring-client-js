import type { HttpResponse, Sender } from './http.js';
import type { MonitoringEvent } from './types.js';

export interface TransportOptions {
  /** Base URL without the trailing slash. */
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  batchSize: number;
  flushIntervalMs: number;
  maxQueueSize: number;
  maxRetries: number;
  send: Sender;
  onError: (error: unknown) => void;
}

type Outcome =
  | { kind: 'ok'; consumed: number }
  | { kind: 'drop'; consumed: number; dropped: number; reason: string }
  | { kind: 'retry'; consumed: number; retryAfterMs?: number; reason: string }
  | { kind: 'no-batch' };

const MAX_BACKOFF_MS = 30_000;

/**
 * In-memory queue with batched sending. Never throws: failures go to `onError`.
 * A send that fails because of network, 429 or 5xx is retried with growing backoff
 * (honoring `Retry-After`); a 4xx (invalid key, invalid payload) is
 * dropped because retrying it would change nothing.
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
      this.queue.shift(); // the oldest is lost, not the one that just happened
      this.dropped++;
    }

    this.queue.push(event);

    if (this.queue.length >= this.options.batchSize) {
      void this.flush();
    } else {
      this.schedule();
    }
  }

  /** Sends what is pending. With `timeoutMs`, it waits no longer than that (to shut the process down without hanging it). */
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
    // a pending timer must not keep the process alive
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

  /** Sends a batch with retries; whatever can't be delivered is dropped, notifying `onError`. */
  private async deliver(batch: MonitoringEvent[]): Promise<void> {
    let remaining = batch;

    for (let attempt = 0; remaining.length > 0; attempt++) {
      const outcome = await this.send(remaining);

      if (outcome.kind === 'no-batch') {
        this.batchSupported = false; // server without /events/batch: events are sent one by one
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
        this.options.onError(new Error(`Monitoring: batch dropped (${outcome.reason})`));
        if (remaining.length === 0) return;
        attempt = -1;
        continue;
      }

      // retry
      if (attempt >= this.options.maxRetries) {
        this.dropped += remaining.length;
        this.options.onError(new Error(`Monitoring: ${remaining.length} event(s) dropped after ${attempt + 1} attempts (${outcome.reason})`));
        return;
      }

      await sleep(outcome.retryAfterMs ?? Math.min(MAX_BACKOFF_MS, 500 * 2 ** attempt));
    }
  }

  private async send(events: MonitoringEvent[]): Promise<Outcome> {
    if (this.batchSupported) {
      return this.post('/api/v1/events/batch', { events }, events.length, true);
    }

    // without batch: sent one by one; on the first failure, reports how many were delivered
    let consumed = 0;
    for (const event of events) {
      const outcome = await this.post('/api/v1/events', event, 1, false);

      if (outcome.kind === 'drop') {
        // the failed event leaves the queue along with those already delivered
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
    let response: HttpResponse;

    try {
      response = await this.options.send(
        `${this.options.baseUrl}${path}`,
        JSON.stringify(body),
        { 'Content-Type': 'application/json', Accept: 'application/json', 'X-API-KEY': this.options.apiKey },
        this.options.timeoutMs,
      );
    } catch (error) {
      return { kind: 'retry', consumed: 0, reason: error instanceof Error ? error.message : 'network error' };
    }

    const status = response.status;

    if (status >= 200 && status < 300) return { kind: 'ok', consumed: count };
    if (isBatch && status === 404) return { kind: 'no-batch' };
    if (status === 429 || status >= 500) {
      return { kind: 'retry', consumed: 0, reason: `HTTP ${status}`, retryAfterMs: retryAfter(response.retryAfter) };
    }

    // 401/403 (inactive key or app), 422 (invalid payload): retrying won't fix it
    return { kind: 'drop', consumed: count, dropped: count, reason: `HTTP ${status}` };
  }
}

function retryAfter(header: string | null): number | undefined {
  if (!header) return undefined;

  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.min(MAX_BACKOFF_MS, Math.max(0, seconds * 1000));

  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.min(MAX_BACKOFF_MS, Math.max(0, date - Date.now()));
}


function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
