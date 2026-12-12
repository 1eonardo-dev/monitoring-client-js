import * as http from 'http';
import * as https from 'https';

/** Lo único que el transporte necesita de una respuesta HTTP. */
export interface HttpResponse {
  status: number;
  /** Valor del header `Retry-After`, si vino. */
  retryAfter: string | null;
}

/** Envía un POST y devuelve el código de respuesta. Rechaza si no hubo respuesta (red, timeout). */
export type Sender = (url: string, body: string, headers: Record<string, string>, timeoutMs: number) => Promise<HttpResponse>;

/**
 * Envío con `fetch` (el global de Node 18+, o el que se inyecte con la opción
 * `fetch`). El timeout se aplica con `AbortController`.
 */
export function fetchSender(fetchImpl: typeof fetch): Sender {
  return async (url, body, headers, timeoutMs) => {
    const controller = typeof AbortController === 'function' ? new AbortController() : undefined;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;

    try {
      const response = await fetchImpl(url, { method: 'POST', headers, body, signal: controller?.signal });

      // no hace falta el cuerpo; se descarta para liberar la conexión
      void response.body?.cancel().catch(() => undefined);

      return { status: response.status, retryAfter: response.headers.get('retry-after') };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

/**
 * Envío con los módulos `http`/`https` de Node, sin `fetch` ni dependencias:
 * lo que usa el cliente en Node anterior a 18 (hasta Node 14).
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
          // los literales IPv6 vienen entre corchetes en `URL.hostname`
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
          response.resume(); // el cuerpo no importa; hay que consumirlo para liberar la conexión
        },
      );

      request.on('timeout', () => request.destroy(new Error(`timeout de ${timeoutMs} ms`)));
      request.on('error', reject);
      request.end(body);
    });
}
