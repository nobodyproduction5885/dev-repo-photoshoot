// Protocol 1: bounded UTF-8 JSON lines; a successful capture header is followed
// by exactly byteLength BGRA bytes. No paths, pixels or diagnostics go to disk.
#include "capture.hpp"
#include <winrt/Windows.Data.Json.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <algorithm>
#include <atomic>
#include <fcntl.h>
#include <io.h>
#include <iostream>
#include <memory>
#include <thread>
#include <UIAutomation.h>

using namespace photoshoot;
using namespace winrt::Windows::Data::Json;
static std::atomic<uint64_t> operationDeadline{0}, activity{GetTickCount64()};
static std::atomic<bool> finished{false};
static uint64_t now() { return GetTickCount64(); }
static JsonValue text(const std::wstring& s) { return JsonValue::CreateStringValue(s); }
static JsonValue text(const char* s) { return JsonValue::CreateStringValue(to_hstring(s)); }
static JsonValue number(double n) { return JsonValue::CreateNumberValue(n); }
static JsonValue jsonBool(bool b) { return JsonValue::CreateBooleanValue(b); }
static std::wstring field(const JsonObject& request, const wchar_t* key, size_t maximum) {
    require(request.HasKey(key) && request.GetNamedValue(key).ValueType() == JsonValueType::String, "BAD_REQUEST");
    std::wstring value(request.GetNamedString(key));
    require(!value.empty() && value.size() <= maximum && value.find(L'\0') == value.npos, "BAD_REQUEST");
    return value;
}
static std::wstring decimal(uint64_t value) { return std::to_wstring(value); }
static DWORD integrity(HANDLE process) {
    HANDLE raw = nullptr;
    require(OpenProcessToken(process, TOKEN_QUERY, &raw), "IDENTITY_UNAVAILABLE");
    handle token(raw);
    DWORD size = 0;
    GetTokenInformation(token.get(), TokenIntegrityLevel, nullptr, 0, &size);
    require(size > 0 && size <= 4096, "IDENTITY_UNAVAILABLE");
    std::vector<BYTE> bytes(size);
    require(GetTokenInformation(token.get(), TokenIntegrityLevel, bytes.data(), size, &size), "IDENTITY_UNAVAILABLE");
    auto sid = reinterpret_cast<TOKEN_MANDATORY_LABEL*>(bytes.data())->Label.Sid;
    require(IsValidSid(sid) && *GetSidSubAuthorityCount(sid) > 0, "IDENTITY_UNAVAILABLE");
    return *GetSidSubAuthority(sid, *GetSidSubAuthorityCount(sid) - 1);
}
static std::wstring fileIdentity(HANDLE file) {
    FILE_ID_INFO id{};
    require(GetFileInformationByHandleEx(file, FileIdInfo, &id, sizeof(id)), "IDENTITY_UNAVAILABLE");
    std::wstring result = decimal(id.VolumeSerialNumber) + L":";
    constexpr wchar_t digits[] = L"0123456789abcdef";
    for (BYTE b : id.FileId.Identifier) { result += digits[b >> 4]; result += digits[b & 15]; }
    return result;
}
struct Identity {
    HWND hwnd{};
    DWORD pid{}, tid{}, il{}, affinity{};
    uint64_t created{};
    std::wstring path, executable, fileId, cls, title;
    RECT bounds{};
    bool visible{}, minimized{}, cloaked{}, protectionKnown{};
};
static Identity inspect(HWND hwnd) {
    require(hwnd && IsWindow(hwnd) && GetAncestor(hwnd, GA_ROOT) == hwnd, "IDENTITY_MISMATCH");
    Identity i; i.hwnd = hwnd;
    i.tid = GetWindowThreadProcessId(hwnd, &i.pid);
    require(i.pid && i.tid, "IDENTITY_UNAVAILABLE");
    handle process(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, i.pid));
    require(bool(process), "IDENTITY_UNAVAILABLE");
    wchar_t buffer[32768]{}; DWORD length = 32768;
    require(QueryFullProcessImageNameW(process.get(), 0, buffer, &length), "IDENTITY_UNAVAILABLE");
    handle file(CreateFileW(buffer, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
    require(bool(file) && file.get() != INVALID_HANDLE_VALUE, "IDENTITY_UNAVAILABLE");
    length = GetFinalPathNameByHandleW(file.get(), buffer, 32768, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
    require(length > 0 && length < 32768, "IDENTITY_UNAVAILABLE");
    i.path.assign(buffer, length); i.fileId = fileIdentity(file.get());
    i.executable = i.path.substr(i.path.find_last_of(L"\\/") + 1);
    FILETIME created{}, exit{}, kernel{}, user{};
    require(GetProcessTimes(process.get(), &created, &exit, &kernel, &user), "IDENTITY_UNAVAILABLE");
    i.created = (uint64_t(created.dwHighDateTime) << 32) | created.dwLowDateTime;
    i.il = integrity(process.get());
    int count = GetClassNameW(hwnd, buffer, 256);
    require(count > 0 && count < 255, "IDENTITY_UNAVAILABLE"); i.cls.assign(buffer, count);
    count = GetWindowTextW(hwnd, buffer, 513);
    require(count < 512, "TITLE_LIMIT"); i.title.assign(buffer, count);
    require(GetWindowRect(hwnd, &i.bounds), "IDENTITY_UNAVAILABLE");
    i.visible = IsWindowVisible(hwnd); i.minimized = IsIconic(hwnd);
    DWORD cloaked = 0;
    require(SUCCEEDED(DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))), "STATE_UNAVAILABLE");
    i.cloaked = cloaked != 0;
    i.protectionKnown = GetWindowDisplayAffinity(hwnd, &i.affinity);
    return i;
}
static const char* stateRefusal(const Identity& i) {
    if (i.il > integrity(GetCurrentProcess())) return "HIGHER_INTEGRITY";
    if (!i.visible) return "NOT_VISIBLE";
    if (i.minimized) return "MINIMIZED";
    if (i.cloaked) return "CLOAKED";
    if (!i.protectionKnown) return "PROTECTION_UNAVAILABLE";
    if (i.affinity != WDA_NONE) return "PROTECTED";
    return "OK";
}
static JsonObject evidence(const Identity& i) {
    JsonObject o;
    o.SetNamedValue(L"hwnd", text(decimal(reinterpret_cast<uintptr_t>(i.hwnd))));
    o.SetNamedValue(L"pid", number(i.pid)); o.SetNamedValue(L"threadId", number(i.tid));
    o.SetNamedValue(L"created", text(decimal(i.created)));
    o.SetNamedValue(L"executablePath", text(i.path)); o.SetNamedValue(L"executable", text(i.executable));
    o.SetNamedValue(L"executableFileId", text(i.fileId)); o.SetNamedValue(L"windowClass", text(i.cls));
    o.SetNamedValue(L"title", text(i.title)); o.SetNamedValue(L"integrity", number(i.il));
    JsonArray bounds; for (LONG value : {i.bounds.left, i.bounds.top, i.bounds.right, i.bounds.bottom}) bounds.Append(number(value));
    o.SetNamedValue(L"bounds", bounds); o.SetNamedValue(L"visible", jsonBool(i.visible));
    o.SetNamedValue(L"minimized", jsonBool(i.minimized)); o.SetNamedValue(L"cloaked", jsonBool(i.cloaked));
    o.SetNamedValue(L"protectionKnown", jsonBool(i.protectionKnown)); o.SetNamedValue(L"displayAffinity", number(i.affinity));
    o.SetNamedValue(L"refusal", text(stateRefusal(i)));
    return o;
}

