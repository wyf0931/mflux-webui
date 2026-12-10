"""线程安全的进程内事件总线，把同步推理/下载线程事件桥接到异步 SSE 订阅者。"""

import asyncio
import json
import threading
from typing import Any


class EventBus:
    """支持多订阅者的轻量广播总线，供 FastAPI SSE 端点实时推送事件。"""

    def __init__(self):
        self._lock = threading.Lock()
        self._subscribers: set[tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = set()

    def subscribe(self) -> tuple[asyncio.AbstractEventLoop, asyncio.Queue]:
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue = asyncio.Queue(maxsize=256)
        with self._lock:
            self._subscribers.add((loop, queue))
        return loop, queue

    def unsubscribe(self, subscriber: tuple[asyncio.AbstractEventLoop, asyncio.Queue]) -> None:
        with self._lock:
            self._subscribers.discard(subscriber)

    def publish(self, event: str, data: Any) -> None:
        """从任意同步或异步线程广播事件。"""
        payload = {"event": event, "data": data}
        with self._lock:
            subscribers = list(self._subscribers)
        for loop, queue in subscribers:
            if loop.is_closed():
                continue
            loop.call_soon_threadsafe(self._enqueue, queue, payload)

    @staticmethod
    def _enqueue(queue: asyncio.Queue, payload: dict[str, Any]) -> None:
        if queue.full():
            try:
                queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            queue.put_nowait(payload)
        except asyncio.QueueFull:
            pass

    @staticmethod
    def format_sse(event: str, data: Any) -> str:
        encoded = json.dumps(data, ensure_ascii=False)
        return f"event: {event}\ndata: {encoded}\n\n"


event_bus = EventBus()
