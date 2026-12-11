import { defineConfig } from 'tsup';

// Un entry point por adaptador: se cargan solo si se importan, y el núcleo no
// referencia ninguno (ni ningún framework).
export default defineConfig({
  entry: {
    index: 'src/index.ts',
    express: 'src/adapters/express.ts',
    fastify: 'src/adapters/fastify.ts',
    nest: 'src/adapters/nest.ts',
    next: 'src/adapters/next.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  target: 'node20',
  platform: 'node',
  splitting: true,
  sourcemap: true,
});
