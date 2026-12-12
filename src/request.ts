import { captureBodyValue, sanitize } from './sanitize.js';
import type { RequestInfo } from './types.js';

/**
 * Minimal shape of an HTTP request: satisfied by `IncomingMessage`, Express's
 * and Fastify's without importing any of the three. Adapters fill it in
 * with whatever each framework exposes.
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

/** Headers as a plain lowercase object: accepts Node objects and fetch `Headers`. */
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

  // empty ones are omitted: `{}` travels as an empty object and PHP would store it as `[]`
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
