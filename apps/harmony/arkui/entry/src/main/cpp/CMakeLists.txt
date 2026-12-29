cmake_minimum_required(VERSION 3.16)
project(BiliScript LANGUAGES CXX)

if(DEFINED PACKAGE_FIND_FILE)
    include("${PACKAGE_FIND_FILE}")
endif()
set(ENTRY_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/../../..")
list(APPEND CMAKE_PREFIX_PATH "${ENTRY_ROOT}/oh_modules/@cpf-kmp-cmp/compose")
find_package(compose REQUIRED CONFIG)

set(ABI "${CMAKE_OHOS_ARCH_ABI}")
if(NOT ABI)
    set(ABI "${OHOS_ARCH}")
endif()

add_library(kn SHARED IMPORTED)
set_target_properties(kn PROPERTIES
    IMPORTED_LOCATION "${ENTRY_ROOT}/libs/${ABI}/libkn.so"
    INTERFACE_INCLUDE_DIRECTORIES "${CMAKE_CURRENT_SOURCE_DIR}/include/${ABI}"
)

add_library(entry SHARED napi_init.cpp replay.cpp)
target_compile_features(entry PRIVATE cxx_std_17)
# Skia 的桥接符号由 libkn.so 引用，--as-needed 会从 entry 里移除它们的提供方。
target_link_libraries(entry PRIVATE
    libace_napi.z.so libjsvm.so libhilog_ndk.z.so libohhidebug.so kn
    "-Wl,--push-state,--no-as-needed" compose::skikobridge "-Wl,--pop-state"
    libc++_shared.so
)
