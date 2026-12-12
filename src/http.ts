import * as http from 'http';
import * as https from 'https';

/** The only thing the transport needs from an HTTP response. */
export interface HttpResponse {
  status: number;
  /** Value of the `Retry-After` header, if present. */
  retryAfter: string | null;
}

/** Sends a POST and returns the response status. Rejects if there was no response (network, timeout). */
export type Sender = (url: string, body: string, headers: Record<string, string>, timeoutMs: number) => Promise<HttpResponse>;

/**
 * Sending with `fetch` (Node 18+'s global, or the one injected through the
 * `fetch` option). The timeout is applied with `AbortController`.
 */
export function fetchSender(fetchImpl: typeof fetch): Sender {
  return async (url, body, headers, timeoutMs) => {
    const controller = typeof AbortController === 'function' ? new AbortController() : undefined;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;

    try {
      const response = await fetchImpl(url, { method: 'POST', headers, body, signal: controller?.signal });

      // the body isn't needed; it is discarded to free the connection
      void response.body?.cancel().catch(() => undefined);

      return { status: response.status, retryAfter: response.headers.get('retry-after') };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

/**
 * Sending with Node's `http`/`https` modules, with no `fetch` and no dependencies:
 * what the client uses on Node older than 18 (down to Node 14).
 */
export function nodeSender(): Sender {
  return (url, body, headers, timeoutMs) =>
    new Promise((resolve, reject) => {
      let target: URL;
      try {
        target = new URL(url);
      } catch (error) {
        reject(error);
        return;
      }

      const transport = target.protocol === 'https:' ? https : http;

      const request = transport.request(
        {
          protocol: target.protocol,
          // IPv6 literals come wrapped in brackets in `URL.hostname`
          hostname: target.hostname.replace(/^\[|\]$/g, ''),
          port: target.port || undefined,
          path: `${target.pathname}${target.search}`,
          method: 'POST',
          headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
          timeout: timeoutMs,
        },
        (response) => {
          response.on('error', reject);
          response.on('end', () => {
            const retryAfter = response.headers['retry-after'];
            resolve({ status: response.statusCode ?? 0, retryAfter: Array.isArray(retryAfter) ? (retryAfter[0] ?? null) : (retryAfter ?? null) });
          });
          response.resume(); // the body doesn't matter; it must be consumed to free the connection
        },
      );

      request.on('timeout', () => request.destroy(new Error(`timeout after ${timeoutMs} ms`)));
      request.on('error', reject);
      request.end(body);
    });
}
