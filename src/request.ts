import { captureBodyValue, sanitize } from './sanitize.js';
import type { RequestInfo } from './types.js';

/**
 * Forma mínima de una petición HTTP: la cumplen `IncomingMessage`, la de Express
 * y la de Fastify sin importar ninguno de los tres. Los adaptadores la rellenan
 * con lo que cada framework expone.
 */
export interface RequestLike {
  method?: string;
  url?: string;
  originalUrl?: string;
  query?: unknown;
  params?: unknown;
  headers?: unknown;
  body?: unknown;
  ip?: string;
  id?: string;
  socket?: { remoteAddress?: string };
}

export interface DescribeOptions {
  keys: string[];
  captureBody: boolean;
  maxBodyBytes: number;
}

/** Headers como objeto plano en minúsculas: acepta objetos de Node y `Headers` de fetch. */
export function headersToObject(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers || typeof headers !== 'object') return out;

  const maybeHeaders = headers as { forEach?: (cb: (value: string, key: string) => void) => void };
  if (typeof maybeHeaders.forEach === 'function' && !Array.isArray(headers)) {
    maybeHeaders.forEach((value, key) => {
      out[key.toLowerCase()] = String(value);
    });
    return out;
  }

  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (value === undefined) continue;
    out[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
  }

  return out;
}

export function describeRequest(req: RequestLike, options: DescribeOptions): RequestInfo {
  const headers = sanitize(headersToObject(req.headers), { keys: options.keys }) as Record<string, string>;

  const info: RequestInfo = {
    method: req.method,
    url: req.originalUrl ?? req.url,
    headers,
    ip: req.ip ?? req.socket?.remoteAddress,
    id: req.id ?? headers['x-request-id'],
  };

  // vacíos se omiten: `{}` viaja como objeto vacío y PHP lo guardaría como `[]`
  const query = req.query === undefined ? undefined : sanitize(req.query, { keys: options.keys });
  const params = req.params === undefined ? undefined : sanitize(req.params, { keys: options.keys });
  if (isFilled(query)) info.query = query;
  if (isFilled(params)) info.params = params;

  if (options.captureBody) {
    const body = captureBodyValue(req.body, options.maxBodyBytes, options.keys);
    if (body !== undefined) info.body = body;
  }

  return info;
}

function isFilled(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return false;
  return typeof value !== 'object' || Object.keys(value).length > 0;
}
