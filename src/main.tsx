import React from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import App from './App'
import { macSetupApi, setupParts } from './lib/setupParts'
import { createSetupSync } from './lib/setupSync'
import './index.css'

const queryClient = new QueryClient()

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Failed to find the root element');

// The setup saved on the Mac (drawings, alerts, settings, layout) is loaded before the first
// chart is drawn. Without an answer the page opens with what this browser has.
// A browser driven by a test (Playwright) keeps to itself: it must not change the real setup.
const setup = navigator.webdriver ? null : createSetupSync(setupParts(), macSetupApi);

Promise.resolve(setup?.open()).finally(() => {
  setup?.start();
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </React.StrictMode>,
  )
});
