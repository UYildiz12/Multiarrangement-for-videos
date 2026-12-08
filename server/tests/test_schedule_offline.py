"""Schedules outside the stored portfolio are built without network access (audit finding 21)."""

import itertools
import time
import urllib.request

import multiarrangement.optimize_cover_pure as package_ocp
from ma_core import batch_generator


def test_a_cache_miss_does_not_fetch_from_the_web(monkeypatch):
    calls = []

    def no_network(*args, **kwargs):
        calls.append(args)
        raise OSError("network disabled in this test")

    monkeypatch.setattr(package_ocp, "fetch_ljcr_cover", no_network)
    monkeypatch.setattr(urllib.request, "urlopen", no_network)

    v, k = 24, 12  # not in the stored portfolio and not in ljcr_cache
    t0 = time.perf_counter()
    batches = batch_generator.generate_batches(v, k, seed=42, algorithm="balanced")
    elapsed = time.perf_counter() - t0

    shown = {pair for batch in batches for pair in itertools.combinations(sorted(batch), 2)}
    assert len(shown) == v * (v - 1) // 2
    assert all(len(batch) <= k for batch in batches)
    assert calls == [], "the build tried to fetch designs from the web"
    assert elapsed < 10, f"build took {elapsed:.1f} s"
