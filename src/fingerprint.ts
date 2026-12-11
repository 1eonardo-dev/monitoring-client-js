import { createHash } from 'node:crypto';

/**
 * Huella de agrupación calculada en el cliente: nombre del error + sus primeros
 * frames (función, archivo y línea). Dos fallos con el mismo origen caen en el
 * mismo grupo aunque su mensaje lleve ids o números distintos. Sin frames (por
 * ejemplo, un valor no-Error), se usa el mensaje con los dígitos normalizados.
 */
const FRAMES = 3;

export function computeFingerprint(name: string, message: string, stack?: string): string {
  const frames = stack ? parseFrames(stack).slice(0, FRAMES) : [];
  const source = frames.length > 0 ? `${name}|${frames.join('|')}` : `${name}|${message.replace(/\d+/g, '#')}`;

  return `js:${createHash('sha256').update(source).digest('hex').slice(0, 32)}`;
}

/** Líneas `at fn (archivo:línea:col)` → `fn@archivo:línea` (solo el nombre del archivo, sin columna). */
function parseFrames(stack: string): string[] {
  const frames: string[] = [];

  for (const line of stack.split('\n')) {
    const match = /^\s*at\s+(?:(.+?)\s+\()?(.+?):(\d+):\d+\)?\s*$/.exec(line);
    if (!match) continue;

    const [, fn = '<anon>', file = '', row = ''] = match;
    // un mismo código en rutas distintas (build, contenedor) agrupa igual
    const base = file.split(/[\\/]/).pop() ?? file;

    // los frames internos de Node no identifican al error
    if (file.startsWith('node:')) continue;

    frames.push(`${fn}@${base}:${row}`);
  }

  return frames;
}
