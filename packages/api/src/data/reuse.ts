/**
 * Answers kept for some seconds, so that a question many browsers ask reads the table once.
 * Questions asked while the first one is still loading wait for the same answer. A failed load
 * is not kept. The oldest answer leaves when there are more than `maxEntries`.
 */
export class Reuse<T> {
  private readonly kept = new Map<string, { at: number; value: T }>();
  private readonly loading = new Map<string, Promise<T>>();

  constructor(private readonly o: { ttlSec: number; maxEntries: number; now(): number }) {}

  /** The kept answer, or undefined when there is none that is fresh. */
  peek(key: string): T | undefined {
    const entry = this.kept.get(key);
    return entry && this.o.now() - entry.at < this.o.ttlSec ? entry.value : undefined;
  }

  /** The answer of a question that is being loaded right now. */
  pending(key: string): Promise<T> | undefined {
    return this.loading.get(key);
  }

  /** Loads, keeps and returns the answer. */
  load(key: string, load: () => Promise<T>): Promise<T> {
    const started = load()
      .then((value) => {
        this.kept.delete(key);
        this.kept.set(key, { at: this.o.now(), value });
        while (this.kept.size > this.o.maxEntries) {
          const oldest = this.kept.keys().next().value;
          if (oldest === undefined) break;
          this.kept.delete(oldest);
        }
        return value;
      })
      .finally(() => this.loading.delete(key));
    this.loading.set(key, started);
    return started;
  }

  /** Keeps an answer that did not come from a load, as the newest one of its key. */
  set(key: string, value: T): void {
    this.kept.delete(key);
    this.kept.set(key, { at: this.o.now(), value });
    while (this.kept.size > this.o.maxEntries) {
      const oldest = this.kept.keys().next().value;
      if (oldest === undefined) break;
      this.kept.delete(oldest);
    }
  }

  /** The fresh answer, the one being loaded, or a new load: in that order. */
  get(key: string, load: () => Promise<T>): Promise<T> {
    const kept = this.peek(key);
    if (kept !== undefined) return Promise.resolve(kept);
    return this.pending(key) ?? this.load(key, load);
  }
}
