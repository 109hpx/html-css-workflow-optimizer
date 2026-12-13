/** Splits a server-sent event stream into the data of its events (multi-line data joined with "\n"). */
export class SseParser {
  private buffer = '';

  /** Feeds received text; returns the data of every event completed by it. */
  push(text: string): string[] {
    this.buffer += text;
    const events: string[] = [];
    for (let m = /\r?\n\r?\n/.exec(this.buffer); m; m = /\r?\n\r?\n/.exec(this.buffer)) {
      const block = this.buffer.slice(0, m.index);
      this.buffer = this.buffer.slice(m.index + m[0].length);
      const data = dataOf(block);
      if (data !== undefined) events.push(data);
    }
    return events;
  }

  /** The data of a last event the server did not end with a blank line. */
  end(): string[] {
    const data = dataOf(this.buffer);
    this.buffer = '';
    return data === undefined ? [] : [data];
  }
}

function dataOf(block: string): string | undefined {
  const lines = block.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(l.startsWith('data: ') ? 6 : 5));
  return lines.length ? lines.join('\n') : undefined;
}

/**
 * Aborts a request that goes quiet: `firstMs` until the first data arrives (a model may think for a while
 * before it answers), then `idleMs` between pieces. A long answer that keeps arriving is never cut off.
 */
export class Watchdog {
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Which limit expired, once the watchdog has fired. */
  expired: 'first' | 'idle' | undefined;
  private phase: 'first' | 'idle' = 'first';

  constructor(
    private readonly onExpire: () => void,
    private readonly firstMs: number,
    private readonly idleMs: number,
  ) {
    this.arm(this.firstMs);
  }

  /** Data arrived: restart the pause limit. */
  kick(): void {
    if (this.expired !== undefined) return;
    this.phase = 'idle';
    this.arm(this.idleMs);
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private arm(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.expired = this.phase;
      this.onExpire();
    }, ms);
  }
}
