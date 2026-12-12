import { describe, expect, it } from 'vitest';
import { captureBodyValue, DEFAULT_SCRUB_KEYS, FILTERED, sanitize } from '../src/sanitize.js';

const keys = DEFAULT_SCRUB_KEYS;

describe('sanitize', () => {
  it('oculta las credenciales evidentes, sin distinguir mayúsculas y en cualquier nivel', () => {
    const out = sanitize(
      { Authorization: 'Bearer abc', nested: { accessToken: 'x', password: 'p', keep: 'ok' }, list: [{ 'X-Api-Key': 'k' }] },
      { keys },
    ) as any;

    expect(out.Authorization).toBe(FILTERED);
    expect(out.nested.accessToken).toBe(FILTERED);
    expect(out.nested.password).toBe(FILTERED);
    expect(out.nested.keep).toBe('ok');
    expect(out.list[0]['X-Api-Key']).toBe(FILTERED);
  });

  it('con claves vacías no enmascara nada', () => {
    expect(sanitize({ password: 'p' }, { keys: [] })).toEqual({ password: 'p' });
  });

  it('acepta claves propias además de las de fábrica', () => {
    expect(sanitize({ dni: '123', otra: 1 }, { keys: [...keys, 'dni'] })).toEqual({ dni: FILTERED, otra: 1 });
  });

  it('maneja referencias circulares sin colgarse', () => {
    const a: any = { name: 'a' };
    a.self = a;

    expect(sanitize(a, { keys })).toEqual({ name: 'a', self: '[Circular]' });
  });

  it('un mismo objeto en dos ramas no es circular', () => {
    const shared = { v: 1 };

    expect(sanitize({ a: shared, b: shared }, { keys })).toEqual({ a: { v: 1 }, b: { v: 1 } });
  });

  it('corta la profundidad y las cadenas largas', () => {
    expect(sanitize({ a: { b: { c: 1 } } }, { keys, maxDepth: 2 })).toEqual({ a: { b: '[profundidad máxima]' } });
    expect(sanitize('x'.repeat(30), { keys, maxString: 10 })).toBe(`${'x'.repeat(10)}… [truncado]`);
  });

  it('convierte tipos que JSON no soporta', () => {
    const out = sanitize(
      { big: 10n, fn: function hola() {}, date: new Date('2026-01-02T03:04:05Z'), buf: Buffer.from('abc'), map: new Map([['k', 'v']]), set: new Set([1, 2]), err: new Error('boom') },
      { keys },
    ) as any;

    expect(out.big).toBe('10');
    expect(out.fn).toBe('[Function hola]');
    expect(out.date).toBe('2026-01-02T03:04:05.000Z');
    expect(out.buf).toBe('[Buffer 3 bytes]');
    expect(out.map).toEqual({ k: 'v' });
    expect(out.set).toEqual([1, 2]);
    expect(out.err.message).toBe('boom');
    expect(() => JSON.stringify(out)).not.toThrow();
  });

  it('no lanza con getters que fallan', () => {
    const obj = { get roto(): string { throw new Error('no'); }, ok: 1 };

    expect(sanitize(obj, { keys })).toEqual({ roto: '[Unreadable]', ok: 1 });
  });
});

describe('captureBodyValue', () => {
  it('recorta el texto y enmascara objetos', () => {
    expect(captureBodyValue('a'.repeat(20), 5, keys)).toBe(`${'a'.repeat(5)}… [truncado]`);
    expect(captureBodyValue({ user: 'u', password: 'p' }, 1000, keys)).toEqual({ user: 'u', password: FILTERED });
  });

  it('un objeto demasiado grande se convierte en texto recortado', () => {
    const out = captureBodyValue({ data: 'x'.repeat(500) }, 100, keys);

    expect(typeof out).toBe('string');
    expect(String(out).length).toBeLessThan(130);
  });

  it('ignora bodies vacíos', () => {
    expect(captureBodyValue(undefined, 100, keys)).toBeUndefined();
    expect(captureBodyValue(null, 100, keys)).toBeUndefined();
    expect(captureBodyValue('', 100, keys)).toBeUndefined();
    expect(captureBodyValue({}, 100, keys)).toBeUndefined();
  });
});
