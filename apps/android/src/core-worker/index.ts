import "./wintercg";
import { abortGeneration, generate } from "./ai";
import { loadCommunity } from "./ai-tools";
import { translate } from "./translation";
import { parseBiliTargetInput } from "@biliscript/core/bilibili/target-input";
import { createHttpPort } from "./http";
import { createPublicReader } from "./public-reader";
import { createSettings, generationConfig } from "./settings";
import { createStoragePort } from "./storage";

let http: ReturnType<typeof createHttpPort> | undefined;
let storage: ReturnType<typeof createStoragePort> | undefined;
let settings: ReturnType<typeof createSettings> | undefined;
let reader: ReturnType<typeof createPublicReader> | undefined;

const biliscriptCore = {
  parseBiliTargetInput,
  translate,
  generate,
  generationConfig,
  get settings() {
    return settings ??= createSettings(this.storage, this.http);
  },
  abortGeneration,
  loadCommunity,
  get http() {
    return http ??= createHttpPort();
  },
  get storage() {
    return storage ??= createStoragePort();
  },
  get reader() {
    return reader ??= createPublicReader(this.http, this.storage);
  }
};

Object.assign(globalThis, { biliscriptCore });
