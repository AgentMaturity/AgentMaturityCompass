// The part of the worker (sw.js) that shows a notice of AMC. A notice that a page makes goes away with that page, so the
// page only asks for it (notices.js). A press on a notice opens a page of AMC and nothing else. It never answers a request.

/** The pages that a notice may open. */
const NOTICE_PAGES = ["chat", "approvals", "settings", "stop-all"];

function noticePage(path) {
  const { scope } = self.registration, url = new URL(String(path), scope);
  const known = NOTICE_PAGES.map((page) => new URL(page, scope)).some(({ origin, pathname }) => url.origin === origin && url.pathname === pathname);
  return known ? url : new URL("home", scope);
}

const windowsOfAmc = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });

async function showNotice({ text, tag, path, always, silent }, from) {
  // Away means that no page of AMC is in front, also none in another window.
  if (!always && (await windowsOfAmc()).some((one) => one.focused)) return;
  await self.registration.showNotification(String(text).slice(0, 200), {
    tag: String(tag), renotify: true, silent: Boolean(silent), icon: new URL("assets/icons/icon-192.png", self.registration.scope).href, data: { path: noticePage(path).href, from }
  });
}

async function openNotice({ path, from }) {
  const url = noticePage(path), all = await windowsOfAmc();
  const same = (one) => new URL(one.url).pathname === url.pathname;
  const chat = (one) => new URL(one.url).searchParams.get("chat");
  const there = all.find((one) => same(one) && chat(one) === url.searchParams.get("chat")) ?? all.find((one) => one.id === from && same(one));
  if (!there) return self.clients.openWindow(url.href);
  // The page that asked may show another chat by now. It goes back by itself (notices.js).
  there.postMessage({ notice: { path: url.href } });
  return there.focus();
}

self.addEventListener("message", (event) => {
  if (event.data?.notice) event.waitUntil(showNotice(event.data.notice, event.source?.id));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  if (event.notification.data?.path) event.waitUntil(openNotice(event.notification.data));
});
