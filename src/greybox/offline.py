"""
Offline mode: a hard guarantee, not just a promise.

`greybox --offline` (or GREYBOX_OFFLINE=1 plus enforce_offline()) does two things:
  1. forces the AI provider to "none", so no AI service is ever contacted;
  2. blocks every internet (IPv4/IPv6) socket connection and hostname lookup
     in this process. If any code path tries to reach the network, it raises
     OfflineViolation instead of connecting.

This protects against mistakes in greybox and in the libraries it uses. It is
NOT a sandbox against a malicious program: for that, also run greybox with the
network removed (docker --network none), see docs/OFFLINE_CHECK.md.
"""
import os
import socket


class OfflineViolation(RuntimeError):
    """Raised when something tries to use the network in offline mode."""


_ORIGINALS = {}


def _blocked(*_args, **_kwargs):
    raise OfflineViolation("greybox is in offline mode: a network connection was attempted and blocked")


def enforce_offline():
    os.environ["GREYBOX_OFFLINE"] = "1"
    if _ORIGINALS:
        return
    _ORIGINALS["connect"] = socket.socket.connect
    _ORIGINALS["connect_ex"] = socket.socket.connect_ex
    _ORIGINALS["getaddrinfo"] = socket.getaddrinfo

    def guarded_connect(self, address, *a, **k):
        if self.family in (socket.AF_INET, socket.AF_INET6):
            _blocked()
        return _ORIGINALS["connect"](self, address, *a, **k)

    def guarded_connect_ex(self, address, *a, **k):
        if self.family in (socket.AF_INET, socket.AF_INET6):
            _blocked()
        return _ORIGINALS["connect_ex"](self, address, *a, **k)

    socket.socket.connect = guarded_connect
    socket.socket.connect_ex = guarded_connect_ex
    socket.getaddrinfo = _blocked


def release_offline():
    """Undo enforce_offline (used by tests)."""
    if not _ORIGINALS:
        return
    socket.socket.connect = _ORIGINALS["connect"]
    socket.socket.connect_ex = _ORIGINALS["connect_ex"]
    socket.getaddrinfo = _ORIGINALS["getaddrinfo"]
    _ORIGINALS.clear()
    os.environ.pop("GREYBOX_OFFLINE", None)
