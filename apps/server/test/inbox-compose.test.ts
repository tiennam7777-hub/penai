import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { INDEX_HTML } from "../src/ui.js";

// Execute the real composer handlers without connecting to Zalo or a database.
function composer() {
  const start = INDEX_HTML.indexOf("    function readInboxAttachment(f)");
  const end = INDEX_HTML.indexOf("    function connectEs()", start);
  if (start < 0 || end < 0) throw new Error("Inbox composer not found");
  const nodes = new Map<string, any>();
  const $ = (selector: string) => {
    if (!nodes.has(selector)) nodes.set(selector, {
      value: "", disabled: false, focus: vi.fn(), click: vi.fn(),
      handlers: {} as Record<string, (event: any) => void>,
      addEventListener(type: string, handler: (event: any) => void) { this.handlers[type] = handler; },
    });
    return nodes.get(selector);
  };
  const S = {
    ch: "hot-1", cur: { threadId: "customer-1" }, loadingAttach: false, sending: false,
    imgs: [] as { name: string; src: string }[], file: null, reply: null,
    quickMatches: [], quickToken: null, lastStaffSent: null,
  };
  const requests: { resolve: (value: any) => void; reject: (error: Error) => void }[] = [];
  const api = vi.fn(() => new Promise((resolve, reject) => requests.push({ resolve, reject })));
  const toast = vi.fn();
  runInNewContext(INDEX_HTML.slice(start, end), {
    S, $, api, toast,
    FileReader: class {
      result = "data:image/png;base64,AQID";
      onload = () => {};
      readAsDataURL() { this.onload(); }
    },
    chInfo: () => ({ kind: "zalo_personal" }),
    orchidStaffCommand: () => $("#ibxText").value.trim() === "-ld" ? "-ld" : null,
    renderImg: vi.fn(), renderReply: vi.fn(), hideQuickSuggestions: vi.fn(),
    updateQuickSuggestions: vi.fn(), chooseQuickReply: vi.fn(), setTimeout: vi.fn(),
  });
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const enter = (extra = {}) => $("#ibxText").handlers.keydown({
    key: "Enter", preventDefault: vi.fn(), ...extra,
  });
  const paste = async () => {
    $("#ibxText").handlers.paste({
      preventDefault: vi.fn(),
      clipboardData: { items: [{ kind: "file", type: "image/png", getAsFile: () => ({ name: "paste.png", type: "image/png", size: 3 }) }] },
    });
    await flush();
  };
  return { S, $, api, requests, toast, flush, enter, paste };
}

describe("Inbox pasted image submission", () => {
  it("sends one pasted image once while repeated Enter and clicks arrive during upload", async () => {
    const c = composer();
    await c.paste();
    expect(c.S.imgs).toHaveLength(1);
    c.enter(); c.enter(); c.enter({ repeat: true }); c.$("#ibxSend").onclick();
    expect(c.api).toHaveBeenCalledTimes(1);
    expect(c.api.mock.calls[0]).toEqual([
      "/v1/inbox/hot-1/threads/customer-1/send",
      { method: "POST", body: { images: ["data:image/png;base64,AQID"] } },
    ]);
    c.requests[0]!.resolve({ sent: true }); await c.flush();
    expect(c.S.imgs).toHaveLength(0);
    c.enter();
    expect(c.api).toHaveBeenCalledTimes(1);
    await c.paste(); c.enter();
    expect(c.api).toHaveBeenCalledTimes(2);
  });

  it("does not submit on a held Enter key, Shift+Enter, or IME composition", async () => {
    const c = composer(); await c.paste();
    c.enter({ repeat: true }); c.enter({ shiftKey: true }); c.enter({ isComposing: true });
    expect(c.api).not.toHaveBeenCalled();
    c.enter(); expect(c.api).toHaveBeenCalledTimes(1);
  });

  it("retains the image on failure and permits a deliberate retry", async () => {
    const c = composer(); await c.paste(); c.enter();
    c.requests[0]!.reject(new Error("Upload failed")); await c.flush();
    expect(c.S.imgs).toHaveLength(1);
    expect(c.$("#ibxSend").disabled).toBe(false);
    expect(c.toast).toHaveBeenCalledWith("Upload failed", true);
    c.enter(); expect(c.api).toHaveBeenCalledTimes(2);
  });

  it("ignores pasted attachments while a send is pending", async () => {
    const c = composer(); await c.paste(); c.enter(); await c.paste();
    expect(c.S.imgs).toHaveLength(1);
    expect(c.$("#ibxSend").disabled).toBe(true);
  });

  it("keeps intentionally selected multiple images in a single request", async () => {
    const c = composer(); await c.paste(); await c.paste(); c.enter(); c.enter();
    expect(c.api).toHaveBeenCalledTimes(1);
    expect((c.api.mock.calls[0] as any)[1].body.images).toHaveLength(2);
  });

  it("also prevents duplicate internal delegation commands and unlocks afterward", async () => {
    const c = composer(); c.$("#ibxText").value = "-ld";
    c.enter(); c.enter(); expect(c.api).toHaveBeenCalledTimes(1);
    c.requests[0]!.resolve({}); await c.flush();
    await c.paste(); c.enter(); expect(c.api).toHaveBeenCalledTimes(2);
  });
});
