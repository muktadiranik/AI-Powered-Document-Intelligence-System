// Run before styles/application startup so saved preferences apply at first paint.
(() => {
  let preference = 'system';
  try {
    const saved = localStorage.getItem('docintel.theme');
    if (saved === 'light' || saved === 'dark') preference = saved;
  } catch {
    // Theme switching still works when browser storage is unavailable.
  }
  const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  document.documentElement.dataset.theme =
    preference === 'system' ? (dark ? 'dark' : 'light') : preference;
})();
