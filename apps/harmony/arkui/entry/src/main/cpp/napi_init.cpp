#include <napi/native_api.h>
#include "libkn_api.h"
#include "replay.h"

static napi_value CreateController(napi_env env, napi_callback_info info) {
    napi_value argument;
    size_t count = 1;
    char mode[8];
    if (napi_get_cb_info(env, info, &count, &argument, nullptr, nullptr) != napi_ok || count != 1 ||
        napi_get_value_string_utf8(env, argument, mode, sizeof(mode), nullptr) != napi_ok) {
        napi_throw_type_error(env, nullptr, "请传入公式样本的配色，普通阅读器传空字符串");
        return nullptr;
    }
    return reinterpret_cast<napi_value>(MainArkUIViewController(env, mode));
}

static napi_value Init(napi_env env, napi_value exports) {
    androidx_compose_ui_arkui_init(env, exports);
    const napi_property_descriptor methods[] = {
        {"MainArkUIViewController", nullptr, CreateController, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"runReplay", nullptr, RunReplay, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"runArchiveReplay", nullptr, RunArchiveReplay, nullptr, nullptr, nullptr, napi_default, nullptr}
    };
    if (napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok) {
        napi_throw_error(env, nullptr, "无法注册阅读器或回放入口");
        return nullptr;
    }
    return exports;
}

NAPI_MODULE(entry, Init)
