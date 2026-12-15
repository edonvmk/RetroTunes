import { emitRendererEvent } from '../runtimeBus';
import { getStoreDb } from './open';

export function getPendingApprovalTotal(): number {
  try {
    const storeDb = getStoreDb();
    const uploadsPending = Number(
      (
        storeDb
          .prepare("SELECT COUNT(*) AS cnt FROM upload_history WHERE approval_status = 'pending'")
          .get() as { cnt?: number } | undefined
      )?.cnt || 0
    );
    const storePending = Number(
      (
        storeDb
          .prepare("SELECT COUNT(*) AS cnt FROM store_requests WHERE approval_status = 'pending'")
          .get() as { cnt?: number } | undefined
      )?.cnt || 0
    );
    return uploadsPending + storePending;
  } catch {
    return 0;
  }
}

export function emitPendingApprovalsUpdate(): number {
  const pendingCount = getPendingApprovalTotal();
  emitRendererEvent('uac:approvals-updated', { pendingCount });
  return pendingCount;
}
