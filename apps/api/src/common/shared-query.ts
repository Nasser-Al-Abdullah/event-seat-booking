/**
 * Lets many callers share one database query, without ever giving anyone an old answer.
 *
 * While a query is running, everyone who arrives waits together for the NEXT one, which starts
 * as soon as the current one ends. So at most one runs at a time however many people ask, and
 * each caller's answer comes from a query that started after they asked: whoever has just held
 * a seat sees it immediately. (A time-based cache would show them the old map for a moment.)
 */
export class SharedQuery<T> {
  private running?: Promise<T>;
  private next?: Promise<T>;

  constructor(private readonly load: () => Promise<T>) {}

  get(): Promise<T> {
    if (!this.running) return this.start();
    this.next ??= this.running
      .catch(() => undefined) // the current query failing must not fail the next one
      .then(() => {
        this.next = undefined;
        return this.start();
      });
    return this.next;
  }

  private start(): Promise<T> {
    const query = this.load();
    this.running = query;
    const done = () => {
      if (this.running === query) this.running = undefined;
    };
    query.then(done, done);
    return query;
  }
}
