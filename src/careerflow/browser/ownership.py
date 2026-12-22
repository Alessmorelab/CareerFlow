"""One browser workflow across supported Web and CLI processes."""

from contextlib import contextmanager
import hashlib
import os
from pathlib import Path
import tempfile
import threading

from careerflow.browser.runtime import get_runtime_url

_thread_lock = threading.RLock()
_local = threading.local()


class BrowserBusyError(RuntimeError):
    pass


def _acquire() -> None:
    if not _thread_lock.acquire(blocking=False):
        raise BrowserBusyError("浏览器正由其他后台任务使用，请先停止该任务")
    stream = None
    try:
        key = hashlib.sha256(get_runtime_url().encode()).hexdigest()[:20]
        path = Path(tempfile.gettempdir()) / f"careerflow-browser-{key}.lock"
        stream = path.open("a+b")
        stream.seek(0)
        if os.name == "nt":
            import msvcrt
            if path.stat().st_size == 0:
                stream.write(b"0")
                stream.flush()
                stream.seek(0)
            try:
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError as exc:
                raise BrowserBusyError("另一个 CareerFlow 进程正在使用浏览器") from exc
        else:
            import fcntl
            try:
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as exc:
                raise BrowserBusyError("另一个 CareerFlow 进程正在使用浏览器") from exc
    except BaseException:
        if stream is not None:
            stream.close()
        _thread_lock.release()
        raise
    _local.stream = stream


def _release() -> None:
    stream = getattr(_local, "stream", None)
    if stream is None:
        return
    _local.stream = None
    try:
        if os.name == "nt":
            import msvcrt
            stream.seek(0)
            msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(stream.fileno(), fcntl.LOCK_UN)
    finally:
        stream.close()
        _thread_lock.release()


@contextmanager
def browser_execution():
    if getattr(_local, "depth", 0):
        _local.depth += 1
        try:
            yield
        finally:
            _local.depth -= 1
        return
    _acquire()
    _local.depth = 1
    try:
        yield
    finally:
        _local.depth = 0
        _release()


@contextmanager
def browser_released(stop: threading.Event):
    """Lend the browser to other work while its owner is idle, then take it back.

    Taking it back waits for the borrower to finish. Once ``stop`` is set the owner no
    longer waits, so it must check ``stop`` and end without using the browser again.
    """
    depth = getattr(_local, "depth", 0)
    if not depth:
        yield
        return
    _local.depth = 0
    _release()
    try:
        yield
    finally:
        while not stop.is_set():
            try:
                _acquire()
                break
            except BrowserBusyError:
                stop.wait(0.5)
        _local.depth = depth
