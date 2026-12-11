import './index.css';
import { loadConfig } from './myoffice/config';

// My Office: the building (project rooms, desks, people) is built from the server's /config,
// so it has to be loaded before the 3D modules are imported (they build their tables at import time).
async function boot() {
  await loadConfig().catch((e) => console.error('My Office /config:', e));
  const [{ createRoot }, { default: App }, { DebugProps }, { useOffice }] = await Promise.all([
    import('react-dom/client'), import('./App'), import('./scene/DebugProps'), import('./store/useOffice'),
  ]);
  // Dev-only handle for debugging and automated checks.
  (window as unknown as { __office: typeof useOffice }).__office = useOffice;
  createRoot(document.getElementById('root')!).render(
    // No StrictMode: drei <Html> labels create their own React roots and StrictMode's
    // double mount makes them log harmless unmount warnings.
    new URLSearchParams(location.search).get('debug') === 'props' ? <DebugProps /> : <App />,
  );
}
boot();
