import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOADING_VIEW_DELAY_MS, createDelayedLoadingView } from "./loading";

describe("delayed loading view", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("waits before showing the loading view", () => {
    const show = vi.fn();
    const view = createDelayedLoadingView(show);
    view.schedule();
    vi.advanceTimersByTime(LOADING_VIEW_DELAY_MS - 1);
    expect(show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(show).toHaveBeenCalledOnce();
  });

  it("cancels a scheduled loading view when the problem renders first", () => {
    const show = vi.fn();
    const view = createDelayedLoadingView(show);
    view.schedule();
    view.cancel();
    vi.advanceTimersByTime(LOADING_VIEW_DELAY_MS * 2);
    expect(show).not.toHaveBeenCalled();
  });

  it("restarts the delay when another load is scheduled", () => {
    const show = vi.fn();
    const view = createDelayedLoadingView(show);
    view.schedule();
    vi.advanceTimersByTime(LOADING_VIEW_DELAY_MS - 50);
    view.schedule();
    vi.advanceTimersByTime(LOADING_VIEW_DELAY_MS - 1);
    expect(show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(show).toHaveBeenCalledOnce();
  });
});
