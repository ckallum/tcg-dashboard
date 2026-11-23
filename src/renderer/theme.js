// Sets the colour theme before the page paints, so a dark theme doesn't flash light first.
// - The choice ('light', 'dark' or 'system') is the 'theme' preference that app.js saves; 'system' follows macOS.
(function () {
  let choice = 'system';
  try {
    choice = JSON.parse(localStorage.getItem('theme')) || 'system';
  } catch (err) {
    /* no saved choice */
  }
  const dark = choice === 'dark' || (choice === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
