// Isolated responsive preview: synthetic data only, listens on localhost, no DB or channel access.
// pnpm exec tsx scripts/mock-mobile-dashboard.ts -> http://127.0.0.1:18900/#/inbox
import { createServer, type ServerResponse } from "node:http";
import { INDEX_HTML } from "../apps/server/src/ui.js";
import { renderIndexHtml, defaultLogoSvg } from "../apps/server/src/branding.js";
import { BrandingSchema } from "../packages/shared/src/index.js";

const branding = BrandingSchema.parse({});
const channelId = "cdf2a276-fa3d-4fe3-a46b-3ce1162a7678";
const clients = new Set<ServerResponse>(), requests: { method: string; path: string; body: unknown }[] = [];
const agents = [{ id: "agent-1", key: "preview-agent", name: "Trợ lý thử giao diện", provider: "codex", model: "preview", systemPrompt: "Dữ liệu mô phỏng" }];
const threads = ["Khách thử giao diện A", "Khách thử giao diện B"].map((name, i) => ({
  threadId: "preview-" + i, name, kind: "direct", lastMessage: "Cho tôi xem mẫu chậu lan nhé", unreadCount: 0,
  hiddenInInbox: false, tags: [{ id: "tag-1", name: "Cần xử lý", color: "#2563eb" }], aiMode: "auto",
  lastMessageAt: new Date().toISOString(), isContact: true,
}));
const messages = new Map(threads.map((t) => [t.threadId, [{ id: "msg-" + t.threadId, msgId: "zalo-" + t.threadId,
  threadId: t.threadId, direction: "in", contentType: "text", text: "Cho tôi xem mẫu chậu lan nhé",
  sentAt: new Date().toISOString(), senderId: t.threadId, senderName: t.name, canReact: true, meta: { cliMsgId: "cli-1", uidFrom: t.threadId },
}]]));
const emit = (type: string, data: unknown) => { for (const client of clients) client.write("event: " + type + "\ndata: " + JSON.stringify(data) + "\n\n"); };

createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://localhost"), path = url.pathname, method = req.method || "GET";
  const json = (value: unknown, status = 200) => { res.writeHead(status, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(value)); };
  let raw = ""; for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  if (method !== "GET") requests.push({ method, path, body });
  if (path === "/") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(renderIndexHtml(INDEX_HTML, branding)); }
  if (path === "/brand/logo.svg") { res.writeHead(200, { "content-type": "image/svg+xml" }); return res.end(defaultLogoSvg(branding)); }
  if (path === "/auth/me") return json({ user: { id: "preview-user", name: "Kiểm tra giao diện", email: "preview@example.test" }, workspace: { name: "Mô phỏng" }, role: "ws_admin", roleLabel: "Quản trị", authKind: "web" });
  if (path === "/v1/agents") return json({ agents });
  if (path === "/v1/inbox/channels") return json({ canManage: true, channels: [{ id: channelId, name: "Hot 1 · Mô phỏng", kind: "zalo_personal", platform: "Zalo", connected: true, inbox: true, pauseMinutes: 10, account: { id: "preview-account", name: "Tài khoản mô phỏng" } }] });
  if (path === "/v1/inbox/orchid-after-hours") return json({ active: false });
  if (path === "/v1/inbox/events") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(": preview\n\n"); clients.add(res); req.on("close", () => clients.delete(res)); return;
  }
  if (path === "/__preview/requests") return json(requests);
  if (path === "/__preview/incoming" && method === "POST") {
    const thread = threads[0]!; thread.unreadCount++;
    const msg = { ...messages.get(thread.threadId)![0]!, id: "new-" + Date.now(), text: "Tin mới mô phỏng", sentAt: new Date().toISOString() };
    messages.get(thread.threadId)!.push(msg); emit("message", { channelId, thread, message: msg }); return json({ ok: true });
  }
  if (path.endsWith("/quick-replies")) return json({ replies: [{ id: "quick-1", shortcut: "chao", title: "Chào khách", content: "Dạ em chào anh chị ạ." }] });
  if (path.endsWith("/tags")) return json({ tags: threads[0]!.tags });
  if (path.endsWith("/threads")) return json({ threads, total: threads.length });
  const match = /\/threads\/([^/]+)\/(.+)$/.exec(path);
  if (match) {
    const thread = threads.find((t) => t.threadId === match[1]);
    if (!thread) return json({ error: "Missing preview thread" }, 404);
    const sub = match[2];
    if (sub === "messages") return json({ thread, messages: messages.get(thread.threadId) });
    if (sub === "read") { thread.unreadCount = 0; return json({ ok: true }); }
    if (sub === "mutual-groups") return json({ groups: [], incomplete: false });
    if (sub === "explore") return json({ rows: [], next: null });
    if (sub === "senders") return json({ senders: [] });
    if (sub === "send") {
      await new Promise((resolve) => setTimeout(resolve, 400));
      return json({ sent: true });
    }
    return json({ ok: true });
  }
  if (path === "/v1/library") return json({ usedBytes: 1000, quotaBytes: 20000000, maxFileBytes: 10000000,
    scopes: [{ id: "shared", name: "Chung cả bộ phận", kind: "shared", files: 1 }] });
  if (path.includes("/library/")) return json({ scope: { id: "shared", name: "Chung cả bộ phận", kind: "shared" },
    path: "", readonly: false, entries: [{ name: "ten-thu-muc-rat-dai-de-kiem-tra-giao-dien-dien-thoai", type: "dir", path: "sample", size: 0, modifiedAt: new Date().toISOString() }] });
  return json({});
}).listen(18900, "127.0.0.1", () => console.log("Responsive preview: http://127.0.0.1:18900/#/inbox"));
