// Deterministic, no-activate QA fixture reduced from the accepted Issue #21
// fixture. Private pipe commands operate only these owned windows. No input injection.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <sddl.h>
#include <atomic>
#include <iostream>
#include <string>
#include <thread>

static HWND target{}, cover{}, duplicate{}, uiaButton{}, uiaEdit{}, uiaPassword{};
static constexpr wchar_t ClassName[] = L"RepoPhotoshoot.NativeQA";
static constexpr wchar_t Title[] = L"Repo Photoshoot native capture fixture";
static bool changed = false;
static std::atomic<bool> monitoring{false}, running{true};
static std::atomic<unsigned> keys{0}, injected{0}, mouseEvents{0}, injectedMouseEvents{0},
    lowerIntegrityInjectedMouseEvents{0}, focusEvents{0}, samples{0}, moves{0}, focusSamples{0},
    targetForegroundSamples{0}, targetForegroundEvents{0};
static POINT pointer{};
static HWND foreground{};
static void fill(HDC dc, int x, int y, int w, int h, COLORREF color) {
    RECT rect{x,y,x+w,y+h}; auto brush = CreateSolidBrush(color); FillRect(dc, &rect, brush); DeleteObject(brush);
}
static LRESULT CALLBACK keyboard(int code, WPARAM w, LPARAM l) {
    if (code >= 0 && monitoring) { ++keys; if (reinterpret_cast<KBDLLHOOKSTRUCT*>(l)->flags & LLKHF_INJECTED) ++injected; }
    return CallNextHookEx(nullptr, code, w, l);
}
static LRESULT CALLBACK mouse(int code, WPARAM w, LPARAM l) {
    if (code >= 0 && monitoring) {
        ++mouseEvents;
        const auto flags = reinterpret_cast<MSLLHOOKSTRUCT*>(l)->flags;
        if (flags & LLMHF_INJECTED) ++injectedMouseEvents;
        if (flags & LLMHF_LOWER_IL_INJECTED) ++lowerIntegrityInjectedMouseEvents;
    }
    return CallNextHookEx(nullptr, code, w, l);
}
static void CALLBACK focus(HWINEVENTHOOK, DWORD, HWND hwnd, LONG, LONG, DWORD, DWORD) {
    if (monitoring) { ++focusEvents; if (hwnd == target) ++targetForegroundEvents; }
}
static LRESULT CALLBACK window(HWND hwnd, UINT msg, WPARAM w, LPARAM l) {
    if (msg == WM_PAINT) {
        PAINTSTRUCT ps; auto dc = BeginPaint(hwnd, &ps);
        fill(dc,0,0,520,360,hwnd == cover ? RGB(239,0,183) : RGB(16,32,48));
        if (hwnd != cover) {
            fill(dc,20,20,200,70,RGB(45,120,180)); fill(dc,250,20,210,70,RGB(240,192,64));
            fill(dc,20,120,280,180,RGB(36,160,120)); fill(dc,330,210,80,60,changed ? RGB(220,60,50) : RGB(68,80,96));
        }
        EndPaint(hwnd,&ps); return 0;
    }
    if (msg == WM_COMMAND && LOWORD(w) == 1001 && HIWORD(w) == BN_CLICKED) {
        changed = true;
        InvalidateRect(hwnd, nullptr, FALSE);
        UpdateWindow(hwnd);
        return 0;
    }
    if (msg == WM_CLOSE) { PostQuitMessage(0); return 0; }
    return DefWindowProcW(hwnd,msg,w,l);
}
static HWND makeTarget() {
    auto hwnd = CreateWindowExW(WS_EX_NOACTIVATE,ClassName,Title,WS_POPUP,120,120,480,320,nullptr,nullptr,GetModuleHandleW(nullptr),nullptr);
    ShowWindow(hwnd,SW_SHOWNOACTIVATE); UpdateWindow(hwnd); return hwnd;
}
static bool makeUiaControls() {
    if (uiaButton && IsWindow(uiaButton)) return true;
    auto instance = GetModuleHandleW(nullptr);
    uiaButton = CreateWindowExW(0,L"BUTTON",L"Save fixture",WS_CHILD|WS_VISIBLE|BS_PUSHBUTTON,
        28,28,120,30,target,reinterpret_cast<HMENU>(1001),instance,nullptr);
    uiaEdit = CreateWindowExW(WS_EX_CLIENTEDGE,L"EDIT",L"fixture value",WS_CHILD|WS_VISIBLE|ES_AUTOHSCROLL,
        28,70,180,28,target,reinterpret_cast<HMENU>(1002),instance,nullptr);
    uiaPassword = CreateWindowExW(WS_EX_CLIENTEDGE,L"EDIT",L"fixture-secret",WS_CHILD|WS_VISIBLE|ES_PASSWORD|ES_AUTOHSCROLL,
        28,112,180,28,target,reinterpret_cast<HMENU>(1003),instance,nullptr);
    if (!(uiaButton && uiaEdit && uiaPassword)) return false;
    UpdateWindow(target);
    return true;
}
static bool lowIntegrity(const std::wstring& binary, HWND hwnd) {
    HANDLE original{}, restricted{}, inputRead{}, inputWrite{}, outputRead{}, outputWrite{};
    SECURITY_ATTRIBUTES sa{sizeof(sa),nullptr,TRUE}; PSID sid{};
    if (!OpenProcessToken(GetCurrentProcess(),TOKEN_DUPLICATE|TOKEN_QUERY|TOKEN_ASSIGN_PRIMARY|TOKEN_ADJUST_DEFAULT,&original)) return false;
    bool ok = CreateRestrictedToken(original,DISABLE_MAX_PRIVILEGE,0,nullptr,0,nullptr,0,nullptr,&restricted) &&
        ConvertStringSidToSidW(L"S-1-16-4096",&sid);
    TOKEN_MANDATORY_LABEL label{}; label.Label.Attributes=SE_GROUP_INTEGRITY; label.Label.Sid=sid;
    ok = ok && SetTokenInformation(restricted,TokenIntegrityLevel,&label,sizeof(label)+GetLengthSid(sid)) &&
        CreatePipe(&inputRead,&inputWrite,&sa,0) && CreatePipe(&outputRead,&outputWrite,&sa,65536);
    if (inputWrite) SetHandleInformation(inputWrite,HANDLE_FLAG_INHERIT,0);
    if (outputRead) SetHandleInformation(outputRead,HANDLE_FLAG_INHERIT,0);
    STARTUPINFOW si{}; si.cb=sizeof(si); si.dwFlags=STARTF_USESHOWWINDOW|STARTF_USESTDHANDLES; si.wShowWindow=SW_HIDE;
    si.hStdInput=inputRead; si.hStdOutput=outputWrite; si.hStdError=outputWrite;
    PROCESS_INFORMATION pi{};
    std::wstring command=L"\""+binary+L"\" --parent-pid "+std::to_wstring(GetCurrentProcessId());
    ok = ok && CreateProcessAsUserW(restricted,binary.c_str(),command.data(),nullptr,nullptr,TRUE,CREATE_NO_WINDOW,nullptr,nullptr,&si,&pi);
    if (inputRead) CloseHandle(inputRead); if (outputWrite) CloseHandle(outputWrite);
    std::string output;
    if (ok) {
        std::string request="{\"protocol\":1,\"op\":\"discover\",\"executable\":\"photoshoot-native-fixture.exe\",\"windowClass\":\"RepoPhotoshoot.NativeQA\"}\n";
        request += "{\"protocol\":1,\"op\":\"capture\",\"candidate\":0,\"hwnd\":\""+std::to_string(reinterpret_cast<uintptr_t>(hwnd))+"\"}\n";
        DWORD written{}; ok = WriteFile(inputWrite,request.data(),DWORD(request.size()),&written,nullptr) && written==request.size();
        CloseHandle(inputWrite); inputWrite=nullptr;
        if (WaitForSingleObject(pi.hProcess,10000)!=WAIT_OBJECT_0) { TerminateProcess(pi.hProcess,80); WaitForSingleObject(pi.hProcess,3000); ok=false; }
        char bytes[65536]; DWORD count{};
        if (ReadFile(outputRead,bytes,sizeof(bytes),&count,nullptr)) output.assign(bytes,count);
        DWORD exit{}; GetExitCodeProcess(pi.hProcess,&exit); ok = ok && exit==0;
        CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
    }
    if (inputWrite) CloseHandle(inputWrite); if(outputRead)CloseHandle(outputRead);
    if(sid)LocalFree(sid); if(restricted)CloseHandle(restricted); CloseHandle(original);
    // Forward only a bounded boolean proof, never the enumeration or pixel body.
    return ok && output.find("\"code\":\"HIGHER_INTEGRITY\"") != output.npos && output.find("byteLength") == output.npos;
}
int wmain(int argc,wchar_t** argv) {
    if(argc!=2) return 2;
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    WNDCLASSW wc{}; wc.lpfnWndProc=window; wc.hInstance=GetModuleHandleW(nullptr); wc.lpszClassName=ClassName;
    if(!RegisterClassW(&wc)) return 3;
    target=makeTarget();
    cover=CreateWindowExW(WS_EX_NOACTIVATE|WS_EX_TOOLWINDOW|WS_EX_TOPMOST,ClassName,L"Owned native QA occluder",WS_POPUP,100,100,520,360,nullptr,nullptr,wc.hInstance,nullptr);
    const auto keyHook=SetWindowsHookExW(WH_KEYBOARD_LL,keyboard,wc.hInstance,0);
    const auto mouseHook=SetWindowsHookExW(WH_MOUSE_LL,mouse,wc.hInstance,0);
    const auto focusHook=SetWinEventHook(EVENT_SYSTEM_FOREGROUND,EVENT_SYSTEM_FOREGROUND,nullptr,focus,0,0,WINEVENT_OUTOFCONTEXT);
    std::cout << "{\"ready\":true,\"hooksInstalled\":" << (keyHook&&mouseHook&&focusHook?"true":"false") << "}" << std::endl;
    const auto mainThread=GetCurrentThreadId();
    std::string command;
    // A single request is posted to the window thread; its acknowledgement is
    // emitted only after the controlled state is applied.
    std::thread input([&] {
        std::string line;
        while(std::getline(std::cin,line)) {
            if(line.size()>80) break;
            auto message=new std::string(line);
            if(!PostThreadMessageW(mainThread,WM_APP,0,reinterpret_cast<LPARAM>(message))) { delete message; break; }
            if(line=="quit") return;
        }
        PostThreadMessageW(mainThread,WM_QUIT,0,0);
    });
    std::thread witness([&] {
        POINT last{}; HWND lastFocus{}; bool wasMonitoring=false;
        while(running) {
            if(monitoring) {
                POINT p{}; GetCursorPos(&p); auto fg=GetForegroundWindow();
                if(!wasMonitoring){last=pointer;lastFocus=foreground;}
                ++samples; if(p.x!=last.x||p.y!=last.y)++moves; if(fg!=lastFocus)++focusSamples;
                if(fg==target)++targetForegroundSamples;
                last=p;lastFocus=fg;wasMonitoring=true;
            } else wasMonitoring=false;
            Sleep(1);
        }
    });
    MSG msg;
    while(GetMessageW(&msg,nullptr,0,0)>0) {
        if(msg.message!=WM_APP){TranslateMessage(&msg);DispatchMessageW(&msg);continue;}
        auto owned=reinterpret_cast<std::string*>(msg.lParam); command=*owned; delete owned;
        bool ok=true;
        if(command=="change"||command=="restore"){changed=command=="change";InvalidateRect(target,nullptr,FALSE);UpdateWindow(target);}
        else if(command=="occlude")ShowWindow(cover,SW_SHOWNOACTIVATE);
        else if(command=="unocclude")ShowWindow(cover,SW_HIDE);
        else if(command=="minimize")ShowWindow(target,SW_SHOWMINNOACTIVE);
        else if(command=="show")ShowWindow(target,SW_SHOWNOACTIVATE);
        else if(command=="protect")ok=SetWindowDisplayAffinity(target,WDA_EXCLUDEFROMCAPTURE);
        else if(command=="unprotect")ok=SetWindowDisplayAffinity(target,WDA_NONE);
        else if(command=="duplicate")duplicate=makeTarget();
        else if(command=="unduplicate"){DestroyWindow(duplicate);duplicate=nullptr;}
        else if(command=="replace"){DestroyWindow(target);uiaButton=uiaEdit=uiaPassword=nullptr;target=makeTarget();}
        else if(command=="uia-controls")ok=makeUiaControls();
        else if(command=="state") {
            std::cout << "{\"ok\":true,\"changed\":" << (changed?"true":"false") << "}" << std::endl;
            continue;
        }
        else if(command=="low-integrity")ok=lowIntegrity(argv[1],target);
        else if(command=="witness-start") {
            keys=0;injected=0;mouseEvents=0;injectedMouseEvents=0;lowerIntegrityInjectedMouseEvents=0;
            focusEvents=0;samples=0;moves=0;focusSamples=0;targetForegroundSamples=0;targetForegroundEvents=0;
            GetCursorPos(&pointer);foreground=GetForegroundWindow();monitoring=true;
        } else if(command=="witness-stop") {
            monitoring=false; POINT p{};GetCursorPos(&p);
            std::cout << "{\"samples\":"<<samples<<",\"cursorMoves\":"<<moves<<",\"mouseEvents\":"<<mouseEvents
                <<",\"injectedMouseEvents\":"<<injectedMouseEvents
                <<",\"lowerIntegrityInjectedMouseEvents\":"<<lowerIntegrityInjectedMouseEvents
                <<",\"foregroundSamples\":"<<focusSamples
                <<",\"foregroundEvents\":"<<focusEvents<<",\"keyboardEvents\":"<<keys<<",\"injectedKeyboardEvents\":"<<injected
                <<",\"cursorUnchanged\":"<<(p.x==pointer.x&&p.y==pointer.y?"true":"false")
                <<",\"foregroundUnchanged\":"<<(foreground==GetForegroundWindow()?"true":"false")
                <<",\"targetForegroundSamples\":"<<targetForegroundSamples
                <<",\"targetForegroundEvents\":"<<targetForegroundEvents
                <<",\"targetWasForeground\":"<<((targetForegroundSamples||targetForegroundEvents)?"true":"false")<<"}"<<std::endl; continue;
        } else if(command=="quit")break;
        else ok=false;
        std::cout << "{\"ok\":"<<(ok?"true":"false")<<"}"<<std::endl;
    }
    monitoring=false;running=false;witness.join();
    CancelSynchronousIo(input.native_handle()); input.join();
    if(keyHook)UnhookWindowsHookEx(keyHook);if(mouseHook)UnhookWindowsHookEx(mouseHook);if(focusHook)UnhookWinEvent(focusHook);
    DestroyWindow(target);DestroyWindow(cover);if(duplicate)DestroyWindow(duplicate);
    std::cout << "{\"closed\":true}"<<std::endl;
    return 0;
}
