/**
 * Keep interception active for concurrent requests. Later matches still pass through earlier guards.
 * @param {import("@playwright/test").Page} page
 * @param {Parameters<import("@playwright/test").Page["route"]>[0]} pattern
 * @param {(route: import("@playwright/test").Route) => Promise<void>} answer
 * @returns {ReturnType<import("@playwright/test").Page["route"]>}
 */
export function routeOnce(page, pattern, answer) {
  let answered = false;
  return page.route(pattern, route => {
    if (answered) return route.fallback();
    answered = true;
    return answer(route);
  });
}
