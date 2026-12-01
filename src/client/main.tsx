import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles/fonts-noto-sc.css';
import './styles/global.css';

// A port can be reused while a Cindy view is still open. Pin even background
// saves to the library selected when this document was opened.
const linkedRoot = new URLSearchParams(window.location.search).get('studioRoot');
if (linkedRoot) {
  const fetchFromWindow = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString(), window.location.href);
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) return fetchFromWindow(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set('X-StageCut-Root', encodeURIComponent(linkedRoot));
    return fetchFromWindow(input, { ...init, headers });
  };
}

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found in index.html');
}

ReactDOM.createRoot(rootEl).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
