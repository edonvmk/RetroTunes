import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles/rtunes.css';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('[RetroTunes UI ErrorBoundary]', error, info?.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="aqua-modal-backdrop" style={{ background: '#cfd5dd' }}>
          <div className="aqua-window" style={{ width: 460, maxWidth: '92vw' }}>
            <div className="aqua-window-titlebar">
              <span>RetroTunes (rTunes) — Recovery</span>
            </div>
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontWeight: 700, fontSize: 13, color: '#991b1b' }}>
                The user interface encountered an unexpected error.
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  fontFamily: 'var(--font-mono)',
                  background: '#f8fafc',
                  border: '1px solid #cbd5e1',
                  borderRadius: 4,
                  padding: 10,
                  color: '#334155',
                  wordBreak: 'break-word',
                }}
              >
                {this.state.errorMessage || 'Unknown rendering error'}
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  className="aqua-btn primary"
                  onClick={() => window.location.reload()}
                >
                  Reload Interface
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>
);
