import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { logoSvg } from './ui/logo.mjs';
import { pruneZodLocales } from './build-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const uiDir = path.join(__dirname, 'ui');
const distDir = path.join(rootDir, 'dist');
const assetsDir = path.join(rootDir, 'assets');

// Single-source logo: assets/logo.svg is always generated from src/ui/logo.mjs.
const logoMarkup = logoSvg({ size: 128 });
fs.mkdirSync(assetsDir, { recursive: true });
fs.writeFileSync(path.join(assetsDir, 'logo.svg'), logoMarkup, 'utf8');

const jsResult = await esbuild.build({
  entryPoints: [path.join(uiDir, 'app.mjs')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  minify: true,
  write: false,
  legalComments: 'none',
  plugins: [pruneZodLocales],
  define: {
    'process.env.NODE_ENV': '"production"',
  },
});

const cssResult = await esbuild.build({
  entryPoints: [path.join(uiDir, 'styles.css')],
  bundle: true,
  minify: true,
  write: false,
  legalComments: 'none',
});

const jsCode = jsResult.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const cssCode = cssResult.outputFiles[0].text.replace(/<\/style/gi, '<\\/style');
const template = fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8').replace(/\r\n/g, '\n');

if (!template.includes('/*__INLINE_CSS__*/') || !template.includes('/*__INLINE_JS__*/')) {
  throw new Error('index.html is missing /*__INLINE_CSS__*/ or /*__INLINE_JS__*/ placeholders');
}

const html = template
  .replace('/*__INLINE_CSS__*/', () => cssCode)
  .replace('/*__INLINE_JS__*/', () => jsCode);

if (html.includes('/*__INLINE_CSS__*/') || html.includes('/*__INLINE_JS__*/')) {
  throw new Error('Inline placeholders were not fully replaced');
}

fs.mkdirSync(distDir, { recursive: true });
const outPath = path.join(distDir, 'app.html');
fs.writeFileSync(outPath, html, 'utf8');

const bytes = Buffer.byteLength(html, 'utf8');
console.log(`Built ${outPath} (${(bytes / 1024).toFixed(1)} KiB) and generated assets/logo.svg`);
if (bytes > 1024 * 1024) {
  throw new Error(`dist/app.html exceeds 1 MiB limit (${bytes} bytes)`);
}
