/** Transport bridge for the pinned zca-js 2.1.2 Listener (no public socket-health API). */
export interface ZaloListenerSocket {
  readyState: number;
  on(event: "message" | "pong", handler: () => void): unknown;
  off(event: "message" | "pong", handler: () => void): unknown;
  ping(): void;
  terminate(): void;
}

export function zaloListenerSocket(listener: unknown): ZaloListenerSocket | null {
  const socket = (listener as { ws?: Partial<ZaloListenerSocket> })?.ws;
  return socket && typeof socket.readyState === "number" &&
    typeof socket.on === "function" && typeof socket.off === "function" &&
    typeof socket.ping === "function" && typeof socket.terminate === "function"
    ? socket as ZaloListenerSocket : null;
}

/** Quiet chats stay healthy through transport pong; never infer failure from lack of customer messages. */
export function monitorZaloListener(
  socket: ZaloListenerSocket,
  authenticated: () => boolean,
  onStalled: (reason: string) => void,
): () => void {
  const startedAt = Date.now();
  let lastFrameAt = startedAt;
  let lastPingAt = startedAt;
  let stopped = false;
  const frame = () => { lastFrameAt = Date.now(); };
  socket.on("message", frame);
  socket.on("pong", frame);
  const dispose = () => {
    stopped = true;
    clearInterval(timer);
    socket.off("message", frame);
    socket.off("pong", frame);
  };
  const fail = (reason: string) => {
    dispose();
    onStalled(reason);
  };
  const timer = setInterval(() => {
    if (stopped) return;
    const now = Date.now();
    if (socket.readyState === 0 && now - startedAt < 45_000) return;
    if (socket.readyState !== 1) return fail("socket không mở");
    if (!authenticated() && now - startedAt >= 45_000) return fail("quá hạn xác nhận luồng nhận");
    if (now - lastFrameAt >= 90_000) return fail("90 giây không có phản hồi heartbeat");
    if (now - lastPingAt >= 30_000) {
      lastPingAt = now;
      try { socket.ping(); } catch { fail("không gửi được heartbeat"); }
    }
  }, 15_000);
  timer.unref?.();
  return dispose;
}
