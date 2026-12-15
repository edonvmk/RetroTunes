import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { emitRendererEvent, getAppDataPath } from '../runtimeBus';
import { TrackRow } from '../db';
import { logger } from '../logger';

export interface AiPrepareProgress {
  modelId: string;
  percent: number;
  phase: 'download' | 'load' | 'ready' | 'cancelled' | 'error';
  message: string;
}

export interface AiModelCacheStatus {
  modelId: string;
  cached: boolean;
  filePath: string;
  sizeBytes: number;
}

const dynamicImport = new Function('specifier', 'return import(specifier)') as <T = any>(
  specifier: string
) => Promise<T>;

async function loadLlamaModule(): Promise<any> {
  try {
    const resolved = require.resolve('node-llama-cpp');
    return await dynamicImport(pathToFileURL(resolved).href);
  } catch {
    return await dynamicImport('node-llama-cpp');
  }
}

function getModelsManifestPath(): string {
  return path.join(getAiModelsDir(), 'models-manifest.json');
}

function readModelsManifest(): Record<string, string> {
  try {
    const p = getModelsManifestPath();
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, string>;
    }
  } catch {
    // ignore
  }
  return {};
}

function saveModelManifestEntry(modelId: string, modelPath: string) {
  try {
    const manifest = readModelsManifest();
    manifest[modelId] = modelPath;
    fs.writeFileSync(getModelsManifestPath(), JSON.stringify(manifest, null, 2), 'utf8');
  } catch {
    // ignore
  }
}

function resolveCachedModelPath(modelId: string, filename?: string): string | null {
  const manifest = readModelsManifest();
  const fromManifest = manifest[modelId];
  if (fromManifest && fs.existsSync(fromManifest)) {
    try {
      if (fs.statSync(fromManifest).size > 1024 * 1024) {
        return fromManifest;
      }
    } catch {
      // ignore
    }
  }
  if (filename) {
    const defaultPath = path.join(getAiModelsDir(), filename);
    if (fs.existsSync(defaultPath)) {
      try {
        if (fs.statSync(defaultPath).size > 1024 * 1024) {
          saveModelManifestEntry(modelId, defaultPath);
          return defaultPath;
        }
      } catch {
        // ignore
      }
    }
  }
  return null;
}

let activeLlama: any = null;
let activeModel: any = null;
let activeContext: any = null;
let activeSession: any = null;
let activeAbortController: AbortController | null = null;
let activeDownloader: any = null;
let activeModelId: string | null = null;
let sessionCollectedTracks = new Map<number, TrackRow>();

export function getAiModelsDir(): string {
  const modelsDir = path.join(getAppDataPath(), 'models');
  fs.mkdirSync(modelsDir, { recursive: true });
  return modelsDir;
}

export function getAiModelCacheStatus(
  models: { id: string; filename?: string }[]
): AiModelCacheStatus[] {
  const modelsDir = getAiModelsDir();
  return models.map((m) => {
    const cachedPath = resolveCachedModelPath(m.id, m.filename);
    if (cachedPath) {
      try {
        const st = fs.statSync(cachedPath);
        return { modelId: m.id, cached: true, filePath: cachedPath, sizeBytes: st.size };
      } catch {
        // ignore
      }
    }
    const filePath = m.filename ? path.join(modelsDir, m.filename) : '';
    return { modelId: m.id, cached: false, filePath, sizeBytes: 0 };
  });
}

function broadcastPrepareProgress(progress: AiPrepareProgress) {
  emitRendererEvent('ai:prepare-progress', progress);
}

export async function disposeAiModel(): Promise<{ ok: boolean }> {
  try {
    sessionCollectedTracks.clear();
    if (activeSession) {
      activeSession = null;
    }
    if (activeContext) {
      await activeContext.dispose();
      activeContext = null;
    }
    if (activeModel) {
      await activeModel.dispose();
      activeModel = null;
    }
    activeModelId = null;
    logger.info('SYSTEM', 'Disposed AI Playlist Generator model & context.', undefined, undefined, 'ai');
  } catch (err) {
    logger.warn('SYSTEM', 'Error disposing AI model/context', { error: String(err) }, undefined, 'ai');
  }
  return { ok: true };
}

export async function cancelPrepareAiModel(): Promise<{ ok: boolean }> {
  if (activeAbortController) {
    activeAbortController.abort();
  }
  try {
    if (activeDownloader && typeof activeDownloader.cancel === 'function') {
      await activeDownloader.cancel();
    }
  } catch {
    // ignore
  }
  await disposeAiModel();
  broadcastPrepareProgress({
    modelId: activeModelId || '',
    percent: 0,
    phase: 'cancelled',
    message: 'Cancelled by user.',
  });
  return { ok: true };
}

