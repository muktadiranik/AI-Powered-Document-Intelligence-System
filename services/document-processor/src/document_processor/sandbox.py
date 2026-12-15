"""Linux child-only resource, filesystem and network restrictions."""

import ctypes
import ctypes.util
import math
import os
import sys
from pathlib import Path

from document_processor.contracts import Limits


def restrict_child(source: Path, scratch: Path, limits: Limits) -> None:
    """Fail closed if native sandbox controls are unavailable; never alter the supervisor."""
    if sys.platform != "linux":
        raise RuntimeError("SANDBOX_UNAVAILABLE")
    import resource

    # Resolve/load before filesystem confinement: find_library may execute ldconfig.
    library = ctypes.util.find_library("seccomp")
    if not library:
        raise RuntimeError("SANDBOX_UNAVAILABLE")
    seccomp = ctypes.CDLL(library, use_errno=True)

    resource.setrlimit(resource.RLIMIT_AS, (limits.memory_bytes, limits.memory_bytes))
    seconds = math.ceil(limits.duration_ms / 1000) + 1
    resource.setrlimit(resource.RLIMIT_CPU, (seconds, seconds))
    resource.setrlimit(resource.RLIMIT_FSIZE, (limits.max_artifact_bytes, limits.max_artifact_bytes))
    resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(38, 1, 0, 0, 0) != 0:
        raise RuntimeError("SANDBOX_UNAVAILABLE")

    class Ruleset(ctypes.Structure):
        _fields_ = [("handled_access_fs", ctypes.c_uint64)]

    class PathRule(ctypes.Structure):
        _pack_ = 1
        _fields_ = [("allowed_access", ctypes.c_uint64), ("parent_fd", ctypes.c_int)]

    abi = int(libc.syscall(444, 0, 0, 1))
    if abi < 3:
        raise RuntimeError("SANDBOX_UNAVAILABLE")
    mask = (1 << 15) - 1  # ABI 3 rights, including truncate and cross-directory references.
    ruleset = Ruleset(mask)
    fd = int(libc.syscall(444, ctypes.byref(ruleset), ctypes.sizeof(ruleset), 0))
    if fd < 0:
        raise RuntimeError("SANDBOX_UNAVAILABLE")
    try:
        read = (1 << 0) | (1 << 2) | (1 << 3)
        paths = [
            Path("/usr"),
            Path("/lib"),
            Path("/lib64"),
            Path("/etc"),
            Path("/sys"),
            Path("/dev/null"),
            Path("/dev/urandom"),
            Path(__file__).resolve().parents[2],
            source,
            Path("/proc/self"),
        ]
        for path, access in [*((path, read) for path in paths), (scratch, mask)]:
            if not path.exists():
                continue
            handle = os.open(path, os.O_PATH | os.O_CLOEXEC)
            try:
                allowed = access if path.is_dir() else access & ((1 << 0) | (1 << 1) | (1 << 2) | (1 << 14))
                if path == Path("/dev/null"):
                    allowed |= 1 << 1
                rule = PathRule(allowed, handle)
                if libc.syscall(445, fd, 1, ctypes.byref(rule), 0) != 0:
                    raise RuntimeError("SANDBOX_UNAVAILABLE")
            finally:
                os.close(handle)
        if libc.syscall(446, fd, 0) != 0:
            raise RuntimeError("SANDBOX_UNAVAILABLE")
    finally:
        os.close(fd)

    seccomp.seccomp_init.argtypes = [ctypes.c_uint32]
    seccomp.seccomp_init.restype = ctypes.c_void_p
    seccomp.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    seccomp.seccomp_load.argtypes = [ctypes.c_void_p]
    seccomp.seccomp_release.argtypes = [ctypes.c_void_p]
    seccomp.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    ctx = seccomp.seccomp_init(0x7FFF0000)
    if not ctx:
        raise RuntimeError("SANDBOX_UNAVAILABLE")
    try:
        for name in [
            "socket",
            "socketpair",
            "connect",
            "bind",
            "listen",
            "accept",
            "accept4",
            "sendto",
            "sendmsg",
            "ptrace",
            "process_vm_readv",
            "process_vm_writev",
        ]:
            number = seccomp.seccomp_syscall_resolve_name(name.encode())
            if number >= 0 and seccomp.seccomp_rule_add(ctx, 0x00050000 | 1, number, 0) != 0:
                raise RuntimeError("SANDBOX_UNAVAILABLE")
        if seccomp.seccomp_load(ctx) != 0:
            raise RuntimeError("SANDBOX_UNAVAILABLE")
    finally:
        seccomp.seccomp_release(ctx)
