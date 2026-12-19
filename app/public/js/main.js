import { app, render, loadMe, get, loadVersion } from './core.js';
import './participant/signin.js';
import './participant/catalog.js';
import './participant/pages.js';
import './organizer/shell.js';
import './organizer/bidding.js';
import './organizer/index.js';
import './stage/index.js';
import './results/index.js';
import './results/thanks.js';

async function boot() {
  loadVersion(); // fire and forget: never delays the first render
  const [cfg, content] = await Promise.all([get('/api/config/public'), get('/api/content'), loadMe()]);
  app.config = cfg.ok ? cfg.data : {};
  app.content = content.ok ? content.data : {};
  window.addEventListener('hashchange', render);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') render(); });
  await render();
}
boot();
