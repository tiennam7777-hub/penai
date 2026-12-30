import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { imageDimensionsFromData } from "image-dimensions";
import { logger } from "@penai/shared";
import {
  API,
  LoginQRCallbackEventType,
  ThreadType,
  Zalo,
  type Credentials,
  type LoginQRCallbackEvent,
  type Message,
  type SendMessageQuote,
  type Undo,
} from "zca-js";
import { BoundedRunner } from "./bounded-runner.js";
import { monitorZaloListener, zaloListenerSocket } from "./zalo-listener-health.js";
import { ZaloSendGate, isZaloSendRequest } from "./zalo-send-gate.js";
import { stripToPlain } from "./format.js";
import type {
  Channel,
  ChannelContact,
  ChannelDeps,
  ChannelMessageLog,
  ChannelReaction,
  InboundMedia,
  OutboundMessage,
} from "./types.js";

const ZALO_MAX_TEXT = 2_000;
const MEDIA_MAX_BYTES = 10 * 1024 * 1024;
const INBOX_FILE_MAX_BYTES = 50 * 1024 * 1024;
const QR_MAX_EXPIRED_RETRIES = 3;
const QR_MAX_DECLINED_RETRIES = 2;
const AI_REPLY_DELAY_SECONDS = new Set([0, 5, 10, 15, 20, 25, 30, 35, 40]);

/** Legacy channels have no delay; reject malformed stored values safely. */
export function parseAiReplyDelaySeconds(config: Record<string, unknown>): number {
  const value = config["ai_reply_delay_seconds"];
  return typeof value === "number" && AI_REPLY_DELAY_SECONDS.has(value) ? value : 0;
}

type QrState = "waiting" | "scanned" | "success" | "failed";

export interface ZaloPersonalAccount {
  id: string;
  name: string;
  avatar?: string;
  phone?: string;
}

export interface ZaloPersonalStatus {
  running: boolean;
  connected: boolean;
  listening: boolean;
  account: ZaloPersonalAccount | null;
  error: string | null;
  unofficialWarning: string;
  /** Chế độ an toàn LUÔN bật với zalo_personal: chỉ tương tác trong demo threads. */
  safeMode: true;
  demoThreads: string[];
  observedCount: number;
  /** Kênh tắt "yêu cầu pairing" → mọi tin nhắn RIÊNG (DM) được trả lời liền; nhóm vẫn phải chỉ định demo. */
  openDirect: boolean;
}

export interface ZaloPersonalQrStatus {
  id: string;
  status: QrState;
  qrDataUrl: string | null;
  scannedName: string | null;
  error: string | null;
  account: ZaloPersonalAccount | null;
}

export interface ZaloPersonalTarget {
  id: string;
  type: "direct" | "group";
  name: string;
  contactAlias?: string;
  isContact?: boolean;
  avatar?: string;
  phone?: string;
  memberCount?: number;
}

export interface ZaloFriendCandidate {
  uid: string;
  name: string;
  avatar: string;
  relationship: "none" | "friend" | "pending";
}

/** Người/nhóm đã nhắn tới tài khoản — chỉ metadata, không lưu nội dung tin. */
export interface ZaloObservedPeer {
  chatKey: string;
  threadId: string;
  type: "direct" | "group";
  name: string;
  lastSenderId: string;
  lastSenderName: string;
  messageCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  allowed: boolean;
}

const OBSERVED_MAX = 1_000;

/** This control bubble is not an attachment or a customer request. */
export function isZaloCallSignal(content: unknown, msgType: string): boolean {
  return msgType === "chat.recommended" && !!content && typeof content === "object" &&
    (content as Record<string, unknown>).title === "sendBubbleMessage";
}

/** Return only a complete list, so a failed page cannot erase saved aliases. */
export async function loadZaloContactAliases(api: Pick<API, "getAliasList">): Promise<Map<string, string>> {
  const aliases = new Map<string, string>();
  for (let page = 1; page <= 1000; page++) {
    const result = await api.getAliasList(100, page);
    for (const item of result.items) aliases.set(String(item.userId), item.alias);
    if (result.items.length < 100) return aliases;
  }
  throw new Error("Danh sách tên danh bạ vượt giới hạn phân trang");
}

/** Chuẩn hóa chatKey allowlist: "group:<id>" | "direct:<id>"; id trần coi là direct. */
export function normalizeZaloChatKey(raw: string): string {
  const value = raw.trim();
  if (/^(group|direct):.+$/.test(value)) return value;
  return value ? `direct:${value}` : value;
}

/** Đọc danh sách thread demo từ config channel (an toàn với dữ liệu bẩn). */
export function parseZaloDemoThreads(config: Record<string, unknown>): string[] {
  const raw = config["demo_threads"];
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const key = normalizeZaloChatKey(item);
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}

interface QrAttempt {
  id: string;
  status: QrState;
  qrDataUrl: string | null;
  scannedName: string | null;
  error: string | null;
  createdAt: number;
  abort?: () => unknown;
}

interface ZaloContentObject {
  type?: unknown;
  href?: unknown;
  thumb?: unknown;
  title?: unknown;
  description?: unknown;
  /** JSON string (chat.file: fileExt, fileSize, checksum...; chat.photo: width/height...). */
  params?: unknown;
  action?: unknown;
}

/** Thông tin file rút từ `params` của tin Zalo (JSON string, có thể thiếu). */
interface ZaloAttachmentParams {
  fileExt?: string;
  fileSize?: number;
  title?: string;
}

export function parseZaloAttachmentParams(raw: unknown): ZaloAttachmentParams {
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const out: ZaloAttachmentParams = {};
    if (typeof value.fileExt === "string" && value.fileExt.trim()) out.fileExt = value.fileExt.trim();
    const size = Number(value.fileSize);
    if (Number.isFinite(size) && size > 0) out.fileSize = size;
    if (typeof value.title === "string" && value.title.trim()) out.title = value.title.trim();
    return out;
  } catch {
    return {};
  }
}

/** Số trên thẻ liên hệ Zalo nằm trong `params`, không nằm trong `title`. */
export function zaloSharedContactPhone(content: unknown, msgType = ""): string {
  if (!content || typeof content !== "object") return "";
  const card = /contact|card|phone|recommend/i.test(msgType);
  const normalize = (raw: unknown): string => {
    if (typeof raw !== "string" && typeof raw !== "number") return "";
    const digits = String(raw).replace(/\D/g, "");
    const local = digits.startsWith("84") && digits.length === 11 ? `0${digits.slice(2)}` : digits;
    return /^0\d{9}$/.test(local) ? local : "";
  };
  const visit = (raw: unknown, depth: number): string => {
    if (depth > 3 || raw == null) return "";
    if (typeof raw === "string") {
      if (!raw.trim().startsWith("{")) return "";
      try { return visit(JSON.parse(raw), depth + 1); } catch { return ""; }
    }
    if (typeof raw !== "object" || Array.isArray(raw)) return "";
    const obj = raw as Record<string, unknown>;
    for (const key of ["phone", "phoneNumber", "phone_number", "mobile", "tel"]) {
      const phone = normalize(obj[key]);
      if (phone) return phone;
    }
    for (const key of ["params", "msgInfo", "contact", "data"]) {
      const phone = visit(obj[key], depth + 1);
      if (phone) return phone;
    }
    return "";
  };
  const explicit = visit(content, 0);
  if (explicit) return explicit;
  if (!card) return "";
  const value = content as Record<string, unknown>;
  const description = typeof value.description === "string" ? value.description : "";
  return normalize(description.match(/(?:\+?84|0)[\d .-]{8,15}\d/)?.[0] ?? "");
}

/**
 * Phân loại media theo `msgType` của tin Zalo (chat.file, chat.photo, chat.voice,
 * chat.video.msg, chat.sticker, chat.gif...). `contentType` là `content.type`
 * (thường rỗng) dùng làm dự phòng.
 */
export function zaloMediaKind(
  msgType: string,
  contentType = "",
): "photo" | "document" | "voice" | "video" | "sticker" | "unknown" {
  const probe = `${msgType} ${contentType}`.toLowerCase();
  if (/sticker/.test(probe)) return "sticker";
  if (/voice|audio/.test(probe)) return "voice";
  if (/video/.test(probe)) return "video";
  if (/chat\.file|\bfile\b|doc/.test(probe)) return "document";
  if (/photo|image|gif|picture/.test(probe)) return "photo";
  return "unknown";
}

/** Credential ZCA nằm trong secret mã hóa của channel, không nằm trong config JSON. */
export function parseZaloPersonalCredentials(secret: string): Credentials | null {
  if (!secret.trim()) return null;
  try {
    const value = JSON.parse(secret) as Partial<Credentials>;
    if (
      typeof value.imei !== "string" ||
      !value.imei ||
      typeof value.userAgent !== "string" ||
      !value.userAgent ||
      value.cookie === undefined
    ) {
      return null;
    }
    return value as Credentials;
  } catch {
    return null;
  }
}

