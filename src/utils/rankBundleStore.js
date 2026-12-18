const DEFAULT_TTL_MS = 5 * 60 * 1000;

class RankBundleStore {
  constructor() {
    this.bundles = new Map();
  }

  set(key, payload, ttlMs = DEFAULT_TTL_MS) {
    const existing = this.bundles.get(key);
    if (existing?.timer) clearTimeout(existing.timer);

    const timer = setTimeout(() => {
      this.bundles.delete(key);
    }, ttlMs);
    if (typeof timer.unref === 'function') timer.unref();

    this.bundles.set(key, {
      ...payload,
      createdAt: Date.now(),
      timer,
    });
  }

  get(key) {
    return this.bundles.get(key) || null;
  }

  delete(key) {
    const existing = this.bundles.get(key);
    if (existing?.timer) clearTimeout(existing.timer);
    this.bundles.delete(key);
  }
}

export const rankBundleStore = new RankBundleStore();
