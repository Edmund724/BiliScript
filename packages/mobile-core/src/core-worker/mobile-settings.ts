declare const __bsStorage: {
  settingsSnapshot(): string;
  speechSnapshot(): string;
  saveSettings(revision: number, data: string): number | string;
  saveSpeech(revision: number, data: string): number | string;
};

function snapshot<T>(data: string): { revision: number; value: T | null } {
  if (!data.startsWith("{")) throw new Error(data);
  try {
    return JSON.parse(data);
  } catch {
    throw new Error("本机设置格式无效，请从备份恢复。");
  }
}

function saved(result: number | string): number {
  if (typeof result === "string") throw new Error(result);
  return result;
}

export function settingsSnapshot<T>() {
  return snapshot<T>(__bsStorage.settingsSnapshot());
}

export function speechSnapshot<T>() {
  return snapshot<T>(__bsStorage.speechSnapshot());
}

export function saveSettings(revision: number, config: object) {
  return saved(__bsStorage.saveSettings(revision, JSON.stringify(config)));
}

export function saveSpeech(revision: number, config: object) {
  return saved(__bsStorage.saveSpeech(revision, JSON.stringify(config)));
}
