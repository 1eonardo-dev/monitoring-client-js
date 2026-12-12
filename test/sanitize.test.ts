import { describe, expect, it } from 'vitest';
import { captureBodyValue, DEFAULT_SCRUB_KEYS, FILTERED, sanitize } from '../src/sanitize.js';

const keys = DEFAULT_SCRUB_KEYS;

describe('sanitize', () => {
  it('hides obvious credentials, case-insensitively and at any level', () => {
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

  it('with empty keys it masks nothing', () => {
    expect(sanitize({ password: 'p' }, { keys: [] })).toEqual({ password: 'p' });
  });

  it('accepts custom keys in addition to the default ones', () => {
    expect(sanitize({ national_id: '123', other: 1 }, { keys: [...keys, 'national_id'] })).toEqual({ national_id: FILTERED, other: 1 });
  });

  it('handles circular references without hanging', () => {
    const a: any = { name: 'a' };
    a.self = a;

    expect(sanitize(a, { keys })).toEqual({ name: 'a', self: '[Circular]' });
  });

  it('the same object in two branches is not circular', () => {
    const shared = { v: 1 };

    expect(sanitize({ a: shared, b: shared }, { keys })).toEqual({ a: { v: 1 }, b: { v: 1 } });
  });

  it('cuts off depth and long strings', () => {
    expect(sanitize({ a: { b: { c: 1 } } }, { keys, maxDepth: 2 })).toEqual({ a: { b: '[max depth]' } });
    expect(sanitize('x'.repeat(30), { keys, maxString: 10 })).toBe(`${'x'.repeat(10)}… [truncated]`);
  });

  it('converts types that JSON does not support', () => {
    const out = sanitize(
      { big: 10n, fn: function hello() {}, date: new Date('2026-01-02T03:04:05Z'), buf: Buffer.from('abc'), map: new Map([['k', 'v']]), set: new Set([1, 2]), err: new Error('boom') },
      { keys },
    ) as any;

    expect(out.big).toBe('10');
    expect(out.fn).toBe('[Function hello]');
    expect(out.date).toBe('2026-01-02T03:04:05.000Z');
    expect(out.buf).toBe('[Buffer 3 bytes]');
    expect(out.map).toEqual({ k: 'v' });
    expect(out.set).toEqual([1, 2]);
    expect(out.err.message).toBe('boom');
    expect(() => JSON.stringify(out)).not.toThrow();
  });

  it('does not throw with getters that fail', () => {
    const obj = { get broken(): string { throw new Error('no'); }, ok: 1 };

    expect(sanitize(obj, { keys })).toEqual({ broken: '[Unreadable]', ok: 1 });
  });
});

describe('captureBodyValue', () => {
  it('truncates text and masks objects', () => {
    expect(captureBodyValue('a'.repeat(20), 5, keys)).toBe(`${'a'.repeat(5)}… [truncated]`);
    expect(captureBodyValue({ user: 'u', password: 'p' }, 1000, keys)).toEqual({ user: 'u', password: FILTERED });
  });

  it('an object that is too large becomes truncated text', () => {
    const out = captureBodyValue({ data: 'x'.repeat(500) }, 100, keys);

    expect(typeof out).toBe('string');
    expect(String(out).length).toBeLessThan(130);
  });

  it('ignores empty bodies', () => {
    expect(captureBodyValue(undefined, 100, keys)).toBeUndefined();
    expect(captureBodyValue(null, 100, keys)).toBeUndefined();
    expect(captureBodyValue('', 100, keys)).toBeUndefined();
    expect(captureBodyValue({}, 100, keys)).toBeUndefined();
  });
});
