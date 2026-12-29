#include "replay.h"

#include <ark_runtime/jsvm.h>
#include <hidebug/hidebug.h>
#include <hilog/log.h>

#include <chrono>
#include <cmath>
#include <cstring>
#include <functional>
#include <memory>
#include <stdexcept>
#include <string>

namespace {
#if defined(__aarch64__)
constexpr char ABI[] = "arm64-v8a";
#elif defined(__x86_64__)
constexpr char ABI[] = "x86_64";
#endif

void Check(JSVM_Status status, const char* operation) {
    if (status != JSVM_OK) {
        throw std::runtime_error(std::string(operation) + " status=" + std::to_string(status));
    }
}

struct Scope {
    std::function<JSVM_Status()> close;
    ~Scope() { if (close) close(); }
    void Finish(const char* operation) {
        const auto status = close();
        close = nullptr;
        Check(status, operation);
    }
};

JSVM_Value Echo(JSVM_Env env, JSVM_CallbackInfo info) {
    JSVM_Value input, buffer, copy;
    JSVM_TypedarrayType type;
    size_t count = 1, size;
    void *data, *output;
    if (OH_JSVM_GetCbInfo(env, info, &count, &input, nullptr, nullptr) != JSVM_OK || count != 1 ||
        OH_JSVM_GetTypedarrayInfo(env, input, &type, &size, &data, nullptr, nullptr) != JSVM_OK ||
        type != JSVM_UINT8_ARRAY) {
        OH_JSVM_ThrowTypeError(env, nullptr, "__nativeEcho 需要 Uint8Array");
        return nullptr;
    }
    if (OH_JSVM_CreateArraybuffer(env, size, &output, &buffer) != JSVM_OK ||
        OH_JSVM_CreateTypedarray(env, type, size, buffer, 0, &copy) != JSVM_OK) {
        OH_JSVM_ThrowError(env, nullptr, "无法创建回放字节副本");
        return nullptr;
    }
    // GetTypedarrayInfo 已将 data 移至视图首字节。
    if (size) std::memcpy(output, data, size);
    return copy;
}

JSVM_Value Evaluate(JSVM_Env env, const std::string& code, const char* phase) {
    JSVM_Value source, result;
    JSVM_Script script;
    Check(OH_JSVM_CreateStringUtf8(env, code.data(), code.size(), &source), "CreateStringUtf8");
    Check(OH_JSVM_CompileScript(env, source, nullptr, 0, false, nullptr, &script), "CompileScript");
    Check(OH_JSVM_RunScript(env, script, &result), phase);
    return result;
}

struct Session {
    JSVM_VM vm;
    JSVM_Env env;
    int& live;
    Session(JSVM_VM vm, int& live) : vm(vm), live(live) {
        static JSVM_CallbackStruct echo{Echo, nullptr};
        const JSVM_PropertyDescriptor method{"__nativeEcho", nullptr, &echo, nullptr, nullptr, nullptr, JSVM_NO_RECEIVER_CHECK};
        Check(OH_JSVM_CreateEnv(vm, 1, &method, &env), "CreateEnv");
        ++live;
    }
    ~Session() {
        if (OH_JSVM_DestroyEnv(env) == JSVM_OK) --live;
    }

