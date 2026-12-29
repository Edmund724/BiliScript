#include <napi/native_api.h>
#include "libkn_api.h"
#include "replay.h"

static napi_value CreateController(napi_env env, napi_callback_info info) {
    napi_value args[3];
    size_t count = 3;
    std::string mode, directory, bundle;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 3 ||
        !ReadRequiredText(env, args[0], mode) || !ReadRequiredText(env, args[1], directory) ||
        !ReadRequiredText(env, args[2], bundle)) {
        napi_throw_type_error(env, nullptr, "阅读器需要启动模式、数据库目录与应用包名");
        return nullptr;
    }
    return reinterpret_cast<napi_value>(MainArkUIViewController(env, mode.c_str(), directory.c_str(),
        bundle.c_str(), ReaderSegments()));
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
