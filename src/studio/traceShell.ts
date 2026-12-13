// Keep every form action, page link and script relative to the current workspace.
export const traceHead = '<link rel="stylesheet" href="console/assets/styles.css">'
  + '<link rel="stylesheet" href="console/assets/projectTracePage.css">'
  + '<script src="console/assets/pageTransition.js"></script>'
  + '<script type="module" src="console/assets/shell.js"></script>';
export const traceBody = '</head><body data-page="trace"><div class="shell"><nav aria-label="Compass Console">'
  + '</nav><main class="trace-content">';
export const traceEnd = '</main></div></body></html>';
