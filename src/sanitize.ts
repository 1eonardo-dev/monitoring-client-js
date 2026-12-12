/**
 * Conversión a algo serializable y enmascarado mínimo. La plataforma es de uso
 * interno, así que por defecto solo se ocultan las credenciales evidentes;
 * `scrubKeys` lo amplía y `scrubKeys: []` lo desactiva.
 */

export const FILTERED = '[Filtered]';

export const DEFAULT_SCRUB_KEYS = ['authorization', 'cookie', 'set-cookie', 'x-api-key', 'password', 'token'];

export interface SanitizeOptions {
  keys: string[];
  maxDepth?: number;
  maxString?: number;
}

const DEFAULT_MAX_DEPTH = 8;
const DEFAULT_MAX_STRING = 10_000;

/** ¿La clave contiene alguna de las sensibles? (`accessToken`, `x-api-key`, `user_password`...) */
function isSensitive(key: string, keys: string[]): boolean {
  if (keys.length === 0) return false;
  const lower = key.toLowerCase();
  return keys.some((k) => lower.includes(k.toLowerCase()));
}

export function sanitize(value: unknown, options: SanitizeOptions): unknown {
  return walk(value, options, 0, new WeakSet<object>());
}

function walk(value: unknown, options: SanitizeOptions, depth: number, seen: WeakSet<object>): unknown {
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxString = options.maxString ?? DEFAULT_MAX_STRING;

  switch (typeof value) {
    case 'string':
      return value.length > maxString ? `${value.slice(0, maxString)}… [truncado]` : value;
    case 'number':
    case 'boolean':
    case 'undefined':
      return value;
    case 'bigint':
      return value.toString();
    case 'symbol':
      return value.toString();
    case 'function':
      return `[Function ${value.name || 'anonymous'}]`;
  }

  if (value === null) return null;

  const obj = value as object;

  if (obj instanceof Date) return Number.isNaN(obj.getTime()) ? null : obj.toISOString();
  if (obj instanceof Error) {
    return { name: obj.name, message: obj.message, stack: obj.stack };
  }
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(obj)) return `[Buffer ${obj.length} bytes]`;
  if (obj instanceof ArrayBuffer || ArrayBuffer.isView(obj)) return `[Binary ${(obj as ArrayBufferView).byteLength ?? 0} bytes]`;

  if (seen.has(obj)) return '[Circular]';
  if (depth >= maxDepth) return '[profundidad máxima]';
  seen.add(obj);

  try {
    if (obj instanceof Map) {
      return walk(Object.fromEntries(obj), options, depth, seen);
    }
    if (obj instanceof Set) {
      return walk([...obj], options, depth, seen);
    }
    if (Array.isArray(obj)) {
      return obj.map((item) => walk(item, options, depth + 1, seen));
    }

    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      let item: unknown;
      try {
        item = (obj as Record<string, unknown>)[key];
      } catch {
        item = '[Unreadable]';
      }
      out[key] = isSensitive(key, options.keys) ? FILTERED : walk(item, options, depth + 1, seen);
    }
    return out;
  } finally {
    // permite que el mismo objeto aparezca en dos ramas distintas (no es circular)
    seen.delete(obj);
  }
}

/** Recorta un body (cadena, objeto o binario) a `maxChars` caracteres, enmascarando claves sensibles. */
export function captureBodyValue(body: unknown, maxChars: number, keys: string[]): unknown {
  if (body === undefined || body === null || body === '') return undefined;

  if (typeof body === 'string') {
    return body.length > maxChars ? `${body.slice(0, maxChars)}… [truncado]` : body;
  }

  const clean = sanitize(body, { keys, maxString: maxChars });
  if (typeof clean === 'string') return clean;
  // un objeto vacío no aporta nada (y PHP lo guardaría como `[]`)
  if (clean && typeof clean === 'object' && !Array.isArray(clean) && Object.keys(clean).length === 0) return undefined;

  const json = JSON.stringify(clean);
  return json.length > maxChars ? `${json.slice(0, maxChars)}… [truncado]` : clean;
}
