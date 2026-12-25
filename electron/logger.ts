import fs from 'fs';
import path from 'path';
import os from 'os';
import { emitRendererEvent, getAppDataPath } from './runtimeBus';

export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

export type LogSubsystem =
  | 'SYSTEM'
  | 'DB'
  | 'LIBRARY'
  | 'PLAYBACK'
  | 'CACHE'
  | 'TRANSCODE'
  | 'DEVICE_SYNC'
  | 'AUTH_OIDC'
  | 'API'
  | 'IPC'
  | 'INTEGRATIONS';

export type LegacyLogSubsystem =
  | LogSubsystem
  | 'INDEXER'
  | 'IMPORT'
  | 'SMART_PLAYLIST'
  | 'OPENSUBSONIC'
  | 'LISTENBRAINZ'
  | 'LRCLIB'
  | 'ARR_STORE';

const SUBSYSTEM_ALIAS_MAP: Record<string, { subsystem: LogSubsystem; defaultComponent?: string }> = {
  INDEXER: { subsystem: 'LIBRARY', defaultComponent: 'scanner' },
  IMPORT: { subsystem: 'LIBRARY', defaultComponent: 'import' },
  SMART_PLAYLIST: { subsystem: 'PLAYBACK', defaultComponent: 'smart_playlist' },
  OPENSUBSONIC: { subsystem: 'API', defaultComponent: 'opensubsonic' },
  LISTENBRAINZ: { subsystem: 'INTEGRATIONS', defaultComponent: 'listenbrainz' },
  LRCLIB: { subsystem: 'INTEGRATIONS', defaultComponent: 'lrclib' },
  ARR_STORE: { subsystem: 'INTEGRATIONS', defaultComponent: 'store_arr' },
};

function normalizeSubsystem(
  raw: LegacyLogSubsystem,
  component?: string
): { subsystem: LogSubsystem; component?: string } {
  const mapped = SUBSYSTEM_ALIAS_MAP[raw];
  if (mapped) {
    return {
      subsystem: mapped.subsystem,
      component: component || mapped.defaultComponent,
    };
  }
  return { subsystem: raw as LogSubsystem, component };
}

export interface LogEntry {
  id: number;
  timestamp: string;
  formattedTime?: string;
  sessionId?: string;
  level: LogLevel;
  subsystem: LogSubsystem;
  component?: string;
  message: string;
  details?: unknown;
  durationMs?: number;
}

const MAX_BUFFER_SIZE = 3000;
const MAX_LOG_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

function formatLocalDateTime(d: Date): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

class DiagnosticLogger {
  private entries: LogEntry[] = [];
  private nextId = 1;
  private sessionId: string;
  private logFilePath: string;
  private workspaceLogPath: string;
  private sessionLogPath: string;

  constructor() {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    this.sessionId = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(
      now.getHours()
    )}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;

    const homeLogDir =
      process.platform === 'darwin' && !process.env.RTUNES_DATA_DIR
        ? path.join(os.homedir(), 'Library', 'Logs', 'RetroTunes')
        : path.join(getAppDataPath(), 'logs');

    try {
      fs.mkdirSync(homeLogDir, { recursive: true });
    } catch {
      // Fallback if outside sandbox or restricted
    }

    this.logFilePath = path.join(homeLogDir, 'rtunes.log');
    this.workspaceLogPath = this.logFilePath;
    this.sessionLogPath = path.join(homeLogDir, `rtunes_${this.sessionId}.log`);

