// Applies the saved theme before first paint so there is no flash. External file: the CSP forbids inline scripts.
(function () {
  var theme = 'system';
  try {
    var saved = localStorage.getItem('vision-theme');
    if (saved === 'light' || saved === 'dark' || saved === 'system') theme = saved;
  } catch {
    /* storage unavailable: follow the system */
  }
  var query = matchMedia('(prefers-color-scheme: dark)');
  var root = document.documentElement;
  var paint = function () {
    var dark = theme === 'dark' || (theme === 'system' && query.matches);
    root.classList.toggle('dark', dark);
    root.style.colorScheme = dark ? 'dark' : 'light';
  };
  paint();
  // Emulation can arrive after this file runs. Follow the scheme while the choice is still System.
  query.addEventListener('change', function () {
    if (theme === 'system') paint();
  });
})();
