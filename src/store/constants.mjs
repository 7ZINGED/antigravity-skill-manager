export const EXCLUDE_MARKER = '.agents/skills.json';
export const EXCLUDE_MANAGED_DIR_MARKER = '.agents/.sm-skills/';
export const EXCLUDE_BLOCK_START = '# >>> skill-manager';
export const EXCLUDE_BLOCK_END = '# <<< skill-manager';

// Antigravity rejects workspace-level skills.json entries/inherits that resolve
// outside the workspace root. Project skills are therefore materialized into a
// workspace-local managed directory and referenced through a relative entry.
export const PROJECT_MANAGED_DIR_NAME = '.sm-skills';
export const PROJECT_MANAGED_ENTRY_PATH = '.agents/.sm-skills';
export const PROJECT_MANAGED_MANIFEST = '.sm-manifest.json';

export const COLOR_PALETTE = [
  '#2563EB',
  '#7C3AED',
  '#0891B2',
  '#D97706',
  '#059669',
  '#4F46E5',
  '#E11D48',
  '#B45309',
  '#0EA5E9',
  '#64748B',
];

export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export const DEFAULT_TOKEN_BUDGET = 10000;
export const DEFAULT_BUDGET_WARN_PERCENT = 80;
export const MIN_BUDGET_WARN_PERCENT = 50;
export const MAX_BUDGET_WARN_PERCENT = 95;
export const DEFAULT_PROJECT_GIT_EXCLUDE = true;
export const VALID_MODEL_TOOL_VISIBILITIES = Object.freeze(['off', 'readonly', 'all']);
export const DEFAULT_MODEL_TOOL_VISIBILITY = 'off';
export const UNDO_TTL_MS = 24 * 60 * 60 * 1000;
export const TRASH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_UNDO_SNAPSHOTS = 10;
export const MAX_REQUEST_CACHE = 64;
export const LOCK_STALE_MS = 15000;
export const LOCK_RETRY_ATTEMPTS = 40;
export const PREVIEW_DEFAULT_MAX_CHARS = 48000;
export const PREVIEW_MAX_MAX_CHARS = 65536;
export const AUTO_CLASSIFY_MIN_CONFIDENCE = 0.5;
export const FRONTMATTER_HEAD_BYTES = 8192;
export const FRONTMATTER_START_RE = /^\uFEFF?---\r?\n/;
export const FRONTMATTER_CLOSED_RE = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
export const DEFAULT_COLLATOR = new Intl.Collator(undefined);
export const ZH_COLLATOR = new Intl.Collator('zh-CN');
export const SKILL_SCAN_CONCURRENCY = 32;
export const PROJECT_SCAN_CONCURRENCY = 16;

export const EMPTY_EXTERNAL_INFO = {
  externalInheritsCount: 0,
  entriesCount: 0,
  bypassEntries: [],
};
