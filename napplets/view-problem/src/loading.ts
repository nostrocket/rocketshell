export const LOADING_VIEW_DELAY_MS = 150;

export interface DelayedLoadingView {
  /** Starts the delay; calling again restarts it and cancels any previous timer. */
  schedule(): void;
  cancel(): void;
}

/**
 * Defers a loading view so a locally cached event can render without flashing
 * the loading screen, while genuinely slow loads still get a loading state.
 */
export function createDelayedLoadingView(
  show: () => void,
  delayMs: number = LOADING_VIEW_DELAY_MS
): DelayedLoadingView {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = (): void => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  };
  return {
    schedule() {
      cancel();
      timer = setTimeout(() => {
        timer = undefined;
        show();
      }, delayMs);
    },
    cancel
  };
}
