import { describe, expect, it, vi } from "vitest";
import type { UploadResult, UploadStatus } from "@napplet/sdk";
import { uploadToCompletion, type UploadClient } from "./upload";

const request = { data: new ArrayBuffer(1), filename: "diagram.png", mimeType: "image/png" };

function status(overrides: Partial<UploadStatus> = {}): UploadStatus {
  return {
    ok: true,
    uploadId: "upload-1",
    status: "complete",
    rail: "blossom",
    url: "https://files.example.com/diagram.png",
    updatedAt: Date.now(),
    ...overrides
  };
}

function result(overrides: Partial<UploadResult> = {}): UploadResult {
  return {
    ok: true,
    uploadId: "upload-1",
    status: "uploading",
    rail: "blossom",
    ...overrides
  };
}

function makeClient(overrides: Partial<UploadClient> = {}): UploadClient {
  return {
    upload: vi.fn(async () => result()),
    status: vi.fn(async () => status()),
    onStatus: vi.fn(() => ({ close: vi.fn() })),
    ...overrides
  };
}

describe("uploadToCompletion", () => {
  it("subscribes before upload and returns a synchronous complete URL", async () => {
    const order: string[] = [];
    const client = makeClient({
      onStatus: vi.fn(() => { order.push("subscribe"); return { close: vi.fn() }; }),
      upload: vi.fn(async () => { order.push("upload"); return result({ status: "complete", url: "https://files.example.com/sync.png" }); })
    });
    await expect(uploadToCompletion(client, request, 100)).resolves.toBe("https://files.example.com/sync.png");
    expect(order).toEqual(["subscribe", "upload"]);
    expect(client.status).not.toHaveBeenCalled();
  });

  it("waits for a shell status push and closes the subscription", async () => {
    let handler: ((next: UploadStatus) => void) | undefined;
    const close = vi.fn();
    const client = makeClient({
      onStatus: vi.fn((next) => { handler = next; return { close }; }),
      upload: vi.fn(async () => result()),
      status: vi.fn(async () => status({ status: "uploading", url: undefined }))
    });
    const pending = uploadToCompletion(client, request, 100);
    await vi.waitFor(() => expect(handler).toBeTypeOf("function"));
    handler?.(status({ status: "complete", url: "https://files.example.com/pushed.png" }));
    await expect(pending).resolves.toBe("https://files.example.com/pushed.png");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("uses a terminal status pushed while upload() is still in flight", async () => {
    let handler: ((next: UploadStatus) => void) | undefined;
    const client = makeClient({
      onStatus: vi.fn((next) => { handler = next; return { close: vi.fn() }; }),
      upload: vi.fn(async () => {
        handler?.(status({ uploadId: "other", url: "https://files.example.com/wrong.png" }));
        handler?.(status({ url: "https://files.example.com/early.png" }));
        return result();
      })
    });
    await expect(uploadToCompletion(client, request, 100)).resolves.toBe("https://files.example.com/early.png");
    expect(client.status).not.toHaveBeenCalled();
  });

  it("polls status once for a pending upload and returns a completed result", async () => {
    const client = makeClient({
      upload: vi.fn(async () => result({ status: "pending" })),
      status: vi.fn(async () => status({ url: "https://files.example.com/polled.png" }))
    });
    await expect(uploadToCompletion(client, request, 100)).resolves.toBe("https://files.example.com/polled.png");
    expect(client.status).toHaveBeenCalledWith("upload-1");
  });

  it("falls back to shell updates when the status lookup fails", async () => {
    let handler: ((next: UploadStatus) => void) | undefined;
    const client = makeClient({
      onStatus: vi.fn((next) => { handler = next; return { close: vi.fn() }; }),
      upload: vi.fn(async () => result()),
      status: vi.fn(async () => { throw new Error("status unavailable"); })
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const pending = uploadToCompletion(client, request, 100);
    await vi.waitFor(() => expect(client.status).toHaveBeenCalled());
    handler?.(status({ status: "complete", url: "https://files.example.com/late.png" }));
    await expect(pending).resolves.toBe("https://files.example.com/late.png");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("ignores a status lookup that belongs to another upload id", async () => {
    let handler: ((next: UploadStatus) => void) | undefined;
    const client = makeClient({
      onStatus: vi.fn((next) => { handler = next; return { close: vi.fn() }; }),
      upload: vi.fn(async () => result()),
      status: vi.fn(async () => status({ uploadId: "other", url: "https://files.example.com/wrong.png" }))
    });
    const pending = uploadToCompletion(client, request, 100);
    await vi.waitFor(() => expect(client.status).toHaveBeenCalled());
    handler?.(status({ url: "https://files.example.com/right.png" }));
    await expect(pending).resolves.toBe("https://files.example.com/right.png");
  });

  it("rejects a synchronous failure result without polling", async () => {
    const client = makeClient({
      upload: vi.fn(async () => result({ ok: false, status: "failed", error: "relay rejected blob" }))
    });
    await expect(uploadToCompletion(client, request, 100)).rejects.toThrow("relay rejected blob");
    expect(client.status).not.toHaveBeenCalled();
  });

  it("rejects a pushed failure and cancelled upload", async () => {
    for (const [next, message] of [
      [status({ ok: false, status: "failed", error: "storage offline" }), "storage offline"],
      [status({ ok: false, status: "cancelled" }), "Media upload was cancelled."]
    ] as const) {
      let handler: ((value: UploadStatus) => void) | undefined;
      const client = makeClient({
        onStatus: vi.fn((callback) => { handler = callback; return { close: vi.fn() }; }),
        upload: vi.fn(async () => result()),
        status: vi.fn(async () => status({ status: "uploading", url: undefined }))
      });
      const pending = uploadToCompletion(client, request, 100);
      await vi.waitFor(() => expect(handler).toBeTypeOf("function"));
      handler?.(next);
      await expect(pending).rejects.toThrow(message);
    }
  });

  it("rejects completion without a URL and unknown states", async () => {
    await expect(uploadToCompletion(makeClient({
      upload: vi.fn(async () => result({ status: "complete" }))
    }), request, 100)).rejects.toThrow("download URL");

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = makeClient({
      upload: vi.fn(async () => result()),
      status: vi.fn(async () => status({ status: "uploading", url: undefined }))
    });
    await expect(uploadToCompletion(client, request, 10)).rejects.toThrow("did not finish in time");
    warn.mockRestore();
  });

  it("rejects an upload result with an unknown state", async () => {
    const client = makeClient({
      upload: vi.fn(async () => result({ status: "queued" as UploadResult["status"] }))
    });
    await expect(uploadToCompletion(client, request, 100)).rejects.toThrow("unknown upload state");
  });
});
