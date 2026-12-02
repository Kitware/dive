// Own the Windows job until its main program and descendants finish. Closing
// the only job handle also cleans up descendants if Electron cancels the launcher.
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <stdio.h>
#include <wchar.h>
#include <stdlib.h>

static int fail(const wchar_t *operation)
{
    fwprintf(stderr, L"ERROR: %ls failed (Windows error %lu)\n", operation, GetLastError());
    return 1;
}

int wmain(int argc, wchar_t **argv)
{
    if (argc < 3) return 1;
    HANDLE job = CreateJobObjectW(NULL, NULL);
    if (!job) return fail(L"CreateJobObject");
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits)))
        return fail(L"SetInformationJobObject");

    wchar_t *command;
    if (wcscmp(argv[1], L"--shell") == 0 && argc == 4) {
        // Match Node's cmd.exe /d /s /c invocation. The shell parses the
        // supplied command once, including the VIAME setup batch file.
        const wchar_t *format = L"\"%ls\" /d /s /c \"%ls\"";
        size_t length = wcslen(argv[2]) + wcslen(argv[3]) + wcslen(format) + 1;
        command = calloc(length, sizeof(wchar_t));
        if (!command) return 1;
        swprintf(command, length, format, argv[2], argv[3]);
    } else if (wcscmp(argv[1], L"--exec") == 0) {
        // Forward Node's original Windows argument quoting verbatim after our
        // executable name and the fixed --exec argument.
        const wchar_t *tail = GetCommandLineW();
        if (*tail == L'"') {
            tail = wcschr(tail + 1, L'"');
            if (!tail) return 1;
            ++tail;
        } else {
            tail += wcscspn(tail, L" \t");
        }
        tail += wcsspn(tail, L" \t");
        tail += wcscspn(tail, L" \t");
        command = _wcsdup(tail + wcsspn(tail, L" \t"));
        if (!command) return 1;
    } else {
        return 1;
    }

    STARTUPINFOW startup = {0};
    PROCESS_INFORMATION child = {0};
    startup.cb = sizeof(startup);
    startup.dwFlags = STARTF_USESTDHANDLES;
    startup.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
    startup.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
    startup.hStdError = GetStdHandle(STD_ERROR_HANDLE);
    // Join the launcher's job before creating the child, so cancellation
    // cannot strand even a suspended child between creation and assignment.
    if (!AssignProcessToJobObject(job, GetCurrentProcess())) return fail(L"AssignProcessToJobObject");
    if (!CreateProcessW(NULL, command, NULL, NULL, TRUE, 0, NULL, NULL, &startup, &child))
        return fail(L"CreateProcess");
    free(command);
    CloseHandle(child.hThread);
    if (WaitForSingleObject(child.hProcess, INFINITE) != WAIT_OBJECT_0)
        return fail(L"WaitForSingleObject");
    DWORD code;
    if (!GetExitCodeProcess(child.hProcess, &code)) return fail(L"GetExitCodeProcess");
    CloseHandle(child.hProcess);

    ULONGLONG deadline = GetTickCount64() + 10000;
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting;
    while (GetTickCount64() < deadline &&
           QueryInformationJobObject(job, JobObjectBasicAccountingInformation,
                                     &accounting, sizeof(accounting), NULL) &&
           accounting.ActiveProcesses > 1)
        Sleep(50);

    // The kernel closes our non-inheritable handle during exit. This preserves
    // the program's exit code and terminates any remaining job members.
    return (int)code;
}
