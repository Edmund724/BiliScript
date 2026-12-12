import { invalidatingWrite } from "../core/settings-snapshot.js";
import { defineStorageMessageFamily } from "@biliscript/core/settings/storage-message-family";
import type {
  TencentAsrFlashQuotaMessage,
  TencentAsrFlashQuotaResponse
} from "../shared/messaging-protocol.js";
import {
  TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE,
  clearTencentFlashExhaustedMonthFromStorage,
  normalizeTencentFlashExhaustedMonth,
  setTencentFlashExhaustedMonthMemory,
  writeTencentFlashExhaustedMonthToStorage
} from "./tencent-flash-quota.js";

export function createTencentFlashQuotaHandler(): (
  message: TencentAsrFlashQuotaMessage,
  sender: unknown,
  sendResponse: (response: TencentAsrFlashQuotaResponse) => void
) => void {
  const writeExhaustedMonthWithInvalidate = invalidatingWrite(
    writeTencentFlashExhaustedMonthToStorage,
    [TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE]
  );
  const clearExhaustedMonthWithInvalidate = invalidatingWrite(
    clearTencentFlashExhaustedMonthFromStorage,
    [TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE]
  );

  return defineStorageMessageFamily<TencentAsrFlashQuotaMessage, TencentAsrFlashQuotaResponse>({
    type: "tencent-asr-flash-quota",
    unknownOpText: "不支持的腾讯云极速版额度缓存操作：",
    ops: {
      set: async (message) => {
        const month = normalizeTencentFlashExhaustedMonth(message.month);
        if (!month) {
          return { ok: false, error: "无效的月份格式，需为 YYYY-MM" };
        }
        setTencentFlashExhaustedMonthMemory(month);
        await writeExhaustedMonthWithInvalidate(month);
        return { ok: true };
      },
      clear: async () => {
        setTencentFlashExhaustedMonthMemory("");
        await clearExhaustedMonthWithInvalidate();
        return { ok: true };
      }
    }
  });
}
