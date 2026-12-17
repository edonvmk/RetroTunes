import { emitPendingApprovalsUpdate, getStoreDb } from './db';
import { getSettings } from './settings';
import { ForbiddenError, getCallerContext } from './auth/callerContext';
import { getUserById } from './auth/rbac';
import { logger } from './logger';
import {
  getStoreConfiguratorState,
  resolveCallerStoreRoleKey,
  checkUserStoreQuota,
  resolveOrCreateServarrTagIds,
} from './servarrEngine';
import { StoreCatalogItem } from './storeCatalog';

export interface ArrQueueItem {
  id: string;
  service: 'lidarr' | 'radarr' | 'sonarr' | 'chaptarr' | 'audiobookshelf';
  title: string;
  status: string;
  sizeBytes: number;
  sizeLeftBytes: number;
  progressPercent: number;
  timeleft: string;
  estimatedCompletionTime: string | null;
  downloadClient: string;
  protocol: string;
  quality: string;
}

async function dispatchStoreRequestExternal(
  item: StoreCatalogItem,
  requesterRoleKey = 'label'
): Promise<{ service: string; payloadJson: string; message: string }> {
  const settings = getSettings();
  const cfgAll = getStoreConfiguratorState();

  if (item.mediaType === 'album') {
    const base = settings.lidarrUrl.replace(/\/+$/, '');
    const apiKey = settings.lidarrApiKey.trim();
    if (!base || !apiKey) {
      throw new Error('Configure your Music download service in Preferences -> API Keys to download albums.');
    }

    let rootFolder = settings.lidarrRootFolderPath;
    if (!rootFolder) {
      const rfRes = await fetch(`${base}/api/v1/rootfolder`, {
        headers: { 'X-Api-Key': apiKey },
      });
      if (rfRes.ok) {
        const rfs = (await rfRes.json()) as { path: string }[];
        rootFolder = rfs[0]?.path || '/music';
      }
    }

    const lookupTerm = item.foreignId
      ? `lidarr:${item.foreignId}`
      : `${item.subtitle} ${item.title}`;
    const lookupRes = await fetch(
      `${base}/api/v1/album/lookup?term=${encodeURIComponent(lookupTerm)}`,
      { headers: { 'X-Api-Key': apiKey } }
    );
    const lookupItems = lookupRes.ok ? ((await lookupRes.json()) as Record<string, unknown>[]) : [];
    const basePayload = lookupItems[0] || item.rawPayload;
    if (!basePayload) {
      throw new Error(`Could not find matching release metadata for "${item.title}" by ${item.subtitle}.`);
    }

    const svcCfg = cfgAll.lidarr;
    const binding = svcCfg.roleBindings[requesterRoleKey] || svcCfg.roleBindings.band;
    const resolvedRoot = rootFolder || svcCfg.rootFolderPath || '/music';
    const qualityId = binding?.qualityProfileId || settings.lidarrQualityProfileId || 1;
    const metaId = svcCfg.metadataProfileId || settings.lidarrMetadataProfileId || 1;
    const tagLabels = [
      svcCfg.autoTag || 'rtunes',
      ...(svcCfg.appendRoleTag ? [`${svcCfg.autoTag || 'rtunes'}-${requesterRoleKey}`] : []),
    ].filter(Boolean);
    const tagIds = await resolveOrCreateServarrTagIds('lidarr', tagLabels);

    const artistPayload = (basePayload.artist as Record<string, unknown>) || {};
    const postBody = {
      ...basePayload,
      monitored: true,
      addOptions: svcCfg.scopeSingleAlbum && item.foreignId
        ? { monitor: 'none', albumsToMonitor: [item.foreignId], searchForMissingAlbums: true }
        : { searchForNewAlbum: true },
      artist: {
        ...artistPayload,
        qualityProfileId: qualityId,
        metadataProfileId: metaId,
        rootFolderPath: resolvedRoot,
        monitored: true,
        ...(tagIds.length > 0 ? { tags: tagIds } : {}),
      },
    };

    const postRes = await fetch(`${base}/api/v1/album`, {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(postBody),
    });

    if (!postRes.ok) {
      const errText = await postRes.text();
      const fAlbumId = (postBody as Record<string, unknown>).foreignAlbumId;
      if (postRes.status === 400 && /already been added|ForeignAlbumId/i.test(errText) && fAlbumId) {
        const lookupExisting = await fetch(
          `${base}/api/v1/album?foreignAlbumId=${encodeURIComponent(String(fAlbumId))}`,
          { headers: { 'X-Api-Key': apiKey, Accept: 'application/json' } }
        );
        if (lookupExisting.ok) {
          const existingList = (await lookupExisting.json()) as Array<{ id?: number }>;
          const existingId = Array.isArray(existingList) ? existingList.find((a) => Number(a.id) > 0)?.id : undefined;
          if (existingId) {
            await fetch(`${base}/api/v1/album/monitor`, {
              method: 'PUT',
              headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
              body: JSON.stringify({ albumIds: [existingId], monitored: true }),
            });
            await fetch(`${base}/api/v1/command`, {
              method: 'POST',
              headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: 'AlbumSearch', albumIds: [existingId] }),
            });
            return {
              service: 'lidarr',
              payloadJson: JSON.stringify({ promotedAlbumId: existingId, monitored: true }),
              message: `"${item.title}" by ${item.subtitle} promoted to Monitored & search triggered.`,
            };
          }
        }
      }
      throw new Error(`Request returned HTTP ${postRes.status}: ${errText.slice(0, 180)}`);
    }

    return {
      service: 'lidarr',
      payloadJson: JSON.stringify(postBody),
      message: `"${item.title}" by ${item.subtitle} has been added to your download queue.`,
    };
  }

  if (item.mediaType === 'movie') {
    const base = settings.radarrUrl.replace(/\/+$/, '');
    const apiKey = settings.radarrApiKey.trim();
    if (!base || !apiKey) {
      throw new Error('Configure your Movie download service in Preferences -> API Keys to download movies.');
    }

    let rootFolder = settings.radarrRootFolderPath;
    if (!rootFolder) {
      const rfRes = await fetch(`${base}/api/v3/rootfolder`, {
        headers: { 'X-Api-Key': apiKey },
      });
      if (rfRes.ok) {
        const rfs = (await rfRes.json()) as { path: string }[];
        rootFolder = rfs[0]?.path || '/movies';
      }
    }

    let basePayload = item.rawPayload;
    if (!basePayload || !item.foreignId) {
      const lookupRes = await fetch(
        `${base}/api/v3/movie/lookup?term=${encodeURIComponent(`${item.title} ${item.year || ''}`)}`,
        { headers: { 'X-Api-Key': apiKey } }
      );
      const list = lookupRes.ok ? ((await lookupRes.json()) as Record<string, unknown>[]) : [];
      basePayload = list[0];
    }

    if (!basePayload) {
      throw new Error(`Could not resolve movie "${item.title}" in catalog.`);
    }

    const svcCfg = cfgAll.radarr;
    const binding = svcCfg.roleBindings[requesterRoleKey] || svcCfg.roleBindings.band;
    const resolvedRoot = rootFolder || svcCfg.rootFolderPath || '/movies';
    const qualityId = binding?.qualityProfileId || settings.radarrQualityProfileId || 1;
    const tagLabels = [
      svcCfg.autoTag || 'rtunes',
      ...(svcCfg.appendRoleTag ? [`${svcCfg.autoTag || 'rtunes'}-${requesterRoleKey}`] : []),
    ].filter(Boolean);
    const tagIds = await resolveOrCreateServarrTagIds('radarr', tagLabels);

    const postBody = {
      ...basePayload,
      qualityProfileId: qualityId,
      rootFolderPath: resolvedRoot,
      monitored: true,
      addOptions: { searchForMovie: true },
      ...(tagIds.length > 0 ? { tags: tagIds } : {}),
    };

    const postRes = await fetch(`${base}/api/v3/movie`, {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(postBody),
    });

    if (!postRes.ok) {
      const errText = await postRes.text();
      const fAlbumId = (postBody as Record<string, unknown>).foreignAlbumId;
      if (postRes.status === 400 && /already been added|ForeignAlbumId/i.test(errText) && fAlbumId) {
        const lookupExisting = await fetch(
          `${base}/api/v1/album?foreignAlbumId=${encodeURIComponent(String(fAlbumId))}`,
          { headers: { 'X-Api-Key': apiKey, Accept: 'application/json' } }
        );
        if (lookupExisting.ok) {
          const existingList = (await lookupExisting.json()) as Array<{ id?: number }>;
          const existingId = Array.isArray(existingList) ? existingList.find((a) => Number(a.id) > 0)?.id : undefined;
          if (existingId) {
            await fetch(`${base}/api/v1/album/monitor`, {
              method: 'PUT',
              headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
              body: JSON.stringify({ albumIds: [existingId], monitored: true }),
            });
            await fetch(`${base}/api/v1/command`, {
              method: 'POST',
              headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: 'AlbumSearch', albumIds: [existingId] }),
            });
            return {
              service: 'lidarr',
              payloadJson: JSON.stringify({ promotedAlbumId: existingId, monitored: true }),
              message: `"${item.title}" by ${item.subtitle} promoted to Monitored & search triggered.`,
            };
          }
        }
      }
      throw new Error(`Request returned HTTP ${postRes.status}: ${errText.slice(0, 180)}`);
    }

    return {
      service: 'radarr',
      payloadJson: JSON.stringify(postBody),
      message: `"${item.title}" has been added to your movie download queue.`,
    };
  }

  if (item.mediaType === 'series') {
    const base = settings.sonarrUrl.replace(/\/+$/, '');
    const apiKey = settings.sonarrApiKey.trim();
    if (!base || !apiKey) {
      throw new Error('Configure your TV Series download service in Preferences -> API Keys to download shows.');
    }

    let rootFolder = settings.sonarrRootFolderPath;
    if (!rootFolder) {
      const rfRes = await fetch(`${base}/api/v3/rootfolder`, {
        headers: { 'X-Api-Key': apiKey },
      });
      if (rfRes.ok) {
        const rfs = (await rfRes.json()) as { path: string }[];
        rootFolder = rfs[0]?.path || '/tv';
      }
    }

    let basePayload = item.rawPayload;
    if (!basePayload) {
      const term = item.foreignId ? `tvdb:${item.foreignId}` : item.title;
      const lookupRes = await fetch(
        `${base}/api/v3/series/lookup?term=${encodeURIComponent(term)}`,
        { headers: { 'X-Api-Key': apiKey } }
      );
      const list = lookupRes.ok ? ((await lookupRes.json()) as Record<string, unknown>[]) : [];
      basePayload = list[0];
    }

    if (!basePayload) {
      throw new Error(`Could not resolve series "${item.title}" in catalog.`);
    }

    const svcCfg = cfgAll.sonarr;
    const binding = svcCfg.roleBindings[requesterRoleKey] || svcCfg.roleBindings.band;
    const resolvedRoot = rootFolder || svcCfg.rootFolderPath || '/tv';
    const qualityId = binding?.qualityProfileId || settings.sonarrQualityProfileId || 1;
    const tagLabels = [
      svcCfg.autoTag || 'rtunes',
      ...(svcCfg.appendRoleTag ? [`${svcCfg.autoTag || 'rtunes'}-${requesterRoleKey}`] : []),
    ].filter(Boolean);
    const tagIds = await resolveOrCreateServarrTagIds('sonarr', tagLabels);

    const postBody = {
      ...basePayload,
      qualityProfileId: qualityId,
      languageProfileId: 1,
      rootFolderPath: resolvedRoot,
      monitored: true,
      seasonFolder: true,
      addOptions: { searchForMissingEpisodes: true },
      ...(tagIds.length > 0 ? { tags: tagIds } : {}),
    };

    const postRes = await fetch(`${base}/api/v3/series`, {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(postBody),
    });

    if (!postRes.ok) {
      const errText = await postRes.text();
      const fAlbumId = (postBody as Record<string, unknown>).foreignAlbumId;
      if (postRes.status === 400 && /already been added|ForeignAlbumId/i.test(errText) && fAlbumId) {
        const lookupExisting = await fetch(
          `${base}/api/v1/album?foreignAlbumId=${encodeURIComponent(String(fAlbumId))}`,
          { headers: { 'X-Api-Key': apiKey, Accept: 'application/json' } }
        );
        if (lookupExisting.ok) {
          const existingList = (await lookupExisting.json()) as Array<{ id?: number }>;
          const existingId = Array.isArray(existingList) ? existingList.find((a) => Number(a.id) > 0)?.id : undefined;
          if (existingId) {
            await fetch(`${base}/api/v1/album/monitor`, {
              method: 'PUT',
              headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
              body: JSON.stringify({ albumIds: [existingId], monitored: true }),
            });
            await fetch(`${base}/api/v1/command`, {
              method: 'POST',
              headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: 'AlbumSearch', albumIds: [existingId] }),
            });
            return {
              service: 'lidarr',
              payloadJson: JSON.stringify({ promotedAlbumId: existingId, monitored: true }),
              message: `"${item.title}" by ${item.subtitle} promoted to Monitored & search triggered.`,
            };
          }
        }
      }
      throw new Error(`Request returned HTTP ${postRes.status}: ${errText.slice(0, 180)}`);
    }

    return {
      service: 'sonarr',
      payloadJson: JSON.stringify(postBody),
      message: `"${item.title}" has been added to your TV download queue.`,
    };
  }

  if (item.mediaType === 'book' || item.mediaType === 'audiobook') {
    const chaptarrBase = (settings.chaptarrUrl || '').replace(/\/+$/, '');
    const chaptarrKey = (settings.chaptarrApiKey || '').trim();
    const absBase = (settings.audiobookshelfUrl || '').replace(/\/+$/, '');
    const absToken = (settings.audiobookshelfToken || '').trim();

    // Books always go to Chaptarr; Audiobooks prefer Chaptarr when configured and fallback to Audiobookshelf scan/request
    if (chaptarrBase && chaptarrKey) {
      let rootFolder = '';
      let qualityProfileId = 1;
      let metadataProfileId = 1;

      const [rfRes, qpRes, mpRes] = await Promise.all([
        fetch(`${chaptarrBase}/api/v1/rootfolder`, { headers: { 'X-Api-Key': chaptarrKey } }).catch(() => null),
        fetch(`${chaptarrBase}/api/v1/qualityprofile`, { headers: { 'X-Api-Key': chaptarrKey } }).catch(() => null),
        fetch(`${chaptarrBase}/api/v1/metadataprofile`, { headers: { 'X-Api-Key': chaptarrKey } }).catch(() => null),
      ]);
      if (rfRes?.ok) {
        const rfs = (await rfRes.json()) as { path: string }[];
        rootFolder = rfs[0]?.path || (item.mediaType === 'audiobook' ? '/audiobooks' : '/books');
      } else {
        rootFolder = item.mediaType === 'audiobook' ? '/audiobooks' : '/books';
      }
      if (qpRes?.ok) {
        const qps = (await qpRes.json()) as { id: number }[];
        if (qps[0]?.id) qualityProfileId = qps[0].id;
      }
      if (mpRes?.ok) {
        const mps = (await mpRes.json()) as { id: number }[];
        if (mps[0]?.id) metadataProfileId = mps[0].id;
      }

      let basePayload =
        item.rawPayload && (item.rawPayload.foreignBookId || item.rawPayload.author)
          ? item.rawPayload
          : undefined;

      if (!basePayload) {
        const lookupTerm = `${item.title} ${item.subtitle || ''}`.trim();
        const lookupRes = await fetch(
          `${chaptarrBase}/api/v1/book/lookup?term=${encodeURIComponent(lookupTerm)}`,
          { headers: { 'X-Api-Key': chaptarrKey, Accept: 'application/json' } }
        );
        const list = lookupRes.ok ? ((await lookupRes.json()) as Record<string, unknown>[]) : [];
        basePayload = list[0];
      }

      if (basePayload) {
        const authorPayload = (basePayload.author as Record<string, unknown>) || {};
        const postBody = {
          ...basePayload,
          monitored: true,
          addOptions: { searchForNewBook: true },
          author: {
            ...authorPayload,
            qualityProfileId,
            metadataProfileId,
            rootFolderPath: rootFolder,
            monitored: true,
          },
        };

        const postRes = await fetch(`${chaptarrBase}/api/v1/book`, {
          method: 'POST',
          headers: { 'X-Api-Key': chaptarrKey, 'Content-Type': 'application/json' },
          body: JSON.stringify(postBody),
        });
        if (!postRes.ok) {
          const errText = await postRes.text();
          throw new Error(`Chaptarr returned HTTP ${postRes.status}: ${errText.slice(0, 180)}`);
        }

        return {
          service: 'chaptarr',
          payloadJson: JSON.stringify(postBody),
          message: `"${item.title}" has been added to your Chaptarr ${
            item.mediaType === 'audiobook' ? 'audiobook' : 'book'
          } download queue.`,
        };
      }

      if (item.mediaType === 'book') {
        throw new Error(`Could not resolve book "${item.title}" in Chaptarr.`);
      }
    }

    if (item.mediaType === 'book') {
      throw new Error('Configure Chaptarr in Preferences -> Store & API Keys to request books.');
    }

    // Audiobook fallback via Audiobookshelf
    if (!absBase || !absToken) {
      throw new Error(
        'Configure Audiobookshelf (or Chaptarr) in Preferences -> Store & API Keys to request audiobooks.'
      );
    }

    const libRes = await fetch(`${absBase}/api/libraries`, {
      headers: { Authorization: `Bearer ${absToken}`, Accept: 'application/json' },
    });
    if (!libRes.ok) {
      throw new Error(`Audiobookshelf returned HTTP ${libRes.status}: ${libRes.statusText}`);
    }
    const libJson = (await libRes.json()) as { libraries?: { id: string; mediaType?: string }[] };
    const bookLib =
      (libJson.libraries || []).find((l) => !l.mediaType || l.mediaType === 'book') ||
      libJson.libraries?.[0];
    if (bookLib?.id) {
      await fetch(`${absBase}/api/libraries/${encodeURIComponent(bookLib.id)}/scan`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${absToken}` },
      }).catch(() => {});
    }

    return {
      service: 'audiobookshelf',
      payloadJson: JSON.stringify(item),
      message: `Logged "${item.title}" audiobook request for Audiobookshelf and triggered a library scan.`,
    };
  }

  throw new Error('Unsupported media type.');
}

function resolveTargetService(mediaType: StoreCatalogItem['mediaType']): string {
  if (mediaType === 'album') return 'lidarr';
  if (mediaType === 'movie') return 'radarr';
  if (mediaType === 'series') return 'sonarr';
  if (mediaType === 'book') return 'chaptarr';
  return 'audiobookshelf';
}

function insertPendingStoreRequestRow(
  item: StoreCatalogItem,
  targetService: string,
  status: 'pending' | 'over_quota_pending' | 'deferred_quota',
  requester: { userId: number | null; username: string }
): number {
  const serialized = JSON.stringify(item);
  const info = getStoreDb()
    .prepare(
      `INSERT INTO store_requests (
         media_type, title, subtitle, foreign_id, service, status,
         payload_json, approval_status, requested_by_user_id, requested_by_username, staged_payload_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
    )
    .run(
      item.mediaType,
      item.title,
      item.subtitle,
      item.foreignId || '',
      targetService,
      status,
      serialized,
      requester.userId,
      requester.username,
      serialized
    );
  emitPendingApprovalsUpdate();
  return Number(info.lastInsertRowid);
}

/**
 * Evaluates RBAC, Servarr role approval policy (`auto_all`, `approve_to_quota`, `auto_existing`,
 * `queue_all`, `disabled`), and quota/over-quota behavior before dispatching or queuing a Store request.
 * @param item Store catalog item to request.
 * @returns Result with `ok`, optional `queuedForApproval`, `requestId`, and user-facing `message`.
 * @calledBy `rpc/store.ts` (`store:request`)
 * @calls `getCallerContext`, `getStoreConfiguratorState`, `resolveCallerStoreRoleKey`, `checkUserStoreQuota`, `dispatchStoreRequestExternal`, `insertPendingStoreRequestRow`
 */
export async function requestStoreItem(item: StoreCatalogItem): Promise<{
  ok: boolean;
  queuedForApproval?: boolean;
  requestId?: number;
  message: string;
}> {
  const start = Date.now();
  const caller = getCallerContext();
  const storeLevel = caller.isSuperAdmin ? 2 : caller.permissions.storeRequest;
  if (storeLevel < 1) {
    throw new ForbiddenError('Your role does not allow requesting media from the Store.');
  }

  const serviceKey =
    item.mediaType === 'album' ? 'lidarr' : item.mediaType === 'movie' ? 'radarr' : item.mediaType === 'series' ? 'sonarr' : null;
  const serviceBindings = serviceKey ? getStoreConfiguratorState()[serviceKey].roleBindings : undefined;
  const callerRoleKey = resolveCallerStoreRoleKey(caller, serviceBindings);
  const targetService = resolveTargetService(item.mediaType);

  let shouldQueueForApproval = storeLevel === 1;
  let pendingStatus: 'pending' | 'over_quota_pending' | 'deferred_quota' = 'pending';
  let customQueueMessage: string | null = null;

  if (serviceKey && serviceBindings && caller.userId !== null && !caller.isSuperAdmin) {
    const binding = serviceBindings[callerRoleKey] || serviceBindings.band;
    if (binding.approvalPolicy === 'disabled') {
      logger.warn(
        'INTEGRATIONS',
        `Blocked Store request for "${item.title}": ${serviceKey} disabled for role "${callerRoleKey}"`,
        { requester: caller.username, service: serviceKey, roleKey: callerRoleKey },
        Date.now() - start,
        'store_arr'
      );
      throw new ForbiddenError(`Store requests for ${serviceKey} are disabled for your role.`);
    }

    const quota = checkUserStoreQuota(caller.userId, binding);
    if (!quota.allowed) {
      const overQuotaBehavior = binding.overQuotaBehavior || 'hard_limit';
      if (overQuotaBehavior === 'hard_limit') {
        const reason =
          quota.limit === 0
            ? `Store requests for ${serviceKey} are disabled for your role.`
            : `Request quota reached (${quota.used}/${quota.limit} per ${quota.period}). Hard limit enforced.`;
        logger.info(
          'INTEGRATIONS',
          `Auto-cancelled over-quota Store request for "${item.title}"`,
          { requester: caller.username, service: serviceKey, overQuotaBehavior, used: quota.used, limit: quota.limit, period: quota.period },
          Date.now() - start,
          'store_arr'
        );
        throw new ForbiddenError(reason);
      }

      shouldQueueForApproval = true;
      if (overQuotaBehavior === 'auto_queue_next_cycle') {
        pendingStatus = 'deferred_quota';
        customQueueMessage = `"${item.title}" exceeded your quota (${quota.used}/${quota.limit} per ${quota.period}) and was queued for the next quota cycle`;
      } else {
        pendingStatus = 'over_quota_pending';
        customQueueMessage = `"${item.title}" exceeded your quota (${quota.used}/${quota.limit} per ${quota.period}) and was routed to the Approvals Queue for moderator review`;
      }
    } else if (storeLevel >= 2) {
      if (binding.approvalPolicy === 'queue_all') {
        shouldQueueForApproval = true;
      } else if (binding.approvalPolicy === 'auto_existing') {
        if (item.alreadyInLibrary) {
          shouldQueueForApproval = false;
        } else {
          shouldQueueForApproval = true;
          customQueueMessage = `"${item.title}" is not yet in the library and was submitted for approval`;
        }
      } else {
        // 'auto_all' or 'approve_to_quota' (within quota)
        shouldQueueForApproval = false;
      }
    }
  }

  try {
    if (shouldQueueForApproval) {
      const requestId = insertPendingStoreRequestRow(item, targetService, pendingStatus, {
        userId: caller.userId,
        username: caller.username,
      });
      const msg = customQueueMessage
        ? `${customQueueMessage} (Request #${requestId}).`
        : `"${item.title}" submitted for Manager/Label approval (Request #${requestId}).`;
      logger.info(
        'INTEGRATIONS',
        msg,
        { requester: caller.username, status: pendingStatus, service: targetService, roleKey: callerRoleKey },
        Date.now() - start,
        'store_arr'
      );
      return { ok: true, queuedForApproval: true, requestId, message: msg };
    }

    const dispatched = await dispatchStoreRequestExternal(item, callerRoleKey);
    getStoreDb()
      .prepare(
        `INSERT INTO store_requests (
           media_type, title, subtitle, foreign_id, service, status,
           payload_json, approval_status, requested_by_user_id, requested_by_username
         ) VALUES (?, ?, ?, ?, ?, 'requested', ?, 'approved', ?, ?)`
      )
      .run(
        item.mediaType,
        item.title,
        item.subtitle,
        item.foreignId || '',
        dispatched.service,
        dispatched.payloadJson,
        caller.userId,
        caller.username
      );
    logger.info('INTEGRATIONS', dispatched.message, { title: item.title, roleKey: callerRoleKey }, Date.now() - start, 'store_arr');
    return { ok: true, queuedForApproval: false, message: dispatched.message };
  } catch (err) {
    if (err instanceof ForbiddenError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('INTEGRATIONS', `Store request failed for "${item.title}": ${msg}`, err, undefined, 'store_arr');
    return { ok: false, message: msg };
  }
}

/**
 * Promotes deferred over-quota requests (`status = 'deferred_quota'`) once the requester's
 * quota window has capacity again.
 * @returns Number of deferred requests promoted and dispatched.
 * @calledBy `getArrLiveQueue`
 * @calls `getStoreDb`, `getUserById`, `getStoreConfiguratorState`, `resolveCallerStoreRoleKey`, `checkUserStoreQuota`, `dispatchStoreRequestExternal`
 */
export async function processDeferredQuotaRequests(): Promise<number> {
  const db = getStoreDb();
  const rows = db
    .prepare("SELECT * FROM store_requests WHERE status = 'deferred_quota' AND approval_status = 'pending' ORDER BY id ASC")
    .all() as any[];
  if (!rows.length) return 0;

  let promoted = 0;
  for (const row of rows) {
    try {
      const item = JSON.parse(row.staged_payload_json || row.payload_json || '{}') as StoreCatalogItem;
      if (!item?.mediaType || !item?.title) continue;

      const svcKey = item.mediaType === 'album' ? 'lidarr' : item.mediaType === 'movie' ? 'radarr' : item.mediaType === 'series' ? 'sonarr' : null;
      const bindings = svcKey ? getStoreConfiguratorState()[svcKey].roleBindings : undefined;
      const reqUser = row.requested_by_user_id ? getUserById(Number(row.requested_by_user_id)) : null;

      let requesterRoleKey = 'band';
      if (reqUser && bindings) {
        requesterRoleKey = resolveCallerStoreRoleKey(
          {
            userId: reqUser.id,
            username: reqUser.username,
            displayName: reqUser.displayName,
            roles: reqUser.roles.map((r) => r.name),
            isSuperAdmin: reqUser.roles.some((r) => r.isSuperAdmin),
            isGuest: false,
            authSource: 'local',
            permissions: reqUser.effectivePermissions,
          },
          bindings
        );
      }

      if (svcKey && bindings && row.requested_by_user_id !== null) {
        const binding = bindings[requesterRoleKey] || bindings.band;
        if (binding.approvalPolicy === 'disabled') continue;
        const quota = checkUserStoreQuota(Number(row.requested_by_user_id), binding);
        if (!quota.allowed) continue;
      }

      const dispatched = await dispatchStoreRequestExternal(item, requesterRoleKey);
      db.prepare(
        `UPDATE store_requests SET
           status = 'requested',
           approval_status = 'approved',
           service = ?,
           payload_json = ?,
           reviewed_at = datetime('now')
         WHERE id = ?`
      ).run(dispatched.service, dispatched.payloadJson, row.id);
      promoted += 1;
      logger.info(
        'INTEGRATIONS',
        `Auto-promoted deferred quota request #${row.id} ("${item.title}") for ${row.requested_by_username || 'user'}`,
        { requestId: row.id, service: dispatched.service },
        undefined,
        'store_arr'
      );
    } catch (err) {
      logger.warn(
        'INTEGRATIONS',
        `Deferred quota promotion skipped for request #${row.id}: ${err instanceof Error ? err.message : String(err)}`,
        { requestId: row.id },
        undefined,
        'store_arr'
      );
    }
  }
  if (promoted > 0) emitPendingApprovalsUpdate();
  return promoted;
}

export async function approvePendingStoreRequest(
  id: number,
  reviewer: { userId: number | null; username: string }
): Promise<{ ok: boolean; message: string }> {
  const db = getStoreDb();
  const row = db.prepare('SELECT * FROM store_requests WHERE id = ?').get(id) as any;
  if (!row) throw new Error(`Pending store request #${id} not found.`);
  if (row.approval_status !== 'pending') {
    throw new Error(`Store request #${id} is already "${row.approval_status}".`);
  }
  const item = JSON.parse(row.staged_payload_json || row.payload_json || '{}') as StoreCatalogItem;
  if (!item?.mediaType || !item?.title) {
    throw new Error(`Store request #${id} is missing staged request item payload.`);
  }
  let requesterRoleKey = 'band';
  const reqUser = row.requested_by_user_id ? getUserById(Number(row.requested_by_user_id)) : null;
  if (reqUser) {
    const svcKey = item.mediaType === 'album' ? 'lidarr' : item.mediaType === 'movie' ? 'radarr' : item.mediaType === 'series' ? 'sonarr' : null;
    const bindings = svcKey ? getStoreConfiguratorState()[svcKey].roleBindings : undefined;
    requesterRoleKey = resolveCallerStoreRoleKey(
      {
        userId: reqUser.id,
        username: reqUser.username,
        displayName: reqUser.displayName,
        roles: reqUser.roles.map((r) => r.name),
        isSuperAdmin: reqUser.roles.some((r) => r.isSuperAdmin),
        isGuest: false,
        authSource: 'local',
        permissions: reqUser.effectivePermissions,
      },
      bindings
    );
  }
  const dispatched = await dispatchStoreRequestExternal(item, requesterRoleKey);
  db.prepare(
    `UPDATE store_requests SET
       status = 'requested',
       approval_status = 'approved',
       service = ?,
       payload_json = ?,
       reviewed_by_user_id = ?,
       reviewed_at = datetime('now')
     WHERE id = ?`
  ).run(dispatched.service, dispatched.payloadJson, reviewer.userId, id);
  logger.info('INTEGRATIONS', `Approved store request #${id} by ${reviewer.username}`, { title: item.title }, undefined, 'store_arr');
  emitPendingApprovalsUpdate();
  return { ok: true, message: dispatched.message };
}

export function rejectPendingStoreRequest(
  id: number,
  reviewer: { userId: number | null; username: string },
  reason?: string
): { ok: boolean } {
  const db = getStoreDb();
  const row = db.prepare('SELECT * FROM store_requests WHERE id = ?').get(id) as any;
  if (!row) throw new Error(`Pending store request #${id} not found.`);
  if (row.approval_status !== 'pending') {
    throw new Error(`Store request #${id} is already "${row.approval_status}".`);
  }
  db.prepare(
    `UPDATE store_requests SET
       status = 'rejected',
       approval_status = 'rejected',
       reviewed_by_user_id = ?,
       reviewed_at = datetime('now'),
       rejection_reason = ?
     WHERE id = ?`
  ).run(reviewer.userId, reason || '', id);
  logger.info('INTEGRATIONS', `Rejected store request #${id} by ${reviewer.username}`, { reason }, undefined, 'store_arr');
  emitPendingApprovalsUpdate();
  return { ok: true };
}

export async function getArrLiveQueue(): Promise<ArrQueueItem[]> {
  void processDeferredQuotaRequests().catch(() => {});
  const settings = getSettings();
  const combined: ArrQueueItem[] = [];

  const fetchServiceQueue = async (
    service: 'lidarr' | 'radarr' | 'sonarr' | 'chaptarr',
    baseUrl: string,
    apiKey: string,
    apiVer: 'v1' | 'v3'
  ) => {
    if (!baseUrl || !apiKey) return;
    try {
      const base = baseUrl.replace(/\/+$/, '');
      const res = await fetch(`${base}/api/${apiVer}/queue?page=1&pageSize=50`, {
        headers: { 'X-Api-Key': apiKey.trim(), Accept: 'application/json' },
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        records?: {
          id: number;
          title?: string;
          status?: string;
          size?: number;
          sizeleft?: number;
          timeleft?: string;
          estimatedCompletionTime?: string;
          downloadClient?: string;
          protocol?: string;
          quality?: { quality?: { name?: string } };
        }[];
      };
      for (const r of data.records || []) {
        const sz = Number(r.size || 0);
        const left = Number(r.sizeleft || 0);
        const pct = sz > 0 ? Math.min(100, Math.max(0, Math.round(((sz - left) / sz) * 100))) : 0;
        combined.push({
          id: `${service}-${r.id}`,
          service,
          title: r.title || 'Downloading item...',
          status: r.status || 'downloading',
          sizeBytes: sz,
          sizeLeftBytes: left,
          progressPercent: pct,
          timeleft: r.timeleft || '--:--:--',
          estimatedCompletionTime: r.estimatedCompletionTime || null,
          downloadClient: r.downloadClient || service.toUpperCase(),
          protocol: r.protocol || 'download',
          quality: r.quality?.quality?.name || 'Standard',
        });
      }
    } catch {
      // silently skip unreachable local service during background poll
    }
  };

  await Promise.all([
    fetchServiceQueue('lidarr', settings.lidarrUrl, settings.lidarrApiKey, 'v1'),
    fetchServiceQueue('radarr', settings.radarrUrl, settings.radarrApiKey, 'v3'),
    fetchServiceQueue('sonarr', settings.sonarrUrl, settings.sonarrApiKey, 'v3'),
    fetchServiceQueue('chaptarr', settings.chaptarrUrl || '', settings.chaptarrApiKey || '', 'v1'),
  ]);

  try {
    getStoreDb()
      .prepare(
        'INSERT OR REPLACE INTO arr_sync_cache (cache_key, service, payload_json, updated_at) VALUES (?, ?, ?, ?)'
      )
      .run('arr_live_queue', 'all', JSON.stringify(combined), Date.now());
  } catch {
    // ignore store cache error
  }

  return combined;
}

