import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { pruneZodLocales } from './build-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const outPath = path.join(distDir, 'server.mjs');

fs.mkdirSync(distDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(__dirname, 'server.mjs')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  minify: true,
  legalComments: 'none',
  outfile: outPath,
  plugins: [pruneZodLocales],
  banner: {
    js: 'import { createRequire as __smCreateRequire } from "node:module"; const require = __smCreateRequire(import.meta.url);',
  },
});

const bytes = fs.statSync(outPath).size;
console.log(`Built ${outPath} (${(bytes / 1024).toFixed(1)} KiB)`);
