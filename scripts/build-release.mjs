import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import {
  PLUGIN_DIR_NAME,
  RUNTIME_FILES,
  encodeReleaseBundle,
  parseSemver,
  readPackageVersion,
  safeRelativePath,
  sha256Buffer,
} from '../src/store/install-manifest.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const ZIP_EXTRA_FILES = [
  'install.ps1',
  'install.sh',
  'scripts/install.mjs',
  'src/store/install-manifest.mjs',
  'README.md',
  'LICENSE',
];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.zipPath, 'utf8');
    const rawBuf = entry.buffer;
    const compBuf = zlib.deflateRawSync(rawBuf, { level: 9 });
    const crc = crc32(rawBuf);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x5421, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compBuf.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, compBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x5421, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compBuf.length, 20);
    central.writeUInt32LE(rawBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function parseOutDir(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out-dir' && argv[i + 1]) return path.resolve(argv[i + 1]);
    if (argv[i].startsWith('--out-dir=')) return path.resolve(argv[i].slice('--out-dir='.length));
  }
  return path.join(rootDir, 'release-out');
}

export function buildRelease({ srcRoot = rootDir, outDir = path.join(rootDir, 'release-out') } = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(srcRoot, 'package.json'), 'utf8'));
  const plugin = JSON.parse(fs.readFileSync(path.join(srcRoot, 'plugin.json'), 'utf8'));
  const pkgVer = parseSemver(pkg?.version);
  const pluginVer = parseSemver(plugin?.version);
  if (!pkgVer || !pluginVer) {
    throw new Error(`package.json / plugin.json 版本号不是有效 SemVer：${pkg?.version} / ${plugin?.version}`);
  }
  if (pkgVer.normalized !== pluginVer.normalized) {
    throw new Error(`package.json (${pkgVer.normalized}) 与 plugin.json (${pluginVer.normalized}) 版本不一致`);
  }
  const version = readPackageVersion(srcRoot);
  fs.mkdirSync(outDir, { recursive: true });

  const bundle = encodeReleaseBundle({ version, rootDir: srcRoot, files: RUNTIME_FILES });
  const bundleName = `${PLUGIN_DIR_NAME}-v${version}.bundle.json.gz`;
  const bundlePath = path.join(outDir, bundleName);
  fs.writeFileSync(bundlePath, bundle.gzBuffer);

  const zipFiles = Array.from(new Set([...RUNTIME_FILES, ...ZIP_EXTRA_FILES]));
  const zipEntries = zipFiles.map((rawRel) => {
    const rel = safeRelativePath(rawRel);
    const abs = path.join(srcRoot, ...rel.split('/'));
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new Error(`ZIP 打包缺少文件：${rel}`);
    }
    return { zipPath: `${PLUGIN_DIR_NAME}/${rel}`, buffer: fs.readFileSync(abs) };
  });
  const zipBuf = buildZipBuffer(zipEntries);
  const zipName = `${PLUGIN_DIR_NAME}-v${version}.zip`;
  const zipPath = path.join(outDir, zipName);
  fs.writeFileSync(zipPath, zipBuf);
  const zipSha = sha256Buffer(zipBuf);

  const sumsContent = `${bundle.sha256}  ${bundleName}\n${zipSha}  ${zipName}\n`;
  const sumsPath = path.join(outDir, 'SHA256SUMS.txt');
  fs.writeFileSync(sumsPath, sumsContent, 'utf8');

  return {
    version,
    outDir,
    bundleName,
    bundlePath,
    bundleSha256: bundle.sha256,
    zipName,
    zipPath,
    zipSha256: zipSha,
    sumsPath,
  };
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  try {
    const res = buildRelease({ srcRoot: rootDir, outDir: parseOutDir(process.argv.slice(2)) });
    console.log(`Built release v${res.version} in ${res.outDir}:`);
    console.log(`  - ${res.bundleName} (${res.bundleSha256.slice(0, 12)}…)`);
    console.log(`  - ${res.zipName} (${res.zipSha256.slice(0, 12)}…)`);
    console.log('  - SHA256SUMS.txt');
  } catch (err) {
    console.error(`Release build failed: ${err?.message || err}`);
    process.exitCode = 1;
  }
}
