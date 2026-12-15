import { useState, useMemo, useCallback } from 'react';
import { invokeRpc } from '../bridge';
import {
  DEFAULT_LOCAL_OWNER_PERMISSIONS,
  type AppSettings,
  type CallerMeResponse,
  type PendingApprovalsPayload,
  type RolePermissions,
  type RoleRecord,
  type UserRecord,
} from '../types';

export interface UseRbacGatesOptions {
  settings: AppSettings | null;
  onEgeniusEnabled?: () => void;
}

export function useRbacGates({ settings, onEgeniusEnabled }: UseRbacGatesOptions) {
  const [callerMe, setCallerMe] = useState<CallerMeResponse>(() => ({
    user: null,
    username: 'local-owner',
    displayName: 'Local Owner',
    roles: ['Label'],
    isGuest: false,
    isSuperAdmin: true,
    authSource: 'local-owner',
    permissions: DEFAULT_LOCAL_OWNER_PERMISSIONS,
  }));
  const [uacRoles, setUacRoles] = useState<RoleRecord[]>([]);
  const [uacUsers, setUacUsers] = useState<UserRecord[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApprovalsPayload>({
    uploads: [],
    storeRequests: [],
  });
  const [pendingApprovalCount, setPendingApprovalCount] = useState<number>(0);

  const isRemoteClientMode =
    settings?.appMode === 'client' && settings?.clientSource === 'remote';

  const isDesktopRemoteClient = useMemo(
    () =>
      Boolean(
        window.rtunesElectron &&
          (settings?.appMode === 'client' || settings?.appMode === 'headless-client') &&
          settings?.clientSource === 'remote'
      ),
    [settings?.appMode, settings?.clientSource]
  );

  const isServerContext = useMemo(() => {
    if (!window.rtunesElectron) return true;
    const mode = settings?.appMode || 'client';
    return (
      mode === 'desktop-server' ||
      mode === 'headless-server' ||
      (mode === 'client' && settings?.clientSource === 'remote')
    );
  }, [settings?.appMode, settings?.clientSource]);

  const effectivePerms: RolePermissions = useMemo(() => {
    if (!isServerContext) return DEFAULT_LOCAL_OWNER_PERMISSIONS;
    if (callerMe.isSuperAdmin) return DEFAULT_LOCAL_OWNER_PERMISSIONS;
    return callerMe.permissions || DEFAULT_LOCAL_OWNER_PERMISSIONS;
  }, [isServerContext, callerMe]);

  const isRemoteSession = useMemo(
    () => Boolean(!window.rtunesElectron || isDesktopRemoteClient),
    [isDesktopRemoteClient]
  );

  const isStandaloneAuthMode = useMemo(() => {
    if (callerMe.serverAuthMode) return callerMe.serverAuthMode === 'standalone';
    if (!isDesktopRemoteClient && settings?.authMode) return settings.authMode === 'standalone';
    return false;
  }, [callerMe.serverAuthMode, isDesktopRemoteClient, settings?.authMode]);

  const canViewRbac = useMemo(() => {
    if (!isServerContext || isStandaloneAuthMode) return false;
    if (callerMe.isSuperAdmin) return true;
    return isRemoteSession
      ? effectivePerms.viewRemoteRbac >= 1
      : effectivePerms.manageUac >= 1 || effectivePerms.viewRemoteRbac >= 1;
  }, [isServerContext, isStandaloneAuthMode, callerMe.isSuperAdmin, isRemoteSession, effectivePerms]);

  const canEditRbac = useMemo(
    () => canViewRbac && (callerMe.isSuperAdmin || effectivePerms.manageUac >= 1),
    [canViewRbac, callerMe.isSuperAdmin, effectivePerms.manageUac]
  );

  const refreshUacState = useCallback(
    async (cfgOverride?: AppSettings | null): Promise<CallerMeResponse | null> => {
      const cfg = cfgOverride ?? settings;
      const inServerCtx =
        !window.rtunesElectron ||
        cfg?.appMode === 'desktop-server' ||
        cfg?.appMode === 'headless-server' ||
        (cfg?.appMode === 'client' && cfg?.clientSource === 'remote');
      if (!inServerCtx) {
        const localOwnerMe: CallerMeResponse = {
          user: null,
          username: 'local-owner',
          displayName: 'Local Owner',
          roles: ['Label'],
          isGuest: false,
          isSuperAdmin: true,
          authSource: 'local-owner',
          permissions: DEFAULT_LOCAL_OWNER_PERMISSIONS,
        };
        setCallerMe(localOwnerMe);
        setUacRoles([]);
        setUacUsers([]);
        setPendingApprovals({ uploads: [], storeRequests: [] });
        setPendingApprovalCount(0);
        onEgeniusEnabled?.();
        return localOwnerMe;
      }
      const inRemoteSession = Boolean(
        !window.rtunesElectron ||
          ((cfg?.appMode === 'client' || cfg?.appMode === 'headless-client') &&
            cfg?.clientSource === 'remote')
      );
      try {
        const me = await invokeRpc<CallerMeResponse>('uac:getMe');
        setCallerMe(me);
        const inStandaloneAuth =
          (me.serverAuthMode || (!inRemoteSession ? cfg?.authMode : undefined)) === 'standalone';
        const canView =
          !inStandaloneAuth &&
          (me.isSuperAdmin ||
            (inRemoteSession
              ? me.permissions.viewRemoteRbac >= 1
              : me.permissions.manageUac >= 1 || me.permissions.viewRemoteRbac >= 1));
        const canManage = canView && (me.isSuperAdmin || me.permissions.manageUac >= 1);
        const canModerate =
          !inStandaloneAuth &&
          (canManage || me.permissions.approveUploads >= 1 || me.permissions.approveStore >= 1);
        if (canView) {
          const [rolesList, usersList] = await Promise.all([
            invokeRpc<RoleRecord[]>('uac:listRoles').catch(() => [] as RoleRecord[]),
            invokeRpc<UserRecord[]>('uac:listUsers').catch(() => [] as UserRecord[]),
          ]);
          setUacRoles(Array.isArray(rolesList) ? rolesList : []);
          setUacUsers(Array.isArray(usersList) ? usersList : []);
        } else {
          setUacRoles([]);
          setUacUsers([]);
        }
        if (canModerate) {
          const pending = await invokeRpc<PendingApprovalsPayload>('uac:listPendingApprovals').catch(
            () => ({ uploads: [], storeRequests: [] })
          );
          setPendingApprovals(pending);
          setPendingApprovalCount(pending.uploads.length + pending.storeRequests.length);
        } else {
          setPendingApprovals({ uploads: [], storeRequests: [] });
          setPendingApprovalCount(0);
        }
        if (me.isSuperAdmin || me.permissions.featEgenius > 0) {
          onEgeniusEnabled?.();
        }
        return me;
      } catch {
        // Unauthenticated before setup/login completes
        return null;
      }
    },
    [settings, onEgeniusEnabled]
  );

  return {
    callerMe,
    setCallerMe,
    uacRoles,
    setUacRoles,
    uacUsers,
    setUacUsers,
    pendingApprovals,
    setPendingApprovals,
    pendingApprovalCount,
    setPendingApprovalCount,
    isRemoteClientMode,
    isDesktopRemoteClient,
    isServerContext,
    isRemoteSession,
    isStandaloneAuthMode,
    effectivePerms,
    canViewRbac,
    canEditRbac,
    refreshUacState,
  };
}
