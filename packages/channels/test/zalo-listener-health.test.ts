import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { API } from "zca-js";
import { monitorZaloListener, zaloListenerSocket } from "../src/zalo-listener-health.js";
import { ZaloPersonalChannel } from "../src/zalo-personal.js";

class Socket extends EventEmitter {
  readyState = 1;
  ping = vi.fn();
  terminate = vi.fn(() => { this.readyState = 3; });
}

afterEach(() => vi.useRealTimers());

describe("Zalo receive transport health", () => {
  it("keeps a quiet channel alive with pong responses, without customer messages", async () => {
    vi.useFakeTimers();
    const socket = new Socket();
    const failed = vi.fn();
    socket.ping.mockImplementation(() => { socket.emit("pong"); });
    const stop = monitorZaloListener(socket, () => true, failed);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(failed).not.toHaveBeenCalled();
    expect(socket.ping).toHaveBeenCalledTimes(20);
    stop();
    expect(socket.listenerCount("pong")).toBe(0);
  });

  it("detects a half-open socket even when it still reports OPEN", async () => {
    vi.useFakeTimers();
    const socket = new Socket();
    const failed = vi.fn();
    monitorZaloListener(socket, () => true, failed);
    await vi.advanceTimersByTimeAsync(89_999);
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(failed).toHaveBeenCalledExactlyOnceWith("90 giây không có phản hồi heartbeat");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("accepts incoming wire frames as proof of a live transport", async () => {
    vi.useFakeTimers();
    const socket = new Socket();
    const failed = vi.fn();
    const stop = monitorZaloListener(socket, () => true, failed);
    for (let i = 0; i < 8; i++) {
      await vi.advanceTimersByTimeAsync(60_000);
      socket.emit("message");
    }
    expect(failed).not.toHaveBeenCalled();
    stop();
  });

  it("times out a stuck connection or missing Zalo authentication", async () => {
    vi.useFakeTimers();
    for (const readyState of [0, 1]) {
      const socket = new Socket();
      socket.readyState = readyState;
      const failed = vi.fn();
      monitorZaloListener(socket, () => false, failed);
      await vi.advanceTimersByTimeAsync(45_000);
      expect(failed).toHaveBeenCalledTimes(1);
    }
  });

  it("disposes before shutdown and rejects unsupported transport shapes", async () => {
    vi.useFakeTimers();
    const socket = new Socket();
    const failed = vi.fn();
    const stop = monitorZaloListener(socket, () => true, failed);
    stop();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(socket.ping).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    expect(zaloListenerSocket({ ws: socket })).toBe(socket);
    expect(zaloListenerSocket({ ws: {} })).toBeNull();
  });
});

function fakeApi() {
  const socket = new Socket();
  const listener = Object.assign(new EventEmitter(), {
    ws: socket as Socket | null,
    start: vi.fn(),
    stop: vi.fn(() => { listener.ws = null; }),
  });
  const api = {
    listener,
    custom: vi.fn(),
    fetchAccountInfo: vi.fn(async () => ({ profile: { userId: "owner", displayName: "Owner" } })),
  };
  return { api: api as unknown as API, socket, listener, fetchAccountInfo: api.fetchAccountInfo };
}

function setup() {
  vi.useFakeTimers();
  const channel = new ZaloPersonalChannel({
    id: "hot6", name: "Hot 6", config: {},
    token: JSON.stringify({ imei: "test", userAgent: "test", cookie: [] }),
    requirePairing: true, onInbound: async () => ({ kind: "ignore" }),
  });
  const internals = channel as unknown as {
    newZalo: () => { login: () => Promise<API> };
    handleMessage: (message: unknown) => Promise<void>;
  };
  const login = vi.fn<() => Promise<API>>();
  vi.spyOn(internals, "newZalo").mockImplementation(() => ({ login }));
  return { channel, login, internals };
}

describe("Zalo listener recovery lifecycle", () => {
  it("does not repeatedly log in a parked channel whose saved login is rejected at startup", async () => {
    const { channel, login } = setup();
    login.mockRejectedValue(new Error("Đăng nhập thất bại"));
    await channel.start();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(login).toHaveBeenCalledTimes(1);
    expect(channel.status().connected).toBe(false);
    expect(channel.status().error).toContain("quét QR");
    await channel.stop();
  });

  it("authenticates before reporting ready and reconnects a silent transport with a fresh session", async () => {
    const { channel, login } = setup();
    const first = fakeApi(), second = fakeApi();
    login.mockResolvedValueOnce(first.api).mockResolvedValue(second.api);
    await channel.start();
    first.listener.emit("connected");
    expect(channel.status().listening).toBe(false);
    first.listener.emit("cipher_key", "key");
    expect(channel.status().listening).toBe(true);
    expect(first.listener.start).toHaveBeenCalledWith({ retryOnClose: false });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(channel.status().listening).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(login).toHaveBeenCalledTimes(2);
    expect(first.socket.terminate).toHaveBeenCalledTimes(1);
    second.listener.emit("cipher_key", "new-key");
    expect(channel.status().listening).toBe(true);
    expect(channel.status().error).toBeNull();
    await channel.stop();
  });

  it("deduplicates reconnects, backs off failed login, and ignores a replaced listener", async () => {
    const { channel, login, internals } = setup();
    const first = fakeApi(), second = fakeApi();
    login.mockResolvedValueOnce(first.api).mockRejectedValueOnce(new Error("network unavailable"))
      .mockResolvedValue(second.api);
    const handler = vi.spyOn(internals, "handleMessage").mockResolvedValue();
    await channel.start();
    first.listener.emit("cipher_key", "key");
    first.listener.emit("disconnected", 1006);
    first.listener.emit("closed", 1006);
    first.listener.emit("closed", 1006);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(login).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(login).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(login).toHaveBeenCalledTimes(3);
    second.listener.emit("cipher_key", "key");
    first.listener.emit("closed", 1000);
    first.listener.emit("message", {});
    expect(channel.status().listening).toBe(true);
    expect(handler).not.toHaveBeenCalled();
    await channel.stop();
  });

  it("never reconnects after the operator stops the channel or logs out", async () => {
    for (const action of ["stop", "logout"] as const) {
      const { channel, login } = setup();
      const first = fakeApi();
      login.mockResolvedValue(first.api);
      await channel.start();
      first.listener.emit("closed", 1006);
      await channel[action]();
      await vi.advanceTimersByTimeAsync(180_000);
      expect(login).toHaveBeenCalledTimes(1);
      expect(channel.status().connected).toBe(false);
    }
  });

  it("does not reactivate an account if logout happens while profile lookup is pending", async () => {
    const { channel, login } = setup();
    const first = fakeApi();
    let resolveProfile!: (value: { profile: { userId: string; displayName: string } }) => void;
    first.fetchAccountInfo.mockImplementationOnce(() => new Promise(resolve => { resolveProfile = resolve; }));
    login.mockResolvedValue(first.api);
    const start = channel.start();
    await vi.advanceTimersByTimeAsync(0);
    await channel.logout();
    resolveProfile({ profile: { userId: "owner", displayName: "Owner" } });
    await start;
    expect(first.listener.start).not.toHaveBeenCalled();
    expect(channel.status().connected).toBe(false);
    await channel.stop();
  });
});
