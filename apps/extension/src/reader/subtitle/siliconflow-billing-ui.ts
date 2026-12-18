import { state } from "@biliscript/reader/state/page-state";
import { sendRuntimeMessage } from "../../shared/messaging.js";

export async function persistSiliconFlowPreBillingDismissed(): Promise<void> {
  state.patchSettings({ asrSiliconFlowPreBillingDismissed: true });
  const resp = await sendRuntimeMessage({
    type: "save-settings",
    settings: { asrSiliconFlowPreBillingDismissed: true }
  });
  if (!resp?.ok) {
    const err =
      resp && typeof resp === "object" && "error" in resp && typeof resp.error === "string" && resp.error
        ? resp.error
        : "保存提醒关闭状态失败";
    throw new Error(err);
  }
}
