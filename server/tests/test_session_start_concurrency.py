"""Starting a session must not block the API while its schedule is built (audit finding 20)."""

import asyncio
import time

import httpx
import pytest

from app.main import app
from app.routers import sessions as sessions_router


@pytest.mark.asyncio
async def test_a_slow_schedule_build_does_not_block_other_requests(monkeypatch):
    real_generate = sessions_router.generate_batches

    def slow_generate(*args, **kwargs):
        time.sleep(1.0)
        return real_generate(*args, **kwargs)

    monkeypatch.setattr(sessions_router, "generate_batches", slow_generate)
    monkeypatch.setattr(sessions_router, "_SCHEDULE_CACHE", {})

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        study = (await client.post("/api/v1/studies", json={
            "name": "Slow schedule", "paradigm": "setcover", "language": "en",
            "config": {"batch_size": 4},
        })).json()
        stimuli = [{"ordinal": i, "filename": f"clip{i}", "media_type": "video",
                    "media_url": f"/videos/clip{i}.mp4"} for i in range(8)]
        resp = await client.post(f"/api/v1/studies/{study['id']}/stimuli", json={"stimuli": stimuli})
        assert resp.status_code == 200, resp.text

        t0 = time.perf_counter()
        start = asyncio.create_task(
            client.post(f"/api/v1/studies/{study['id']}/sessions", json={"participant_id": "p1"}))
        await asyncio.sleep(0.2)  # the session start is now inside the slow build
        health = await client.get("/health")
        answered_after = time.perf_counter() - t0

        session = await start

    assert health.status_code == 200
    # A blocked event loop holds the health check until the 1 s build ends.
    assert answered_after < 0.8, f"/health answered {answered_after:.2f} s after the session start began"
    assert session.status_code == 201, session.text
