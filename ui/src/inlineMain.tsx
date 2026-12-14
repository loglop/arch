import React from 'react';
import ReactDOM from 'react-dom/client';
import { InlineApp } from './InlineApp';
import { I18nProvider } from './lib/i18n';
import { ThemeProvider } from './lib/theme';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeProvider>
      <I18nProvider>
        <InlineApp />
      </I18nProvider>
    </ThemeProvider>
  </React.StrictMode>
);
