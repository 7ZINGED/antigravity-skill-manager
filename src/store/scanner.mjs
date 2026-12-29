import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_COLLATOR,
  PREVIEW_DEFAULT_MAX_CHARS,
  PREVIEW_MAX_MAX_CHARS,
  SKILL_SCAN_CONCURRENCY,
} from './constants.mjs';
import {
  estimateTokens,
  parseSkillFrontmatter,
  readSkillFrontmatterHeadAsync,
  readSkillFrontmatterHeadSync,
} from './frontmatter.mjs';
import {
  assertSingleSegmentName,
  isPlainObject,
  mapWithConcurrency,
  pathKey,
  readJsonSafe,
  writeJsonAtomic,
} from './fs-utils.mjs';

function buildCachedMetaFromRaw(name, skillMdPath, cacheKey, mtimeMs, raw) {
  const parsed = parseSkillFrontmatter(raw);
  const displayName = parsed.name || name;
  const injectedLine = `- ${displayName} (${skillMdPath}): ${parsed.description}`;
  return {
    cacheKey,
    displayName,
    nameMismatch: Boolean(parsed.name) && parsed.name !== name,
    description: parsed.description,
    tokens: estimateTokens(injectedLine),
    valid: parsed.valid,
    issue: parsed.issue,
    updatedAt: new Date(mtimeMs).toISOString(),
  };
}

function buildErrorMeta(name, skillMdPath, cacheKey, mtimeMs, err) {
  return {
    cacheKey,
    displayName: name,
    nameMismatch: false,
    description: '',
    tokens: estimateTokens(`- ${name} (${skillMdPath}): `),
    valid: false,
    issue: `读取失败: ${err?.message || err}`,
    updatedAt: new Date(mtimeMs).toISOString(),
  };
}

function buildMissingSkillRecord(name, skillDir, skillMdPath) {
  return {
    name,
    displayName: name,
    nameMismatch: false,
    description: '',
    tokens: estimateTokens(`- ${name} (${skillMdPath}): `),
    valid: false,
    issue: '缺少 SKILL.md',
    path: skillDir,
    skillMdPath,
    updatedAt: null,
  };
}

function buildSkillRecordFromMeta(name, skillDir, skillMdPath, cached) {
  return {
    name,
    displayName: cached.displayName,
    nameMismatch: cached.nameMismatch,
    description: cached.description,
    tokens: cached.tokens,
    valid: cached.valid,
    issue: cached.issue,
    path: skillDir,
    skillMdPath,
    updatedAt: cached.updatedAt,
  };
}

function filterSkillEntries(dirEntries) {
  return dirEntries.filter(
    (entry) => (entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith('.')
  );
}

function finalizeScan(skills, sourceExists, sourceError) {
  skills.sort((a, b) => DEFAULT_COLLATOR.compare(a.name, b.name));
  return { skills, sourceExists, sourceError };
}

function toSourceContext(scan) {
  const nameSet = new Set(scan.skills.map((s) => s.name));
  const tokenMap = new Map(scan.skills.map((s) => [s.name, s.tokens]));
  return { scan, nameSet, tokenMap };
}

async function renameWithRetryAsync(tmpPath, filePath) {
  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await fs.promises.rename(tmpPath, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (err?.code === 'EPERM' || err?.code === 'EBUSY') {
        await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
        continue;
      }
      break;
    }
  }
  throw lastErr;
}

