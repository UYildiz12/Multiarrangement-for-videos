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


def test_participants_starting_together_share_one_schedule_build(monkeypatch, client):
    import threading

    real_generate = sessions_router.generate_batches
    calls = []

    def slow_generate(*args, **kwargs):
        calls.append(args)
        time.sleep(0.5)
        return real_generate(*args, **kwargs)

    monkeypatch.setattr(sessions_router, "generate_batches", slow_generate)
    monkeypatch.setattr(sessions_router, "_SCHEDULE_CACHE", {})

    study = client.post("/api/v1/studies", json={
        "name": "Shared build", "paradigm": "setcover", "language": "en", "config": {"batch_size": 4},
    }).json()
    stimuli = [{"ordinal": i, "filename": f"clip{i}", "media_type": "video",
                "media_url": f"/videos/clip{i}.mp4"} for i in range(8)]
    assert client.post(f"/api/v1/studies/{study['id']}/stimuli", json={"stimuli": stimuli}).status_code == 200

    results = []
    threads = [threading.Thread(target=lambda i=i: results.append(
        sessions_router.create_session(study["id"], f"p{i}"))) for i in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert len(results) == 6
    assert len(calls) == 1, f"{len(calls)} builds ran for one study"


@pytest.mark.asyncio
async def test_invite_starts_build_off_the_event_loop_and_share_one_session(monkeypatch):
    """Participants arrive through invite links, so the invite route must not block the API either."""
    real_generate = sessions_router.generate_batches

    def slow_generate(*args, **kwargs):
        time.sleep(1.0)
        return real_generate(*args, **kwargs)

    monkeypatch.setattr(sessions_router, "generate_batches", slow_generate)
    monkeypatch.setattr(sessions_router, "_SCHEDULE_CACHE", {})

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        study = (await client.post("/api/v1/studies", json={
            "name": "Invite start", "paradigm": "setcover", "language": "en", "config": {"batch_size": 4},
        })).json()
        stimuli = [{"ordinal": i, "filename": f"clip{i}", "media_type": "video",
                    "media_url": f"/videos/clip{i}.mp4"} for i in range(8)]
        assert (await client.post(f"/api/v1/studies/{study['id']}/stimuli", json={"stimuli": stimuli})).status_code == 200
        invite = await client.post(f"/api/v1/admin/studies/{study['id']}/invites", json={"count": 1})
        token = invite.json()[0]["token"]

        t0 = time.perf_counter()
        first = asyncio.create_task(client.post(f"/api/v1/public/invites/{token}/start"))
        second = asyncio.create_task(client.post(f"/api/v1/public/invites/{token}/start"))
        await asyncio.sleep(0.2)
        health = await client.get("/health")
        answered_after = time.perf_counter() - t0
        a, b = await first, await second

    assert health.status_code == 200
    assert answered_after < 0.8, f"/health answered {answered_after:.2f} s after the invite start began"
    assert a.status_code == 201 and b.status_code == 201, (a.text, b.text)
    assert a.json()["session_id"] == b.json()["session_id"]


def test_concurrent_starts_get_distinct_counterbalance_slots(monkeypatch, client):
    """Raised in review: parallel starts read the same session count and shared one slot."""
    import threading

    import coverlib.ordering as ordering

    real_prepare = ordering.prepare_schedule_for_participant

    def slow_prepare(*args, **kwargs):
        time.sleep(0.05)
        return real_prepare(*args, **kwargs)

    monkeypatch.setattr(ordering, "prepare_schedule_for_participant", slow_prepare)

    study = client.post("/api/v1/studies", json={
        "name": "Slots", "paradigm": "setcover", "language": "en", "config": {"batch_size": 4},
    }).json()
    stimuli = [{"ordinal": i, "filename": f"clip{i}", "media_type": "video",
                "media_url": f"/videos/clip{i}.mp4"} for i in range(8)]
    assert client.post(f"/api/v1/studies/{study['id']}/stimuli", json={"stimuli": stimuli}).status_code == 200

    results = []
    threads = [threading.Thread(target=lambda i=i: results.append(
        sessions_router.create_session(study["id"], f"p{i}"))) for i in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    slots = [sessions_router.get_session_record(r.session_id)["counterbalance_index"] for r in results]
    assert sorted(slots) == list(range(8)), slots
