// TEMP: writes the crashing thread's stack to tmp/crash.txt, to find a crash seen only in CI.
import Darwin
import Foundation

nonisolated(unsafe) private var crashFd: Int32 = -1

func installTempCrashLog() {
    let path = NSTemporaryDirectory() + "crash.txt"
    crashFd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0o644)
    let size = 1 << 20
    var stack = stack_t(ss_sp: malloc(size), ss_flags: 0, ss_size: size)
    sigaltstack(&stack, nil)
    var action = sigaction()
    action.__sigaction_u.__sa_handler = { signal in
        var frames = [UnsafeMutableRawPointer?](repeating: nil, count: 256)
        let count = backtrace(&frames, 256)
        let note = "signal \(signal), \(count) frames\n"
        _ = note.withCString { write(crashFd, $0, strlen($0)) }
        backtrace_symbols_fd(&frames, count, crashFd)
        _exit(1)
    }
    action.sa_flags = SA_ONSTACK
    sigaction(SIGSEGV, &action, nil)
    sigaction(SIGBUS, &action, nil)
    sigaction(SIGABRT, &action, nil)
    sigaction(SIGTRAP, &action, nil)
}
