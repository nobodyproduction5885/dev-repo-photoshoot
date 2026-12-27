// The WGC readback path is reduced from the retained the project host-tested probe.
#pragma once
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <dwmapi.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Metadata.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <chrono>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace photoshoot {
using namespace winrt;
using namespace winrt::Windows::Graphics::Capture;
using namespace winrt::Windows::Graphics::DirectX;
using namespace winrt::Windows::Graphics::DirectX::Direct3D11;
using Clock = std::chrono::steady_clock;
constexpr int MaxDimension = 4096;
constexpr size_t MaxBytes = 64 * 1024 * 1024;
struct Refusal : std::exception {
    std::string code;
    explicit Refusal(std::string value) : code(std::move(value)) {}
    const char* what() const noexcept override { return code.c_str(); }
};
inline void require(bool condition, const char* code) { if (!condition) throw Refusal(code); }
struct Finally {
    std::function<void()> fn;
    ~Finally() { try { fn(); } catch (...) {} }
};
inline void dimensions(int width, int height) {
    require(width > 0 && height > 0 && width <= MaxDimension && height <= MaxDimension &&
        uint64_t(width) * height * 4 <= MaxBytes, "DIMENSION_LIMIT");
}
struct Image { int w = 0, h = 0; std::vector<uint8_t> pixels; };
Image capture(const GraphicsCaptureItem& item);
}
