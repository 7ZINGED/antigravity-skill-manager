import { StoreError, isPlainObject } from './fs-utils.mjs';
import { applyGroupOp } from './ops-group.mjs';
import { applyMemberOrToggleOp } from './ops-member.mjs';

export function applySingleOp(state, op, opIndex, ctx, sourceCtx) {
  if (!isPlainObject(op) || typeof op.op !== 'string') {
    throw new StoreError('VALIDATION', `第 ${opIndex} 个操作缺少 op 字段`);
  }
  const now = new Date().toISOString();
  if (applyMemberOrToggleOp(state, op, ctx, sourceCtx, now)) return;
  if (applyGroupOp(state, op, opIndex, ctx, sourceCtx, now)) return;
  throw new StoreError('VALIDATION', `未知操作: ${op.op}`);
}

export function applyOpsOnState(state, ops, ctx) {
  if (!Array.isArray(ops)) throw new StoreError('VALIDATION', 'ops 必须是数组');
  for (let i = 0; i < ops.length; i += 1) {
    applySingleOp(state, ops[i], i, ctx, ctx.sourceCtx);
  }
}
