import { describe, expect, it } from 'vitest';
import { computeFingerprint } from '../src/fingerprint.js';

const stack = (line: number, file = '/app/src/orders.js') =>
  `TypeError: x\n    at createOrder (${file}:${line}:9)\n    at handler (/app/src/routes.js:20:3)\n    at node:internal/process:1:1`;

describe('computeFingerprint', () => {
  it('es estable y cabe en el límite del servidor', () => {
    const fp = computeFingerprint('TypeError', 'x', stack(10));

    expect(fp).toBe(computeFingerprint('TypeError', 'x', stack(10)));
    expect(fp).toMatch(/^js:[0-9a-f]{32}$/);
    expect(fp.length).toBeLessThanOrEqual(191);
  });

  it('agrupa el mismo origen aunque cambie el mensaje o la ruta del archivo', () => {
    const a = computeFingerprint('TypeError', 'pedido 11 no existe', stack(10, '/app/src/orders.js'));
    const b = computeFingerprint('TypeError', 'pedido 99 no existe', stack(10, 'C:\\deploy\\v2\\orders.js'));

    expect(a).toBe(b);
  });

  it('separa orígenes distintos', () => {
    expect(computeFingerprint('TypeError', 'x', stack(10))).not.toBe(computeFingerprint('TypeError', 'x', stack(11)));
    expect(computeFingerprint('TypeError', 'x', stack(10))).not.toBe(computeFingerprint('RangeError', 'x', stack(10)));
  });

  it('sin frames usa el mensaje con los números normalizados', () => {
    expect(computeFingerprint('message', 'usuario 5 falló')).toBe(computeFingerprint('message', 'usuario 77 falló'));
    expect(computeFingerprint('message', 'usuario 5 falló')).not.toBe(computeFingerprint('message', 'otra cosa'));
  });
});