/** Zalo không render Markdown; chia ở biên 2.000 ký tự, ưu tiên xuống dòng/từ. */
export function chunkZaloText(input: string, max = ZALO_MAX_TEXT): string[] {
  const text = stripToPlain(input).trim();
  if (!text) return [];
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(" ", max);
    if (cut < max * 0.5) cut = max;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

/** Group mặc định chỉ kích hoạt khi @mention tài khoản, reply tin của tài khoản, hoặc dùng lệnh. */
export function shouldHandleZaloGroup(
  data: Message["data"],
  accountId: string,
  requireMention: boolean,
): boolean {
  if (!requireMention) return true;
  const text = typeof data.content === "string" ? data.content.trim() : "";
  if (/^\/[a-z]/i.test(text)) return true;
  const mentions = "mentions" in data && Array.isArray(data.mentions) ? data.mentions : [];
  if (mentions.some((mention) => String(mention.uid) === accountId)) return true;
  return String(data.quote?.ownerId ?? "") === accountId;
}

function threadFromChatKey(chatKey: string): { id: string; type: ThreadType } {
  const [prefix, ...idParts] = chatKey.split(":");
  if ((prefix === "group" || prefix === "direct") && idParts.length) {
    return {
      id: idParts.join(":"),
      type: prefix === "group" ? ThreadType.Group : ThreadType.User,
    };
  }
  return { id: chatKey, type: ThreadType.User };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * CDN Zalo tin cậy. File/ảnh trong chat nằm trên `*.zdn.vn` (vd f18-zpg.zdn.vn,
 * f47-photo.talk.zdn.vn); avatar/sticker trên `*.zadn.vn`. Chỉ tải qua https để
 * tránh SSRF từ tin "link" giả mạo.
 */
export function trustedZaloMediaUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    const host = url.hostname.toLowerCase();
    // Zalo delivers shared documents from dlfl.vn, while photos use zdn.vn.
    const allowed = ["zalo.me", "zaloapp.com", "zadn.vn", "zdn.vn", "zalo.cloud", "dlfl.vn"];
    if (!allowed.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * Chuẩn hóa nội dung 1 tin Zalo để lưu/hiển thị trong Inbox.
 */
export function describeZaloContent(
  content: unknown,
  msgType = "",
): Pick<ChannelMessageLog, "contentType" | "text" | "media"> {
  if (typeof content === "string") return { contentType: "text", text: content };
  if (!content || typeof content !== "object") return { contentType: "other", text: "" };
  const value = content as ZaloContentObject;
  const href = typeof value.href === "string" ? value.href : "";
  const thumb = typeof value.thumb === "string" ? value.thumb : "";
  const title = typeof value.title === "string" ? value.title.trim() : "";
  const description = typeof value.description === "string" ? value.description.trim() : "";
  const params = parseZaloAttachmentParams(value.params);
  const sharedPhone = zaloSharedContactPhone(value, msgType);
  if (sharedPhone) {
    return { contentType: "other", text: [title, sharedPhone].filter(Boolean).join(" · ") };
  }
  const safe = (raw: string) => (raw && trustedZaloMediaUrl(raw) ? raw : "");
  const probe = msgType.toLowerCase();
  if (/link|recommend|webcontent/.test(probe) && href && !/zdn|zadn|zalo/.test(href)) {
    let url = "";
    try {
      const u = new URL(href);
      if (u.protocol === "https:" || u.protocol === "http:") url = u.href;
    } catch {
      /* link hỏng → chỉ giữ chữ */
    }
    return {
      contentType: "link",
      text: [title, description, url].filter(Boolean).join("\n"),
      ...(url ? { media: { url } } : {}),
    };
  }
  const kind = zaloMediaKind(msgType, typeof value.type === "string" ? value.type : "");
  if (kind === "photo") {
    const url = safe(href) || safe(thumb);
    return {
      contentType: "photo",
      text: title,
      media: { ...(url ? { url } : {}), ...(safe(thumb) ? { thumb: safe(thumb) } : {}) },
    };
  }
  if (kind === "document") {
    let name = title || params.title || "tep-zalo";
    if (params.fileExt && !name.toLowerCase().endsWith(`.${params.fileExt.toLowerCase()}`)) {
      name = `${name}.${params.fileExt}`;
    }
    return {
      contentType: "file",
      text: "",
      media: { name, ...(safe(href) ? { url: safe(href) } : {}), ...(params.fileSize ? { size: params.fileSize } : {}) },
    };
  }
  if (kind === "sticker") {
    return { contentType: "sticker", text: "", ...(safe(thumb) || safe(href) ? { media: { url: safe(thumb) || safe(href) } } : {}) };
  }
  if (kind === "voice" || kind === "video") {
    return { contentType: kind, text: "", ...(safe(href) ? { media: { url: safe(href) } } : {}) };
  }
  return { contentType: "other", text: title || description };
}

/** msgId của mọi phần (text + từng file) trong kết quả sendMessage của zca-js. */
function sentMessageIds(result: unknown): string[] {
  const r = result as { message?: { msgId?: unknown } | null; attachment?: Array<{ msgId?: unknown }> } | null;
  const ids: string[] = [];
  if (r?.message?.msgId != null) ids.push(String(r.message.msgId));
  for (const a of r?.attachment ?? []) if (a?.msgId != null) ids.push(String(a.msgId));
  return ids;
}

export type ZaloSendSource = "agent" | "web" | "mcp" | "api";

/** Cảm xúc hỗ trợ (tên dễ dùng → mã icon Zalo). "none" = gỡ cảm xúc. */
export const ZALO_REACTIONS = {
  heart: "/-heart",
  like: "/-strong",
  haha: ":>",
  wow: ":o",
  cry: ":-((",
  angry: ":-h",
  none: "",
} as const;
export type ZaloReactionKey = keyof typeof ZALO_REACTIONS;

export function isZaloReactionKey(v: unknown): v is ZaloReactionKey {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(ZALO_REACTIONS, v);
}

/** Tự thả cảm xúc khi khách nhắn: config.auto_reaction = "heart" | "like" (khác → tắt). */
export function parseAutoReaction(config: Record<string, unknown>): "heart" | "like" | null {
  const v = config["auto_reaction"];
  return v === "heart" || v === "like" ? v : null;
}

export class ZaloNotConnectedError extends Error {
  readonly code = "NOT_CONNECTED";
  constructor(message = "Zalo Personal chưa đăng nhập — vào Channels → Kết nối QR để quét lại.") {
    super(message);
  }
}

async function imageMetadataGetter(filePath: string) {
  const data = await readFile(filePath);
  const metadata = imageDimensionsFromData(data);
  if (!metadata) return null;
  return { width: metadata.width, height: metadata.height, size: data.length };
}

/**
 * Zalo Personal qua zca-js (unofficial): QR login + restore credential, DM/group,
 * pairing dùng chung runtime PenAI, typing, text và file/ảnh outbound.
 *
 * CHẾ ĐỘ AN TOÀN (luôn bật): tài khoản có thể là Zalo cá nhân đang dùng thật,
 * nên mặc định channel CHỈ QUAN SÁT — ghi nhận ai/nhóm nào nhắn tới (tên, id),
 * không chạy agent, không gửi bất kỳ tin nào. Chỉ những thread được admin chỉ
 * định trong `config.demo_threads` (vd "group:123") mới được nhận/gửi tin.
 */
export class ZaloPersonalChannel implements Channel {
  readonly kind = "zalo_personal";
  readonly id: string;
  readonly name: string;

  private api: API | null = null;
  private running = false;
  private listening = false;
  private listenerEpoch = 0;
  private listenerMonitor: (() => void) | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private loginAbort: AbortController | null = null;
  private credentials: Credentials | null;
  private account: ZaloPersonalAccount | null = null;
  private lastError: string | null = null;
  private requireMention: boolean;
  private qrAttempts = new Map<string, QrAttempt>();
  private currentQrId: string | null = null;
  private seenMessageIds = new Set<string>();
  private runner: BoundedRunner;
  private demoThreadSet: Set<string>;
  private observed = new Map<string, ZaloObservedPeer>();
  private groupNames = new Map<string, string>();
  private mutualGroupCache = new Map<string, { expiresAt: number; groups: { id: string; name: string }[] }>();
  private mutualGroupLoads = new Map<string, Promise<{ id: string; name: string }[]>>();
  /** Kênh tắt "yêu cầu pairing" → DM mở cho mọi người; nhóm vẫn gate theo demo threads. */
  private openDirect: boolean;
  /**
   * msgId của tin do PenAI gửi (agent/web/MCP) — tin này dội lại qua listener
   * (isSelf) thì bỏ qua vì đã ghi Inbox lúc gửi. Dội lại có thể tới TRƯỚC khi
   * sendMessage() trả kết quả → listener chờ ngắn rồi kiểm tra lại.
   */
  private sentMsgIds = new Set<string>();
  private contactSync: Promise<{ friends: number; groups: number }> | null = null;
  /** Tự thả cảm xúc khi khách nhắn (null = tắt). Cập nhật nóng qua setAutoReaction. */
  private autoReaction: "heart" | "like" | null;
  private aiReplyDelayMs: number;
  /** Hẹn giờ tự thả theo hội thoại — khách nhắn dồn thì chỉ thả tin cuối. */
  private autoReactTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private undoPending = new Map<string, Promise<void>>();
  /** Hàng đợi thả cảm xúc toàn kênh: tối đa ~1 lần/giây (tránh bị Zalo coi là spam). */
  private reactChain: Promise<unknown> = Promise.resolve();
  private lastReactAt = 0;
  private pendingThreadName = "";
  private sendGate = new ZaloSendGate();
  private fileChain: Promise<unknown> = Promise.resolve();
  private decodeSendResponse?: (response: Response) => Promise<{ msgId?: string | number }>;
  private albumSend?: {
    paths: string[]; index: number; ids: string[]; threadId: string; type: ThreadType;
    source: ZaloSendSource; webUserId?: string;
  };

  constructor(private deps: ChannelDeps) {
    this.id = deps.id;
    this.name = deps.name;
    this.credentials = parseZaloPersonalCredentials(deps.token);
    this.requireMention = deps.config["require_mention"] === true;
    this.demoThreadSet = new Set(parseZaloDemoThreads(deps.config));
    this.openDirect = deps.requirePairing === false;
    this.autoReaction = parseAutoReaction(deps.config);
    this.aiReplyDelayMs = parseAiReplyDelaySeconds(deps.config) * 1_000;
    this.runner = new BoundedRunner(20, (error) => deps.onError?.(error));
  }

  /**
   * Thread được phép hội thoại: nằm trong demo threads, hoặc là DM khi kênh đã
   * tắt "yêu cầu pairing" (chủ kênh chủ động mở cho mọi khách nhắn riêng —
   * toggle trong Channels; nhóm KHÔNG mở tự do để bot không tự trả lời trong
   * mọi nhóm tài khoản đang tham gia).
   */
  private isThreadEnabled(chatKey: string): boolean {
    if (this.demoThreadSet.has(chatKey)) return true;
    return this.openDirect && chatKey.startsWith("direct:");
  }

  private newZalo(requestSignal?: () => AbortSignal | undefined): Zalo {
    return new Zalo({
      logging: false,
      selfListen: true,
      imageMetadataGetter,
      polyfill: (input, init) => {
        const signal = requestSignal?.();
        return this.fetchZalo(input, signal
          ? { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal }
          : init);
      },
    });
  }

  private fetchZalo(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
    if (!isZaloSendRequest(input, init)) return fetch(input, init);
    return this.sendGate.run(async () => {
      const album = this.albumSend;
      const url = new URL(input instanceof Request ? input.url : String(input));
      const index = album && url.pathname.endsWith("/photo_original/send") ? album.index++ : -1;
      const response = await fetch(input, init);
      if (album && index >= 0 && this.decodeSendResponse) {
        try {
          const result = await this.decodeSendResponse(response.clone());
          if (result.msgId != null && album.paths[index]) {
            const id = String(result.msgId);
            album.ids.push(id);
            this.logPhotoSent(id, album.paths[index]!, album, index);
          }
        } catch { /* Native sendMessage reports the original failure. */ }
      }
      return response;
    });
  }

  async start(): Promise<void> {
    this.running = true;
    this.lastError = null;
    logger.warn(
      "security.unofficial_api: Zalo Personal dùng API không chính thức; tài khoản có thể bị khóa. Chỉ dùng tài khoản dành riêng cho bot.",
    );
    if (!this.credentials) return;
    try {
      await this.restoreSession();
    } catch (error) {
      if (!this.running || !this.credentials) return;
      this.lastError = `Không khôi phục được phiên Zalo: ${errorMessage(error)}. Hãy quét QR lại.`;
      this.deps.onError?.(new Error(this.lastError));
      // A credential that already failed at startup may be long-expired (e.g. a parked channel).
      // zca-js collapses invalid login responses into this error; don't start a login loop for it.
      if (errorMessage(error) !== "Đăng nhập thất bại") this.scheduleReconnect("khôi phục phiên thất bại");
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    for (const t of this.autoReactTimers.values()) clearTimeout(t);
    this.autoReactTimers.clear();
    for (const attempt of this.qrAttempts.values()) attempt.abort?.();
    this.currentQrId = null;
    this.stopListener();
    this.api = null;
    this.mutualGroupCache.clear();
    await this.runner.drain(10_000);
  }

  private async restoreSession(): Promise<void> {
    const credentials = this.credentials;
    if (!this.running || !credentials || this.currentQrId) return;
    const epoch = this.listenerEpoch;
    const abort = new AbortController();
    this.loginAbort = abort;
    const timeout = setTimeout(() => abort.abort(new Error("Zalo login quá hạn 45 giây")), 45_000);
    timeout.unref?.();
    try {
      const api = await this.newZalo(() => this.loginAbort === abort ? abort.signal : undefined).login(credentials);
      if (!this.running || epoch !== this.listenerEpoch || credentials !== this.credentials) {
        api.listener.stop();
        return;
      }
      await this.activate(api);
    } finally {
      clearTimeout(timeout);
      if (this.loginAbort === abort) this.loginAbort = null;
    }
  }

  private scheduleReconnect(reason: string): void {
    if (!this.running || !this.credentials || this.currentQrId || this.reconnectTimer) return;
    this.listening = false;
    const delay = Math.min(60_000, 5_000 * 2 ** Math.min(this.reconnectAttempts++, 4));
    this.lastError = `Luồng nhận Zalo gián đoạn; tự nối lại sau ${delay / 1_000} giây (${reason})`;
    logger.warn(`zalo.listener_reconnect: channel ${this.id}, ${reason}, delay_ms=${delay}`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.stopListener();
      this.api = null;
      const epoch = this.listenerEpoch;
      void this.restoreSession().catch((error) => {
        if (!this.running || epoch !== this.listenerEpoch || !this.credentials) return;
        this.lastError = `Không nối lại được Zalo: ${errorMessage(error)}`;
        this.deps.onError?.(new Error(this.lastError));
        this.scheduleReconnect("đăng nhập lại thất bại");
      });
    }, delay);
    this.reconnectTimer.unref?.();
  }

  isRunning(): boolean {
    return this.running;
  }

  status(): ZaloPersonalStatus {
    return {
      running: this.running,
      connected: this.api !== null,
      listening: this.listening,
      account: this.account,
      error: this.lastError,
      unofficialWarning:
        "Zalo Personal dùng zca-js/API không chính thức; tài khoản có thể bị Zalo giới hạn hoặc khóa.",
      safeMode: true,
      demoThreads: this.demoThreads(),
      observedCount: this.observed.size,
      openDirect: this.openDirect,
    };
  }

  /** Danh sách thread demo hiện tại (chatKey đã chuẩn hóa). */
  demoThreads(): string[] {
    return [...this.demoThreadSet].sort();
  }

  /** Cập nhật nóng danh sách thread demo — không cần restart/đăng nhập lại. */
  setDemoThreads(threads: string[]): void {
    this.demoThreadSet = new Set(
      threads.map(normalizeZaloChatKey).filter((key) => /^(group|direct):.+$/.test(key)),
    );
    for (const peer of this.observed.values()) {
      peer.allowed = this.isThreadEnabled(peer.chatKey);
    }
    logger.info(
      `zalo.safe_mode: channel "${this.name}" demo threads = [${this.demoThreads().join(", ") || "trống — chỉ quan sát"}]` +
        (this.openDirect ? " + MỞ mọi DM (đã tắt yêu cầu pairing)" : ""),
    );
  }

  /** Người/nhóm đã nhắn tới, mới nhất trước — cho admin chọn nhóm demo. */
  listObserved(): ZaloObservedPeer[] {
    return [...this.observed.values()].sort((a, b) =>
      b.lastSeenAt.localeCompare(a.lastSeenAt),
    );
  }

  async startQrLogin(): Promise<{ id: string }> {
    if (!this.running) throw new Error("Channel đang tạm dừng; hãy bật channel trước.");
    if (this.api) throw new Error("Zalo Personal đã kết nối. Hãy ngắt kết nối trước khi quét QR lại.");
    if (this.currentQrId) {
      const current = this.qrAttempts.get(this.currentQrId);
      if (current && (current.status === "waiting" || current.status === "scanned")) {
        return { id: current.id };
      }
    }

    this.stopListener();

    const id = randomUUID();
    const attempt: QrAttempt = {
      id,
      status: "waiting",
      qrDataUrl: null,
      scannedName: null,
      error: null,
      createdAt: Date.now(),
    };
    this.qrAttempts.set(id, attempt);
    this.currentQrId = id;
    void this.runQrLogin(attempt);
    return { id };
  }

  qrStatus(id: string): ZaloPersonalQrStatus | null {
    const attempt = this.qrAttempts.get(id);
    if (!attempt) return null;
    return {
      id: attempt.id,
      status: attempt.status,
      qrDataUrl: attempt.qrDataUrl,
      scannedName: attempt.scannedName,
      error: attempt.error,
      account: attempt.status === "success" ? this.account : null,
    };
  }

  async logout(): Promise<void> {
    for (const attempt of this.qrAttempts.values()) attempt.abort?.();
    this.currentQrId = null;
    this.stopListener();
    this.api = null;
    this.mutualGroupCache.clear();
    this.account = null;
    this.credentials = null;
    this.lastError = null;
    await this.deps.onSecretChanged?.("{}");
  }

  /** Danh bạ tối giản cho admin chọn đúng người/nhóm khi kiểm tra kênh. */
  async listTargets(): Promise<ZaloPersonalTarget[]> {
    if (!this.api) throw new Error("Zalo Personal chưa đăng nhập");
    const targets: ZaloPersonalTarget[] = [];
    const friends = await this.api.getAllFriends();
    let aliases: Map<string, string> | undefined;
    try {
      aliases = await loadZaloContactAliases(this.api);
    } catch {
      logger.warn("zalo.alias_sync_failed: giữ tên danh bạ đã lưu");
    }
    for (const friend of friends) {
      if (!friend.userId) continue;
      targets.push({
        id: String(friend.userId),
        type: "direct",
        name: friend.zaloName || friend.displayName || String(friend.userId),
        ...(aliases ? { contactAlias: aliases.get(String(friend.userId)) ?? "" } : {}),
        ...(friend.avatar ? { avatar: friend.avatar } : {}),
        ...(friend.phoneNumber ? { phone: friend.phoneNumber } : {}),
      });
    }

    // Zalo also permits a personal alias for a person who is not a friend.
    // Include them in sync so an existing Inbox conversation can display its alias.
    if (aliases) {
      const friendIds = new Set(friends.map((friend) => String(friend.userId)));
      for (const [id, alias] of aliases) {
        if (!id || !alias || friendIds.has(id)) continue;
        targets.push({ id, type: "direct", name: "", contactAlias: alias, isContact: false });
      }
    }

    const groups = await this.api.getAllGroups();
    const groupIds = Object.keys(groups.gridVerMap ?? {});
    for (let i = 0; i < groupIds.length; i += 10) {
      const batch = groupIds.slice(i, i + 10);
      const detail = await this.api.getGroupInfo(batch);
      for (const id of batch) {
        const group = detail.gridInfoMap[id];
        if (group?.name) this.groupNames.set(id, group.name);
        targets.push({
          id,
          type: "group",
          name: group?.name || id,
          ...(group?.avt ? { avatar: group.avt } : {}),
          ...(group?.totalMember !== undefined ? { memberCount: group.totalMember } : {}),
        });
      }
    }
    return targets.sort((a, b) => (a.contactAlias || a.name).localeCompare(b.contactAlias || b.name, "vi"));
  }

  /** Zalo trả nhóm chung theo UID riêng; getGroupInfo không cấp danh sách thành viên trên tài khoản này. */
  async mutualGroups(userId: string): Promise<{ groups: { id: string; name: string }[]; incomplete: boolean }> {
    if (!this.api) throw new ZaloNotConnectedError();
    const cached = this.mutualGroupCache.get(userId);
    if (cached && cached.expiresAt > Date.now()) return { groups: cached.groups, incomplete: false };
    let load = this.mutualGroupLoads.get(userId);
    if (!load) {
      const api = this.api;
      load = (async () => {
        const related = await api.getRelatedFriendGroup(userId);
        const ids = [...new Set(related.groupRelateds?.[userId] ?? [])];
        const groups: { id: string; name: string }[] = [];
        for (let i = 0; i < ids.length; i += 10) {
          const batch = ids.slice(i, i + 10);
          const detail = await api.getGroupInfo(batch);
          for (const id of batch) {
            const name = detail.gridInfoMap[id]?.name || this.groupNames.get(id) || id;
            if (name !== id) this.groupNames.set(id, name);
            groups.push({ id, name });
          }
        }
        groups.sort((a, b) => a.name.localeCompare(b.name, "vi"));
        if (this.api === api) this.mutualGroupCache.set(userId, { expiresAt: Date.now() + 2 * 60_000, groups });
        return groups;
      })().finally(() => { this.mutualGroupLoads.delete(userId); });
      this.mutualGroupLoads.set(userId, load);
    }
    const groups = await load;
    if (!this.api) throw new ZaloNotConnectedError();
    return { groups, incomplete: false };
  }

  /** Đã đăng nhập Zalo và sẵn sàng gửi. */
  isConnected(): boolean {
    return this.api !== null;
  }

  accountInfo(): ZaloPersonalAccount | null {
    return this.account;
  }

  /**
   * Đồng bộ danh bạ (bạn bè + nhóm) rồi báo server lưu DB (onContactsSynced).
   * Gọi trùng khi đang chạy → dùng chung lượt đang chạy.
   */
  syncContacts(): Promise<{ friends: number; groups: number }> {
    if (!this.api) return Promise.reject(new ZaloNotConnectedError());
    if (this.contactSync) return this.contactSync;
    this.contactSync = (async () => {
      try {
        const targets = await this.listTargets();
        const items: ChannelContact[] = targets.map((t) => ({
          id: t.id,
          type: t.type,
          name: t.name,
          ...(t.contactAlias !== undefined ? { contactAlias: t.contactAlias } : {}),
          ...(t.isContact !== undefined ? { isContact: t.isContact } : {}),
          ...(t.avatar ? { avatar: t.avatar } : {}),
          ...(t.phone ? { phone: t.phone } : {}),
          ...(t.memberCount !== undefined ? { memberCount: t.memberCount } : {}),
        }));
        await this.deps.onContactsSynced?.(items);
        const groups = items.filter((i) => i.type === "group").length;
        const friends = items.filter((i) => i.type === "direct" && i.isContact !== false).length;
        logger.info(`zalo.contacts_synced: channel "${this.name}" ${friends} bạn bè, ${items.length - friends - groups} tên cá nhân hóa khác, ${groups} nhóm`);
        return { friends, groups };
      } finally {
        this.contactSync = null;
      }
    })();
    return this.contactSync;
  }

  /** Tra người dùng Zalo theo SĐT; không tìm thấy (hoặc chặn tìm kiếm) → null. */
  async findUserByPhone(phone: string): Promise<{ uid: string; name: string; avatar: string } | null> {
    if (!this.api) throw new ZaloNotConnectedError();
    try {
      const user = await this.api.findUser(phone);
      if (!user?.uid) return null;
      return {
        uid: String(user.uid),
        name: user.display_name || user.zalo_name || String(user.uid),
        avatar: user.avatar || "",
      };
    } catch (error) {
      const msg = errorMessage(error).toLowerCase();
      if (/not found|không tìm|khong tim|216|-?1\b/.test(msg)) return null;
      throw error;
    }
  }

  /** Tìm người trước khi gửi lời mời; kiểm tra cả trạng thái để tránh gửi lại hoặc nhận lời mời ngoài ý muốn. */
  async findFriendCandidate(value: string, by: "phone" | "username"): Promise<ZaloFriendCandidate | null> {
    if (!this.api) throw new ZaloNotConnectedError();
    let user;
    try {
      user = by === "phone" ? await this.api.findUser(value) : await this.api.findUserByUsername(value);
    } catch (error) {
      const msg = errorMessage(error).toLowerCase();
      if (/not found|không tìm|khong tim|216|-?1\b/.test(msg)) return null;
      throw error;
    }
    if (!user?.uid) return null;
    const uid = String(user.uid);
    const status = await this.api.getFriendRequestStatus(uid);
    return {
      uid,
      name: user.display_name || user.zalo_name || uid,
      avatar: user.avatar || "",
      relationship: Number(status.is_friend) > 0 ? "friend"
        : Number(status.is_requested) > 0 || Number(status.is_requesting) > 0 ? "pending" : "none",
    };
  }

  /** Chỉ gọi từ thao tác người dùng trong Inbox; không gửi tin chat và không mở pairing/AI. */
  async sendFriendRequest(uid: string, message: string): Promise<void> {
    if (!this.api) throw new ZaloNotConnectedError();
    const status = await this.api.getFriendRequestStatus(uid);
    if (Number(status.is_friend) > 0) throw new Error("Tài khoản này đã là bạn bè");
    if (Number(status.is_requested) > 0 || Number(status.is_requesting) > 0) {
      throw new Error("Đã có lời mời kết bạn đang chờ giữa hai tài khoản");
    }
    await this.api.sendFriendRequest(message, uid);
  }

  /**
   * Gửi có chủ đích từ người trực (Inbox web), ứng dụng AI qua MCP, hoặc REST —
   * KHÔNG qua cổng "thread demo" (cổng đó chỉ dành cho agent tự trả lời).
   * Trả msgId của các tin đã gửi.
   */
  async sendManual(input: {
    threadId: string;
    peerKind: "direct" | "group";
    text?: string;
    filePaths?: string[];
    source: ZaloSendSource;
    webUserId?: string;
    /** Tên người/nhóm nhận (nếu biết) — để hội thoại mới trong Inbox có tên. */
    threadName?: string;
    quote?: { msgId: string; cliMsgId: string; uidFrom: string; ts: number; msgType: string; content: string | Record<string, unknown>; propertyExt: string; ttl: number };
  }): Promise<string[]> {
    if (!this.api) throw new ZaloNotConnectedError();
    const type = input.peerKind === "group" ? ThreadType.Group : ThreadType.User;
    const ids: string[] = [];
    this.pendingThreadName = input.threadName ?? "";
    try {
      if (input.text?.trim()) {
        ids.push(...(await this.sendText(input.threadId, type, input.text, input.source, input.webUserId, input.quote as SendMessageQuote | undefined)));
      }
      if (input.filePaths?.length) {
        ids.push(
          ...(await this.sendFiles(input.threadId, type, input.filePaths, input.source, input.webUserId, true)),
        );
      }
    } finally {
      this.pendingThreadName = "";
    }
    return ids;
  }

  async changeMessageState(input: {
    threadId: string;
    peerKind: "direct" | "group";
    msgId: string;
    cliMsgId: string;
    action: "recalled" | "deleted";
  }): Promise<void> {
    if (!this.api) throw new ZaloNotConnectedError();
    if (!input.msgId || !input.cliMsgId) throw new Error("Tin này thiếu mã Zalo để thu hồi/xóa");
    const type = input.peerKind === "group" ? ThreadType.Group : ThreadType.User;
    if (input.action === "recalled") {
      await this.api.undo({ msgId: input.msgId, cliMsgId: input.cliMsgId }, input.threadId, type);
    } else {
      await this.api.deleteMessage({
        data: { msgId: input.msgId, cliMsgId: input.cliMsgId, uidFrom: this.account?.id ?? "" },
        threadId: input.threadId, type,
      }, true);
    }
  }

  setAutoReaction(v: "heart" | "like" | null): void {
    this.autoReaction = v;
    if (!v) {
      for (const t of this.autoReactTimers.values()) clearTimeout(t);
      this.autoReactTimers.clear();
    }
  }

  getAutoReaction(): "heart" | "like" | null {
    return this.autoReaction;
  }

  /**
   * Thả (hoặc gỡ, reaction = "none") cảm xúc vào 1 tin. Chạy qua hàng đợi toàn
   * kênh ~1 lần/giây. Thành công → báo onReaction để Inbox lưu + hiện ngay.
   */
  async react(input: {
    threadId: string;
    peerKind: "direct" | "group";
    msgId: string;
    cliMsgId: string;
    reaction: ZaloReactionKey;
    source: "web" | "auto" | "mcp";
    webUserId?: string;
  }): Promise<void> {
    if (!this.api) throw new ZaloNotConnectedError();
    if (!input.msgId || !input.cliMsgId) throw new Error("Tin này thiếu mã để thả cảm xúc (tin lưu trước bản 1.5.0)");
    const run = async () => {
      const wait = this.lastReactAt + 1_000 - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastReactAt = Date.now();
      if (!this.api) throw new ZaloNotConnectedError();
      await this.api.addReaction(ZALO_REACTIONS[input.reaction] as never, {
        data: { msgId: input.msgId, cliMsgId: input.cliMsgId },
        threadId: input.threadId,
        type: input.peerKind === "group" ? ThreadType.Group : ThreadType.User,
      });
    };
    const job = this.reactChain.then(run, run);
    this.reactChain = job.catch(() => {});
    await job;
    this.deps.onReaction?.({
      threadId: input.threadId,
      peerKind: input.peerKind,
      targetMsgId: input.msgId,
      reactorId: this.account?.id ?? "",
      reactorName: this.account?.name ?? "",
      icon: ZALO_REACTIONS[input.reaction],
      source: input.source,
      ...(input.webUserId ? { webUserId: input.webUserId } : {}),
      at: new Date(),
    });
  }

  /** Khách nhắn (cá nhân + nhóm) → sau 1–4 giây thả cảm xúc vào tin CUỐI của đợt nhắn. */
  private cancelAutoReaction(peerKind: "direct" | "group", threadId: string): void {
    const key = `${peerKind}:${threadId}`;
    const timer = this.autoReactTimers.get(key);
    if (timer) clearTimeout(timer);
    this.autoReactTimers.delete(key);
  }

  private scheduleAutoReaction(message: Message, peerKind: "direct" | "group", threadId: string): void {
    const icon = this.autoReaction;
    if (!icon || !this.api) return;
    const msgId = String(message.data.msgId ?? "");
    const cliMsgId = String((message.data as { cliMsgId?: unknown }).cliMsgId ?? "");
    if (!msgId || !cliMsgId) return;
    const key = `${peerKind}:${threadId}`;
    const prev = this.autoReactTimers.get(key);
    if (prev) clearTimeout(prev);
    const delay = 1_000 + Math.floor(Math.random() * 3_000);
    const timer = setTimeout(() => {
      this.autoReactTimers.delete(key);
      if (this.autoReaction !== icon) return;
      void this.react({ threadId, peerKind, msgId, cliMsgId, reaction: icon, source: "auto" }).catch((error) =>
        logger.warn(`zalo.auto_reaction_fail: ${peerKind} ${threadId} — ${errorMessage(error)}`),
      );
    }, delay);
    timer.unref?.();
    this.autoReactTimers.set(key, timer);
  }

  /** Tên nhóm (cache; tra Zalo nếu chưa có). Lỗi → "". */
  async lookupGroupName(threadId: string): Promise<string> {
    const cached = this.groupNames.get(threadId);
    if (cached) return cached;
    if (!this.api) return "";
    try {
      const detail = await this.api.getGroupInfo([threadId]);
      const name = detail.gridInfoMap[threadId]?.name ?? "";
      if (name) this.groupNames.set(threadId, name);
      return name;
    } catch {
      return "";
    }
  }

  /** Tìm UID Zalo theo số điện thoại (cho admin thêm thread demo/gửi tin test). */
  async resolvePhone(phone: string): Promise<{ uid: string; name: string }> {
    if (!this.api) throw new Error("Zalo Personal chưa đăng nhập");
    const user = await this.api.findUser(phone);
    if (!user?.uid) throw new Error(`Không tìm thấy tài khoản Zalo với số ${phone}`);
    return {
      uid: String(user.uid),
      name: user.display_name || user.zalo_name || String(user.uid),
    };
  }

  /** Gửi tin kiểm tra có chủ đích từ admin — vẫn bị chặn ngoài thread demo. */
  async sendTestMessage(
    threadId: string,
    peerKind: "direct" | "group",
    text: string,
  ): Promise<void> {
    this.assertThreadAllowed(`${peerKind}:${threadId}`);
    await this.sendText(
      threadId,
      peerKind === "group" ? ThreadType.Group : ThreadType.User,
      text,
    );
  }

  private async runQrLogin(attempt: QrAttempt): Promise<void> {
    let credentials: Credentials | null = null;
    let expired = 0;
    let declined = 0;
    try {
      const api = await this.newZalo().loginQR({}, (event: LoginQRCallbackEvent) => {
        if (!this.running) {
          event.actions?.abort();
          return;
        }
        switch (event.type) {
          case LoginQRCallbackEventType.QRCodeGenerated:
            attempt.status = "waiting";
            attempt.qrDataUrl = `data:image/png;base64,${event.data.image}`;
            attempt.abort = event.actions.abort;
            break;
          case LoginQRCallbackEventType.QRCodeExpired:
            expired++;
            if (expired > QR_MAX_EXPIRED_RETRIES) {
              attempt.status = "failed";
              attempt.error = "Mã QR hết hạn nhiều lần. Hãy tạo mã mới.";
              event.actions.abort();
            } else {
              attempt.status = "waiting";
              attempt.qrDataUrl = null;
              event.actions.retry();
            }
            break;
          case LoginQRCallbackEventType.QRCodeScanned:
            attempt.status = "scanned";
            attempt.scannedName = event.data.display_name;
            break;
          case LoginQRCallbackEventType.QRCodeDeclined:
            declined++;
            if (declined > QR_MAX_DECLINED_RETRIES) {
              attempt.status = "failed";
              attempt.error = "Đăng nhập bị từ chối nhiều lần. Hãy tạo mã mới.";
              event.actions.abort();
            } else {
              attempt.status = "waiting";
              attempt.qrDataUrl = null;
              event.actions.retry();
            }
            break;
          case LoginQRCallbackEventType.GotLoginInfo:
            credentials = event.data;
            break;
        }
      });

      if (!this.running) {
        api.listener.stop();
        return;
      }
      if (!credentials) throw new Error("ZCA không trả credentials để lưu phiên đăng nhập");
      await this.deps.onSecretChanged?.(JSON.stringify(credentials));
      this.credentials = credentials;
      await this.activate(api);
      attempt.status = "success";
      attempt.qrDataUrl = null;
      attempt.error = null;
      this.lastError = null;
    } catch (error) {
      if (!this.running) {
        attempt.status = "failed";
        attempt.error = "Phiên QR đã được hủy";
        return;
      }
      if (attempt.status !== "failed") {
        attempt.status = "failed";
        attempt.error = errorMessage(error);
      }
      this.lastError = `Đăng nhập Zalo thất bại: ${attempt.error}`;
      this.deps.onError?.(new Error(this.lastError));
    } finally {
      attempt.abort = undefined;
      if (this.currentQrId === attempt.id) this.currentQrId = null;
      setTimeout(() => this.qrAttempts.delete(attempt.id), 10 * 60_000).unref();
    }
  }

  private async activate(api: API): Promise<void> {
    const epoch = this.listenerEpoch;
    api.custom("penaiDecodeSendResponse", async ({ utils, props }: { utils: { resolve: (response: Response) => Promise<unknown> }; props: Response }) => utils.resolve(props));
    this.decodeSendResponse = (response) => (api as unknown as { penaiDecodeSendResponse: (r: Response) => Promise<{ msgId?: string | number }> }).penaiDecodeSendResponse(response);
    const info = await api.fetchAccountInfo();
    if (!this.running || epoch !== this.listenerEpoch) {
      api.listener.stop();
      throw new Error("Phiên Zalo đã được dừng hoặc thay thế");
    }
    const profile = info.profile;
    this.stopListener();
    this.api = api;
    this.mutualGroupCache.clear();
    this.account = {
      id: String(profile.userId),
      name: profile.displayName || profile.zaloName || String(profile.userId),
      ...(profile.avatar ? { avatar: profile.avatar } : {}),
      ...(profile.phoneNumber ? { phone: profile.phoneNumber } : {}),
    };
    this.lastError = null;
    this.attachListener(api);
    // Inbox: kéo danh bạ (bạn bè + nhóm) về DB một lần sau mỗi lần đăng nhập/khôi phục phiên.
    if (this.deps.onContactsSynced) {
      setTimeout(() => {
        if (this.api !== api) return;
        this.syncContacts().then(() => this.importGroupHistory(api)).catch((error) =>
          logger.warn(`zalo.contacts_sync_fail: ${errorMessage(error)}`),
        );
      }, 5_000).unref?.();
    }
  }

  private attachListener(api: API): void {
    const epoch = ++this.listenerEpoch;
    const current = () => this.running && this.api === api && epoch === this.listenerEpoch;
    api.listener.on("message", (message) => {
      if (!current()) return;
      this.reconnectAttempts = 0;
      this.runner.run(() => this.handleMessage(message));
    });
    api.listener.on("undo", (undo) => {
      if (!current()) return;
      const chatKey = `${undo.isGroup ? "group" : "direct"}:${undo.threadId}`;
      const pending = this.handleUndo(undo).catch((error) =>
        logger.warn(`zalo.undo_event_fail: ${errorMessage(error)}`));
      this.undoPending.set(chatKey, pending);
      void pending.finally(() => {
        if (this.undoPending.get(chatKey) === pending) this.undoPending.delete(chatKey);
      });
    });
    api.listener.on("reaction", (reaction) => {
      if (!current()) return;
      try {
        const data = reaction.data;
        const target = data.content?.rMsg?.[0];
        if (!target?.gMsgID) return;
        this.deps.onReaction?.({
          threadId: String(reaction.threadId),
          peerKind: reaction.isGroup ? "group" : "direct",
          targetMsgId: String(target.gMsgID),
          reactorId: reaction.isSelf ? (this.account?.id ?? String(data.uidFrom)) : String(data.uidFrom),
          reactorName: reaction.isSelf ? (this.account?.name ?? "") : (data.dName ?? ""),
          icon: String(data.content.rIcon ?? ""),
          source: reaction.isSelf ? "app" : "zalo",
          at: Number(data.ts) > 0 ? new Date(Number(data.ts)) : new Date(),
        });
      } catch (error) {
        logger.warn(`zalo.reaction_event_fail: ${errorMessage(error)}`);
      }
    });
    api.listener.on("connected", () => {
      if (!current()) return;
      logger.info(`zalo.listener_connected: channel ${this.id}`);
    });
    api.listener.on("cipher_key", () => {
      if (!current()) return;
      this.listening = true;
      this.lastError = null;
      logger.info(`zalo.listener_ready: channel ${this.id}`);
    });
    api.listener.on("error", (error) => {
      if (!current()) return;
      this.lastError = `Listener Zalo lỗi: ${errorMessage(error)}`;
      this.deps.onError?.(new Error(this.lastError));
    });
    api.listener.on("disconnected", (code) => {
      if (!current()) return;
      this.listening = false;
      logger.warn(`zalo.listener_disconnected: channel ${this.id}, code=${code}`);
    });
    api.listener.on("closed", (code) => {
      if (!current()) return;
      this.listening = false;
      logger.warn(`zalo.listener_closed: channel ${this.id}, code=${code}`);
      this.scheduleReconnect(`socket đóng, code=${code}`);
    });
    // Own one retry loop; zca-js' retries otherwise leave stale timers on replaced sessions.
    api.listener.start({ retryOnClose: false });
    const socket = zaloListenerSocket(api.listener);
    if (!socket) throw new Error("Không đọc được socket zca-js để kiểm tra luồng nhận");
    this.listenerMonitor = monitorZaloListener(socket, () => this.listening, (reason) => {
      if (current()) this.scheduleReconnect(reason);
    });
  }

  private async importGroupHistory(api: API): Promise<void> {
    const configured = this.deps.config["inbox_history_groups"];
    const groups = new Set(Array.isArray(configured)
      ? configured.filter((id): id is string => typeof id === "string" && /^\d{1,30}$/.test(id)) : []);
    if (!groups.size || !this.deps.onHistory) return;
    const configuredCount = Number(this.deps.config["inbox_history_count"] ?? 500);
    const count = Number.isInteger(configuredCount) ? Math.max(1, Math.min(1000, configuredCount)) : 500;
    let imported = 0;
    for (const groupId of groups) {
      if (this.api !== api) return;
      let response: Awaited<ReturnType<API["getGroupChatHistory"]>>;
      try { response = await api.getGroupChatHistory(groupId, count); }
      catch (error) {
        logger.warn(`zalo.history_fail: channel ${this.id}, group ${groupId}: ${errorMessage(error)}`);
        continue;
      }
      const messages = response.groupMsgs;
      if (this.api !== api) return;
      messages.sort((a, b) => Number(a.data.ts) - Number(b.data.ts));
      for (const message of messages) {
        if (this.api !== api) return;
        const threadId = String(message.threadId), msgId = String(message.data.msgId ?? "");
        if (threadId !== groupId || !msgId || isZaloCallSignal(message.data.content, String(message.data.msgType ?? ""))) continue;
        if (await this.deps.hasHistoryMessage?.(threadId, msgId)) continue;
        const senderId = String(message.data.uidFrom || threadId);
        await this.logListenerMessage(message, "group", threadId, senderId,
          message.data.dName || (message.isSelf ? (this.account?.name ?? senderId) : senderId), true);
        imported++;
      }
      logger.info(`zalo.history_group: channel ${this.id}, group ${groupId}, received ${messages.length}, archived ${imported}, more ${response.more}`);
    }
    logger.info(`zalo.history_done: channel ${this.id}, archived ${imported}`);
  }

  private stopListener(): void {
    ++this.listenerEpoch;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.listenerMonitor?.();
    this.listenerMonitor = null;
    this.loginAbort?.abort();
    this.loginAbort = null;
    if (this.api) {
      const socket = zaloListenerSocket(this.api.listener);
      try {
        this.api.listener.stop();
        socket?.terminate();
      } catch {
        // Listener đã đóng thì không cần làm thêm.
      }
    }
    this.listening = false;
  }

  private async handleMessage(message: Message): Promise<void> {
    if (!this.api) return;
    const replyApi = this.api;
    const replyDueAt = Date.now() + this.aiReplyDelayMs;
    const waitForAiReply = async (): Promise<boolean> => {
      const remaining = replyDueAt - Date.now();
      if (remaining > 0) await new Promise<void>((resolve) => setTimeout(resolve, remaining));
      return this.api === replyApi;
    };
    if (isZaloCallSignal(message.data.content, String(message.data.msgType ?? ""))) return;
    const msgId = String(message.data.msgId ?? "");
    if (msgId && this.seenMessageIds.has(msgId)) return;
    if (msgId) {
      this.seenMessageIds.add(msgId);
      setTimeout(() => this.seenMessageIds.delete(msgId), 5 * 60_000).unref();
    }

    const peerKind = message.type === ThreadType.Group ? "group" : "direct";
    const threadId = String(message.threadId);
    const chatKey = `${peerKind}:${threadId}`;
    const photoEditOnlyGroup = peerKind === "group" && this.deps.config["auto_edit_photo_group"] === chatKey;
    await this.undoPending.get(chatKey);
    const senderId = String(message.data.uidFrom || message.threadId);
    const senderName =
      message.data.dName || (message.isSelf ? (this.account?.name ?? senderId) : senderId);
    const rawContent = message.data.content;
    const rawContentType = rawContent && typeof rawContent === "object"
      ? String((rawContent as Record<string, unknown>).type ?? "") : "";
    const mediaKind = zaloMediaKind(String(message.data.msgType ?? ""), rawContentType);
    let photoMessage = mediaKind === "photo" || mediaKind === "sticker";
    let text = typeof message.data.content === "string" ? message.data.content : "";
    if (!text && photoMessage && rawContent && typeof rawContent === "object") {
      const content = rawContent as Record<string, unknown>;
      const caption = content.description || content.title;
      if (typeof caption === "string" && !/\.(png|jpe?g|webp|gif)$/i.test(caption)) text = caption;
    }

    // Lệnh từ điện thoại đã được Zalo gửi ra trước khi adapter nhận được.
    // Thu hồi ngay khi có đủ mã; chỉ sau khi thu hồi thành công mới giao AI làm.
    const messageAt = Number(message.data.ts);
    const freshSelfCommand = Number.isFinite(messageAt) && messageAt > 1_000_000_000_000 &&
      Date.now() - messageAt >= -30_000 && Date.now() - messageAt <= 120_000;
    const groupDelegation = peerKind === "group" && !photoMessage && /^[-/]ld$/i.test(text.trim());
    if (message.isSelf && (peerKind === "direct" || groupDelegation) && freshSelfCommand && !this.sentMsgIds.has(msgId) &&
        this.deps.onSelfCommand && /^(?:[-/]ld|-(?:lb|cn|xhd|xuat))$/i.test(text.trim())) {
      const cliMsgId = String((message.data as { cliMsgId?: unknown }).cliMsgId ?? "");
      if (this.api && msgId && cliMsgId) {
        try {
          await this.api.undo({ msgId, cliMsgId }, threadId, groupDelegation ? ThreadType.Group : ThreadType.User);
          try {
            await this.deps.onSelfCommand(threadId, text.trim().toLowerCase().replace(/^\//, "-") as "-ld" | "-lb" | "-cn" | "-xhd" | "-xuat", peerKind, messageAt);
          } catch (error) {
            logger.warn(`zalo.staff_command_delegate_fail: ${errorMessage(error)}`);
          }
          return;
        } catch (error) {
          logger.warn(`zalo.staff_command_recall_fail: ${errorMessage(error)}`);
        }
      } else {
        logger.warn(`zalo.staff_command_no_recall_id: channel ${this.id}, thread ${threadId}`);
      }
    }

    // Inbox: ghi MỌI tin (kể cả thread chưa cho agent trả lời). Tin do PenAI
    // tự gửi (agent/web/MCP) đã ghi lúc gửi → bỏ qua bản dội lại.
    await this.logListenerMessage(message, peerKind, threadId, senderId, senderName);
    if (groupDelegation && this.deps.onSelfCommand) return; // Chỉ lệnh của chủ tài khoản đã thu hồi mới được chạy.
    if (!message.isSelf) {
      if (photoEditOnlyGroup || (photoMessage && !text.trim())) this.cancelAutoReaction(peerKind, threadId);
      else this.scheduleAutoReaction(message, peerKind, threadId);
    }

    // Chế độ an toàn: LUÔN ghi nhận ai/nhóm nào nhắn tới (metadata, không lưu
    // nội dung), rồi im lặng bỏ qua mọi thread chưa được chỉ định làm demo —
    // không typing, không chạy agent, không trả lời.
    // Tin do CHÍNH tài khoản gửi trong group cũng được ghi nhận — đây là cách
    // tự nhiên nhất để chủ tài khoản đăng ký nhóm demo (nhắn 1 tin rồi vào
    // dashboard bấm «Chỉ định demo»). DM tự gửi thì bỏ qua để không ghi nhầm
    // thread người nhận dưới tên người gửi.
    if (peerKind === "group" || !message.isSelf) {
      this.recordObservation(chatKey, threadId, peerKind, senderId, senderName);
    }
    if (message.isSelf) return;
    if (!this.isThreadEnabled(chatKey) &&
        !(peerKind === "direct" && this.deps.allowDirectMessage &&
          await this.deps.allowDirectMessage(threadId).catch(() => false))) return;

    // Trong thread demo, KHÔNG chặn theo mention ở adapter nữa: runtime cần
    // thấy mọi tin (bộ điều phối quy trình đọc phản hồi trong nhóm). Cờ
    // `mentioned` cho biết tin có @mention/reply/lệnh nhắm vào bot; runtime
    // gate agent theo config require_mention.
    const mentioned =
      peerKind !== "group" ||
      shouldHandleZaloGroup(message.data, this.account?.id ?? "", true);

    const media = await this.collectMedia(
      message.data.content,
      String(message.data.msgType ?? ""),
      photoEditOnlyGroup,
    );
    if (!photoMessage && media.some((item) => item.kind === "photo" ||
      (item.kind === "document" && /\.(png|jpe?g|gif|webp)$/i.test(item.name ?? "")))) {
      photoMessage = true;
    }
    if (!text && photoMessage && rawContent && typeof rawContent === "object") {
      const content = rawContent as Record<string, unknown>;
      const caption = content.description || content.title;
      if (typeof caption === "string" && !/\.(png|jpe?g|webp|gif)$/i.test(caption)) text = caption;
    }
    const silentPhoto = photoMessage && !text.trim();
    if (silentPhoto || photoEditOnlyGroup) this.cancelAutoReaction(peerKind, threadId);
    if (photoMessage && !media.some((m) => m.kind === "photo")) {
      media.push({ kind: "photo", note: "[Người dùng gửi ảnh nhưng không tải được]" });
    }
    const quote = message.data.quote;
    const quotedMsgId = quote?.globalMsgId != null ? String(quote.globalMsgId) : "";
    const quoted = quotedMsgId
      ? { msgId: quotedMsgId, kind: Number(quote?.cliMsgType) === 32 ? "photo" as const : "other" as const,
          ...(quote?.cliMsgId != null ? { cliMsgId: String(quote.cliMsgId) } : {}) }
      : undefined;
    if (!text.trim() && media.length === 0) return;
    const threadType = message.type;
    const blockReplies = new Map<string, Promise<boolean>>();
    const replyKey = (value: string) => value.trim().replace(/\s+/g, " ");

    const hooks = {
      onStatus: (status: string) => {
        if (silentPhoto || photoEditOnlyGroup) return;
        if (status === "queued" || status === "thinking") {
          void this.api?.sendTypingEvent(threadId, threadType).catch(() => {});
        }
      },
      onBlockReply: (blockText: string) => {
        if (silentPhoto || photoEditOnlyGroup) return;
        const key = replyKey(blockText);
        if (!key) return;
        if (blockReplies.has(key)) return blockReplies.get(key);
        const sent = waitForAiReply()
          .then((ready) => ready ? this.sendText(threadId, threadType, blockText).then(() => true) : false)
          .catch((error) => {
            this.deps.onError?.(error as Error);
            return false;
          });
        blockReplies.set(key, sent);
        return sent;
      },
    };

    try {
      const result = await this.deps.onInbound(
        {
          channelId: this.id,
          channelKind: this.kind,
          chatKey,
          senderId,
          senderName: message.data.dName || senderId,
          text,
          ...(msgId ? { messageId: msgId } : {}),
          sentAt: Number(message.data.ts) > 0 ? new Date(Number(message.data.ts)) : new Date(),
          peerKind,
          mentioned,
          ...(media.length ? { media } : {}),
          ...(quoted ? { quoted } : {}),
        },
        hooks,
      );
      if (photoEditOnlyGroup && (result.kind !== "reply" || (!result.media?.length && !result.text.trim()))) return;
      if (silentPhoto && result.kind !== "reply") return;
      if (result.kind === "pairing") {
        // Ngoại lệ Zalo cá nhân: người chưa duyệt pairing thì IM LẶNG — không
        // gửi mã pair (tài khoản thật không tự nhắn cho người lạ). Mã vẫn được
        // cấp trong DB, admin duyệt qua Dashboard → Channels như bình thường.
        logger.info(
          `zalo.pairing_silent: ${chatKey} chưa duyệt — đã cấp mã chờ admin, không nhắn lại`,
        );
      } else if (result.kind === "reply") {
        if (!(await waitForAiReply())) return;
        if (result.text.trim()) {
          const prior = blockReplies.get(replyKey(result.text));
          if (!prior || !(await prior)) await this.sendText(threadId, threadType, result.text);
        }
        if (result.media?.length) {
          const sent = await this.sendFiles(threadId, threadType, result.media);
          if (photoEditOnlyGroup && Array.isArray(sent) && sent.length < result.media.length) {
            await this.sendText(threadId, threadType,
              "⚠️ Ảnh đã chỉnh xong nhưng Zalo chưa xác nhận gửi đủ ảnh. Anh/chị báo nhân viên kiểm tra trước khi gửi lại.")
              .catch((error) => this.deps.onError?.(error as Error));
          }
        }
      }
    } catch (error) {
      this.deps.onError?.(error as Error);
      if (photoEditOnlyGroup) {
        await this.sendText(threadId, threadType,
          "⚠️ Xử lý ảnh bị gián đoạn. Anh/chị vui lòng báo nhân viên kiểm tra.").catch(() => {});
        return;
      }
      if (silentPhoto) return;
      await this.sendText(
        threadId,
        threadType,
        "⚠️ Có lỗi khi xử lý tin nhắn. Vui lòng thử lại.",
      ).catch(() => {});
    }
  }

  private async handleUndo(undo: Undo): Promise<void> {
    const targetMsgId = String(undo.data.content?.globalMsgId ?? "");
    if (!targetMsgId || targetMsgId === "0") return;
    const recalled = await this.deps.onMessageUndo?.({
      threadId: String(undo.threadId),
      peerKind: undo.isGroup ? "group" : "direct",
      targetMsgId,
      isSelf: undo.isSelf,
    });
    if (recalled) logger.info(`zalo.agent_recalled: channel ${this.id}, thread ${undo.threadId}`);
  }

  private async logListenerMessage(
    message: Message,
    peerKind: "direct" | "group",
    threadId: string,
    senderId: string,
    senderName: string,
    history = false,
  ): Promise<void> {
    if (history ? !this.deps.onHistory : !this.deps.onMessageLog) return;
    const msgId = String(message.data.msgId ?? "");
    if (!history && message.isSelf && msgId) {
      if (!this.sentMsgIds.has(msgId)) await new Promise((r) => setTimeout(r, 1_500));
      if (this.sentMsgIds.has(msgId)) {
        this.sentMsgIds.delete(msgId);
        // Tin đã ghi lúc gửi nhưng thiếu cliMsgId (kết quả gửi không có) → bổ sung để thả cảm xúc được.
        const cli = (message.data as { cliMsgId?: unknown }).cliMsgId;
        if (cli != null && String(cli) !== "") this.deps.onMessageCliId?.(msgId, String(cli));
        const quoteSource = this.quoteSourceOf(message);
        if (quoteSource) this.deps.onMessageQuoteSource?.(msgId, quoteSource);
        return;
      }
    }
    try {
      const described = describeZaloContent(message.data.content, String(message.data.msgType ?? ""));
      // CDN links expire. Keep photos, videos and documents from customers and
      // from staff's phone in this workspace while the link is still valid.
      if (["file", "photo", "video"].includes(described.contentType) && described.media?.url && this.deps.saveInboxFile) {
        try {
          const url = trustedZaloMediaUrl(described.media.url);
          if (url && (!described.media.size || described.media.size <= INBOX_FILE_MAX_BYTES)) {
            // CDN can expose a valid URL before the upload body is available.
            // Retry only empty responses; retain redirect and size checks on every try.
            for (let attempt = 0; attempt < 3; attempt++) {
            let current = url;
            let response: Response | undefined;
            for (let redirect = 0; redirect < 4; redirect++) {
              response = await fetch(current, {
                redirect: "manual",
                signal: AbortSignal.timeout(30_000),
                headers: { "user-agent": "Mozilla/5.0 (PenAI Zalo bridge)" },
              });
              if (![301, 302, 303, 307, 308].includes(response.status)) break;
              const next = response.headers.get("location");
              const safe = next ? trustedZaloMediaUrl(new URL(next, current).href) : null;
              if (!safe) throw new Error("redirect ngoài CDN Zalo");
              await response.body?.cancel();
              current = safe;
            }
            if (!response?.ok) throw new Error(`HTTP ${response?.status ?? "?"}`);
            const declared = Number(response.headers.get("content-length") || 0);
            if (declared > INBOX_FILE_MAX_BYTES) throw new Error("file vượt 50 MB");
            const chunks: Buffer[] = [];
            let total = 0;
            for await (const chunk of response.body ?? []) {
              const part = Buffer.from(chunk);
              total += part.length;
              if (total > INBOX_FILE_MAX_BYTES) throw new Error("file vượt 50 MB");
              chunks.push(part);
            }
            if (!total) {
              if (attempt < 2) { await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 500)); continue; }
              throw new Error("CDN trả file rỗng");
            }
            const mime = (response.headers.get("content-type") || "").split(";")[0]!.trim().toLowerCase();
            const ext = String(described.media.name || "").match(/\.([a-z0-9]{1,8})$/i)?.[1]
              || ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "video/mp4": "mp4" } as Record<string, string>)[mime]
              || (described.contentType === "photo" ? "jpg" : described.contentType === "video" ? "mp4" : "bin");
            described.media.localPath = await this.deps.saveInboxFile(Buffer.concat(chunks), ext);
            break;
            }
          }
        } catch (error) {
          logger.warn(`zalo.inbox_file_save_fail: ${errorMessage(error)}`);
        }
      }
      const meta: Record<string, unknown> = {};
      const data = message.data as unknown as {
        mentions?: Array<{ uid: unknown }>;
        quote?: { msg?: unknown; ownerId?: unknown; globalMsgId?: unknown; cliMsgId?: unknown; ts?: unknown; cliMsgType?: unknown };
      };
      if (data.quote) {
        meta.quote = {
          ownerId: String(data.quote.ownerId ?? ""),
          text: typeof data.quote.msg === "string" ? data.quote.msg.slice(0, 300) : "",
          msgId: data.quote.globalMsgId == null ? "" : String(data.quote.globalMsgId),
          cliMsgId: data.quote.cliMsgId == null ? "" : String(data.quote.cliMsgId),
          ts: Number.isFinite(Number(data.quote.ts)) ? Number(data.quote.ts) : null,
          kind: Number(data.quote.cliMsgType) === 32 ? "photo" : "other",
        };
      }
      if (Array.isArray(data.mentions) && data.mentions.length) {
        meta.mentions = data.mentions.map((m) => String(m.uid));
      }
      // Cần cả msgId + cliMsgId để thả cảm xúc vào tin này về sau
      const cli = (message.data as { cliMsgId?: unknown }).cliMsgId;
      if (cli != null && String(cli) !== "") meta.cliMsgId = String(cli);
      const quoteSource = this.quoteSourceOf(message);
      if (quoteSource) meta.zaloQuoteSource = quoteSource;
      const ts = Number(message.data.ts);
      const entry: ChannelMessageLog = {
        threadId,
        peerKind,
        msgId,
        direction: message.isSelf ? "out" : "in",
        source: message.isSelf ? "app" : "zalo",
        senderId: message.isSelf ? (this.account?.id ?? senderId) : senderId,
        senderName,
        ...described,
        ...(Object.keys(meta).length ? { meta } : {}),
        sentAt: Number.isFinite(ts) && ts > 0 ? new Date(ts) : new Date(),
        threadName:
          peerKind === "group"
            ? (this.groupNames.get(threadId) ?? "")
            : message.isSelf
              ? ""
              : senderName,
      };
      if (history) await this.deps.onHistory?.([entry]);
      else this.deps.onMessageLog?.(entry);
    } catch (error) {
      logger.warn(`zalo.inbox_log_fail: ${errorMessage(error)}`);
    }
  }

  /** Giữ metadata ảnh Zalo để tin trả lời từ Inbox trích dẫn đúng ảnh gốc. */
  private quoteSourceOf(message: Message): Record<string, unknown> | null {
    const data = message.data as { msgType?: unknown; content?: unknown; propertyExt?: unknown; ttl?: unknown };
    if (data.msgType !== "chat.photo" || !data.content || typeof data.content !== "object") return null;
    const serialized = JSON.stringify(data.content);
    if (!serialized || serialized.length > 16_000) return null;
    return {
      msgType: "chat.photo",
      content: JSON.parse(serialized) as Record<string, unknown>,
      propertyExt: typeof data.propertyExt === "string" ? data.propertyExt : "",
      ttl: Number.isFinite(Number(data.ttl)) ? Number(data.ttl) : 0,
    };
  }

  /** Ghi tin PenAI vừa gửi vào Inbox + nhớ msgId để bỏ qua bản dội lại. */
  private logSent(
    ids: string[],
    threadId: string,
    type: ThreadType,
    source: ZaloSendSource,
    webUserId: string | undefined,
    content: Pick<ChannelMessageLog, "contentType" | "text" | "media"> & { meta?: Record<string, unknown> },
  ): void {
    for (const id of ids) {
      this.sentMsgIds.add(id);
      setTimeout(() => this.sentMsgIds.delete(id), 120_000).unref?.();
    }
    if (!this.deps.onMessageLog) return;
    try {
      this.deps.onMessageLog({
        threadId,
        peerKind: type === ThreadType.Group ? "group" : "direct",
        msgId: ids[0] ?? "",
        direction: "out",
        source,
        senderId: this.account?.id ?? "",
        senderName: this.account?.name ?? "",
        ...(webUserId ? { webUserId } : {}),
        ...content,
        sentAt: new Date(),
        ...(this.pendingThreadName ? { threadName: this.pendingThreadName } : {}),
      });
    } catch (error) {
      logger.warn(`zalo.inbox_log_fail: ${errorMessage(error)}`);
    }
  }

  /** Ghi nhận peer đã nhắn tới — chỉ metadata (tên/id/số tin), không lưu nội dung. */
  private recordObservation(
    chatKey: string,
    threadId: string,
    type: "direct" | "group",
    senderId: string,
    senderName: string,
  ): void {
    const now = new Date().toISOString();
    const notifyObserved = (name: string) =>
      this.deps.onObserved?.({
        chatKey,
        threadId,
        kind: type,
        name,
        lastSenderId: senderId,
        lastSenderName: senderName,
        countMessage: true,
      });
    const existing = this.observed.get(chatKey);
    if (existing) {
      existing.lastSenderId = senderId;
      existing.lastSenderName = senderName;
      existing.messageCount++;
      existing.lastSeenAt = now;
      if (type === "direct") existing.name = senderName;
      notifyObserved(existing.name);
      return;
    }
    if (this.observed.size >= OBSERVED_MAX) {
      let oldestKey: string | null = null;
      let oldestAt = "";
      for (const [key, peer] of this.observed) {
        if (!oldestKey || peer.lastSeenAt < oldestAt) {
          oldestKey = key;
          oldestAt = peer.lastSeenAt;
        }
      }
      if (oldestKey) this.observed.delete(oldestKey);
    }
    this.observed.set(chatKey, {
      chatKey,
      threadId,
      type,
      name: type === "direct" ? senderName : this.groupNames.get(threadId) || `Nhóm ${threadId}`,
      lastSenderId: senderId,
      lastSenderName: senderName,
      messageCount: 1,
      firstSeenAt: now,
      lastSeenAt: now,
      allowed: this.isThreadEnabled(chatKey),
    });
    notifyObserved(this.observed.get(chatKey)?.name ?? senderName);
    if (type === "group" && !this.groupNames.has(threadId)) {
      void this.resolveGroupName(threadId);
    }
    logger.info(
      `zalo.observe: ${type} ${threadId} — người gửi "${senderName}" (${senderId})`,
    );
  }

  /** Lấy tên nhóm 1 lần (cache) để danh sách quan sát dễ đọc; lỗi thì bỏ qua. */
  private async resolveGroupName(threadId: string): Promise<void> {
    if (!this.api) return;
    this.groupNames.set(threadId, ""); // marker: đang resolve, tránh gọi trùng
    try {
      const detail = await this.api.getGroupInfo([threadId]);
      const name = detail.gridInfoMap[threadId]?.name;
      if (name) {
        this.groupNames.set(threadId, name);
        this.deps.onThreadName?.(threadId, name);
        const peer = this.observed.get(`group:${threadId}`);
        if (peer) {
          peer.name = name;
          // Đồng bộ tên nhóm thật vào DB (không tăng message_count)
          this.deps.onObserved?.({
            chatKey: peer.chatKey,
            threadId,
            kind: "group",
            name,
            lastSenderId: peer.lastSenderId,
            lastSenderName: peer.lastSenderName,
            countMessage: false,
          });
        }
      } else {
        this.groupNames.delete(threadId);
      }
    } catch {
      this.groupNames.delete(threadId);
    }
  }

  /** Fail-closed: mọi outbound (kể cả test message) chỉ được vào thread demo — trừ DM khi kênh đã tắt pairing (openDirect). */
  private assertThreadAllowed(chatKey: string): void {
    const key = normalizeZaloChatKey(chatKey);
    if (!this.isThreadEnabled(key)) {
      throw new Error(
        `Chế độ an toàn Zalo: thread "${key}" chưa được chỉ định làm nhóm demo — tin nhắn bị chặn. ` +
          `Chỉ định trong Channels → Kết nối Zalo → Chế độ an toàn (hoặc tắt "yêu cầu pairing" để mở mọi DM).`,
      );
    }
  }

  private async collectMedia(
    content: Message["data"]["content"],
    msgType = "",
    photoEditOnlyGroup = false,
  ): Promise<InboundMedia[]> {
    if (!content || typeof content === "string") return [];
    const value = content as ZaloContentObject;
    const rawUrl =
      typeof value.href === "string" && value.href
        ? value.href
        : typeof value.thumb === "string"
          ? value.thumb
          : "";
    const url = trustedZaloMediaUrl(rawUrl);
    const contentType = typeof value.type === "string" ? value.type.toLowerCase() : "";
    const params = parseZaloAttachmentParams(value.params);
    const kind = zaloMediaKind(msgType, contentType);
    const label = msgType || contentType || "không rõ";

    let name =
      (typeof value.title === "string" && value.title.trim()) || params.title || "";
    if (!name) name = kind === "photo" ? "anh-zalo" : "tep-zalo";
    if (params.fileExt && !name.toLowerCase().endsWith(`.${params.fileExt.toLowerCase()}`)) {
      name = `${name}.${params.fileExt}`;
    }

    if (kind === "voice") {
      return [{ kind: "voice", note: "[Người dùng gửi tin nhắn thoại — hệ thống chưa hỗ trợ nghe]" }];
    }
    if (kind === "video") {
      return [{ kind: "video", note: "[Người dùng gửi video — hệ thống chưa hỗ trợ xem]" }];
    }
    if (kind === "sticker") {
      return [{ kind: "photo", note: "[Người dùng gửi sticker Zalo]" }];
    }

    if (!url) {
      let host = "";
      try {
        host = rawUrl ? new URL(rawUrl).hostname : "(không có link)";
      } catch {
        host = "(link không hợp lệ)";
      }
      logger.warn(
        `zalo.media_skip: msgType=${label} host=${host} title=${JSON.stringify(name)} — link không thuộc CDN Zalo tin cậy, bỏ qua`,
      );
      if (kind === "unknown" && !rawUrl) {
        return [{ kind: "document", name, note: `[Người dùng gửi nội dung Zalo loại ${label}]` }];
      }
      return [
        {
          kind: "document",
          name,
          note: `[Người dùng gửi ${kind === "photo" ? "ảnh" : `file "${name}"`} qua Zalo nhưng hệ thống không tải được (nguồn ${host} chưa được tin cậy)]`,
        },
      ];
    }

    if (params.fileSize && params.fileSize > MEDIA_MAX_BYTES) {
      return [
        {
          kind: "document",
          name,
          note: `[Người dùng gửi file "${name}" (${Math.round(params.fileSize / 1024 / 1024)} MB) — vượt giới hạn 10 MB, không lưu]`,
        },
      ];
    }

    try {
      let data = Buffer.alloc(0);
      let mime = "";
      // CDN Zalo đôi khi trả HTTP 200 với thân rỗng trong lúc ảnh chưa sẵn.
      // OC2 chờ lâu hơn; nếu hết lượt vẫn lỗi thì báo rõ trong nhóm.
      const delays = kind === "photo"
        ? (photoEditOnlyGroup ? [0, 1_000, 3_000, 7_000, 15_000, 30_000, 30_000] : [0, 300, 600])
        : [0];
      for (let attempt = 0; attempt < delays.length; attempt++) {
        if (delays[attempt]) await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
        try {
          const response = await fetch(url, {
            signal: AbortSignal.timeout(photoEditOnlyGroup ? 15_000 : 60_000),
            headers: { "user-agent": "Mozilla/5.0 (PenAI Zalo bridge)" },
          });
          const declared = Number(response.headers.get("content-length") ?? 0);
          if (!response.ok) {
            const error = new Error(`HTTP ${response.status}`);
            if (response.status < 500 && response.status !== 429) throw error;
            if (attempt === delays.length - 1) throw error;
            continue;
          }
          if (declared > MEDIA_MAX_BYTES) throw new Error("media vượt 10MB");
          data = Buffer.from(await response.arrayBuffer());
          if (data.length > MEDIA_MAX_BYTES) throw new Error("media vượt 10MB");
          mime = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
          if (data.length) break;
        } catch (error) {
          if (attempt === delays.length - 1 || /media vượt 10MB|HTTP 4(?!29)/.test(errorMessage(error))) throw error;
        }
      }
      if (!data.length) throw new Error("CDN Zalo trả file rỗng");
      logger.info(
        `zalo.media: msgType=${label} kind=${kind} name=${JSON.stringify(name)} bytes=${data.length} mime=${mime || "?"}`,
      );
      // chat.file → luôn giữ là document (giữ nguyên tên/đuôi file để lưu vào
      // workspace, kể cả khi người dùng gửi ảnh dưới dạng file).
      if (kind === "document") {
        return [{ kind: "document", name, dataB64: data.toString("base64") }];
      }
      if (kind === "photo" || mime.startsWith("image/")) {
        return [
          {
            kind: "photo",
            name,
            dataUrl: `data:${mime.startsWith("image/") ? mime : "image/jpeg"};base64,${data.toString("base64")}`,
          },
        ];
      }
      return [{ kind: "document", name, dataB64: data.toString("base64") }];
    } catch (error) {
      logger.warn(`zalo.media_fail: msgType=${label} name=${JSON.stringify(name)} — ${errorMessage(error)}`);
      return [
        {
          kind: "document",
          name,
          note: `[Người dùng gửi file "${name}" qua Zalo nhưng tải về thất bại: ${errorMessage(error)}]`,
        },
      ];
    }
  }

  async send(message: OutboundMessage): Promise<void> {
    this.assertThreadAllowed(message.chatKey);
    if (!this.api) throw new Error("Zalo Personal chưa đăng nhập. Hãy quét QR trong trang Channels.");
    const thread = threadFromChatKey(message.chatKey);
    if (message.text.trim()) await this.sendText(thread.id, thread.type, message.text);
    if (message.media?.length) await this.sendFiles(thread.id, thread.type, message.media);
  }

  private async sendText(
    threadId: string,
    type: ThreadType,
    text: string,
    source: ZaloSendSource = "agent",
    webUserId?: string,
    quote?: SendMessageQuote,
  ): Promise<string[]> {
    if (!this.api) throw new ZaloNotConnectedError();
    const all: string[] = [];
    for (const chunk of chunkZaloText(text)) {
      const currentQuote = all.length === 0 ? quote : undefined;
      const ids = sentMessageIds(await this.api.sendMessage({ msg: chunk, ...(currentQuote ? { quote: currentQuote } : {}) }, threadId, type));
      this.logSent(ids, threadId, type, source, webUserId, { contentType: "text", text: chunk,
        ...(currentQuote ? { meta: { quote: { msgId: currentQuote.msgId, kind: currentQuote.msgType === "chat.photo" ? "photo" : "other",
          text: typeof currentQuote.content === "string" ? currentQuote.content.slice(0, 300) : "" } } } : {}) });
      all.push(...ids);
    }
    return all;
  }

  private async sendFiles(
    threadId: string,
    type: ThreadType,
    paths: string[],
    source: ZaloSendSource = "agent",
    webUserId?: string,
    throwOnError = false,
  ): Promise<string[]> {
    const next = this.fileChain.then(() => this.sendFilesBatch(threadId, type, paths, source, webUserId, throwOnError));
    this.fileChain = next.catch(() => {});
    return next;
  }

  private logPhotoSent(id: string, path: string, album: { paths: string[]; threadId: string; type: ThreadType; source: ZaloSendSource; webUserId?: string }, index: number): void {
    this.logSent([id], album.threadId, album.type, album.source, album.webUserId, {
      contentType: "photo", text: "",
      media: { name: path.replaceAll("\\", "/").split("/").pop(), localPath: path,
        albumSize: album.paths.length, albumIndex: index },
    });
  }

  private async sendFilesBatch(threadId: string, type: ThreadType, paths: string[], source: ZaloSendSource, webUserId: string | undefined, throwOnError: boolean): Promise<string[]> {
    if (!this.api) throw new ZaloNotConnectedError();
    const all: string[] = [];
    const api = this.api;
    const configuredMax = api.getContext?.().settings?.features?.sharefile?.max_file;
    const max = Number.isFinite(configuredMax) && configuredMax > 0 ? Math.min(20, Math.floor(configuredMax)) : 20;
    const photo = (p: string) => /\.(png|jpe?g|webp)$/i.test(p);
    for (let i = 0; i < paths.length;) {
      const batch = [paths[i++]!];
      if (photo(batch[0]!)) {
        while (i < paths.length && photo(paths[i]!) && batch.length < max) batch.push(paths[i++]!);
      }
      const isImage = photo(batch[0]!);
      const album = { paths: batch, index: 0, ids: [] as string[], threadId, type, source, webUserId };
      this.albumSend = isImage ? album : undefined;
      try {
        const result = await api.sendMessage({ msg: "", attachments: batch.map((p) => p.replaceAll("\\", "/")) }, threadId, type);
        const ids = sentMessageIds(result);
        // The request observer logs each success immediately, including partial albums.
        // Injected/test APIs without the observer are mapped from the native response.
        if (isImage) {
          for (let j = 0; j < ids.length; j++) {
            if (!album.ids.includes(ids[j]!)) this.logPhotoSent(ids[j]!, batch[j] ?? batch[0]!, album, j);
          }
        } else {
          const path = batch[0]!;
          this.logSent(ids, threadId, type, source, webUserId, {
            contentType: /\.gif$/i.test(path) ? "photo" : "file", text: "",
            media: { name: path.replaceAll("\\", "/").split("/").pop(), localPath: path },
          });
        }
        all.push(...ids);
      } catch (error) {
        // Promise.all can reject before the other native photo requests finish.
        await this.sendGate.drain();
        const err = new Error(`Gửi Zalo bị gián đoạn (${album.ids.length}/${batch.length} ảnh đã xác nhận). Không tự gửi lại: ${errorMessage(error)}`) as Error & {
          zaloRejected?: boolean; sentMsgIds?: string[];
        };
        err.sentMsgIds = [...all, ...album.ids];
        if (batch.length === 1 && !album.ids.length && (error as Error)?.name === "ZcaApiError") err.zaloRejected = true;
        if (throwOnError) throw err;
        this.deps.onError?.(err);
        break; // Stop this delivery; never retry an uncertain/partial album.
      } finally {
        this.albumSend = undefined;
      }
    }
    return all;
  }
}
