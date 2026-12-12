import { createHash } from 'crypto';

/**
 * Grouping fingerprint computed on the client: error name + its first frames
 * (function, file and line). Two failures from the same origin land in the same
 * group even if their message carries different ids or numbers. Without frames
 * (for example, a non-Error value), the message with its digits normalized is used.
 */
const FRAMES = 3;

export function computeFingerprint(name: string, message: string, stack?: string): string {
  const frames = stack ? parseFrames(stack).slice(0, FRAMES) : [];
  const source = frames.length > 0 ? `${name}|${frames.join('|')}` : `${name}|${message.replace(/\d+/g, '#')}`;

  return `js:${createHash('sha256').update(source).digest('hex').slice(0, 32)}`;
}

/** Lines `at fn (file:line:col)` → `fn@file:line` (file name only, no column). */
function parseFrames(stack: string): string[] {
  const frames: string[] = [];

  for (const line of stack.split('\n')) {
    const match = /^\s*at\s+(?:(.+?)\s+\()?(.+?):(\d+):\d+\)?\s*$/.exec(line);
    if (!match) continue;

    const [, fn = '<anon>', file = '', row = ''] = match;
    // the same code under different paths (build, container) groups the same
    const base = file.split(/[\\/]/).pop() ?? file;

    // Node's internal frames don't identify the error
    if (file.startsWith('node:')) continue;

    frames.push(`${fn}@${base}:${row}`);
  }

  return frames;
}
