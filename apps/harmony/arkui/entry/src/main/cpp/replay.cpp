#include "libkn_api.h"
#include "replay.h"

#include <ark_runtime/jsvm.h>
#include <hidebug/hidebug.h>
#include <hilog/log.h>
#include <unicode/ubrk.h>

#include <chrono>
#include <cmath>
#include <cstdio>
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

JSVM_CallbackStruct segments{Segments, nullptr};

enum class ReplayKind { WORKER, ARCHIVE, MODEL, SHARE, AUTH, ASR, READER };

struct Replay {
    ReplayKind kind = ReplayKind::WORKER;
    napi_async_work work = nullptr;
    napi_deferred promise;
    std::string worker;
    std::string scenario;
    std::string network;
    std::string directory;
    std::string cacheDir;
    std::string bundle;
    std::string phase;
    int rounds = 1;
    std::string result;
    bool passed = false;
};

int RunRound(JSVM_VM vm, const Replay& job, int round, int& live) {
    const auto start = std::chrono::steady_clock::now();
    const std::unique_ptr<const char, void (*)(const char*)> result(
        ReplayWorkerRound(vm, &segments, job.worker.c_str(), job.scenario.c_str(), round),
        libkn_symbols()->DisposeString);
    int dropped;
    if (!result || std::sscanf(result.get(), "ok live=%d late_dropped=%d", &live, &dropped) != 2) {
        throw std::runtime_error(result ? result.get() : "Kotlin 未返回会话结果");
    }
    const auto elapsed = std::chrono::steady_clock::now() - start;
    const long long micros = std::chrono::duration_cast<std::chrono::microseconds>(elapsed).count();
    HiDebug_NativeMemInfo memory{};
    OH_HiDebug_GetAppNativeMemInfo(&memory);
    if (!memory.rss) throw std::runtime_error("HiDebug 未返回进程 RSS");
    OH_LOG_Print(LOG_APP, LOG_INFO, 0, "BiliScript",
        "JSVM round=%{public}d elapsed_us=%{public}lld rss_kib=%{public}u %{public}s",
        round, micros, memory.rss, result.get() + 3);
    return dropped;
}

void Execute(napi_env, void* data) {
    auto& job = *static_cast<Replay*>(data);
    if (job.kind == ReplayKind::ARCHIVE) {
        const std::unique_ptr<const char, void (*)(const char*)> result(
            ReplayArchive(job.directory.c_str(), job.bundle.c_str(), job.phase.c_str()),
            libkn_symbols()->DisposeString);
        job.result = result ? result.get() : "书架回放未返回结果";
        job.passed = job.result.rfind("ok ", 0) == 0;
        return;
    }
    if (job.kind == ReplayKind::READER) {
        const std::unique_ptr<const char, void (*)(const char*)> result(
            ReplayReader(&segments, job.worker.c_str(), job.directory.c_str(), job.bundle.c_str(),
                         job.scenario.c_str(), job.phase.c_str()), libkn_symbols()->DisposeString);
        job.result = result ? result.get() : "阅读器回放未返回结果";
        job.passed = job.result.rfind("ok ", 0) == 0;
        return;
    }
    if (job.kind == ReplayKind::MODEL) {
        const std::unique_ptr<const char, void (*)(const char*)> result(
            ReplayModel(&segments, job.worker.c_str(), job.directory.c_str(), job.bundle.c_str(), job.phase.c_str()),
            libkn_symbols()->DisposeString);
        job.result = result ? result.get() : "模型回放未返回结果";
        job.passed = job.result.rfind("ok ", 0) == 0;
        return;
    }
    if (job.kind == ReplayKind::SHARE) {
        const std::unique_ptr<const char, void (*)(const char*)> result(
            ReplayShare(&segments, job.worker.c_str(), job.cacheDir.c_str(), job.directory.c_str(), job.bundle.c_str()),
            libkn_symbols()->DisposeString);
        job.result = result ? result.get() : "分享回放未返回结果";
        job.passed = job.result.rfind("ok ", 0) == 0;
        return;
    }
    if (job.kind == ReplayKind::AUTH) {
        const std::unique_ptr<const char, void (*)(const char*)> result(
            ReplayAuth(&segments, job.worker.c_str(), job.directory.c_str(), job.bundle.c_str(), job.phase.c_str()),
            libkn_symbols()->DisposeString);
        job.result = result ? result.get() : "账号回放未返回结果";
        job.passed = job.result.rfind("ok ", 0) == 0;
        return;
    }
    if (job.kind == ReplayKind::ASR) {
        const std::unique_ptr<const char, void (*)(const char*)> result(
            ReplayAsr(&segments, job.directory.c_str(), job.bundle.c_str(), job.phase.c_str()),
            libkn_symbols()->DisposeString);
        job.result = result ? result.get() : "语音识别配置回放未返回结果";
        job.passed = job.result.rfind("ok ", 0) == 0;
        return;
    }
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
        if (job.network.empty()) {
            int live = 0, dropped = 0;
            while (round < job.rounds) dropped += RunRound(vm, job, ++round, live);
            job.result = "ok rounds=" + std::to_string(round) + " live=" + std::to_string(live) +
                " late_dropped=" + std::to_string(dropped) + " abi=" + ABI;
        } else {
            const std::unique_ptr<const char, void (*)(const char*)> result(
                ReplayNetwork(vm, &segments, job.worker.c_str(), job.scenario.c_str(), job.network.c_str()),
                libkn_symbols()->DisposeString);
            if (!result || std::strncmp(result.get(), "ok ", 3)) {
                throw std::runtime_error(result ? result.get() : "网络回放未返回结果");
            }
            job.result = result.get();
        }
        exit.Finish("CloseVMScope");
        destroy.Finish("DestroyVM");
        job.passed = true;
    } catch (const std::exception& error) {
        job.result = job.network.empty() ? "JSVM round=" + std::to_string(round) + " failed: " + error.what() :
            job.network + " " + error.what();
    }
}

