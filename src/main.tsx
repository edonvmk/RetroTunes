import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { invokeRpc } from './bridge';
import './styles/rtunes.css';

window.addEventListener('error', (event) => {
  void invokeRpc('logs:reportCrash', {
    source: 'window.error',
    message: event.message || event.error?.message || 'Uncaught renderer error',
    stack: event.error?.stack,
    href: window.location?.href,
  }).catch(() => {});
});

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  void invokeRpc('logs:reportCrash', {
    source: 'window.unhandledrejection',
    message: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
    href: window.location?.href,
  }).catch(() => {});
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
