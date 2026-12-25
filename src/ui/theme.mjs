import {
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

export function applyHostTheme(ctx) {
  if (!ctx) return;
  const theme = ctx.theme === 'dark' ? 'dark' : ctx.theme === 'light' ? 'light' : null;
  if (theme) {
    applyDocumentTheme(theme);
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.style.colorScheme = theme;
  }
  if (ctx.styles?.variables && typeof ctx.styles.variables === 'object') {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

export function bindHostTheme(app) {
  if (!app) return;
  app.onhostcontextchanged = (ctx) => {
    applyHostTheme(ctx);
  };
}

export function isWideViewport() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(min-width: 1280px)').matches;
}

export function onWideViewportChange(callback) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const mql = window.matchMedia('(min-width: 1280px)');
  const listener = () => callback(mql.matches);
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', listener);
    return () => mql.removeEventListener('change', listener);
  }
  if (typeof mql.addListener === 'function') {
    mql.addListener(listener);
    return () => mql.removeListener(listener);
  }
  return () => {};
}
