// Applique le thème avant le premier rendu (pas de flash). Même clé que ThemeProvider. Fichier
// externe, pas de script inline : la Content-Security-Policy n'autorise que `script-src 'self'`.
;(function () {
  var theme = null
  try {
    theme = localStorage.getItem('context-hub:theme')
  } catch (e) {}
  if (theme !== 'light' && theme !== 'dark') {
    theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  document.documentElement.dataset.theme = theme
})()
