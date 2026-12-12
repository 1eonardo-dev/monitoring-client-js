import { describe, expect, it } from 'vitest';
import { computeFingerprint } from '../src/fingerprint.js';

const stack = (line: number, file = '/app/src/orders.js') =>
  `TypeError: x\n    at createOrder (${file}:${line}:9)\n    at handler (/app/src/routes.js:20:3)\n    at node:internal/process:1:1`;

describe('computeFingerprint', () => {
  it('is stable and fits within the server limit', () => {
    const fp = computeFingerprint('TypeError', 'x', stack(10));

    expect(fp).toBe(computeFingerprint('TypeError', 'x', stack(10)));
    expect(fp).toMatch(/^js:[0-9a-f]{32}$/);
    expect(fp.length).toBeLessThanOrEqual(191);
  });

  it('groups the same origin even if the message or the file path changes', () => {
    const a = computeFingerprint('TypeError', 'order 11 does not exist', stack(10, '/app/src/orders.js'));
    const b = computeFingerprint('TypeError', 'order 99 does not exist', stack(10, 'C:\\deploy\\v2\\orders.js'));

    expect(a).toBe(b);
  });

  it('separates different origins', () => {
    expect(computeFingerprint('TypeError', 'x', stack(10))).not.toBe(computeFingerprint('TypeError', 'x', stack(11)));
    expect(computeFingerprint('TypeError', 'x', stack(10))).not.toBe(computeFingerprint('RangeError', 'x', stack(10)));
  });

  it('without frames it uses the message with normalized numbers', () => {
    expect(computeFingerprint('message', 'user 5 failed')).toBe(computeFingerprint('message', 'user 77 failed'));
    expect(computeFingerprint('message', 'user 5 failed')).not.toBe(computeFingerprint('message', 'something else'));
  });
});
