// Applies the saved theme before first paint so there is no flash. External file: the CSP forbids inline scripts.
(function () {
  var theme = 'system';
  try {
    var saved = localStorage.getItem('vision-theme');
    if (saved === 'light' || saved === 'dark' || saved === 'system') theme = saved;
  } catch {
    /* storage unavailable: follow the system */
  }
  var dark =
    theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  var root = document.documentElement;
  root.classList.toggle('dark', dark);
  // The stylesheet sets the same property. Writing it here keeps the used value light or dark when that
  // file never arrives: a dropped /assets/index-*.css otherwise leaves the computed value at "normal".
  // A CSSOM assignment reflects onto the style attribute. It is not an inline stylesheet, so style-src stays 'self'.
  root.style.colorScheme = dark ? 'dark' : 'light';
})();
