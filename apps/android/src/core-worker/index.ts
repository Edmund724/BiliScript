import "./wintercg";
import { parseBiliTargetInput } from "@biliscript/core/bilibili/target-input";

Object.assign(globalThis, { biliscriptCore: { parseBiliTargetInput } });
