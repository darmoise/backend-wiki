// Applies the saved theme before first paint (loaded synchronously in head; moved out of inline for CSP).
try {
  var t = localStorage.getItem('theme');
  if (t) document.documentElement.dataset.theme = t;
} catch (e) { /* storage unavailable */ }
