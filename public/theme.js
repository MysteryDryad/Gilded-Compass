// Gilded Compass: the colour mode chosen with the switch at the top (light / dark / device), applied before the page draws.
// Loaded as a file (not inline) so the Content-Security-Policy can allow only scripts from this site.
try { var gcT = JSON.parse(localStorage.getItem('gc_theme') || 'null'); if (gcT === 'light' || gcT === 'dark') document.documentElement.setAttribute('data-theme', gcT); } catch (e) { /* storage off: follow the device */ }