    const banner = `\n================================================================================\n[SESSION START] ${formatLocalDateTime(now)} (Session ID: ${this.sessionId})\n================================================================================\n`;
    this.appendToFile(this.logFilePath, banner);
    this.appendToFile(this.sessionLogPath, banner);
  }

  private sanitizeDetails(details: unknown): unknown {
    if (details === undefined || details === null) return undefined;
    if (details instanceof Error) {
      return {
        name: details.name,
        message: details.message,
        stack: details.stack,
      };
    }
    try {
      const str = JSON.stringify(details, (key, value) => {
        const lower = key.toLowerCase();
        if (
          lower.includes('token') ||
          lower.includes('apikey') ||
          lower.includes('api_key') ||
          lower.includes('secret') ||
          lower.includes('password') ||
          lower === 'authorization'
        ) {
          if (typeof value === 'string' && value.length > 6) {
            return `${value.slice(0, 4)}...[REDACTED len=${value.length}]`;
          }
          return '[REDACTED]';
        }
        return value;
      });
      return JSON.parse(str);
    } catch {
      return String(details);
    }
  }

  public log(
    level: LogLevel,
    rawSubsystem: LegacyLogSubsystem,
    message: string,
    details?: unknown,
    durationMs?: number,
    rawComponent?: string
  ): LogEntry {
    const now = new Date();
    const formattedTime = formatLocalDateTime(now);
    const { subsystem, component } = normalizeSubsystem(rawSubsystem, rawComponent);
    const sanitized = this.sanitizeDetails(details);
    const entry: LogEntry = {
      id: this.nextId++,
      timestamp: now.toISOString(),
      formattedTime,
      sessionId: this.sessionId,
      level,
      subsystem,
      ...(component ? { component } : {}),
      message,
      ...(sanitized !== undefined ? { details: sanitized } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
    };

    this.entries.push(entry);
    if (this.entries.length > MAX_BUFFER_SIZE) {
      this.entries.shift();
    }

    const durationStr = durationMs !== undefined ? ` (${durationMs}ms)` : '';
    const detailStr =
      sanitized !== undefined ? ` | ${JSON.stringify(sanitized)}` : '';
    const compStr = component ? ` [${component}]` : '';
    const formattedLine = `[${formattedTime}] [${level.padEnd(5)}] ${subsystem}${compStr} ${message}${durationStr}${detailStr}\n`;

    // Console output (keep stdout pure JSON when CLI --json is requested)
    if (level === 'ERROR' || process.argv.includes('--json')) {
      console.error(formattedLine.trim());
    } else if (level === 'WARN') {
      console.warn(formattedLine.trim());
    } else {
      console.log(formattedLine.trim());
    }

    // Write to workspace log, session-dated log, and system log
    this.appendToFile(this.workspaceLogPath, formattedLine);
    this.appendToFile(this.sessionLogPath, formattedLine);
    if (this.logFilePath !== this.workspaceLogPath) {
      this.appendToFile(this.logFilePath, formattedLine);
    }

    // Broadcast to renderer windows / SSE listeners if available
    emitRendererEvent('log:entry', entry);

    return entry;
  }

  private appendToFile(filePath: string, line: string) {
    try {
      if (fs.existsSync(filePath)) {
        const stat = fs.statSync(filePath);
        if (stat.size > MAX_LOG_FILE_BYTES) {
          fs.renameSync(filePath, `${filePath}.1`);
        }
      }
      fs.appendFileSync(filePath, line, 'utf8');
    } catch {
      // Ignore file write errors
    }
  }

  public debug(subsystem: LogSubsystem, message: string, details?: unknown, durationMs?: number, component?: string) {
    return this.log('DEBUG', subsystem, message, details, durationMs, component);
  }

  public info(subsystem: LogSubsystem, message: string, details?: unknown, durationMs?: number, component?: string) {
    return this.log('INFO', subsystem, message, details, durationMs, component);
  }

  public warn(subsystem: LogSubsystem, message: string, details?: unknown, durationMs?: number, component?: string) {
    return this.log('WARN', subsystem, message, details, durationMs, component);
  }

  public error(subsystem: LogSubsystem, message: string, details?: unknown, durationMs?: number, component?: string) {
    return this.log('ERROR', subsystem, message, details, durationMs, component);
  }

  public getEntries(filter?: {
    level?: LogLevel;
    subsystem?: LogSubsystem;
    search?: string;
    limit?: number;
  }): LogEntry[] {
    let result = [...this.entries];
    if (filter?.level) {
      result = result.filter((e) => e.level === filter.level);
    }
    if (filter?.subsystem) {
      result = result.filter((e) => e.subsystem === filter.subsystem);
    }
    if (filter?.search) {
      const q = filter.search.toLowerCase();
      result = result.filter(
        (e) =>
          e.message.toLowerCase().includes(q) ||
          e.subsystem.toLowerCase().includes(q) ||
          (e.details && JSON.stringify(e.details).toLowerCase().includes(q))
      );
    }
    if (filter?.limit && filter.limit > 0) {
      result = result.slice(-filter.limit);
    }
    return result;
  }

  public clearEntries() {
    this.entries = [];
    this.info('SYSTEM', 'In-memory diagnostic log buffer cleared by user.');
  }

  public getLogPaths() {
    return {
      workspaceLogPath: this.workspaceLogPath,
      sessionLogPath: this.sessionLogPath,
      systemLogPath: this.logFilePath,
      sessionId: this.sessionId,
    };
  }

  /**
   * Synchronously formats and appends a log entry (such as a fatal crash) directly
   * to the log files via `fs.appendFileSync` so it survives abrupt process exit.
   * All `details` are sanitized to prevent leaking credentials or tokens.
   */
  public flushSync(entry?: {
    level?: LogLevel;
    subsystem?: LegacyLogSubsystem;
    component?: string;
    message: string;
    details?: unknown;
    durationMs?: number;
  }): LogEntry | void {
    if (!entry) return;
    const now = new Date();
    const formattedTime = formatLocalDateTime(now);
    const level: LogLevel = entry.level || 'ERROR';
    const { subsystem, component } = normalizeSubsystem(entry.subsystem || 'SYSTEM', entry.component);
    const sanitized = this.sanitizeDetails(entry.details);
    const logEntry: LogEntry = {
      id: this.nextId++,
      timestamp: now.toISOString(),
      formattedTime,
      sessionId: this.sessionId,
      level,
      subsystem,
      ...(component ? { component } : {}),
      message: entry.message,
      ...(sanitized !== undefined ? { details: sanitized } : {}),
      ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
    };

    this.entries.push(logEntry);
    if (this.entries.length > MAX_BUFFER_SIZE) {
      this.entries.shift();
    }

    const durationStr = entry.durationMs !== undefined ? ` (${entry.durationMs}ms)` : '';
    const detailStr = sanitized !== undefined ? ` | ${JSON.stringify(sanitized)}` : '';
    const compStr = component ? ` [${component}]` : '';
    const formattedLine = `[${formattedTime}] [${level.padEnd(5)}] ${subsystem}${compStr} ${entry.message}${durationStr}${detailStr}\n`;

    if (level === 'ERROR' || process.argv.includes('--json')) {
      console.error(formattedLine.trim());
    } else if (level === 'WARN') {
      console.warn(formattedLine.trim());
    } else {
      console.log(formattedLine.trim());
    }

    this.appendToFile(this.workspaceLogPath, formattedLine);
    this.appendToFile(this.sessionLogPath, formattedLine);
    if (this.logFilePath !== this.workspaceLogPath) {
      this.appendToFile(this.logFilePath, formattedLine);
    }

    return logEntry;
  }

  /**
   * Synchronously writes a `[SESSION END]` banner to the active log files.
   */
  public writeSessionEnd(reason = 'shutdown', uptimeMs?: number): void {
    const now = new Date();
    const resolvedUptimeMs =
      typeof uptimeMs === 'number' && Number.isFinite(uptimeMs)
        ? Math.max(0, Math.round(uptimeMs))
        : Math.round(process.uptime() * 1000);
    const uptimeSec = (resolvedUptimeMs / 1000).toFixed(1);
    const banner = `[SESSION END] ${formatLocalDateTime(now)} (Session ID: ${this.sessionId}, Reason: ${reason}, Uptime: ${uptimeSec}s)\n================================================================================\n`;
    this.appendToFile(this.workspaceLogPath, banner);
    this.appendToFile(this.sessionLogPath, banner);
    if (this.logFilePath !== this.workspaceLogPath) {
      this.appendToFile(this.logFilePath, banner);
    }
  }
}

export const logger = new DiagnosticLogger();
