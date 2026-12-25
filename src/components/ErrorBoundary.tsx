import React from 'react';
import { invokeRpc } from '../bridge';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Top-level Snow Leopard Aqua React ErrorBoundary that captures unhandled
 * render crashes, reports the message and componentStack to the backend via
 * `logs:reportCrash` (fire-and-forget), and displays a clean reload card.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected interface error occurred.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    try {
      const payload = {
        message: error?.message || String(error),
        stack: error?.stack || '',
        componentStack: info?.componentStack || '',
      };
      void invokeRpc('logs:reportCrash', payload).catch(() => {
        // Never allow crash reporting failure to break the fallback UI.
      });
    } catch {
      // Swallow synchronous bridge errors so the Aqua reload card always renders.
    }
  }

  private handleReload = (): void => {
    try {
      window.location.reload();
    } catch {
      this.setState({ hasError: false, errorMessage: '' });
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        className="aqua-modal-backdrop"
        role="alert"
        style={{
          background: 'linear-gradient(180deg, #dde4ee 0%, #c8d2e0 100%)',
          padding: 24,
        }}
      >
        <div className="aqua-window" style={{ width: '100%', maxWidth: 440 }}>
          <div className="aqua-window-titlebar">
            <span>RetroTunes Encountered a Problem</span>
          </div>
          <div style={{ padding: 18 }}>
            <p style={{ margin: '0 0 10px', fontSize: 12.5, color: '#1e293b', lineHeight: 1.45 }}>
              The interface hit an unexpected error and needs to reload. Diagnostic details have been sent to the log.
            </p>
            {this.state.errorMessage && (
              <div
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  color: '#475569',
                  background: '#f1f5f9',
                  border: '1px solid #cbd5e1',
                  borderRadius: 4,
                  padding: '8px 10px',
                  marginBottom: 14,
                  wordBreak: 'break-word',
                }}
              >
                {this.state.errorMessage}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="aqua-btn primary" onClick={this.handleReload}>
                Reload RetroTunes
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
