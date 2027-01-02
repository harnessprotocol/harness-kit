// Keeps the listing pages answering when many people arrive at once. Every visitor asks for the
// same few pages, and each one reads the whole table, so an instance works an answer out once,
// shares it, and runs only a few such reads at a time. That leaves database connections for item
// pages and the blocklist, which are never held here.

/** How long an answer is shared. Clients may keep one for five minutes already. */
const FRESH_MS = 60_000;
/** An answer up to this old is given at once while a new one is read, so a slow database is not waited for. */
const STALE_MS = 5 * 60_000;
/**
 * Each lane has its own reads, line and answers, so crawlers on deep pages and floods of searches
 * cannot hold up or push out the pages every visitor opens. One read holds one of the pool's ten
 * connections (src/bin/server.ts), `stats` two.
 */
const LANES = {
  page: { slots: 3, answers: 200 },
  search: { slots: 3, answers: 100 },
  deep: { slots: 1, answers: 20 },
};
const MAX_WAITING = 50;
const MAX_WAIT_MS = 8_000;

export type Lane = keyof typeof LANES;

/** Too many reads are waiting, or this one waited too long. */
export class Busy extends Error {}

class Slots {
  private running = 0;
  private waiting: Array<() => void> = [];
  constructor(private readonly size: number) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= this.size) await this.turn();
    else this.running++;
    try {
      return await work();
    } finally {
      // The slot passes straight to the next one waiting, so the count stays.
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }

  private turn(): Promise<void> {
    if (this.waiting.length >= MAX_WAITING) return Promise.reject(new Busy());
    return new Promise((resolve, reject) => {
      const go = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiting = this.waiting.filter((w) => w !== go);
        reject(new Busy());
      }, MAX_WAIT_MS);
      this.waiting.push(go);
    });
  }
}

class SharedLane {
  /** Least recently used first. */
  private readonly answers = new Map<string, { at: number; value: unknown }>();
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly slots: Slots;
  constructor(
    private readonly size: { slots: number; answers: number },
    private readonly now: () => number,
  ) {
    this.slots = new Slots(size.slots);
  }

  async get<T>(key: string, read: () => Promise<T>): Promise<T> {
    const known = this.answers.get(key);
    const age = known ? this.now() - known.at : Infinity;
    if (known) this.keep(key, known);
    if (age < FRESH_MS) return known!.value as T;
    const next = (this.pending.get(key) as Promise<T> | undefined) ?? this.read(key, read);
    return age < STALE_MS ? (known!.value as T) : next;
  }

  private read<T>(key: string, read: () => Promise<T>): Promise<T> {
    const next = this.slots.run(read).then((value) => {
      this.keep(key, { at: this.now(), value });
      return value;
    });
    this.pending.set(key, next);
    // Also keeps a failure nobody waits for from ending the process.
    const done = () => void this.pending.delete(key);
    next.then(done, done);
    return next;
  }

  private keep(key: string, answer: { at: number; value: unknown }): void {
    this.answers.delete(key);
    this.answers.set(key, answer);
    if (this.answers.size > this.size.answers) this.answers.delete(this.answers.keys().next().value!);
  }
}

export class SharedReads {
  private readonly lanes: Record<Lane, SharedLane>;
  constructor(now: () => number = Date.now) {
    this.lanes = { page: new SharedLane(LANES.page, now), search: new SharedLane(LANES.search, now), deep: new SharedLane(LANES.deep, now) };
  }

  /** `key` must name everything the answer depends on. Failures are not kept. */
  get<T>(lane: Lane, key: string, read: () => Promise<T>): Promise<T> {
    return this.lanes[lane].get(key, read);
  }
}
