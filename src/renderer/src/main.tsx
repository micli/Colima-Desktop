// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { createRoot } from 'react-dom/client';
import logoUrl from '../../assets/icon.png';
import { App } from './App';
import '../../styles.css';

if (window.desktop) document.body.dataset.platform = window.desktop.platform;

const favicon = document.createElement('link');
favicon.rel = 'icon';
favicon.type = 'image/png';
favicon.href = logoUrl;
document.head.appendChild(favicon);

const root = document.getElementById('root');
if (!root) throw new Error('React root element is missing');
createRoot(root).render(<App />);
