export interface SerialQueue {
  enqueue<T = void>(task: () => Promise<T> | T): Promise<T>;
}

export function createSerialQueue(): SerialQueue {
  let chain: Promise<void> = Promise.resolve();

  return {
    enqueue<T = void>(task: () => Promise<T> | T): Promise<T> {
      const next = chain.then(task);
      chain = next.then(
        () => {},
        () => {}
      );
      return next;
    },
  };
}
