import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { ConfirmProvider } from './components/ui/confirm';
import { ErrorBoundary } from './components/ui/error-boundary';
import { Toaster } from './components/ui/toast';
import { subscribeSystemTheme } from './lib/theme';
import { useUi } from './store';
import './index.css';

window.addEventListener('vite:preloadError', (event) => {
  try {
    const key = 'hbus_chunk_reload_at';
    const last = Number(sessionStorage.getItem(key) || '0');
    if (Date.now() - last > 15_000) {
      sessionStorage.setItem(key, String(Date.now()));
      event.preventDefault();
      window.location.reload();
    }
  } catch {
    // Ignore storage errors and allow default error boundary handling.
  }
});

subscribeSystemTheme(() => useUi.getState().syncSystemTheme());

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: true, retry: 1 } } });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ConfirmProvider>
          <App />
          <Toaster />
        </ConfirmProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
);
