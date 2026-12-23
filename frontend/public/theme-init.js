(function () {
  try {
    var t = localStorage.getItem('mediblix_theme_preference');
    if (t === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  } catch (_) {}
})();
