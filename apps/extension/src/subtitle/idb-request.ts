export function idbReq<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

export function walkCursor(
  source: IDBObjectStore | IDBIndex,
  query: IDBValidKey | IDBKeyRange | null | undefined,
  onEntry: (cursor: IDBCursorWithValue) => boolean | void,
  direction: IDBCursorDirection = "next"
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const req = source.openCursor(query, direction);
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(); return; }
      try {
        if (onEntry(cursor) === false) { resolve(); return; }
        cursor.continue();
      } catch (error) { reject(error); }
    };
    req.onerror = () => reject(req.error ?? new Error("IndexedDB cursor failed"));
  });
}

export function walkKeyCursor(
  source: IDBObjectStore | IDBIndex,
  query: IDBValidKey | IDBKeyRange | null | undefined,
  onKey: (primaryKey: IDBValidKey, key: IDBValidKey) => boolean | void
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const req =
      typeof source.openKeyCursor === "function"
        ? query === undefined ? source.openKeyCursor() : source.openKeyCursor(query)
        : query === undefined ? source.openCursor() : source.openCursor(query);
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(); return; }
      try {
        if (onKey(cursor.primaryKey, cursor.key) === false) { resolve(); return; }
        cursor.continue();
      } catch (error) { reject(error); }
    };
    req.onerror = () => reject(req.error ?? new Error("IndexedDB key cursor failed"));
  });
}
