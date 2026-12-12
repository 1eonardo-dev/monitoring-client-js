import { readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
  });
}

/** Every import specifier (static, dynamic or `require`) of a file. */
function specifiers(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(/(?:from|import\(|require\()\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!);
}

describe('core isolation', () => {
  const files = sources(join(ROOT, 'src'));

  it('no file imports a framework: only relative paths and modules that ship with Node', () => {
    for (const file of files) {
      for (const spec of specifiers(file)) {
        expect(spec.startsWith('.') || builtinModules.includes(spec), `${file} imports "${spec}"`).toBe(true);
      }
    }
  });

  it('the core does not import any adapter', () => {
    const core = files.filter((f) => !f.includes('adapters'));

    expect(core.length).toBeGreaterThan(5);
    for (const file of core) {
      for (const spec of specifiers(file)) expect(spec, file).not.toContain('adapters');
    }
  });

  it('frameworks are optional peers and there are no runtime dependencies', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

    expect(pkg.dependencies).toBeUndefined();
    for (const name of ['express', 'fastify', '@nestjs/common', 'next']) {
      expect(pkg.peerDependencies[name], name).toBeDefined();
      expect(pkg.peerDependenciesMeta[name].optional, name).toBe(true);
    }
  });

  it('each adapter is its own entry point', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

    for (const name of ['express', 'fastify', 'nest', 'next']) {
      expect(pkg.exports[`./${name}`], name).toBeDefined();
      // TypeScript with moduleResolution "node" (NestJS's default) does not read `exports`: it needs typesVersions
      expect(pkg.typesVersions['*'][name], `typesVersions for ${name}`).toEqual([`./dist/${name}.d.ts`]);
    }
    // the main entry point does not re-export any adapter
    expect(readFileSync(join(ROOT, 'src/index.ts'), 'utf8')).not.toContain('adapters');
  });
});
