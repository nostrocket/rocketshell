export interface Closable {
  close(): void;
}

export interface Killable {
  kill(): void;
}

export interface ListenerTarget {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
}

export interface SessionLogger {
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

const defaultLogger: SessionLogger = {
  warn: (message, context) => console.warn(message, context),
  error: (message, context) => console.error(message, context)
};

export class ExplorerSession {
  private subscriptions = new Set<Closable>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private objectUrls = new Set<string>();
  private listeners: Array<{ target: ListenerTarget; type: string; handler: EventListenerOrEventListenerObject }> = [];
  private tweens = new Set<Killable>();
  private cleanups: Array<() => void> = [];
  private generation = 0;
  private tornDown = false;
  private readonly logger: SessionLogger;
  private revokeObjectUrl: (url: string) => void;

  constructor(options: { logger?: SessionLogger; revokeObjectUrl?: (url: string) => void } = {}) {
    this.logger = options.logger ?? defaultLogger;
    this.revokeObjectUrl = options.revokeObjectUrl ?? ((url) => URL.revokeObjectURL(url));
  }

  get isTornDown(): boolean {
    return this.tornDown;
  }

  nextGeneration(): number {
    this.generation += 1;
    return this.generation;
  }

  currentGeneration(): number {
    return this.generation;
  }

  isCurrent(generation: number): boolean {
    return !this.tornDown && generation === this.generation;
  }

  trackSubscription<T extends Closable>(subscription: T): T {
    if (this.tornDown) {
      try { subscription.close(); } catch (error) { this.logger.warn("[nip34-explorer] failed to close subscription on torn-down session", { error }); }
      return subscription;
    }
    this.subscriptions.add(subscription);
    return subscription;
  }

  releaseSubscription(subscription: Closable): void {
    if (!this.subscriptions.delete(subscription)) return;
    try {
      subscription.close();
    } catch (error) {
      this.logger.warn("[nip34-explorer] failed to close subscription", { error });
    }
  }

  closeSubscriptions(): void {
    const current = [...this.subscriptions];
    this.subscriptions.clear();
    for (const subscription of current) {
      try {
        subscription.close();
      } catch (error) {
        this.logger.warn("[nip34-explorer] failed to close subscription", { error });
      }
    }
  }

  trackTimer<T extends ReturnType<typeof setTimeout>>(timer: T): T {
    this.timers.add(timer);
    return timer;
  }

  setTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.tornDown) callback();
    }, ms);
    this.timers.add(timer);
    return timer;
  }

  clearTimeout(timer: ReturnType<typeof setTimeout> | undefined): void {
    if (timer === undefined) return;
    clearTimeout(timer);
    this.timers.delete(timer);
  }

  clearTimers(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  trackObjectUrl(url: string): string {
    if (this.tornDown) {
      this.revokeObjectUrl(url);
      return url;
    }
    this.objectUrls.add(url);
    return url;
  }

  untrackObjectUrl(url: string): void {
    if (this.objectUrls.delete(url)) this.revokeObjectUrl(url);
  }

  revokeObjectUrls(): void {
    const urls = [...this.objectUrls];
    this.objectUrls.clear();
    for (const url of urls) {
      try { this.revokeObjectUrl(url); } catch (error) { this.logger.warn("[nip34-explorer] failed to revoke object URL", { error }); }
    }
  }

  addListener(target: ListenerTarget, type: string, handler: EventListenerOrEventListenerObject): void {
    if (this.tornDown) return;
    target.addEventListener(type, handler);
    this.listeners.push({ target, type, handler });
  }

  removeListeners(): void {
    const current = this.listeners;
    this.listeners = [];
    for (const { target, type, handler } of current) {
      try { target.removeEventListener(type, handler); } catch (error) { this.logger.warn("[nip34-explorer] failed to remove listener", { type, error }); }
    }
  }

  trackTween<T extends Killable>(tween: T): T {
    if (this.tornDown) {
      try { tween.kill(); } catch (error) { this.logger.warn("[nip34-explorer] failed to kill tween on torn-down session", { error }); }
      return tween;
    }
    this.tweens.add(tween);
    return tween;
  }

  killTweens(): void {
    const current = [...this.tweens];
    this.tweens.clear();
    for (const tween of current) {
      try { tween.kill(); } catch (error) { this.logger.warn("[nip34-explorer] failed to kill tween", { error }); }
    }
  }

  addCleanup(cleanup: () => void): void {
    if (this.tornDown) {
      try { cleanup(); } catch (error) { this.logger.warn("[nip34-explorer] cleanup failed on torn-down session", { error }); }
      return;
    }
    this.cleanups.push(cleanup);
  }

  teardown(): void {
    if (this.tornDown) return;
    this.tornDown = true;
    this.generation += 1;
    this.closeSubscriptions();
    this.clearTimers();
    this.revokeObjectUrls();
    this.removeListeners();
    this.killTweens();
    const cleanups = this.cleanups;
    this.cleanups = [];
    for (const cleanup of cleanups) {
      try { cleanup(); } catch (error) { this.logger.warn("[nip34-explorer] cleanup failed during teardown", { error }); }
    }
  }
}