    void Enter(const std::function<void(JSVM_Env)>& task) {
        JSVM_EnvScope context;
        JSVM_HandleScope handles;
        Check(OH_JSVM_OpenEnvScope(env, &context), "OpenEnvScope");
        Scope exit{[&] { return OH_JSVM_CloseEnvScope(env, context); }};
        Check(OH_JSVM_OpenHandleScope(env, &handles), "OpenHandleScope");
        Scope release{[&] { return OH_JSVM_CloseHandleScope(env, handles); }};
        task(env);
        release.Finish("CloseHandleScope");
        exit.Finish("CloseEnvScope");
    }
};

// 同一投递路径在会话存活时读回 JS 状态，队列里迟到的回调只持有弱引用。
auto StatusCallback(const std::shared_ptr<Session>& session, const std::string& id) {
    return [target = std::weak_ptr<Session>(session), id](std::string& state) {
        auto current = target.lock();
        if (!current) return false;
        current->Enter([&](JSVM_Env env) {
            bool pumped;
            Check(OH_JSVM_PumpMessageLoop(current->vm, &pumped), "PumpMessageLoop");
            Check(OH_JSVM_PerformMicrotaskCheckpoint(current->vm), "PerformMicrotaskCheckpoint");
            JSVM_Value result = Evaluate(env, "replayStatus()", "replayStatus");
            char text[513];
            size_t bytes;
            Check(OH_JSVM_GetValueStringUtf8(env, result, text, sizeof(text), &bytes), "replayStatus string");
            state.assign(text, bytes);
            if (state != "pending" && state.rfind("ok id=" + id + " ", 0) != 0) {
                throw std::runtime_error(id + " replayStatus: " + state);
            }
        });
        return true;
    };
}

int RunRound(JSVM_VM vm, const std::string& source, int round, int& live) {
    const auto start = std::chrono::steady_clock::now();
    auto video = std::make_shared<Session>(vm, live);
    auto general = std::make_shared<Session>(vm, live);
    for (auto& session : {video, general}) {
        session->Enter([&](JSVM_Env env) { Evaluate(env, source, "worker"); });
    }
    const auto suffix = "," + std::to_string(round) + ")";
    video->Enter([&](JSVM_Env env) { Evaluate(env, "startReplay('video'" + suffix, "video"); });
    general->Enter([&](JSVM_Env env) { Evaluate(env, "startReplay('general'" + suffix, "general"); });

    auto readVideo = StatusCallback(video, "video-" + std::to_string(round));
    auto readGeneral = StatusCallback(general, "general-" + std::to_string(round));
    std::string first = "pending", second = "pending";
    for (int tick = 0; first == "pending" || second == "pending"; ++tick) {
        if (tick == 256) throw std::runtime_error("回放未完成，请检查异步回调和计时器");
        if (first == "pending") readVideo(first);
        if (second == "pending") readGeneral(second);
    }
    video.reset();
    int dropped = !readVideo(first);
    general.reset();
    dropped += !readGeneral(second);
    if (live || dropped != 2) throw std::runtime_error("会话未释放或销毁后仍交付了回调");

    const auto elapsed = std::chrono::steady_clock::now() - start;
    const long long micros = std::chrono::duration_cast<std::chrono::microseconds>(elapsed).count();
    HiDebug_NativeMemInfo memory{};
    OH_HiDebug_GetAppNativeMemInfo(&memory);
    if (!memory.rss) throw std::runtime_error("HiDebug 未返回进程 RSS");
    OH_LOG_Print(LOG_APP, LOG_INFO, 0, "BiliScript",
        "JSVM round=%{public}d elapsed_us=%{public}lld rss_kib=%{public}u live=%{public}d "
        "late_dropped=%{public}d video=[%{public}s] general=[%{public}s]",
        round, micros, memory.rss, live, dropped, first.c_str(), second.c_str());
    return dropped;
}

struct Replay {
    napi_async_work work = nullptr;
    napi_deferred promise;
    std::string source;
    int rounds;
    std::string result;
    bool passed = false;
};

void Execute(napi_env, void* data) {
    auto& job = *static_cast<Replay*>(data);
    int round = 0;
    try {
        static const JSVM_Status init = OH_JSVM_Init(nullptr);
        Check(init, "Init");
        JSVM_VM vm;
        JSVM_VMScope scope;
        JSVM_CreateVMOptions options{};
        Check(OH_JSVM_CreateVM(&options, &vm), "CreateVM");
        Scope destroy{[&] { return OH_JSVM_DestroyVM(vm); }};
        Check(OH_JSVM_OpenVMScope(vm, &scope), "OpenVMScope");
        Scope exit{[&] { return OH_JSVM_CloseVMScope(vm, scope); }};
        int live = 0, dropped = 0;
        while (round < job.rounds) dropped += RunRound(vm, job.source, ++round, live);
        exit.Finish("CloseVMScope");
        destroy.Finish("DestroyVM");
        job.result = "ok rounds=" + std::to_string(round) + " live=" + std::to_string(live) +
            " late_dropped=" + std::to_string(dropped) + " abi=" + ABI;
        job.passed = true;
    } catch (const std::exception& error) {
        job.result = "JSVM round=" + std::to_string(round) + " failed: " + error.what();
    }
}

void Complete(napi_env env, napi_status status, void* data) {
    std::unique_ptr<Replay> job(static_cast<Replay*>(data));
    napi_delete_async_work(env, job->work);
    if (status != napi_ok) job->result = "JSVM 回放异步任务中断";
    napi_value text;
    if (napi_create_string_utf8(env, job->result.data(), job->result.size(), &text) != napi_ok) {
        napi_throw_error(env, nullptr, "JSVM 回放结果无法转为字符串");
        return;
    }
    if (job->passed && status == napi_ok) {
        napi_resolve_deferred(env, job->promise, text);
    } else {
        OH_LOG_Print(LOG_APP, LOG_ERROR, 0, "BiliScript", "%{public}s", job->result.c_str());
        napi_value error;
        if (napi_create_error(env, nullptr, text, &error) != napi_ok) error = text;
        napi_reject_deferred(env, job->promise, error);
    }
}
} // namespace

napi_value RunReplay(napi_env env, napi_callback_info info) {
    napi_value args[2], promise, name;
    size_t count = 2, size;
    napi_typedarray_type type;
    void* bytes;
    double rounds;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 2 ||
        napi_get_typedarray_info(env, args[0], &type, &size, &bytes, nullptr, nullptr) != napi_ok ||
        type != napi_uint8_array || !bytes || !size ||
        napi_get_value_double(env, args[1], &rounds) != napi_ok ||
        !(rounds >= 1 && rounds <= 50) || rounds != std::trunc(rounds)) {
        napi_throw_type_error(env, nullptr, "runReplay 需要非空 Uint8Array 脚本和 1 至 50 的整数轮次");
        return nullptr;
    }
    auto job = std::make_unique<Replay>();
    job->source.assign(static_cast<const char*>(bytes), size);
    job->rounds = static_cast<int>(rounds);
    if (napi_create_string_utf8(env, "BiliScriptReplay", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_async_work(env, nullptr, name, Execute, Complete, job.get(), &job->work) != napi_ok ||
        napi_create_promise(env, &job->promise, &promise) != napi_ok ||
        napi_queue_async_work(env, job->work) != napi_ok) {
        if (job->work) napi_delete_async_work(env, job->work);
        napi_throw_error(env, nullptr, "无法调度 JSVM 回放任务");
        return nullptr;
    }
    job.release();
    return promise;
}
