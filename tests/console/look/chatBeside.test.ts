import { afterEach, expect, test, vi } from "vitest";
import { acts } from "../../../src/console/assets/chat/beside.js";

afterEach(() => { vi.unstubAllGlobals(); });

test("a second window opens the selected helper chat with its public id", () => {
  const link = { click: vi.fn(), remove: vi.fn() };
  vi.stubGlobal("location", new URL("http://localhost/console/chat?chat=new&folder=1&setup=first"));
  vi.stubGlobal("document", { createElement: () => link, body: { append: vi.fn() } });
  const id = "a".repeat(64);
  acts.beside("", {}, { state: { open: "program:" + id }, shut: vi.fn() });
  expect(link).toMatchObject({ href: "./chat?chat=" + id, target: "_blank", rel: "noopener" });
  expect(link.click).toHaveBeenCalledOnce();
  expect(link.remove).toHaveBeenCalledOnce();
});
