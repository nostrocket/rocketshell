/*
  NAP-UPLOAD completion wait: a shell may complete an upload synchronously or
  return status "uploading"/"pending" and finish through upload.status.changed
  (or expose the latest state via upload.status).
*/
import type { UploadRequest, UploadResult, UploadStatus } from "@napplet/sdk";

export interface UploadClient {
  upload(request: UploadRequest): Promise<UploadResult>;
  status(uploadId: string): Promise<UploadStatus>;
  onStatus(handler: (status: UploadStatus) => void): { close(): void };
}

export const DEFAULT_UPLOAD_TIMEOUT_MS = 120_000;

const isTerminalState = (result: UploadResult): boolean =>
  result.status === "complete" || result.status === "failed" || result.status === "cancelled";

function failureMessage(result: UploadResult): string {
  if (result.error) return result.error;
  return result.status === "cancelled" ? "Media upload was cancelled." : "Media upload failed.";
}

function uploadUrlFromResult(result: UploadResult): string {
  if (result.status === "complete") {
    if (!result.ok) throw new Error(failureMessage(result));
    if (!result.url) throw new Error(result.error ?? "Media upload completed without a download URL.");
    return result.url;
  }
  throw new Error(failureMessage(result));
}

export async function uploadToCompletion(
  client: UploadClient,
  request: UploadRequest,
  timeoutMs: number = DEFAULT_UPLOAD_TIMEOUT_MS
): Promise<string> {
  const statuses = new Map<string, UploadStatus>();
  let terminalListener: ((status: UploadStatus) => void) | undefined;
  const subscription = client.onStatus((status) => {
    if (!status || typeof status !== "object" || typeof status.uploadId !== "string") return;
    statuses.set(status.uploadId, status);
    if (terminalListener && isTerminalState(status)) terminalListener(status);
  });

  try {
    const initial = await client.upload(request);
    if (!initial || typeof initial !== "object") throw new Error("Shell returned an invalid upload result.");
    if (isTerminalState(initial)) return uploadUrlFromResult(initial);
    if (!initial.ok) throw new Error(failureMessage(initial));
    if (initial.status !== "uploading" && initial.status !== "pending") {
      throw new Error(initial.error ?? `Shell returned an unknown upload state: ${String(initial.status)}`);
    }
    if (!initial.uploadId) throw new Error("Shell did not return an upload id for the pending upload.");
    const uploadId = initial.uploadId;

    const recorded = statuses.get(uploadId);
    if (recorded && isTerminalState(recorded)) return uploadUrlFromResult(recorded);

    let latest: UploadStatus | undefined;
    try {
      latest = await client.status(uploadId);
    } catch (error) {
      console.warn("Upload status lookup failed; waiting for shell status updates", { uploadId, error });
    }
    if (latest && typeof latest === "object" && latest.uploadId === uploadId) {
      const recorded = statuses.get(uploadId);
      if (recorded && isTerminalState(recorded)) return uploadUrlFromResult(recorded);
      statuses.set(uploadId, latest);
      if (isTerminalState(latest)) return uploadUrlFromResult(latest);
    }

    const terminal = await new Promise<UploadStatus>((resolve, reject) => {
      const finish = (status: UploadStatus) => {
        cleanup();
        resolve(status);
      };
      const listener = (status: UploadStatus) => {
        if (status.uploadId !== uploadId || !isTerminalState(status)) return;
        finish(status);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("Media upload did not finish in time."));
      }, timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        if (terminalListener === listener) terminalListener = undefined;
      };
      const already = statuses.get(uploadId);
      if (already && isTerminalState(already)) {
        finish(already);
        return;
      }
      terminalListener = listener;
      const late = statuses.get(uploadId);
      if (late && isTerminalState(late)) finish(late);
    });
    return uploadUrlFromResult(terminal);
  } finally {
    try { subscription.close(); } catch (error) { console.warn("Upload status subscription cleanup failed", { error }); }
  }
}
