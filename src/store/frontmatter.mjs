import fs from 'node:fs';
import {
  FRONTMATTER_CLOSED_RE,
  FRONTMATTER_HEAD_BYTES,
  FRONTMATTER_START_RE,
} from './constants.mjs';

export function readSkillFrontmatterHeadSync(skillMdPath, stat) {
  const size = Number(stat?.size) || 0;
  if (size <= FRONTMATTER_HEAD_BYTES) {
    return fs.readFileSync(skillMdPath, 'utf8');
  }
  const fd = fs.openSync(skillMdPath, 'r');
  let head = '';
  try {
    const buf = Buffer.allocUnsafe(FRONTMATTER_HEAD_BYTES);
    const bytesRead = fs.readSync(fd, buf, 0, FRONTMATTER_HEAD_BYTES, 0);
    head = buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
  if (FRONTMATTER_START_RE.test(head) && !FRONTMATTER_CLOSED_RE.test(head)) {
    return fs.readFileSync(skillMdPath, 'utf8');
  }
  return head;
}

export async function readSkillFrontmatterHeadAsync(skillMdPath, stat) {
  const size = Number(stat?.size) || 0;
  if (size <= FRONTMATTER_HEAD_BYTES) {
    return fs.promises.readFile(skillMdPath, 'utf8');
  }
  const fh = await fs.promises.open(skillMdPath, 'r');
  let head = '';
  try {
    const buf = Buffer.allocUnsafe(FRONTMATTER_HEAD_BYTES);
    const { bytesRead } = await fh.read(buf, 0, FRONTMATTER_HEAD_BYTES, 0);
    head = buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
  if (FRONTMATTER_START_RE.test(head) && !FRONTMATTER_CLOSED_RE.test(head)) {
    return fs.promises.readFile(skillMdPath, 'utf8');
  }
  return head;
}

export function estimateTokens(text) {
  if (!text) return 0;
  const cjkMatches = text.match(/[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjkCount = Math.max(0, text.length - cjkCount);
  return Math.ceil(cjkCount * 1.5 + nonCjkCount / 4);
}

function stripYamlInlineComment(raw) {
  const s = String(raw || '');
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (inDouble) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        if (s[i + 1] === "'") {
          i += 1;
          continue;
        }
        inSingle = false;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(s[i - 1]))) {
      return s.slice(0, i).trimEnd();
    }
  }
  return s;
}

function unquoteYamlScalar(raw) {
  const val = String(raw || '').trim();
  if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
    const inner = val.slice(1, -1);
    if (val.startsWith('"')) {
      return inner.replace(/\\(n|t|r|"|\\)/g, (_, esc) => {
        if (esc === 'n') return '\n';
        if (esc === 't') return '\t';
        if (esc === 'r') return '\r';
        if (esc === '"') return '"';
        return '\\';
      });
    }
    return inner.replace(/''/g, "'");
  }
  return val;
}

export function parseSkillFrontmatter(markdown) {
  if (typeof markdown !== 'string') {
    return { valid: false, name: '', description: '', issue: 'SKILL.md 内容不可读' };
  }
  const clean = markdown.replace(/^\uFEFF/, '');
  const match = clean.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return { valid: false, name: '', description: '', issue: '缺少 YAML frontmatter (---)' };
  }

  const lines = match[1].split(/\r?\n/);
  const fields = {};
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) {
      i += 1;
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) {
      i += 1;
      continue;
    }
    const key = kv[1].toLowerCase();
    const rawRest = kv[2];
    const rest = stripYamlInlineComment(rawRest.trim()).trim();

    if (/^[>|][+-]?$/.test(rest)) {
      const isFolded = rest.startsWith('>');
      const blockLines = [];
      let baseIndent = null;
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (!nextLine.trim()) {
          blockLines.push('');
          i += 1;
          continue;
        }
        const indent = (nextLine.match(/^(\s*)/)?.[1] || '').length;
        if (indent === 0) break;
        if (baseIndent === null) baseIndent = indent;
        blockLines.push(nextLine.slice(Math.min(indent, baseIndent)));
        i += 1;
      }
      if (isFolded) {
        const paragraphs = [];
        let buf = [];
        for (const bl of blockLines) {
          if (!bl.trim()) {
            if (buf.length) {
              paragraphs.push(buf.join(' '));
              buf = [];
            }
          } else {
            buf.push(bl.trim());
          }
        }
        if (buf.length) paragraphs.push(buf.join(' '));
        fields[key] = paragraphs.join('\n').trim();
      } else {
        fields[key] = blockLines.join('\n').trim();
      }
      continue;
    }

    if (rest === '') {
      // Check if followed by indented scalar continuation or nested map.
      const subLines = [];
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (!nextLine.trim()) {
          subLines.push('');
          i += 1;
          continue;
        }
        if (!/^\s+/.test(nextLine)) break;
        subLines.push(nextLine.trim());
        i += 1;
      }
      fields[key] = subLines.join(' ').trim();
      continue;
    }

    fields[key] = unquoteYamlScalar(rest);
    i += 1;
  }

  const name = (fields.name || '').trim();
  const description = (fields.description || '').replace(/\s+/g, ' ').trim();
  if (!name && !description) {
    return { valid: false, name: '', description: '', issue: 'frontmatter 缺少 name 和 description' };
  }
  if (!name) {
    return { valid: false, name: '', description, issue: 'frontmatter 缺少 name' };
  }
  if (!description) {
    return { valid: false, name, description: '', issue: 'frontmatter 缺少 description' };
  }
  return { valid: true, name, description, issue: '' };
}
