import {
  listNetworkShares,
  saveNetworkShare,
  deleteNetworkShare,
  mountNetworkShare,
  unmountNetworkShare,
  autoDetectShareFolders,
  discoverNetworkSharesOnHost,
  NetworkShareInput,
} from '../shareManager';
import {
  searchUploadMetadata,
  buildUploadPreviewPlan,
  executeUploadAndArrImport,
  UploadMediaType,
} from '../uploadWizard';
import {
  getStorefrontHome,
  searchStoreCatalog,
  requestStoreItem,
  getArrLiveQueue,
  getMultiSourceTopCharts,
  StoreCatalogItem,
} from '../storeArr';
import { RpcRegisterFn } from './permissions';

/**
 * Registers network shares, upload wizard, and storefront RPC channels.
 * @calledBy electron/rpc/index.ts
 * @calls shareManager, uploadWizard, storeArr
 */
export function registerStoreRpcHandlers(registerChannel: RpcRegisterFn): void {
  // --- Network Shares, Upload Wizard & Storefront ---
  registerChannel('shares:list', () => listNetworkShares());
  registerChannel('shares:save', (input: NetworkShareInput) => saveNetworkShare(input));
  registerChannel('shares:delete', (id: number) => deleteNetworkShare(id));
  registerChannel('shares:mount', (id: number) => mountNetworkShare(id));
  registerChannel('shares:unmount', (id: number) => unmountNetworkShare(id));
  registerChannel('shares:autoDetect', (mountPoint: string) => autoDetectShareFolders(mountPoint));
  registerChannel(
    'shares:discover',
    (params: { protocol: 'nfs' | 'smb'; host: string; username?: string; password?: string }) =>
      discoverNetworkSharesOnHost(params)
  );
  registerChannel('upload:searchMetadata', (mediaType: UploadMediaType, query: string) =>
    searchUploadMetadata(mediaType, query)
  );
  registerChannel('upload:previewPlan', (params: any) => buildUploadPreviewPlan(params));
  registerChannel('upload:execute', (params: any) => executeUploadAndArrImport(params));
  registerChannel('store:home', (genreFilter?: string) => getStorefrontHome(genreFilter));
  registerChannel(
    'store:search',
    (category: 'album' | 'movie' | 'series' | 'audiobook' | 'book', query: string) =>
      searchStoreCatalog(category, query)
  );
  registerChannel('store:request', (item: StoreCatalogItem) => requestStoreItem(item));
  registerChannel(
    'store:charts',
    (source: 'deezer' | 'lastfm' | 'theaudiodb' | 'library_relative' = 'deezer') =>
      getMultiSourceTopCharts(source)
  );
  registerChannel('arr:queue', () => getArrLiveQueue());
}
