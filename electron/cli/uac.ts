import { initDatabase, getStoreDb } from '../db';
import { approvePendingStoreRequest, rejectPendingStoreRequest } from '../storeArr';
import { approvePendingUpload, rejectPendingUpload } from '../uploadWizard';
import { ensureRbacSeeded, listRoles, listUsers, updateUser } from '../auth/rbac';
import { out } from './shared';

export async function cmdUac(
  sub: string | undefined,
  restPositional: string[],
  flags: Record<string, string | boolean>,
  asJson: boolean
) {
  initDatabase();
  ensureRbacSeeded();

  if (sub === 'users') {
    const users = listUsers();
    out({ ok: true, count: users.length, users }, asJson);
    return 0;
  }

  if (sub === 'roles') {
    const roles = listRoles();
    out({ ok: true, count: roles.length, roles }, asJson);
    return 0;
  }

  if (sub === 'suspend' || sub === 'activate') {
    const targetUsername = (restPositional[0] || (typeof flags.username === 'string' ? flags.username : '')).trim();
    if (!targetUsername) {
      throw new Error(`Usage: cli uac ${sub} <username>`);
    }
    const user = listUsers().find((u) => u.username.toLowerCase() === targetUsername.toLowerCase());
    if (!user) {
      throw new Error(`User "${targetUsername}" not found.`);
    }
    const nextStatus = sub === 'suspend' ? 'suspended' : 'active';
    const updated = await updateUser(user.id, { status: nextStatus });
    out({ ok: true, id: updated.id, username: updated.username, status: updated.status }, asJson);
    return 0;
  }

  if (sub === 'approvals') {
    const storeDb = getStoreDb();
    const uploads = storeDb
      .prepare("SELECT * FROM upload_history WHERE approval_status = 'pending' ORDER BY id DESC")
      .all();
    const storeRequests = storeDb
      .prepare("SELECT * FROM store_requests WHERE approval_status = 'pending' ORDER BY id DESC")
      .all();
    out(
      {
        ok: true,
        pendingCount: uploads.length + storeRequests.length,
        uploads,
        storeRequests,
      },
      asJson
    );
    return 0;
  }

  if (sub === 'approve' || sub === 'reject') {
    const kindRaw = (restPositional[0] || '').trim().toLowerCase();
    const idNum = Number(restPositional[1] || flags.id || 0);
    if ((kindRaw !== 'upload' && kindRaw !== 'store') || !Number.isFinite(idNum) || idNum <= 0) {
      throw new Error(`Usage: cli uac ${sub} <upload|store> <id>${sub === 'reject' ? ' [--reason "<text>"]' : ''}`);
    }
    const reviewer = { userId: null, username: 'cli-admin' };
    if (sub === 'approve') {
      const res =
        kindRaw === 'upload'
          ? await approvePendingUpload(idNum, reviewer)
          : await approvePendingStoreRequest(idNum, reviewer);
      out({ ...res, kind: kindRaw, id: idNum, status: 'approved' }, asJson);
      return 0;
    }
    const reason = typeof flags.reason === 'string' ? flags.reason : undefined;
    const res =
      kindRaw === 'upload'
        ? await rejectPendingUpload(idNum, reviewer, reason)
        : rejectPendingStoreRequest(idNum, reviewer, reason);
    out({ ...res, kind: kindRaw, id: idNum, status: 'rejected', reason: reason || '' }, asJson);
    return 0;
  }

  throw new Error('Usage: cli uac <users | roles | suspend <username> | activate <username> | approvals | approve <upload|store> <id> | reject <upload|store> <id> [--reason "..."]>');
}
