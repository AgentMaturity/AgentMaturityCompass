(function () {
  "use strict";

  const tableRegions = Array.from(document.querySelectorAll(".table-region"));
  function syncScrollableRegions() {
    tableRegions.forEach((region) => {
      if (region.scrollWidth > region.clientWidth) {
        region.setAttribute("tabindex", "0");
      } else {
        region.removeAttribute("tabindex");
      }
    });
  }

  syncScrollableRegions();
  window.addEventListener("resize", syncScrollableRegions);
  document.fonts?.ready.then(syncScrollableRegions).catch(() => {});
})();
