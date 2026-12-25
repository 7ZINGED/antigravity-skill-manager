const LOGO_LINES = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128" fill="none" role="img" aria-label="Skill Manager">',
  '  <rect x="0" y="0" width="128" height="128" rx="28" fill="#4F46E5"/>',
  '  <rect x="34" y="20" width="72" height="60" rx="12" fill="#818CF8"/>',
  '  <rect x="42" y="26" width="36" height="5" rx="2.5" fill="#E0E7FF"/>',
  '  <rect x="22" y="34" width="84" height="74" rx="14" fill="#FFFFFF"/>',
  '  <rect x="34" y="52.5" width="26" height="7" rx="3.5" fill="#312E81"/>',
  '  <rect x="74" y="49" width="24" height="14" rx="7" fill="#4F46E5"/>',
  '  <circle cx="91" cy="56" r="5" fill="#FFFFFF"/>',
  '  <rect x="34" y="78.5" width="26" height="7" rx="3.5" fill="#6366F1"/>',
  '  <rect x="74" y="75" width="24" height="14" rx="7" fill="#E2E8F0" stroke="#64748B" stroke-width="1.5"/>',
  '  <circle cx="81" cy="82" r="4.5" fill="#FFFFFF" stroke="#475569" stroke-width="1"/>',
  '</svg>',
];

export function logoSvg({ size = 128 } = {}) {
  const parsed = Number(size);
  const dim = Number.isFinite(parsed) && parsed > 0 ? parsed : 128;
  if (dim === 128) return LOGO_LINES.join('\n');
  const head = `<svg xmlns="http://www.w3.org/2000/svg" width="${dim}" height="${dim}" viewBox="0 0 128 128" fill="none" role="img" aria-label="Skill Manager">`;
  return [head, ...LOGO_LINES.slice(1)].join('\n');
}
