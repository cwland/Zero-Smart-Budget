// Wrong API keys per address, for the MCP port (the one port meant for the internet). After `max` wrong keys in a
// window that starts at the first one, the address is "over" until the window ends: answer 429 and log once
// (justOver), not a line per try, so a flood can't fill the app log. Valid keys are never limited.
export class WrongKeyLimiter {
  private hits = new Map<string, { start: number; count: number }>();
  private lastSweep = -Infinity;
  constructor(private max = 10, private windowMs = 15 * 60_000) {}

  failed(ip: string, nowMs: number): { over: boolean; justOver: boolean; waitMs: number } {
    // Forget addresses whose window has passed, so many addresses can't grow memory without end
    // (at most once a minute, so a full list isn't scanned on every wrong key)
    if (this.hits.size >= 1000 && nowMs - this.lastSweep >= 60_000) {
      this.lastSweep = nowMs;
      for (const [k, v] of this.hits) if (nowMs - v.start >= this.windowMs) this.hits.delete(k);
    }
    let h = this.hits.get(ip);
    if (!h || nowMs - h.start >= this.windowMs) {
      h = { start: nowMs, count: 0 };
      this.hits.set(ip, h);
    }
    h.count++;
    const over = h.count > this.max;
    return { over, justOver: over && h.count === this.max + 1, waitMs: over ? h.start + this.windowMs - nowMs : 0 };
  }

  /** How many addresses are remembered (tests) */
  size(): number {
    return this.hits.size;
  }
}
