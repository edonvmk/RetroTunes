export type SupportedPlatform = 'darwin' | 'win32' | 'linux';

export interface ShareMountParams {
  protocol: 'nfs' | 'smb';
  host: string;
  exportPath: string;
  mountPoint: string;
  username?: string;
  password?: string;
}

export interface CpuQuotaInfo {
  availableCores: number;
  hostCores: number;
  source: string;
}

export interface PlatformDriver {
  platform: SupportedPlatform;
  credentialStoreLabel: string;
  isMacOsStyleMenu: boolean;
  quitOnAllWindowsClosed: boolean;

  // Directories & Sidecars
  getDefaultCacheDir(): string;
  getMtpBinaryName(): string;

  // CPU / Container Resource Introspection
  /**
   * Resolve the effective number of available CPU cores, accounting for Linux container cgroup/cpuset limits.
   * @calledBy electron/platform/index.ts, electron/cli.ts, electron/settings.ts, electron/sonicAnalyzer.ts
   * @calls getCpuQuotaInfo
   */
  getAvailableCpuCores(): number;
  /**
   * Resolve detailed CPU core quota information including host core count and detection source.
   * @calledBy electron/platform/index.ts, electron/cli.ts
   * @calls os.cpus, fs.readFileSync
   */
  getCpuQuotaInfo(): CpuQuotaInfo;

  // OS Credential / Keychain Store
  setSecret(service: string, account: string, secret: string): boolean;
  getSecret(service: string, account: string): string | null;
  deleteSecret(service: string, account: string): boolean;

  // UMS Volume Operations
  renameVolume(mountPath: string, desiredName: string): Promise<{ ok: boolean; newMountPath: string }>;
  unmountVolume(mountPath: string): Promise<{ ok: boolean; message: string }>;
  cleanOsMetadata(mountPath: string): Promise<number>;
  resizeImageFallback(sourcePath: string, targetPath: string, maxDimension: number): Promise<boolean>;

  // Network Shares (NFS / SMB)
  resolveExistingShareMount(exportPath: string, host?: string): string | null;
  discoverHostShares(params: {
    protocol: 'nfs' | 'smb';
    host: string;
    username?: string;
    password?: string;
  }): Promise<string[]>;
  mountNetworkShare(params: ShareMountParams): Promise<void>;
  unmountNetworkShare(mountPoint: string): Promise<void>;

  // Hardware Transcoding
  getPreferredVideoEncoders(
    mode: 'auto' | 'vt_h264' | 'nvenc' | 'qsv' | 'software',
    availableEncodersOutput: string
  ): string[];

  // OS AutoPlay / Auto-Open on MTP Arrival
  getAutoOpenOnMtp(): Promise<boolean>;
  setAutoOpenOnMtp(enabled: boolean, appLaunchCommand: string): Promise<{ ok: boolean; message: string }>;
}
