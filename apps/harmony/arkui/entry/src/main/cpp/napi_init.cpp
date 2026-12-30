#include "libkn_api.h"
#include <napi/native_api.h>
#include "replay.h"

#include <memory>
#include <mutex>
#include <string>

namespace {
struct HostActionPayload {
    int requestId;
    std::string actionJson;
};

std::mutex hostMutex;
napi_threadsafe_function hostCallback = nullptr;

bool ReadStringAllowEmpty(napi_env env, napi_value input, std::string& out) {
    size_t length = 0;
    if (napi_get_value_string_utf8(env, input, nullptr, 0, &length) != napi_ok) return false;
    out.resize(length);
    if (length == 0) return true;
    return napi_get_value_string_utf8(env, input, out.data(), length + 1, &length) == napi_ok;
}

void InvokeHostActionJs(napi_env env, napi_value jsCallback, void*, void* data) {
    std::unique_ptr<HostActionPayload> payload(static_cast<HostActionPayload*>(data));
    if (!env || !jsCallback) {
        HarmonyCompleteHostAction(payload->requestId, "{\"ok\":false,\"error\":\"宿主环境已释放\"}");
        return;
    }
    napi_value argv[2];
    napi_value undefined;
    if (napi_get_undefined(env, &undefined) != napi_ok ||
        napi_create_int32(env, payload->requestId, &argv[0]) != napi_ok ||
        napi_create_string_utf8(env, payload->actionJson.data(), payload->actionJson.size(), &argv[1]) != napi_ok) {
        HarmonyCompleteHostAction(payload->requestId, "{\"ok\":false,\"error\":\"宿主参数构造失败\"}");
        return;
    }
    if (napi_call_function(env, undefined, jsCallback, 2, argv, nullptr) != napi_ok) {
        HarmonyCompleteHostAction(payload->requestId, "{\"ok\":false,\"error\":\"宿主回调调用失败\"}");
    }
}

void DispatchHostAction(int requestId, const char* actionJson) {
    napi_threadsafe_function fn = nullptr;
    {
        std::lock_guard<std::mutex> lock(hostMutex);
        fn = hostCallback;
    }
    if (!fn) {
        HarmonyCompleteHostAction(requestId, "{\"ok\":false,\"error\":\"宿主桥接尚未初始化\"}");
        return;
    }
    auto* payload = new HostActionPayload{requestId, actionJson ? actionJson : "{}"};
    if (napi_call_threadsafe_function(fn, payload, napi_tsfn_nonblocking) != napi_ok) {
        delete payload;
        HarmonyCompleteHostAction(requestId, "{\"ok\":false,\"error\":\"宿主桥接派发失败\"}");
    }
}

napi_value RegisterHostBridge(napi_env env, napi_callback_info info) {
    napi_value args[6];
    size_t count = 6;
    std::string databaseDir, cacheDir, bundleName, versionName;
    int32_t versionCode = 0;
    napi_valuetype fnType;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 6 ||
        !ReadStringAllowEmpty(env, args[0], databaseDir) ||
        !ReadStringAllowEmpty(env, args[1], cacheDir) ||
        !ReadStringAllowEmpty(env, args[2], bundleName) ||
        !ReadStringAllowEmpty(env, args[3], versionName) ||
        napi_get_value_int32(env, args[4], &versionCode) != napi_ok ||
        napi_typeof(env, args[5], &fnType) != napi_ok || fnType != napi_function) {
        napi_throw_type_error(env, nullptr, "registerHostBridge 需要数据库目录、缓存目录、包名、版本名、版本码与回调函数");
        return nullptr;
    }
    napi_value name;
    napi_threadsafe_function nextFn = nullptr;
    if (napi_create_string_utf8(env, "BiliScriptHostBridge", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_threadsafe_function(
            env, args[5], nullptr, name, 0, 1, nullptr, nullptr, nullptr, InvokeHostActionJs, &nextFn
        ) != napi_ok) {
        napi_throw_error(env, nullptr, "无法创建宿主桥接函数");
        return nullptr;
    }
    {
        std::lock_guard<std::mutex> lock(hostMutex);
        if (hostCallback) {
            napi_release_threadsafe_function(hostCallback, napi_tsfn_abort);
        }
        hostCallback = nextFn;
    }
    HarmonyInitHost(
        databaseDir.c_str(),
        cacheDir.c_str(),
        bundleName.c_str(),
        versionName.c_str(),
        versionCode,
        reinterpret_cast<void*>(&DispatchHostAction)
    );
    napi_value undefined;
    napi_get_undefined(env, &undefined);
    return undefined;
}

napi_value CompleteHostAction(napi_env env, napi_callback_info info) {
    napi_value args[2];
    size_t count = 2;
    int32_t requestId = 0;
    std::string resultJson;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 2 ||
        napi_get_value_int32(env, args[0], &requestId) != napi_ok ||
        !ReadStringAllowEmpty(env, args[1], resultJson)) {
        napi_throw_type_error(env, nullptr, "completeHostAction 需要请求编号与结果 JSON");
        return nullptr;
    }
    HarmonyCompleteHostAction(requestId, resultJson.c_str());
    napi_value undefined;
    napi_get_undefined(env, &undefined);
    return undefined;
}

napi_value DeliverSharedPayload(napi_env env, napi_callback_info info) {
    napi_value args[1];
    size_t count = 1;
    std::string rawText;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 1 ||
        !ReadStringAllowEmpty(env, args[0], rawText)) {
        napi_throw_type_error(env, nullptr, "deliverSharedPayload 需要分享文本");
        return nullptr;
    }
    HarmonyDeliverSharedPayload(rawText.c_str());
    napi_value undefined;
    napi_get_undefined(env, &undefined);
    return undefined;
}

napi_value UpdateForeground(napi_env env, napi_callback_info info) {
    napi_value args[1];
    size_t count = 1;
    bool foreground = true;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 1 ||
        napi_get_value_bool(env, args[0], &foreground) != napi_ok) {
        napi_throw_type_error(env, nullptr, "updateForeground 需要布尔值");
        return nullptr;
    }
    HarmonyUpdateForeground(foreground ? 1 : 0);
    napi_value undefined;
    napi_get_undefined(env, &undefined);
    return undefined;
}

napi_value CreateController(napi_env env, napi_callback_info info) {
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
} // namespace

static napi_value Init(napi_env env, napi_value exports) {
    androidx_compose_ui_arkui_init(env, exports);
    RegisterHarmonyNativeBridges();
    const napi_property_descriptor methods[] = {
        {"MainArkUIViewController", nullptr, CreateController, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"registerHostBridge", nullptr, RegisterHostBridge, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"completeHostAction", nullptr, CompleteHostAction, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"deliverSharedPayload", nullptr, DeliverSharedPayload, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"updateForeground", nullptr, UpdateForeground, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"runReplay", nullptr, RunReplay, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"runArchiveReplay", nullptr, RunArchiveReplay, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"runModelReplay", nullptr, RunModelReplay, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"runReaderReplay", nullptr, RunReaderReplay, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"runShareReplay", nullptr, RunShareReplay, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"runAuthReplay", nullptr, RunAuthReplay, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"runAsrReplay", nullptr, RunAsrReplay, nullptr, nullptr, nullptr, napi_default, nullptr}
    };
    if (napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok) {
        napi_throw_error(env, nullptr, "无法注册阅读器或回放入口");
        return nullptr;
    }
    return exports;
}

NAPI_MODULE(entry, Init)
