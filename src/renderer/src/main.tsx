import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.tsx';
import { TabStrip } from './TabStrip.tsx';
import '@fontsource/chakra-petch/600.css';
import './styles.css';

/*
 * One renderer, two pages (src/main/windows.ts): the strip across the top of a window
 * (`?view=strip`), and a tab, which is the app as it always was, for one project.
 */
const strip = new URLSearchParams(window.location.search).get('view') === 'strip';

createRoot(document.getElementById('root') as HTMLElement).render(<StrictMode>{strip ? <TabStrip /> : <App />}</StrictMode>);
