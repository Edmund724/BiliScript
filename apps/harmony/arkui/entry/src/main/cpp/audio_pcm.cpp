#include "libkn_api.h"
#include "replay.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>

namespace {
// Kotlin 在每次调用期间固定数组。输入可能来自任意字节偏移的系统缓冲区。
int32_t FillPcm(const int8_t* input, int32_t inputFrames, int32_t rate, int32_t channels,
                int32_t targetRate, int32_t step, int32_t taps, const float* kernels,
                float* history, int64_t* position, int64_t time, int64_t limit,
                int8_t* output, int32_t capacity, float* peak) {
    int32_t written = 0;
    int64_t& frames = *position;
    const int64_t end = frames + inputFrames;
    while (written < capacity && time + (rate + 1) / 2 <= limit) {
        const int64_t last = time / targetRate + taps / 2;
        while (frames <= last) {
            int32_t sum = 0;
            if (input) {
                if (frames == end) return written;
                for (int32_t c = 0; c < channels; ++c) {
                    int16_t sample;
                    std::memcpy(&sample, input, sizeof(sample));
                    input += sizeof(sample);
                    sum += sample;
                }
            }
            history[frames & (taps - 1)] = static_cast<float>(sum) / channels;
            ++frames;
        }
        const float* kernel = kernels + (time % targetRate / step) * taps;
        float value = 0;
        for (int32_t i = 0; i < taps; ++i) {
            value += kernel[i] * history[(frames + i) & (taps - 1)];
        }
        const float normalized = std::clamp(value / 32768.0f, -1.0f, 1.0f);
        std::memcpy(output + written * sizeof(float), &normalized, sizeof(float));
        *peak = std::max(*peak, std::abs(normalized));
        ++written;
        time += rate;
    }
    return written;
}
} // namespace

void RegisterAudioPcm() {
    HarmonyRegisterAudioPcm(reinterpret_cast<void*>(&FillPcm));
}
