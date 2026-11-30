"""Demo data: data/catalogue.json (products) and data/demo_seed.json (customers, vendors, history).

demo_seed.json stores times as offsets ({"$now": ms}, {"$day": ms}, {"$date": days}), made by
tools/build_seed.py from the browser's seed code, so the demo looks the same on any day:
the hostel's kadan is still overdue and Murugan's onion counter-offer arrived 40 minutes ago.
"""
import copy
import json
import os
import time
from datetime import date, datetime, timedelta, timezone

_cache = {}


def _load(path):
    mtime = os.path.getmtime(path)
    hit = _cache.get(path)
    if hit and hit[0] == mtime:
        return hit[1]
    with open(path, encoding='utf-8') as f:
        data = json.load(f)
    _cache[path] = (mtime, data)
    return data


def catalogue(seed_dir):
    return copy.deepcopy(_load(os.path.join(seed_dir, 'catalogue.json'))['products'])


def shop_clock(offset_minutes, now_ms=None):
    """(now in ms, the shop's local midnight in ms, the shop's local date)."""
    now_ms = int(time.time() * 1000) if now_ms is None else now_ms
    local = datetime.fromtimestamp(now_ms / 1000, timezone.utc) + timedelta(minutes=offset_minutes)
    midnight_local = local.replace(hour=0, minute=0, second=0, microsecond=0)
    midnight_ms = int((midnight_local - timedelta(minutes=offset_minutes)).timestamp() * 1000)
    return now_ms, midnight_ms, local.date()


def _resolve(v, now_ms, midnight_ms, today):
    if isinstance(v, dict):
        if len(v) == 1:
            (k, x), = v.items()
            if k == '$now':
                return now_ms + x
            if k == '$day':
                return midnight_ms + x
            if k == '$date':
                return (today + timedelta(days=x)).isoformat()
        return {k: _resolve(x, now_ms, midnight_ms, today) for k, x in v.items()}
    if isinstance(v, list):
        return [_resolve(x, now_ms, midnight_ms, today) for x in v]
    return v


def demo_state(seed_dir, offset_minutes=330, now_ms=None):
    """The full demo state, as the browser's localSeed() would build it today."""
    now_ms, midnight_ms, today = shop_clock(offset_minutes, now_ms)
    template = _load(os.path.join(seed_dir, 'demo_seed.json'))['state']
    state = _resolve(copy.deepcopy(template), now_ms, midnight_ms, today)
    state['products'] = catalogue(seed_dir)
    return state


def is_date(s):
    try:
        date.fromisoformat(s)
        return True
    except (TypeError, ValueError):
        return False
