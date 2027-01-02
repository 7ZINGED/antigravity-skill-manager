import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { pruneZodLocales } from './build-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const outPath = path.join(distDir, 'server.mjs');
const uninstallOutPath = path.join(distDir, 'uninstall.mjs');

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

await esbuild.build({
  entryPoints: [path.join(__dirname, 'uninstall-cli.mjs')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  minify: true,
  legalComments: 'none',
  outfile: uninstallOutPath,
  plugins: [pruneZodLocales],
});

const bytes = fs.statSync(outPath).size;
const uninstallBytes = fs.statSync(uninstallOutPath).size;
console.log(`Built ${outPath} (${(bytes / 1024).toFixed(1)} KiB)`);
console.log(`Built ${uninstallOutPath} (${(uninstallBytes / 1024).toFixed(1)} KiB)`);
