import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { SimSettingsApp } from './SimSettingsApp';
import type { VSCodeAPI } from './types';
import 'antd/dist/reset.css';
import '../i18n';

declare function acquireVsCodeApi(): VSCodeAPI;

createRoot(document.getElementById('root')!).render(<SimSettingsApp vscode={acquireVsCodeApi()} />);
