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

/** Cada especificador de import (estático, dinámico o `require`) de un archivo. */
function specifiers(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(/(?:from|import\(|require\()\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!);
}

describe('aislamiento del núcleo', () => {
  const files = sources(join(ROOT, 'src'));

  it('ningún archivo importa un framework: solo rutas relativas y módulos que trae Node', () => {
    for (const file of files) {
      for (const spec of specifiers(file)) {
        expect(spec.startsWith('.') || builtinModules.includes(spec), `${file} importa «${spec}»`).toBe(true);
      }
    }
  });

  it('el núcleo no importa ningún adaptador', () => {
    const core = files.filter((f) => !f.includes('adapters'));

    expect(core.length).toBeGreaterThan(5);
    for (const file of core) {
      for (const spec of specifiers(file)) expect(spec, file).not.toContain('adapters');
    }
  });

  it('los frameworks son peers opcionales y no hay dependencias de runtime', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

    expect(pkg.dependencies).toBeUndefined();
    for (const name of ['express', 'fastify', '@nestjs/common', 'next']) {
      expect(pkg.peerDependencies[name], name).toBeDefined();
      expect(pkg.peerDependenciesMeta[name].optional, name).toBe(true);
    }
  });

  it('cada adaptador es su propio entry point', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

    for (const name of ['express', 'fastify', 'nest', 'next']) {
      expect(pkg.exports[`./${name}`], name).toBeDefined();
      // TypeScript con moduleResolution "node" (el valor por defecto de NestJS) no lee `exports`: necesita typesVersions
      expect(pkg.typesVersions['*'][name], `typesVersions de ${name}`).toEqual([`./dist/${name}.d.ts`]);
    }
    // el punto de entrada principal no re-exporta ningún adaptador
    expect(readFileSync(join(ROOT, 'src/index.ts'), 'utf8')).not.toContain('adapters');
  });
});
