// Runs first on the welcome page: decides before first paint whether the welcome screen is skipped.
try {
  const params = new URLSearchParams(location.search);
  const returnToApp = params.get('return') === 'app';
  const key = 'gesundheitslog_welcome_seen_tab';

  // Pop-up / opener: treat as a fresh tab for the welcome flow.
  if (window.opener) {
    sessionStorage.removeItem(key);
  }

  // A finished setup is remembered across browser restarts. Without this, every cold start keeps the page
  // scroll-locked (and the welcome overlay visible) until the async database init has finished.
  if (sessionStorage.getItem(key) === '1' || returnToApp || localStorage.getItem('gesundheitslog_setup_done') === '1') {
    document.documentElement.classList.add('welcome-seen');
    if (returnToApp) sessionStorage.setItem(key, '1');
  }
} catch (e) {
  // sessionStorage may be blocked; still honor ?return=app so the shell can open.
  try {
    if (new URLSearchParams(location.search).get('return') === 'app') {
      document.documentElement.classList.add('welcome-seen');
    }
  } catch (_) {}
}