void Complete(napi_env env, napi_status status, void* data) {
    std::unique_ptr<Replay> job(static_cast<Replay*>(data));
    napi_delete_async_work(env, job->work);
    if (status != napi_ok) job->result = "回放异步任务中断";
    napi_value text;
    if (napi_create_string_utf8(env, job->result.data(), job->result.size(), &text) != napi_ok) {
        napi_throw_error(env, nullptr, "回放结果无法转为字符串");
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

napi_value Queue(napi_env env, std::unique_ptr<Replay> job) {
    napi_value promise, name;
    if (napi_create_string_utf8(env, "BiliScriptReplay", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_async_work(env, nullptr, name, Execute, Complete, job.get(), &job->work) != napi_ok ||
        napi_create_promise(env, &job->promise, &promise) != napi_ok ||
        napi_queue_async_work(env, job->work) != napi_ok) {
        if (job->work) napi_delete_async_work(env, job->work);
        napi_throw_error(env, nullptr, "无法调度回放任务");
        return nullptr;
    }
    job.release();
    return promise;
}

bool ReadUint8Text(napi_env env, napi_value input, std::string& source) {
    napi_typedarray_type type;
    size_t size;
    void* bytes;
    if (napi_get_typedarray_info(env, input, &type, &size, &bytes, nullptr, nullptr) != napi_ok ||
        type != napi_uint8_array || !bytes || !size || std::memchr(bytes, 0, size)) return false;
    source.assign(static_cast<const char*>(bytes), size);
    return true;
}
} // namespace

bool ReadRequiredText(napi_env env, napi_value input, std::string& text) {
    size_t length;
    if (napi_get_value_string_utf8(env, input, nullptr, 0, &length) != napi_ok || !length) return false;
    text.resize(length);
    return napi_get_value_string_utf8(env, input, text.data(), length + 1, &length) == napi_ok;
}

void* ReaderSegments() { return &segments; }

void RegisterHarmonyNativeBridges() {
    HarmonyRegisterSegments(&segments);
    RegisterAudioPcm();
}

napi_value RunArchiveReplay(napi_env env, napi_callback_info info) {
    napi_value args[3];
    size_t count = 3;
    auto job = std::make_unique<Replay>();
    job->kind = ReplayKind::ARCHIVE;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 3 ||
        !ReadRequiredText(env, args[0], job->directory) || !ReadRequiredText(env, args[1], job->bundle) ||
        !ReadRequiredText(env, args[2], job->phase)) {
        napi_throw_type_error(env, nullptr, "书架回放需要应用数据库目录、包名与阶段");
        return nullptr;
    }
    return Queue(env, std::move(job));
}

napi_value RunReaderReplay(napi_env env, napi_callback_info info) {
    napi_value args[5];
    size_t count = 5;
    auto job = std::make_unique<Replay>();
    job->kind = ReplayKind::READER;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 5 ||
        !ReadUint8Text(env, args[0], job->worker) ||
        !ReadRequiredText(env, args[1], job->directory) ||
        !ReadRequiredText(env, args[2], job->bundle) ||
        !ReadRequiredText(env, args[3], job->scenario) ||
        !ReadRequiredText(env, args[4], job->phase)) {
        napi_throw_type_error(env, nullptr, "阅读器回放需要 worker、数据库目录、包名、场景与阶段");
        return nullptr;
    }
    return Queue(env, std::move(job));
}