export async function prepareAiModel(params: {
  modelId: string;
  uri: string;
  filename: string;
  contextWindow?: number;
}): Promise<{ ok: boolean; modelPath: string }> {
  const { modelId, uri, filename, contextWindow = 32768 } = params;
  await disposeAiModel();

  activeAbortController = new AbortController();
  const signal = activeAbortController.signal;
  activeModelId = modelId;

  const modelsDir = getAiModelsDir();
  let modelPath = path.join(modelsDir, filename);

  try {
    const llamaModule = await loadLlamaModule();
    const { getLlama, createModelDownloader } = llamaModule;

    // PHASE 1: 0% -> 50% (Download GGUF if missing; skip immediately to 50% if cached)
    const cachedPath = resolveCachedModelPath(modelId, filename);
    if (cachedPath) {
      modelPath = cachedPath;
      broadcastPrepareProgress({
        modelId,
        percent: 50,
        phase: 'load',
        message: 'Model found in local cache. Loading into memory...',
      });
    } else {
      broadcastPrepareProgress({
        modelId,
        percent: 1,
        phase: 'download',
        message: `Downloading ${filename} to ${modelsDir}...`,
      });

      const downloader = await createModelDownloader({
        modelUri: uri,
        dirPath: modelsDir,
        fileName: filename,
        skipExisting: true,
        deleteTempFileOnCancel: true,
        onProgress: ({ totalSize, downloadedSize }: { totalSize: number; downloadedSize: number }) => {
          if (signal.aborted) return;
          const ratio = totalSize > 0 ? Math.min(1, downloadedSize / totalSize) : 0;
          const pct = Math.max(1, Math.min(50, Math.round(ratio * 50)));
          const dlMb = (downloadedSize / (1024 * 1024)).toFixed(0);
          const totMb = totalSize > 0 ? (totalSize / (1024 * 1024)).toFixed(0) : '?';
          broadcastPrepareProgress({
            modelId,
            percent: pct,
            phase: 'download',
            message: `Downloading model weights (${dlMb} MB / ${totMb} MB)...`,
          });
        },
      });
      activeDownloader = downloader;
      modelPath = await downloader.download({ signal });
      activeDownloader = null;

      if (signal.aborted) {
        throw new Error('Download aborted');
      }

      saveModelManifestEntry(modelId, modelPath);

      broadcastPrepareProgress({
        modelId,
        percent: 50,
        phase: 'load',
        message: 'Download complete. Loading weights into RAM/VRAM...',
      });
    }

    // PHASE 2: 50% -> 100% (Load GGUF weights + create inference context)
    if (!activeLlama) {
      activeLlama = await getLlama();
    }

    const model = await activeLlama.loadModel({
      modelPath,
      loadSignal: signal,
      onLoadProgress: (loadRatio: number) => {
        if (signal.aborted) return;
        const pct = Math.max(50, Math.min(96, 50 + Math.round(loadRatio * 46)));
        broadcastPrepareProgress({
          modelId,
          percent: pct,
          phase: 'load',
          message: `Loading GGUF tensors into memory (${Math.round(loadRatio * 100)}%)...`,
        });
      },
    });

    if (signal.aborted) {
      await model.dispose();
      throw new Error('Model load aborted');
    }
    activeModel = model;

    const effectiveContextSize = Math.min(contextWindow || 8192, 8192);
    broadcastPrepareProgress({
      modelId,
      percent: 98,
      phase: 'load',
      message: `Creating inference context (${effectiveContextSize.toLocaleString()} tokens)...`,
    });

    activeContext = await model.createContext({
      contextSize: effectiveContextSize,
    });

    broadcastPrepareProgress({
      modelId,
      percent: 100,
      phase: 'ready',
      message: 'Model ready.',
    });

    logger.info('SYSTEM', `AI Playlist Generator model ready: ${filename}`, {
      modelId,
      contextWindow,
      modelPath,
    }, undefined, 'ai');
    return { ok: true, modelPath };
  } catch (err) {
    activeDownloader = null;
    if (signal.aborted || String(err).toLowerCase().includes('abort')) {
      await disposeAiModel();
      broadcastPrepareProgress({
        modelId,
        percent: 0,
        phase: 'cancelled',
        message: 'Cancelled.',
      });
      throw new Error('Cancelled');
    }
    await disposeAiModel();
    broadcastPrepareProgress({
      modelId,
      percent: 0,
      phase: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
    throw err;
  } finally {
    activeAbortController = null;
  }
}

export function getActiveModel() {
  return activeModel;
}

export function getActiveContext() {
  return activeContext;
}

export function getActiveSession() {
  return activeSession;
}

export function setActiveSession(session: any) {
  activeSession = session;
}

export { loadLlamaModule, sessionCollectedTracks };
