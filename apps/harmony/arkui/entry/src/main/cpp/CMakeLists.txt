cmake_minimum_required(VERSION 3.16)
project(BiliScript LANGUAGES CXX)

set(ENTRY_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/../../..")
set(ABI "${CMAKE_OHOS_ARCH_ABI}")
if(NOT ABI)
    set(ABI "${OHOS_ARCH}")
endif()

set(COMPOSE_ROOT "${ENTRY_ROOT}/oh_modules/@cpf-kmp-cmp/compose")
if(DEFINED PACKAGE_FIND_FILE)
    include("${PACKAGE_FIND_FILE}")
    list(APPEND CMAKE_PREFIX_PATH "${COMPOSE_ROOT}")
    find_package(compose REQUIRED CONFIG)
else()
    # 独立编译时没有 Hvigor 生成的包配置，HAR 仅提供分架构的动态库。
    add_library(compose::skikobridge SHARED IMPORTED)
    set_target_properties(compose::skikobridge PROPERTIES
        IMPORTED_LOCATION "${COMPOSE_ROOT}/libs/${ABI}/libskikobridge.so"
    )
endif()

add_library(kn SHARED IMPORTED)
set_target_properties(kn PROPERTIES
    IMPORTED_LOCATION "${ENTRY_ROOT}/libs/${ABI}/libkn.so"
    INTERFACE_INCLUDE_DIRECTORIES "${CMAKE_CURRENT_SOURCE_DIR}/include/${ABI}"
)

add_library(entry SHARED napi_init.cpp replay.cpp audio_pcm.cpp)
set_source_files_properties(audio_pcm.cpp PROPERTIES COMPILE_OPTIONS "-O3;-ffp-contract=off")
target_compile_features(entry PRIVATE cxx_std_17)
# Skia 的桥接符号由 libkn.so 引用，--as-needed 会从 entry 里移除它们的提供方。
target_link_libraries(entry PRIVATE
    libace_napi.z.so libjsvm.so libhilog_ndk.z.so libohhidebug.so libicu.so kn
    "-Wl,--push-state,--no-as-needed" compose::skikobridge "-Wl,--pop-state"
    libc++_shared.so
)
