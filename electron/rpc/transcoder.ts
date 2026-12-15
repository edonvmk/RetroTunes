import {
  getTranscoderBinaryStatus,
  checkAndUpdateTranscoderBinaries,
} from '../transcoder/binaryManager';
import {
  getAiModelCacheStatus,
  prepareAiModel,
  cancelPrepareAiModel,
  disposeAiModel,
  runAiAgentTurn,
} from '../ai/llamaService';
import { RpcRegisterFn } from './permissions';

/**
 * Registers transcoder binary management and AI playlist agent RPC channels.
 * @calledBy electron/rpc/index.ts
 * @calls getTranscoderBinaryStatus, checkAndUpdateTranscoderBinaries, runAiAgentTurn
 */
export function registerTranscoderRpcHandlers(registerChannel: RpcRegisterFn): void {
  // --- Transcoder & AI Playlist Agent ---
  registerChannel('transcoder:getBinaryStatus', () => getTranscoderBinaryStatus());
  registerChannel(
    'transcoder:checkUpdateBinaries',
    (opts?: { forceDownload?: boolean; autoDownload?: boolean }) =>
      checkAndUpdateTranscoderBinaries(opts)
  );
  registerChannel('transcoder:checkUpdates', () =>
    checkAndUpdateTranscoderBinaries({ forceDownload: false, autoDownload: true })
  );
  registerChannel('ai:model-cache-status', (models: { id: string; filename?: string }[]) =>
    getAiModelCacheStatus(models)
  );
  registerChannel(
    'ai:prepare-model',
    (params: { modelId: string; uri: string; filename: string; contextWindow?: number }) =>
      prepareAiModel(params)
  );
  registerChannel('ai:cancel-prepare', () => cancelPrepareAiModel());
  registerChannel('ai:dispose-model', () => disposeAiModel());
  registerChannel(
    'ai:agent-turn',
    (input: {
      prompt: string;
      history?: { role: 'user' | 'assistant'; content: string }[];
      excludedTrackIds?: number[];
    }) => runAiAgentTurn(input)
  );
}
