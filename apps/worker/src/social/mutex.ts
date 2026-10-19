// Exclusão mútua em memória: as funções entram uma de cada vez, na ordem de chegada; uma que falha não trava as seguintes.
export class Mutex {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn, fn);
    this.tail = result.catch(() => undefined);
    return result;
  }
}
