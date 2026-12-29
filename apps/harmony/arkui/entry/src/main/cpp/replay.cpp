#include "replay.h"
#include "libkn_api.h"

#include <ark_runtime/jsvm.h>
#include <hidebug/hidebug.h>
#include <hilog/log.h>
#include <unicode/ubrk.h>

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

std::string ReadString(JSVM_Env env, JSVM_Value value) {
    size_t count;
    Check(OH_JSVM_GetValueStringUtf8(env, value, nullptr, 0, &count), "StringUtf8 length");
    std::string text(count, '\0');
    Check(OH_JSVM_GetValueStringUtf8(env, value, text.data(), count + 1, &count), "StringUtf8");
    return text;
}

JSVM_Value Segments(JSVM_Env env, JSVM_CallbackInfo info) {
    try {
        JSVM_Value args[3], result;
        size_t count = 3, length;
        Check(OH_JSVM_GetCbInfo(env, info, &count, args, nullptr, nullptr), "Segments arguments");
        if (count != 3) throw std::invalid_argument("缺少分词参数");
        const auto locale = ReadString(env, args[1]);
        const auto granularity = ReadString(env, args[2]);
        UBreakIteratorType mode;
        if (granularity == "word") mode = UBRK_WORD;
        else if (granularity == "grapheme") mode = UBRK_CHARACTER;
        else if (granularity == "sentence") mode = UBRK_SENTENCE;
        else throw std::invalid_argument("分词粒度无效");

        // JS slice 与 ICU 的断点均使用 UTF-16 码元索引。
        Check(OH_JSVM_GetValueStringUtf16(env, args[0], nullptr, 0, &length), "StringUtf16 length");
        if (length > INT32_MAX) throw std::length_error("分词文本过长");
        std::u16string text(length, u'\0');
        Check(OH_JSVM_GetValueStringUtf16(env, args[0], text.data(), length + 1, &length), "StringUtf16");
        UErrorCode code = U_ZERO_ERROR;
        std::unique_ptr<UBreakIterator, decltype(&ubrk_close)> iterator(
            ubrk_open(mode, locale.c_str(), text.data(), static_cast<int32_t>(length), &code), ubrk_close);
        if (U_FAILURE(code) || !iterator) throw std::runtime_error("ICU 分词初始化失败");

        std::string boundaries = "[";
        for (int32_t end = ubrk_next(iterator.get()); end != UBRK_DONE; end = ubrk_next(iterator.get())) {
            if (boundaries.size() > 1) boundaries += ',';
            boundaries += std::to_string(end);
            const bool word = mode == UBRK_WORD && ubrk_getRuleStatus(iterator.get()) >= UBRK_WORD_NONE_LIMIT;
            boundaries += word ? ",true" : ",false";
        }
        boundaries += ']';
        Check(OH_JSVM_CreateStringUtf8(env, boundaries.data(), boundaries.size(), &result), "Segments result");
        return result;
    } catch (const std::exception& error) {
        OH_JSVM_ThrowError(env, nullptr, error.what());
        return nullptr;
    }
}

void CheckScript(JSVM_Env env, JSVM_Status status, const char* operation, const char* phase) {
    if (status == JSVM_OK) return;
    std::string message = std::string(operation) + " status=" + std::to_string(status) + " phase=" + phase;
    bool pending;
    JSVM_Value exception, text;
    char detail[257];
    if (OH_JSVM_IsExceptionPending(env, &pending) == JSVM_OK && pending &&
        OH_JSVM_GetAndClearLastException(env, &exception) == JSVM_OK && exception &&
        OH_JSVM_CoerceToString(env, exception, &text) == JSVM_OK &&
        OH_JSVM_GetValueStringUtf8(env, text, detail, sizeof(detail), nullptr) == JSVM_OK) {
        message += " ";
        message.append(detail, std::strcspn(detail, "\r\n"));
    }
    throw std::runtime_error(message);
}

JSVM_Value Evaluate(JSVM_Env env, const std::string& code, const char* phase) {
    JSVM_Value source, result;
    JSVM_Script script;
    Check(OH_JSVM_CreateStringUtf8(env, code.data(), code.size(), &source), "CreateStringUtf8");
    const auto status = OH_JSVM_CompileScript(env, source, nullptr, 0, false, nullptr, &script);
    CheckScript(env, status, "CompileScript", phase);
    CheckScript(env, OH_JSVM_RunScript(env, script, &result), "RunScript", phase);
    return result;
}

struct Session {
    JSVM_VM vm;
    JSVM_Env env;
    int& live;
    Session(JSVM_VM vm, int& live) : vm(vm), live(live) {
        static JSVM_CallbackStruct echo{Echo, nullptr};
        static JSVM_CallbackStruct segments{Segments, nullptr};
        const JSVM_PropertyDescriptor methods[] = {
            {"__nativeEcho", nullptr, &echo, nullptr, nullptr, nullptr, JSVM_NO_RECEIVER_CHECK},
            {"__winterSegments", nullptr, &segments, nullptr, nullptr, nullptr, JSVM_NO_RECEIVER_CHECK}
        };
        Check(OH_JSVM_CreateEnv(vm, sizeof(methods) / sizeof(methods[0]), methods, &env), "CreateEnv");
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
            state = ReadString(env, result);
            if (state.size() > 512) throw std::length_error("回放摘要超过 512 字节");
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
    video->Enter([&](JSVM_Env env) { Evaluate(env, source, "worker-video"); });
    general->Enter([&](JSVM_Env env) { Evaluate(env, source, "worker-general"); });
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
        const std::unique_ptr<const char, void (*)(const char*)> protocols(
            ReplayMobileProtocols(), libkn_symbols()->DisposeString);
        if (!protocols || std::strncmp(protocols.get(), "ok ", 3) != 0) {
            throw std::runtime_error(std::string("Kotlin protocols: ") + (protocols ? protocols.get() : "no result"));
        }
        OH_LOG_Print(LOG_APP, LOG_INFO, 0, "BiliScript", "JSVM protocols %{public}s", protocols.get());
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
