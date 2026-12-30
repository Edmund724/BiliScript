#pragma once

#include <napi/native_api.h>
#include <string>

bool ReadRequiredText(napi_env env, napi_value input, std::string& text);
void* ReaderSegments();
void RegisterHarmonyNativeBridges();
void RegisterAudioPcm();
napi_value RunReplay(napi_env env, napi_callback_info info);
napi_value RunArchiveReplay(napi_env env, napi_callback_info info);
napi_value RunModelReplay(napi_env env, napi_callback_info info);
napi_value RunReaderReplay(napi_env env, napi_callback_info info);
napi_value RunShareReplay(napi_env env, napi_callback_info info);
napi_value RunAuthReplay(napi_env env, napi_callback_info info);
napi_value RunAsrReplay(napi_env env, napi_callback_info info);
