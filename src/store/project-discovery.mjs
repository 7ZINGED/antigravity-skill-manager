import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_SCAN_CONCURRENCY, ZH_COLLATOR } from './constants.mjs';
import {
  decodeFileUriToPath,
  mapWithConcurrency,
  normalizeFsPath,
  pathKey,
  readJsonSafe,
} from './fs-utils.mjs';
import {
  isGitExcludedFromFile,
  isGitExcludedFromFileAsync,
  resolveGitExcludeFile,
  resolveGitExcludeFileAsync,
} from './git-exclude.mjs';

function mergeDiscoveredProjectEntries(projectJsons, state) {
  const byKey = new Map();
  for (const json of projectJsons) {
    if (!json || typeof json !== 'object') continue;
    const projName = typeof json.name === 'string' && json.name.trim() ? json.name.trim() : '';
    const resources = Array.isArray(json?.projectResources?.resources) ? json.projectResources.resources : [];
    const foundPaths = [];
    for (const res of resources) {
      if (res?.folderUri) {
        const decoded = decodeFileUriToPath(res.folderUri);
        if (decoded) foundPaths.push(decoded);
      }
      if (res?.gitFolder?.folderUri) {
        const decoded = decodeFileUriToPath(res.gitFolder.folderUri);
        if (decoded) foundPaths.push(decoded);
      }
    }
    const uniqueMap = new Map();
    for (const rawPath of foundPaths) {
      const norm = normalizeFsPath(rawPath);
      if (!norm) continue;
      const key = pathKey(norm);
      if (!uniqueMap.has(key)) uniqueMap.set(key, norm);
    }
    const uniquePaths = Array.from(uniqueMap.values());
    for (const folderPath of uniquePaths) {
      const key = pathKey(folderPath);
      if (!byKey.has(key)) {
        const baseName = path.basename(folderPath) || folderPath;
        const displayName = projName
          ? uniquePaths.length > 1
            ? `${projName} / ${baseName}`
            : projName
          : baseName;
        byKey.set(key, {
          path: folderPath,
          pathKey: key,
          name: displayName,
          antigravityProjectName: projName,
          discovered: true,
          manual: false,
        });
      }
    }
  }

  const stateProjects = state?.projects && typeof state.projects === 'object' ? state.projects : {};
  for (const [rawPath, cfg] of Object.entries(stateProjects)) {
    const normPath = normalizeFsPath(rawPath);
    if (!normPath) continue;
    const key = pathKey(normPath);
    const prev = byKey.get(key);
    if (prev) {
      byKey.set(key, {
        ...prev,
        path: normPath,
        pathKey: key,
        name: cfg?.name || prev.name,
        manual: Boolean(cfg?.manual),
      });
    } else {
      byKey.set(key, {
        path: normPath,
        pathKey: key,
        name: cfg?.name || path.basename(normPath) || normPath,
        antigravityProjectName: '',
        discovered: false,
        manual: Boolean(cfg?.manual ?? true),
      });
    }
  }
  return Array.from(byKey.values());
}

function sortDiscoveredProjects(result) {
  result.sort((a, b) => {
    if (a.exists !== b.exists) return a.exists ? -1 : 1;
    return ZH_COLLATOR.compare(a.name, b.name);
  });
  return result;
}

export function createProjectDiscovery({ projectsIndexDir, inspectExternalSkillsJsonData }) {
  function discoverProjects(state) {
    let files = [];
    try {
      files = fs.readdirSync(projectsIndexDir).filter((f) => f.endsWith('.json'));
    } catch {
      files = [];
    }
    const projectJsons = files.map((file) => readJsonSafe(path.join(projectsIndexDir, file), null));
    const entries = mergeDiscoveredProjectEntries(projectJsons, state);

    const result = entries.map((entry) => {
      let exists = false;
      try {
        exists = fs.statSync(entry.path).isDirectory();
      } catch {
        exists = false;
      }
      const gitExcludeFile = exists ? resolveGitExcludeFile(entry.path) : null;
      const isGitRepo = Boolean(gitExcludeFile);
      const skillsJsonPath = path.join(entry.path, '.agents', 'skills.json');
      let hasSkillsJson = false;
      try {
        hasSkillsJson = exists && fs.existsSync(skillsJsonPath);
      } catch {
        hasSkillsJson = false;
      }
      return {
        ...entry,
        exists,
        isGitRepo,
        gitExcluded: isGitRepo ? isGitExcludedFromFile(gitExcludeFile) : false,
        skillsJsonPath,
        hasSkillsJson,
      };
    });

    return sortDiscoveredProjects(result);
  }

  async function discoverProjectsAsync(state, manifest = []) {
    let files = [];
    try {
      files = (await fs.promises.readdir(projectsIndexDir)).filter((f) => f.endsWith('.json'));
    } catch {
      files = [];
    }
    const projectJsons = await Promise.all(
      files.map(async (file) => {
        try {
          const raw = (await fs.promises.readFile(path.join(projectsIndexDir, file), 'utf8')).replace(/^\uFEFF/, '');
          return raw.trim() ? JSON.parse(raw) : null;
        } catch {
          return null;
        }
      })
    );
    const entries = mergeDiscoveredProjectEntries(projectJsons, state);

    const projectExternalsMap = new Map();
    const result = await mapWithConcurrency(entries, PROJECT_SCAN_CONCURRENCY, async (entry) => {
      let exists = false;
      try {
        exists = (await fs.promises.stat(entry.path)).isDirectory();
      } catch {
        exists = false;
      }
      const skillsJsonPath = path.join(entry.path, '.agents', 'skills.json');
      const [gitExcludeFile, skillsJsonRaw] = exists
        ? await Promise.all([
            resolveGitExcludeFileAsync(entry.path),
            fs.promises.readFile(skillsJsonPath, 'utf8').catch(() => null),
          ])
        : [null, null];
      const isGitRepo = Boolean(gitExcludeFile);
      const gitExcluded = isGitRepo ? await isGitExcludedFromFileAsync(gitExcludeFile) : false;
      const hasSkillsJson = exists && skillsJsonRaw !== null;
      if (hasSkillsJson) {
        let parsed = null;
        try {
          const cleaned = skillsJsonRaw.replace(/^\uFEFF/, '');
          if (cleaned.trim()) parsed = JSON.parse(cleaned);
        } catch {
          parsed = null;
        }
        projectExternalsMap.set(
          entry.pathKey || pathKey(entry.path),
          inspectExternalSkillsJsonData(parsed, skillsJsonPath, manifest, 'project')
        );
      }
      return {
        ...entry,
        exists,
        isGitRepo,
        gitExcluded,
        skillsJsonPath,
        hasSkillsJson,
      };
    });

    return {
      projects: sortDiscoveredProjects(result),
      projectExternalsMap,
    };
  }

  return { discoverProjects, discoverProjectsAsync };
}
