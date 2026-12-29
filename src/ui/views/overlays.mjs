import { findVisibleByFid } from '../dom.mjs';
import { renderModalShell } from './overlay-modals.mjs';
import { updateModalDynamic } from './overlay-sync.mjs';
import { isPanelType, renderPanelShell, updatePanelDynamic } from './panels.mjs';

export function renderOverlayStack(overlayRoot, ui, ctx) {
  if (!overlayRoot) return;
  const overlays = Array.isArray(ui.overlays) ? ui.overlays : [];
  const prevActiveEl = document.activeElement;
  const prevActiveFid = overlayRoot.contains(prevActiveEl)
    ? prevActiveEl?.getAttribute?.('data-fid') || ''
    : '';
  const hadFocusInside = overlayRoot.contains(prevActiveEl);

  const existing = new Map();
  for (const child of Array.from(overlayRoot.children)) {
    const id = child.getAttribute('data-instance-id');
    if (id) existing.set(id, child);
  }

  const desiredIds = new Set(overlays.map((entry) => String(entry.instanceId)));
  let removedReturnEl = null;
  let removedHadFocus = false;

  for (const [id, node] of existing) {
    if (!desiredIds.has(id)) {
      if (node.contains(document.activeElement)) removedHadFocus = true;
      if (node._returnFocus) removedReturnEl = node._returnFocus;
      node.remove();
    }
  }

  let topRebuilt = false;
  overlays.forEach((entry, idx) => {
    const id = String(entry.instanceId);
    let node = existing.get(id);
    const isNewNode = !node;
    if (isNewNode) {
      node = document.createElement('div');
      node.className = 'sm-overlay-layer';
      node.setAttribute('data-instance-id', id);
      node._returnFocus = entry._returnFocus || null;
    }

    const shellRev = String(entry._shellRev || 0);
    const rebuilt =
      isNewNode ||
      node.getAttribute('data-type') !== entry.type ||
      node.getAttribute('data-shell-rev') !== shellRev;

    node.style.zIndex = String(300 + idx);
    node.inert = idx !== overlays.length - 1;

    if (rebuilt) {
      node.innerHTML = isPanelType(entry.type)
        ? renderPanelShell(entry, ctx)
        : renderModalShell(entry, ctx);
      node.setAttribute('data-type', entry.type);
      node.setAttribute('data-shell-rev', shellRev);
      node._smViewCache = {};
      topRebuilt = topRebuilt || idx === overlays.length - 1;
    }

    if (overlayRoot.children[idx] !== node) {
      overlayRoot.insertBefore(node, overlayRoot.children[idx] || null);
    }

    if (isPanelType(entry.type)) updatePanelDynamic(node, entry, ctx);
    else updateModalDynamic(node, entry, ctx);
  });

  if (overlays.length === 0) {
    if (removedReturnEl && removedReturnEl.isConnected && typeof removedReturnEl.focus === 'function') {
      try {
        removedReturnEl.focus({ preventScroll: true });
      } catch {
        // Focus target no longer focusable.
      }
    }
    return;
  }

  const topNode = overlayRoot.children[overlayRoot.children.length - 1];
  if (!topNode) return;

  const activeOutsideTop = !topNode.contains(document.activeElement);
  if (topRebuilt || (hadFocusInside && activeOutsideTop) || (removedHadFocus && activeOutsideTop)) {
    const sameFidTarget =
      !topRebuilt && prevActiveFid ? findVisibleByFid(topNode, prevActiveFid) : null;
    const autofocus = Array.from(topNode.querySelectorAll('[data-autofocus]')).find(
      (el) => !el.disabled && el.getClientRects().length > 0,
    );
    const target = sameFidTarget || autofocus || topNode.querySelector('[role="dialog"]');
    if (target && typeof target.focus === 'function') {
      try {
        target.focus({ preventScroll: true });
      } catch {
        // Ignore focus race when closed immediately.
      }
    }
  }
}
