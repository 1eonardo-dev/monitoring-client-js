import { defineConfig } from 'tsup';

// One entry point per adapter: they are loaded only if imported, and the core
// references none of them (nor any framework).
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
  target: 'node14',
  platform: 'node',
  splitting: true,
  sourcemap: true,
});
