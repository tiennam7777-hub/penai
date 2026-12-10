import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { INDEX_HTML } from "../src/ui.js";

function section(start: string, end: string) {
  const from = INDEX_HTML.indexOf(start), to = INDEX_HTML.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error("UI section missing");
  return INDEX_HTML.slice(from, to);
}

function inbox(mobile = true) {
  const classes = new Set(["ibx-chat-open"]);
  const m = { classList: {
    contains: (name: string) => classes.has(name),
    add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name),
  } };
  const nodes = new Map<string, any>();
  const $ = (key: string) => {
    if (!nodes.has(key)) nodes.set(key, { value: "đang soạn", innerHTML: "", style: {},
      classList: { remove: vi.fn() }, setAttribute: vi.fn(), focus: vi.fn(), blur: vi.fn(),
      scrollHeight: 300, scrollTop: 0, clientHeight: 200, appendChild: vi.fn(),
    });
    return nodes.get(key);
  };
  const S: any = {
    ch: "hot-1", cur: { threadId: "customer-1", unreadCount: 0 },
    imgs: [{ src: "draft-photo" }], file: { name: "draft.pdf" }, reply: { id: "quoted-1" },
    msgs: [], threads: [], filter: "", tag: "", es: null,
  };
  const handlers: Record<string, (ev: any) => void> = {};
  const renderThreads = vi.fn(), renderHead = vi.fn();
  const api = vi.fn(() => Promise.resolve({}));
  const context: any = {
    m, S, $, top: { classList: { remove: vi.fn() } }, wrap: {}, mobileLayout: { matches: mobile },
    api, renderThreads, renderHead, renderMsgs: vi.fn(), esc: String, mergeThread: vi.fn(), msgEl: vi.fn((x) => x),
    stopEs: vi.fn(), renderImg: vi.fn(), renderReply: vi.fn(), renderDetails: vi.fn(),
    hideQuickSuggestions: vi.fn(), loadExplore: vi.fn(), loadExploreSenders: vi.fn(),
    loadMutualGroups: vi.fn(), chInfo: () => ({ kind: "zalo_personal" }),
    window: { innerWidth: mobile ? 390 : 1280, EventSource: true },
    document: { visibilityState: "visible", querySelectorAll: () => [] },
    EventSource: class { addEventListener(type: string, handler: (ev: any) => void) { handlers[type] = handler; } },
  };
  runInNewContext(
    section("    function inboxThreadVisible()", "    function stopEs()") +
    section("    function openThread(t)", "    function mergeThread(t)") +
    section("    function connectEs()", "    var qTimer = null;") +
    "this.actions = { showInboxList, openThread, connectEs };", context,
  );
  return { ...context, handlers, classes };
}

describe("Phone Inbox navigation", () => {
  it("back and reopening the same conversation preserve text, attachment and quoted reply", () => {
    const c = inbox();
    const images = c.S.imgs, file = c.S.file, reply = c.S.reply;
    c.actions.showInboxList();
    expect(c.classes.has("ibx-chat-open")).toBe(false);
    c.actions.openThread(c.S.cur);
    expect(c.classes.has("ibx-chat-open")).toBe(true);
    expect(c.$("#ibxText").value).toBe("đang soạn");
    expect(c.S.imgs).toBe(images); expect(c.S.file).toBe(file); expect(c.S.reply).toBe(reply);
    expect(c.api).not.toHaveBeenCalled();
  });

  it("incoming messages stay unread in the phone list, then are read on reopening", () => {
    const c = inbox();
    c.actions.connectEs(); c.actions.showInboxList();
    c.handlers.message({ data: JSON.stringify({ channelId: "hot-1",
      thread: { threadId: "customer-1", unreadCount: 1 },
      message: { id: "new-1", direction: "in" },
    }) });
    expect(c.S.msgs).toHaveLength(1);
    expect(c.S.cur.unreadCount).toBe(1);
    expect(c.classes.has("ibx-chat-open")).toBe(false);
    expect(c.api).not.toHaveBeenCalled();
    c.actions.openThread(c.S.cur);
    expect(c.api).toHaveBeenCalledExactlyOnceWith("/v1/inbox/hot-1/threads/customer-1/read", { method: "POST", body: {} });
    expect(c.S.cur.unreadCount).toBe(0);
  });

  it.each([true, false])("visible conversation still receives live messages and marks read (phone=%s)", (mobile) => {
    const c = inbox(mobile); c.actions.connectEs();
    c.handlers.message({ data: JSON.stringify({ channelId: "hot-1",
      thread: { threadId: "customer-1", unreadCount: 1 }, message: { id: "new-1", direction: "in" },
    }) });
    expect(c.S.msgs).toHaveLength(1);
    expect(c.api).toHaveBeenCalledExactlyOnceWith("/v1/inbox/hot-1/threads/customer-1/read", { method: "POST", body: {} });
  });

  it("opening a phone conversation does not force the soft keyboard open; desktop still focuses the composer", () => {
    for (const mobile of [true, false]) {
      const c = inbox(mobile); c.S.cur = null;
      c.actions.openThread({ threadId: "customer-2", kind: "direct", unreadCount: 0 });
      expect(c.$("#ibxText").focus).toHaveBeenCalledTimes(mobile ? 0 : 1);
      expect(c.api).toHaveBeenCalledWith("/v1/inbox/hot-1/threads/customer-2/messages?limit=50");
    }
  });

  it("return to latest messages still reloads a phone conversation after a quote jump", () => {
    const c = inbox(); c.S.jumped = true;
    c.actions.openThread(c.S.cur);
    expect(c.S.jumped).toBe(false);
    expect(c.api).toHaveBeenCalledWith("/v1/inbox/hot-1/threads/customer-1/messages?limit=50");
  });
});
