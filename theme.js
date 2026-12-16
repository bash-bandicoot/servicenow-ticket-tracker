// Runs before first paint so a saved Light or Dark choice never flashes the other theme.
try {
  const t = localStorage.getItem('snow-theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch {}