export function createSkillScanner({ sourceSkillsDir, legacySkillsDir, dataDir, metaCachePath }) {
  const metaCache = new Map();
  let metaCacheLoaded = false;
  let inflightScanPromise = null;
  let scanGeneration = 0;

  function ensureMetaCacheLoaded() {
    if (metaCacheLoaded) return;
    metaCacheLoaded = true;
    const parsed = readJsonSafe(metaCachePath, null);
    if (!isPlainObject(parsed)) return;
    if (parsed.version !== 1) return;
    if (pathKey(parsed.sourceSkillsDir) !== pathKey(sourceSkillsDir)) return;
    if (!isPlainObject(parsed.entries)) return;
    for (const [name, entry] of Object.entries(parsed.entries)) {
      if (!isPlainObject(entry)) continue;
      if (typeof entry.cacheKey !== 'string' || typeof entry.tokens !== 'number') continue;
      metaCache.set(name, {
        cacheKey: entry.cacheKey,
        displayName: typeof entry.displayName === 'string' ? entry.displayName : name,
        nameMismatch: Boolean(entry.nameMismatch),
        description: typeof entry.description === 'string' ? entry.description : '',
        tokens: entry.tokens,
        valid: Boolean(entry.valid),
        issue: typeof entry.issue === 'string' ? entry.issue : '',
        updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : null,
      });
    }
  }

  function serializeMetaCachePayload() {
    const entries = {};
    for (const [name, entry] of metaCache.entries()) {
      entries[name] = entry;
    }
    return { version: 1, sourceSkillsDir, entries };
  }

  function persistMetaCacheSync() {
    try {
      if (!fs.existsSync(dataDir)) return;
      writeJsonAtomic(metaCachePath, serializeMetaCachePayload());
    } catch {
      // Cache persistence is strictly best-effort and must never break reads.
    }
  }

  async function persistMetaCacheAsync(expectedGen) {
    if (expectedGen !== scanGeneration) return;
    try {
      const st = await fs.promises.stat(dataDir);
      if (!st.isDirectory()) return;
    } catch {
      return;
    }
    const content = `${JSON.stringify(serializeMetaCachePayload())}\n`;
    const tmpPath = `${metaCachePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    try {
      await fs.promises.writeFile(tmpPath, content, 'utf8');
      if (expectedGen !== scanGeneration) {
        await fs.promises.unlink(tmpPath).catch(() => {});
        return;
      }
      await renameWithRetryAsync(tmpPath, metaCachePath);
    } catch {
      try {
        await fs.promises.unlink(tmpPath);
      } catch {
        // ignore
      }
    }
  }

  function scanSourceSkills({ refresh = false } = {}) {
    if (refresh) {
      scanGeneration += 1;
      inflightScanPromise = null;
      metaCache.clear();
      metaCacheLoaded = true;
    } else {
      ensureMetaCacheLoaded();
    }
    let dirEntries = [];
    let sourceExists = true;
    let sourceError = '';
    try {
      dirEntries = fs.readdirSync(sourceSkillsDir, { withFileTypes: true });
    } catch (err) {
      sourceExists = false;
      sourceError = err?.code === 'ENOENT' ? '源目录不存在' : String(err?.message || err);
    }

    const candidates = filterSkillEntries(dirEntries);
    const activeNames = new Set();
    const skills = [];
    let cacheDirty = false;

    for (const entry of candidates) {
      const name = entry.name;
      activeNames.add(name);
      const skillDir = path.join(sourceSkillsDir, name);
      const skillMdPath = path.join(skillDir, 'SKILL.md');

      let stat;
      try {
        stat = fs.statSync(skillMdPath);
      } catch {
        if (metaCache.delete(name)) cacheDirty = true;
        skills.push(buildMissingSkillRecord(name, skillDir, skillMdPath));
        continue;
      }

      const cacheKey = `${stat.mtimeMs}:${stat.size}`;
      let cached = metaCache.get(name);
      if (!cached || cached.cacheKey !== cacheKey) {
        try {
          const raw = readSkillFrontmatterHeadSync(skillMdPath, stat);
          cached = buildCachedMetaFromRaw(name, skillMdPath, cacheKey, stat.mtimeMs, raw);
        } catch (err) {
          cached = buildErrorMeta(name, skillMdPath, cacheKey, stat.mtimeMs, err);
        }
        metaCache.set(name, cached);
        cacheDirty = true;
      }

      skills.push(buildSkillRecordFromMeta(name, skillDir, skillMdPath, cached));
    }

    for (const key of metaCache.keys()) {
      if (!activeNames.has(key)) {
        metaCache.delete(key);
        cacheDirty = true;
      }
    }

    if (cacheDirty || refresh) {
      persistMetaCacheSync();
    }

    return finalizeScan(skills, sourceExists, sourceError);
  }

  async function runScanSourceSkillsAsync({ refresh = false, gen }) {
    if (!refresh) ensureMetaCacheLoaded();
    const prevCache = refresh ? new Map() : new Map(metaCache);

    let dirEntries = [];
    let sourceExists = true;
    let sourceError = '';
    try {
      dirEntries = await fs.promises.readdir(sourceSkillsDir, { withFileTypes: true });
    } catch (err) {
      sourceExists = false;
      sourceError = err?.code === 'ENOENT' ? '源目录不存在' : String(err?.message || err);
    }

    const candidates = filterSkillEntries(dirEntries);
    const activeNames = new Set(candidates.map((e) => e.name));
    const computedMeta = new Map();
    const missingNames = new Set();
    let cacheDirty = false;

    const skills = await mapWithConcurrency(candidates, SKILL_SCAN_CONCURRENCY, async (entry) => {
      const name = entry.name;
      const skillDir = path.join(sourceSkillsDir, name);
      const skillMdPath = path.join(skillDir, 'SKILL.md');

      let stat;
      try {
        stat = await fs.promises.stat(skillMdPath);
      } catch {
        if (prevCache.has(name)) cacheDirty = true;
        missingNames.add(name);
        return buildMissingSkillRecord(name, skillDir, skillMdPath);
      }

      const cacheKey = `${stat.mtimeMs}:${stat.size}`;
      let cached = prevCache.get(name);
      if (!cached || cached.cacheKey !== cacheKey) {
        try {
          const raw = await readSkillFrontmatterHeadAsync(skillMdPath, stat);
          cached = buildCachedMetaFromRaw(name, skillMdPath, cacheKey, stat.mtimeMs, raw);
        } catch (err) {
          cached = buildErrorMeta(name, skillMdPath, cacheKey, stat.mtimeMs, err);
        }
        computedMeta.set(name, cached);
        cacheDirty = true;
      }

      return buildSkillRecordFromMeta(name, skillDir, skillMdPath, cached);
    });

    if (gen === scanGeneration) {
      if (refresh) {
        metaCache.clear();
        metaCacheLoaded = true;
      }
      for (const [name, cached] of computedMeta.entries()) {
        metaCache.set(name, cached);
      }
      for (const name of missingNames) {
        if (metaCache.delete(name)) cacheDirty = true;
      }
      for (const key of metaCache.keys()) {
        if (!activeNames.has(key)) {
          metaCache.delete(key);
          cacheDirty = true;
        }
      }
      if (cacheDirty || refresh) {
        await persistMetaCacheAsync(gen);
      }
    }

    return finalizeScan(skills, sourceExists, sourceError);
  }

  function scanSourceSkillsAsync({ refresh = false } = {}) {
    if (!refresh && inflightScanPromise) {
      return inflightScanPromise;
    }
    if (refresh) {
      scanGeneration += 1;
      inflightScanPromise = null;
    }
    const gen = scanGeneration;
    const promise = runScanSourceSkillsAsync({ refresh, gen });
    if (!refresh) {
      inflightScanPromise = promise;
      promise.finally(() => {
        if (inflightScanPromise === promise) inflightScanPromise = null;
      });
    }
    return promise;
  }

  function prepareSource(refresh = false) {
    return toSourceContext(scanSourceSkills({ refresh }));
  }

  async function prepareSourceAsync(refresh = false) {
    return toSourceContext(await scanSourceSkillsAsync({ refresh }));
  }

  function scanLegacySkills(sourceSkillNameSet) {
    let entries = [];
    try {
      entries = fs.readdirSync(legacySkillsDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const lowerSource = new Set();
    for (const s of sourceSkillNameSet || []) lowerSource.add(String(s).toLowerCase());
    const items = [];
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const name = entry.name;
      const isTemp = /^\.cc-switch-toggle-/i.test(name);
      const isDup = lowerSource.has(name.toLowerCase());
      let kind = 'local-only';
      if (isTemp) kind = 'temp';
      else if (isDup) kind = 'duplicate';
      items.push({
        name,
        kind,
        path: path.join(legacySkillsDir, name),
        defaultSelected: kind === 'duplicate' || kind === 'temp',
      });
    }
    items.sort((a, b) => {
      const rank = { duplicate: 0, temp: 1, 'local-only': 2 };
      return (rank[a.kind] ?? 3) - (rank[b.kind] ?? 3) || DEFAULT_COLLATOR.compare(a.name, b.name);
    });
    return items;
  }

  function previewSkill(args = {}) {
    const seg = assertSingleSegmentName(args?.name);
    const skillMdPath = path.join(sourceSkillsDir, seg, 'SKILL.md');
    let exists = false;
    try {
      exists = fs.statSync(skillMdPath).isFile();
    } catch {
      exists = false;
    }
    if (!exists) {
      return { ok: true, name: seg, exists: false, path: skillMdPath, content: '', truncated: false };
    }
    const raw = fs.readFileSync(skillMdPath, 'utf8');
    const requested = Number(args?.maxChars);
    const maxChars =
      Number.isFinite(requested) && requested > 0
        ? Math.min(PREVIEW_MAX_MAX_CHARS, Math.max(1, Math.floor(requested)))
        : PREVIEW_DEFAULT_MAX_CHARS;
    const truncated = raw.length > maxChars;
    const suffix = '\n\n...(内容过长已截断)';
    let content = raw;
    if (truncated) {
      if (maxChars <= suffix.length) content = raw.slice(0, maxChars);
      else content = raw.slice(0, maxChars - suffix.length) + suffix;
    }
    return { ok: true, name: seg, exists: true, path: skillMdPath, content, truncated };
  }

  return {
    scanSourceSkills,
    scanSourceSkillsAsync,
    prepareSource,
    prepareSourceAsync,
    scanLegacySkills,
    previewSkill,
  };
}