static std::wstring boundedBstr(const std::function<HRESULT(BSTR*)>& getter, size_t maximum) {
    BSTR raw = nullptr;
    const auto hr = getter(&raw);
    if (FAILED(hr) || !raw) { if (raw) SysFreeString(raw); return L""; }
    std::wstring value(raw, SysStringLen(raw)); SysFreeString(raw);
    if (value.size() > maximum) value.resize(maximum);
    return value;
}
static const wchar_t* controlTypeName(CONTROLTYPEID value) {
    switch (value) {
    case UIA_ButtonControlTypeId: return L"button";
    case UIA_CalendarControlTypeId: return L"calendar";
    case UIA_CheckBoxControlTypeId: return L"checkbox";
    case UIA_ComboBoxControlTypeId: return L"combobox";
    case UIA_EditControlTypeId: return L"edit";
    case UIA_HyperlinkControlTypeId: return L"link";
    case UIA_ImageControlTypeId: return L"image";
    case UIA_ListItemControlTypeId: return L"listitem";
    case UIA_ListControlTypeId: return L"list";
    case UIA_MenuControlTypeId: return L"menu";
    case UIA_MenuBarControlTypeId: return L"menubar";
    case UIA_MenuItemControlTypeId: return L"menuitem";
    case UIA_ProgressBarControlTypeId: return L"progressbar";
    case UIA_RadioButtonControlTypeId: return L"radio";
    case UIA_ScrollBarControlTypeId: return L"scrollbar";
    case UIA_SliderControlTypeId: return L"slider";
    case UIA_SpinnerControlTypeId: return L"spinner";
    case UIA_StatusBarControlTypeId: return L"statusbar";
    case UIA_TabControlTypeId: return L"tab";
    case UIA_TabItemControlTypeId: return L"tabitem";
    case UIA_TextControlTypeId: return L"text";
    case UIA_ToolBarControlTypeId: return L"toolbar";
    case UIA_ToolTipControlTypeId: return L"tooltip";
    case UIA_TreeControlTypeId: return L"tree";
    case UIA_TreeItemControlTypeId: return L"treeitem";
    case UIA_CustomControlTypeId: return L"custom";
    case UIA_GroupControlTypeId: return L"group";
    case UIA_ThumbControlTypeId: return L"thumb";
    case UIA_DataGridControlTypeId: return L"datagrid";
    case UIA_DataItemControlTypeId: return L"dataitem";
    case UIA_DocumentControlTypeId: return L"document";
    case UIA_WindowControlTypeId: return L"window";
    case UIA_PaneControlTypeId: return L"pane";
    case UIA_HeaderControlTypeId: return L"header";
    case UIA_HeaderItemControlTypeId: return L"headeritem";
    case UIA_TableControlTypeId: return L"table";
    case UIA_TitleBarControlTypeId: return L"titlebar";
    case UIA_SeparatorControlTypeId: return L"separator";
    default: return L"unknown";
    }
}
static bool patternSupported(IUIAutomationElement* element, PATTERNID patternId) {
    IUnknown* raw = nullptr;
    const auto hr = element->GetCurrentPattern(patternId, &raw);
    if (raw) raw->Release();
    return SUCCEEDED(hr) && raw != nullptr;
}
static void appendUiaNode(
    IUIAutomationTreeWalker* walker,
    IUIAutomationElement* element,
    int parent,
    int depth,
    const RECT& windowBounds,
    JsonArray& nodes,
    bool& truncated,
    uint64_t started
) {
    if (nodes.Size() >= 128 || depth > 6 || now() - started > 2000) { truncated = true; return; }
    const auto id = int(nodes.Size());
    BOOL enabled = FALSE, offscreen = FALSE, keyboardFocusable = FALSE, password = FALSE;
    CONTROLTYPEID controlType = 0;
    RECT bounds{};
    element->get_CurrentIsEnabled(&enabled);
    element->get_CurrentIsOffscreen(&offscreen);
    element->get_CurrentIsKeyboardFocusable(&keyboardFocusable);
    element->get_CurrentIsPassword(&password);
    element->get_CurrentControlType(&controlType);
    element->get_CurrentBoundingRectangle(&bounds);
    const auto automationId = boundedBstr([&](BSTR* out) { return element->get_CurrentAutomationId(out); }, 256);
    const auto className = boundedBstr([&](BSTR* out) { return element->get_CurrentClassName(out); }, 128);
    const auto frameworkId = boundedBstr([&](BSTR* out) { return element->get_CurrentFrameworkId(out); }, 64);
    const auto name = password ? L"" : boundedBstr([&](BSTR* out) { return element->get_CurrentName(out); }, 256);

    JsonObject node;
    node.SetNamedValue(L"id", text(L"n" + std::to_wstring(id)));
    node.SetNamedValue(L"parentId", parent < 0 ? JsonValue::CreateNullValue() : text(L"n" + std::to_wstring(parent)));
    node.SetNamedValue(L"depth", number(depth));
    node.SetNamedValue(L"automationId", text(automationId));
    node.SetNamedValue(L"controlType", number(controlType));
    node.SetNamedValue(L"controlTypeName", text(controlTypeName(controlType)));
    node.SetNamedValue(L"name", text(name));
    node.SetNamedValue(L"className", text(className));
    node.SetNamedValue(L"frameworkId", text(frameworkId));
    node.SetNamedValue(L"enabled", jsonBool(enabled != FALSE));
    node.SetNamedValue(L"offscreen", jsonBool(offscreen != FALSE));
    node.SetNamedValue(L"keyboardFocusable", jsonBool(keyboardFocusable != FALSE));
    node.SetNamedValue(L"password", jsonBool(password != FALSE));
    JsonArray relativeBounds;
    relativeBounds.Append(number(bounds.left - windowBounds.left));
    relativeBounds.Append(number(bounds.top - windowBounds.top));
    relativeBounds.Append(number(bounds.right - bounds.left));
    relativeBounds.Append(number(bounds.bottom - bounds.top));
    node.SetNamedValue(L"bounds", relativeBounds);
    JsonObject patterns;
    patterns.SetNamedValue(L"invoke", jsonBool(patternSupported(element, UIA_InvokePatternId)));
    patterns.SetNamedValue(L"value", jsonBool(patternSupported(element, UIA_ValuePatternId)));
    patterns.SetNamedValue(L"selectionItem", jsonBool(patternSupported(element, UIA_SelectionItemPatternId)));
    patterns.SetNamedValue(L"toggle", jsonBool(patternSupported(element, UIA_TogglePatternId)));
    patterns.SetNamedValue(L"expandCollapse", jsonBool(patternSupported(element, UIA_ExpandCollapsePatternId)));
    node.SetNamedValue(L"patterns", patterns);
    nodes.Append(node);

    com_ptr<IUIAutomationElement> child;
    if (depth >= 6) {
        if (SUCCEEDED(walker->GetFirstChildElement(element, child.put())) && child) truncated = true;
        return;
    }
    if (FAILED(walker->GetFirstChildElement(element, child.put())) || !child) return;
    while (child) {
        if (nodes.Size() >= 128 || now() - started > 2000) { truncated = true; return; }
        appendUiaNode(walker, child.get(), id, depth + 1, windowBounds, nodes, truncated, started);
        com_ptr<IUIAutomationElement> next;
        if (FAILED(walker->GetNextSiblingElement(child.get(), next.put()))) return;
        child = std::move(next);
    }
}
static JsonObject inspectUia(HWND hwnd, const RECT& windowBounds) {
    try {
        com_ptr<IUIAutomation> automation;
        check_hresult(CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_IUIAutomation, automation.put_void()));
        com_ptr<IUIAutomationElement> root;
        check_hresult(automation->ElementFromHandle(hwnd, root.put()));
        require(bool(root), "UIA_UNAVAILABLE");
        com_ptr<IUIAutomationTreeWalker> walker;
        check_hresult(automation->get_ControlViewWalker(walker.put()));
        require(bool(walker), "UIA_UNAVAILABLE");
        JsonArray nodes;
        bool truncated = false;
        const auto started = now();
        appendUiaNode(walker.get(), root.get(), -1, 0, windowBounds, nodes, truncated, started);
        JsonObject result;
        result.SetNamedValue(L"nodes", nodes);
        result.SetNamedValue(L"truncated", jsonBool(truncated));
        return result;
    } catch (const hresult_error&) {
        throw Refusal("UIA_UNAVAILABLE");
    }
}
static std::wstring boundedString(const JsonObject& object, const wchar_t* key, size_t maximum, bool allowEmpty = true) {
    require(object.HasKey(key) && object.GetNamedValue(key).ValueType() == JsonValueType::String, "BAD_REQUEST");
    std::wstring value(object.GetNamedString(key));
    require((allowEmpty || !value.empty()) && value.size() <= maximum && value.find(L'\0') == value.npos, "BAD_REQUEST");
    return value;
}
static RECT reviewedRelativeBounds(const JsonObject& target) {
    require(target.HasKey(L"bounds") && target.GetNamedValue(L"bounds").ValueType() == JsonValueType::Array, "BAD_REQUEST");
    const auto values = target.GetNamedArray(L"bounds");
    require(values.Size() == 4, "BAD_REQUEST");
    LONG parsed[4]{};
    for (uint32_t index = 0; index < 4; ++index) {
        require(values.GetAt(index).ValueType() == JsonValueType::Number, "BAD_REQUEST");
        const double value = values.GetNumberAt(index);
        require(value >= -65536 && value <= 65536 && value == LONG(value), "BAD_REQUEST");
        parsed[index] = LONG(value);
    }
    return RECT{parsed[0], parsed[1], parsed[0] + parsed[2], parsed[1] + parsed[3]};
}
static void findReviewedUiaMatches(
    IUIAutomationTreeWalker* walker,
    IUIAutomationElement* element,
    int depth,
    const std::wstring& automationId,
    CONTROLTYPEID controlType,
    std::vector<com_ptr<IUIAutomationElement>>& matches,
    unsigned& visited,
    uint64_t started
) {
    require(depth <= 6 && visited < 128 && now() - started <= 2000, "UIA_SEARCH_LIMIT");
    ++visited;
    const auto currentId = boundedBstr([&](BSTR* out) { return element->get_CurrentAutomationId(out); }, 256);
    CONTROLTYPEID currentType = 0;
    element->get_CurrentControlType(&currentType);
    if (currentId == automationId && currentType == controlType) {
        com_ptr<IUIAutomationElement> match;
        match.copy_from(element);
        matches.push_back(std::move(match));
        if (matches.size() > 1) return;
    }
    if (depth >= 6) return;
    com_ptr<IUIAutomationElement> child;
    if (FAILED(walker->GetFirstChildElement(element, child.put())) || !child) return;
    while (child) {
        findReviewedUiaMatches(walker, child.get(), depth + 1, automationId, controlType, matches, visited, started);
        if (matches.size() > 1) return;
        com_ptr<IUIAutomationElement> next;
        if (FAILED(walker->GetNextSiblingElement(child.get(), next.put()))) return;
        child = std::move(next);
    }
}
static void invokeReviewedWin32Button(HWND hwnd, const RECT& windowBounds, const JsonObject& target) {
    try {
        const auto automationId = boundedString(target, L"automationId", 256, false);
        const double typeValue = target.GetNamedNumber(L"controlType", -1);
        require(typeValue > 0 && typeValue <= 100000 && typeValue == LONG(typeValue), "BAD_REQUEST");
        const auto expectedType = CONTROLTYPEID(typeValue);
        const auto expectedTypeName = boundedString(target, L"controlTypeName", 64, false);
        const auto expectedName = boundedString(target, L"name", 256);
        const auto expectedClass = boundedString(target, L"className", 128);
        const auto expectedFramework = boundedString(target, L"frameworkId", 64);
        const auto expectedBounds = reviewedRelativeBounds(target);

        com_ptr<IUIAutomation> automation;
        check_hresult(CoCreateInstance(CLSID_CUIAutomation, nullptr, CLSCTX_INPROC_SERVER, IID_IUIAutomation, automation.put_void()));
        com_ptr<IUIAutomationElement> root;
        check_hresult(automation->ElementFromHandle(hwnd, root.put()));
        require(bool(root), "UIA_UNAVAILABLE");
        com_ptr<IUIAutomationTreeWalker> walker;
        check_hresult(automation->get_ControlViewWalker(walker.put()));
        require(bool(walker), "UIA_UNAVAILABLE");

        std::vector<com_ptr<IUIAutomationElement>> matches;
        unsigned visited = 1; // Root was part of the reviewed inspection's 128-node budget.
        const auto started = now();
        com_ptr<IUIAutomationElement> child;
        if (SUCCEEDED(walker->GetFirstChildElement(root.get(), child.put())) && child) {
            while (child) {
                findReviewedUiaMatches(walker.get(), child.get(), 1, automationId, expectedType, matches, visited, started);
                if (matches.size() > 1) break;
                com_ptr<IUIAutomationElement> next;
                if (FAILED(walker->GetNextSiblingElement(child.get(), next.put()))) break;
                child = std::move(next);
            }
        }
        require(matches.size() == 1, matches.empty() ? "UIA_TARGET_MISSING" : "UIA_TARGET_AMBIGUOUS");
        auto element = matches.front();

        BOOL enabled = FALSE, offscreen = TRUE, password = FALSE;
        CONTROLTYPEID actualType = 0; RECT absoluteBounds{};
        check_hresult(element->get_CurrentIsEnabled(&enabled));
        check_hresult(element->get_CurrentIsOffscreen(&offscreen));
        check_hresult(element->get_CurrentIsPassword(&password));
        check_hresult(element->get_CurrentControlType(&actualType));
        check_hresult(element->get_CurrentBoundingRectangle(&absoluteBounds));
        require(enabled != FALSE && offscreen == FALSE, "UIA_TARGET_UNAVAILABLE");
        require(password == FALSE, "SENSITIVE_CONTROL");
        require(actualType == expectedType && expectedTypeName == controlTypeName(actualType), "UIA_TARGET_CHANGED");
        require(boundedBstr([&](BSTR* out) { return element->get_CurrentName(out); }, 256) == expectedName, "UIA_TARGET_CHANGED");
        require(boundedBstr([&](BSTR* out) { return element->get_CurrentClassName(out); }, 128) == expectedClass, "UIA_TARGET_CHANGED");
        require(boundedBstr([&](BSTR* out) { return element->get_CurrentFrameworkId(out); }, 64) == expectedFramework, "UIA_TARGET_CHANGED");
        const RECT relative{
            absoluteBounds.left - windowBounds.left,
            absoluteBounds.top - windowBounds.top,
            absoluteBounds.right - windowBounds.left,
            absoluteBounds.bottom - windowBounds.top
        };
        require(EqualRect(&relative, &expectedBounds), "UIA_TARGET_CHANGED");

        // UIA remains the semantic identity layer. Real-host acceptance proved
        // provider Invoke() can transiently foreground the reviewed window, so
        // Phase 3B1 supports only an exact classic Win32 Button transport.
        require(patternSupported(element.get(), UIA_InvokePatternId), "ACTION_UNSUPPORTED");
        require(expectedType == UIA_ButtonControlTypeId && expectedTypeName == L"button" &&
            expectedClass == L"Button" && expectedFramework == L"Win32", "ACTION_UNSUPPORTED");

        UIA_HWND nativeHandle = 0;
        check_hresult(element->get_CurrentNativeWindowHandle(&nativeHandle));
        auto control = reinterpret_cast<HWND>(nativeHandle);
        require(control && IsWindow(control), "UIA_TARGET_UNAVAILABLE");

        DWORD targetPid = 0, controlPid = 0;
        require(GetWindowThreadProcessId(hwnd, &targetPid) != 0 && targetPid != 0, "IDENTITY_UNAVAILABLE");
        require(GetWindowThreadProcessId(control, &controlPid) != 0 && controlPid == targetPid, "UIA_TARGET_CHANGED");
        require(IsChild(hwnd, control) && GetAncestor(control, GA_ROOT) == hwnd, "UIA_TARGET_CHANGED");
        require(GetParent(control) == hwnd, "ACTION_UNSUPPORTED");
        require(IsWindowEnabled(control) && IsWindowVisible(control), "UIA_TARGET_UNAVAILABLE");

        wchar_t nativeClass[32]{};
        const int nativeClassLength = GetClassNameW(control, nativeClass, 32);
        require(nativeClassLength > 0 && std::wstring(nativeClass, nativeClassLength) == L"Button", "ACTION_UNSUPPORTED");

        const auto buttonType = DWORD_PTR(GetWindowLongPtrW(control, GWL_STYLE)) & BS_TYPEMASK;
        require(buttonType == BS_PUSHBUTTON || buttonType == BS_DEFPUSHBUTTON, "ACTION_UNSUPPORTED");
        const int controlId = GetDlgCtrlID(control);
        require(controlId > 0 && controlId <= 0xffff, "ACTION_UNSUPPORTED");

        // BM_CLICK is intentionally not used: it synthesizes button down/up
        // behavior and can depend on activation. The reviewed classic push
        // button is reduced to its documented parent notification contract.
        require(GetForegroundWindow() != hwnd, "FOREGROUND_TARGET");
        const auto command = MAKEWPARAM(static_cast<WORD>(controlId), BN_CLICKED);
        DWORD_PTR ignored = 0;
        require(SendMessageTimeoutW(hwnd, WM_COMMAND, command, reinterpret_cast<LPARAM>(control),
            SMTO_ABORTIFHUNG | SMTO_BLOCK | SMTO_ERRORONEXIT, 1000, &ignored) != 0, "UIA_ACTION_FAILED");
        require(GetForegroundWindow() != hwnd, "FOREGROUND_TARGET");
    } catch (const Refusal&) {
        throw;
    } catch (const hresult_error&) {
        throw Refusal("UIA_ACTION_FAILED");
    }
}
struct Candidate {
    Identity identity;
    handle process;
    GraphicsCaptureItem item{nullptr};
    std::shared_ptr<std::atomic<bool>> closed = std::make_shared<std::atomic<bool>>(false);
    GraphicsCaptureItem::Closed_revoker revoked;
    uint64_t selectedAt = now();
};
static std::vector<std::unique_ptr<Candidate>> candidates;
static void revalidate(const Candidate& c) {
    require(!*c.closed && WaitForSingleObject(c.process.get(), 0) == WAIT_TIMEOUT, "IDENTITY_MISMATCH");
    require(now() - c.selectedAt <= 120000, "REVIEW_EXPIRED");
    const auto i = inspect(c.identity.hwnd); const auto& old = c.identity;
    require(i.pid == old.pid && i.tid == old.tid && i.created == old.created && i.path == old.path &&
        i.fileId == old.fileId && i.cls == old.cls && i.il == old.il && i.title == old.title, "IDENTITY_MISMATCH");
    const char* refusal = stateRefusal(i); if (std::string(refusal) != "OK") throw Refusal(refusal);
    require(EqualRect(&i.bounds, &old.bounds), "WINDOW_BOUNDS_CHANGED");
}
static bool supported() {
    return GraphicsCaptureSession::IsSupported() &&
        winrt::Windows::Foundation::Metadata::ApiInformation::IsPropertyPresent(
            L"Windows.Graphics.Capture.GraphicsCaptureSession", L"IsCursorCaptureEnabled");
}
struct Discovery {
    std::wstring executable, cls, title;
    bool filterTitle{};
    unsigned visited{};
    uint64_t started = now();
    const char* error = nullptr;
};
static BOOL CALLBACK enumerate(HWND hwnd, LPARAM context) {
    auto& d = *reinterpret_cast<Discovery*>(context);
    if (++d.visited > 2048 || now() - d.started > 2000) { d.error = "DISCOVERY_LIMIT"; return FALSE; }
    if (!IsWindowVisible(hwnd) || GetAncestor(hwnd, GA_ROOT) != hwnd) return TRUE;
    wchar_t cls[256]{}; GetClassNameW(hwnd, cls, 256);
    if (d.cls != cls) return TRUE;
    try {
        auto i = inspect(hwnd);
        if (_wcsicmp(d.executable.c_str(), i.executable.c_str()) || (d.filterTitle && d.title != i.title)) return TRUE;
        if (candidates.size() >= 32) { d.error = "DISCOVERY_LIMIT"; return FALSE; }
        auto c = std::make_unique<Candidate>(); c->identity = i;
        c->process = handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, i.pid));
        require(bool(c->process), "IDENTITY_UNAVAILABLE");
        if (std::string(stateRefusal(i)) == "OK") {
            auto factory = get_activation_factory<GraphicsCaptureItem, IGraphicsCaptureItemInterop>();
            check_hresult(factory->CreateForWindow(hwnd, guid_of<GraphicsCaptureItem>(), put_abi(c->item)));
            auto closed = c->closed;
            c->revoked = c->item.Closed(auto_revoke, [closed](auto&&, auto&&) { *closed = true; });
            revalidate(*c);
        }
        candidates.push_back(std::move(c));
    } catch (...) { d.error = "DISCOVERY_IDENTITY_UNAVAILABLE"; return FALSE; }
    return TRUE;
}
static JsonObject success() {
    JsonObject o; o.SetNamedValue(L"protocol", number(1)); o.SetNamedValue(L"ok", jsonBool(true)); return o;
}
static void output(const JsonObject& o) {
    const auto line = to_string(o.Stringify());
    require(line.size() <= 256 * 1024, "PROTOCOL_LIMIT");
    std::cout << line << '\n'; std::cout.flush();
}
static bool readLine(std::string& line) {
    line.clear(); char c;
    while (std::cin.get(c)) {
        if (c == '\n') return true;
        require(line.size() < 16384, "REQUEST_LIMIT"); line += c;
    }
    return false;
}
int wmain(int argc, wchar_t** argv) {
    if (argc != 3 || std::wstring(argv[1]) != L"--parent-pid") return 2;
    wchar_t* end = nullptr; const auto pid = wcstoul(argv[2], &end, 10);
    if (!pid || *end) return 2;
    handle parent(OpenProcess(SYNCHRONIZE, FALSE, pid)); if (!parent) return 2;
    _setmode(_fileno(stdout), _O_BINARY); _setmode(_fileno(stdin), _O_BINARY);
    const auto began = now();
    std::thread watchdog([&] {
        while (!finished) {
            const auto deadline = operationDeadline.load();
            if (WaitForSingleObject(parent.get(), 0) != WAIT_TIMEOUT || now() - began > 300000 ||
                now() - activity > 120000 || (deadline && now() > deadline)) ExitProcess(70);
            Sleep(20);
        }
    });
    Finally join{[&] { finished = true; watchdog.join(); }};
    try {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        init_apartment(apartment_type::multi_threaded);
        std::string line;
        while (readLine(line)) {
            activity = now(); operationDeadline = now() + 10000;
            try {
                require(line.size() <= 16384, "REQUEST_LIMIT");
                auto request = JsonObject::Parse(to_hstring(line));
                require(request.GetNamedNumber(L"protocol", 0) == 1, "PROTOCOL_VERSION");
                auto op = field(request, L"op", 16);
                auto response = success();
                if (op == L"quit") { output(response); break; }
                if (op == L"support") {
                    response.SetNamedValue(L"supported", jsonBool(supported()));
                    response.SetNamedValue(L"architecture", text("x64"));
                    response.SetNamedValue(L"maxDimension", number(MaxDimension));
                    response.SetNamedValue(L"maxBytes", number(MaxBytes));
                    response.SetNamedValue(L"frameDeadlineMs", number(650));
                    response.SetNamedValue(L"reviewLifetimeMs", number(120000));
                    output(response);
                } else if (op == L"discover") {
                    require(supported(), "UNSUPPORTED"); candidates.clear();
                    Discovery d; d.executable = field(request, L"executable", 255); d.cls = field(request, L"windowClass", 255);
                    d.filterTitle = request.HasKey(L"title"); if (d.filterTitle) d.title = field(request, L"title", 512);
                    require(d.executable.find_first_of(L"\\/:") == d.executable.npos, "BAD_REQUEST");
                    const auto enumerated = EnumWindows(enumerate, reinterpret_cast<LPARAM>(&d));
                    if (d.error) { candidates.clear(); throw Refusal(d.error); }
                    require(enumerated, "DISCOVERY_FAILED");
                    JsonArray windows;
                    for (size_t n = 0; n < candidates.size(); ++n) {
                        auto entry = evidence(candidates[n]->identity);
                        entry.SetNamedValue(L"candidate", number(double(n))); windows.Append(entry);
                    }
                    response.SetNamedValue(L"windows", windows); output(response);
                } else if (op == L"inspect") {
                    operationDeadline = now() + 3000;
                    const double index = request.GetNamedNumber(L"candidate", -1);
                    require(index >= 0 && index < candidates.size() && index == int(index), "IDENTITY_MISMATCH");
                    auto& c = *candidates[size_t(index)];
                    require(field(request, L"hwnd", 20) == decimal(reinterpret_cast<uintptr_t>(c.identity.hwnd)), "IDENTITY_MISMATCH");
                    revalidate(c); require(bool(c.item), "REVIEW_REQUIRED");
                    auto inspected = inspectUia(c.identity.hwnd, c.identity.bounds);
                    revalidate(c);
                    response.SetNamedValue(L"nodes", inspected.GetNamedArray(L"nodes"));
                    response.SetNamedValue(L"truncated", jsonBool(inspected.GetNamedBoolean(L"truncated")));
                    output(response);
                } else if (op == L"action") {
                    operationDeadline = now() + 3000;
                    const double index = request.GetNamedNumber(L"candidate", -1);
                    require(index >= 0 && index < candidates.size() && index == int(index), "IDENTITY_MISMATCH");
                    auto& c = *candidates[size_t(index)];
                    require(field(request, L"hwnd", 20) == decimal(reinterpret_cast<uintptr_t>(c.identity.hwnd)), "IDENTITY_MISMATCH");
                    require(field(request, L"action", 16) == L"invoke", "ACTION_UNSUPPORTED");
                    require(request.HasKey(L"target") && request.GetNamedValue(L"target").ValueType() == JsonValueType::Object, "BAD_REQUEST");
                    revalidate(c); require(bool(c.item), "REVIEW_REQUIRED");
                    invokeReviewedWin32Button(c.identity.hwnd, c.identity.bounds, request.GetNamedObject(L"target"));
                    revalidate(c);
                    response.SetNamedValue(L"action", text("invoke"));
                    response.SetNamedValue(L"transport", text("win32-button-command"));
                    output(response);
                } else if (op == L"capture") {
                    const double index = request.GetNamedNumber(L"candidate", -1);
                    require(index >= 0 && index < candidates.size() && index == int(index), "IDENTITY_MISMATCH");
                    auto& c = *candidates[size_t(index)];
                    require(field(request, L"hwnd", 20) == decimal(reinterpret_cast<uintptr_t>(c.identity.hwnd)), "IDENTITY_MISMATCH");
                    revalidate(c); require(bool(c.item), "REVIEW_REQUIRED");
                    auto im = capture(c.item);
                    revalidate(c); require(!*c.closed, "IDENTITY_MISMATCH");
                    dimensions(im.w, im.h);
                    response.SetNamedValue(L"width", number(im.w)); response.SetNamedValue(L"height", number(im.h));
                    response.SetNamedValue(L"stride", number(im.w * 4)); response.SetNamedValue(L"byteLength", number(double(im.pixels.size())));
                    response.SetNamedValue(L"pixelFormat", text("BGRA8_UNORM"));
                    response.SetNamedValue(L"alpha", text("surface-preserved"));
                    response.SetNamedValue(L"color", text("SDR-UNORM-HDR-not-guaranteed"));
                    response.SetNamedValue(L"identity", evidence(c.identity));
                    output(response);
                    std::cout.write(reinterpret_cast<char*>(im.pixels.data()), im.pixels.size()); std::cout.flush();
                } else throw Refusal("BAD_REQUEST");
            } catch (const Refusal& e) {
                JsonObject error; error.SetNamedValue(L"protocol", number(1)); error.SetNamedValue(L"ok", jsonBool(false));
                error.SetNamedValue(L"code", text(e.code.c_str())); output(error);
            } catch (const hresult_error& e) {
                JsonObject error; error.SetNamedValue(L"protocol", number(1)); error.SetNamedValue(L"ok", jsonBool(false));
                error.SetNamedValue(L"code", text("WGC_OR_PROTOCOL_ERROR"));
                error.SetNamedValue(L"hresult", number(uint32_t(e.code().value))); output(error);
            }
            operationDeadline = 0; activity = now();
        }
    } catch (...) { return 1; }
    candidates.clear(); return 0;
}
