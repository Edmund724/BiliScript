#pragma once

#include <napi/native_api.h>

napi_value RunReplay(napi_env env, napi_callback_info info);
napi_value RunArchiveReplay(napi_env env, napi_callback_info info);