napi_value RunModelReplay(napi_env env, napi_callback_info info) {
    napi_value args[4];
    size_t count = 4;
    auto job = std::make_unique<Replay>();
    job->kind = ReplayKind::MODEL;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 4 ||
        !ReadUint8Text(env, args[0], job->worker) ||
        !ReadRequiredText(env, args[1], job->directory) ||
        !ReadRequiredText(env, args[2], job->bundle) ||
        !ReadRequiredText(env, args[3], job->phase)) {
        napi_throw_type_error(env, nullptr, "模型回放需要 worker、数据库目录、包名与阶段");
        return nullptr;
    }
    return Queue(env, std::move(job));
}

napi_value RunShareReplay(napi_env env, napi_callback_info info) {
    napi_value args[4];
    size_t count = 4;
    auto job = std::make_unique<Replay>();
    job->kind = ReplayKind::SHARE;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 4 ||
        !ReadUint8Text(env, args[0], job->worker) ||
        !ReadRequiredText(env, args[1], job->cacheDir) ||
        !ReadRequiredText(env, args[2], job->directory) ||
        !ReadRequiredText(env, args[3], job->bundle)) {
        napi_throw_type_error(env, nullptr, "分享回放需要 worker、缓存目录、数据库目录与包名");
        return nullptr;
    }
    return Queue(env, std::move(job));
}

napi_value RunAuthReplay(napi_env env, napi_callback_info info) {
    napi_value args[4];
    size_t count = 4;
    auto job = std::make_unique<Replay>();
    job->kind = ReplayKind::AUTH;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 4 ||
        !ReadUint8Text(env, args[0], job->worker) ||
        !ReadRequiredText(env, args[1], job->directory) ||
        !ReadRequiredText(env, args[2], job->bundle) ||
        !ReadRequiredText(env, args[3], job->phase)) {
        napi_throw_type_error(env, nullptr, "账号回放需要 worker、数据库目录、包名与阶段");
        return nullptr;
    }
    return Queue(env, std::move(job));
}

napi_value RunAsrReplay(napi_env env, napi_callback_info info) {
    napi_value args[3];
    size_t count = 3;
    auto job = std::make_unique<Replay>();
    job->kind = ReplayKind::ASR;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 3 ||
        !ReadRequiredText(env, args[0], job->directory) ||
        !ReadRequiredText(env, args[1], job->bundle) ||
        !ReadRequiredText(env, args[2], job->phase)) {
        napi_throw_type_error(env, nullptr, "语音识别回放需要数据库目录、包名与阶段");
        return nullptr;
    }
    return Queue(env, std::move(job));
}

napi_value RunReplay(napi_env env, napi_callback_info info) {
    napi_value args[4];
    size_t count = 4;
    double rounds;
    auto job = std::make_unique<Replay>();
    job->kind = ReplayKind::WORKER;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count < 3 ||
        !ReadUint8Text(env, args[0], job->worker) || !ReadUint8Text(env, args[1], job->scenario) ||
        napi_get_value_double(env, args[2], &rounds) != napi_ok ||
        !(rounds >= 1 && rounds <= 50) || rounds != std::trunc(rounds)) {
        napi_throw_type_error(env, nullptr, "runReplay 需要 worker 和回放脚本的 UTF-8 字节及 1 至 50 的整数轮次");
        return nullptr;
    }
    job->rounds = static_cast<int>(rounds);
    if (count == 4) {
        char phase[8];
        size_t size;
        if (napi_get_value_string_utf8(env, args[3], phase, sizeof(phase), &size) != napi_ok ||
            (std::string(phase, size) != "seed" && std::string(phase, size) != "verify")) {
            napi_throw_type_error(env, nullptr, "网络回放阶段应为 seed 或 verify");
            return nullptr;
        }
        job->network.assign(phase, size);
    }
    return Queue(env, std::move(job));
}
