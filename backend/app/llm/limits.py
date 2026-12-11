"""Process-local limits for the single-worker API deployment."""
from collections import OrderedDict
from datetime import datetime, timezone
import hashlib
import json
import time

from pydantic import BaseModel

from app.config import settings


class ModelUnavailable(RuntimeError):
    pass


class LLMBudgetExceeded(ModelUnavailable):
    pass


class JobCapacity:
    def __init__(self):
        self.active = 0

    def acquire(self) -> bool:
        # Called on the event-loop thread; no await occurs between check and increment.
        if self.active >= max(1, settings.max_concurrent_jobs):
            return False
        self.active += 1
        return True

    def release(self) -> None:
        self.active = max(0, self.active - 1)


class DailyCallBudget:
    def __init__(self):
        self.day = None
        self.used = 0

    def reserve(self) -> None:
        day = datetime.now(timezone.utc).date()
        if day != self.day:
            self.day, self.used = day, 0
        if self.used >= max(0, settings.llm_daily_call_budget):
            raise LLMBudgetExceeded('The shared model-call budget is exhausted for today (UTC). Please try tomorrow.')
        self.used += 1


class RoleCache:
    """TTL + entry/byte bounded cache; only validated model outputs are retained."""
    def __init__(self):
        self.items: OrderedDict[str, tuple[float, int, BaseModel]] = OrderedDict()
        self.bytes = 0

    @staticmethod
    def key(role: str, system: str, payload: dict, schema: type[BaseModel]) -> str:
        source = {'version': 1, 'role': role, 'system': system, 'payload': payload,
                  'schema': schema.model_json_schema(),
                  'models': [settings.reasoning_model, settings.reviewer_model, settings.reviewer_fallback_model]}
        data = json.dumps(source, sort_keys=True, separators=(',', ':'), ensure_ascii=False, default=str)
        return hashlib.sha256(data.encode()).hexdigest()

    def get(self, key: str) -> BaseModel | None:
        item = self.items.get(key)
        if item is None:
            return None
        if item[0] <= time.monotonic():
            self._remove(key)
            return None
        self.items.move_to_end(key)
        return item[2].model_copy(deep=True)

    def put(self, key: str, result: BaseModel) -> None:
        maximum = max(0, settings.llm_cache_mb) * 1024 * 1024
        capacity = max(0, settings.llm_cache_entries)
        size = len(result.model_dump_json().encode()) + len(key)
        if not maximum or not capacity or size > maximum:
            return
        if key in self.items:
            self._remove(key)
        self.items[key] = (time.monotonic() + max(1, settings.llm_cache_ttl_seconds),
                           size, result.model_copy(deep=True))
        self.bytes += size
        while len(self.items) > capacity or self.bytes > maximum:
            self._remove(next(iter(self.items)))

    def _remove(self, key: str) -> None:
        _, size, _ = self.items.pop(key)
        self.bytes -= size


job_capacity = JobCapacity()
daily_call_budget = DailyCallBudget()
role_cache = RoleCache()
