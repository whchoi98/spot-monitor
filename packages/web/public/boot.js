// Runs before the first paint, so the stored theme and language are in place when the page appears.
// src/app/prefs.ts sets the same two attributes from the same rules and keeps them up to date;
// prefs.test.ts checks that both give the same result. A separate file because the CSP allows no inline script.
(function () {
  var root = document.documentElement;
  var theme = null;
  var lang = null;
  try {
    theme = localStorage.getItem('sm.theme');
    lang = localStorage.getItem('sm.lang');
  } catch (e) {
    // storage is refused: fall back to the dark theme and the browser language
  }
  // dark unless the user chose otherwise; "system" is a choice like the other two
  if (theme === 'system') {
    theme = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } else if (theme !== 'light') {
    theme = 'dark';
  }
  if (lang !== 'ko' && lang !== 'en') {
    lang = navigator.language.toLowerCase().indexOf('ko') === 0 ? 'ko' : 'en';
  }
  root.setAttribute('data-theme', theme);
  root.lang = lang;
})();
