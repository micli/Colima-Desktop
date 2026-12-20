import { createRoot } from 'react-dom/client';
import { App } from './App';
import '../styles.css';

if (window.desktop) document.body.dataset.platform = window.desktop.platform;

const root = document.getElementById('root');
if (!root) throw new Error('React root element is missing');
createRoot(root).render(<App />);
