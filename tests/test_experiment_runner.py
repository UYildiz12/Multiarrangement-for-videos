from pathlib import Path

import cv2
import numpy as np
import pygame
import pytest

from multiarrangement.core.batch_generator import BatchGenerator


@pytest.fixture
def headless(monkeypatch):
    monkeypatch.setenv("SDL_VIDEODRIVER", "dummy")
    monkeypatch.setenv("SDL_AUDIODRIVER", "dummy")
    yield
    pygame.quit()


def _image_folder(folder: Path, n: int) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    for index in range(n):
        cv2.imwrite(str(folder / f"img_{index}.png"), np.full((60, 80, 3), 20 * index, dtype=np.uint8))
    return folder


class _StopAfterParsing(Exception):
    pass


@pytest.mark.parametrize("layout", ["generator", "legacy"])
def test_runner_reads_batch_files_from_the_generator_and_the_old_layout(tmp_path, monkeypatch, headless, layout):
    import multiarrangement.core.fusion_choice as fusion_choice
    from multiarrangement.experiment_runner import run_multiarrangement_experiment

    generator = BatchGenerator(n_videos=9, batch_size=3, seed=1)
    batches = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8],
               [0, 4, 8], [1, 5, 6], [2, 3, 7], [0, 5, 7], [1, 3, 8], [2, 4, 6]]
    batch_file = tmp_path / "batches.txt"
    if layout == "generator":
        generator.save_batches(batches, batch_file)  # '#' header lines and comma-separated rows
    else:
        batch_file.write_text("".join(f"({', '.join(map(str, b))})\n" for b in batches), encoding="utf-8")

    seen = {}

    def capture(mode, n_items, batch_list):
        seen["batches"] = [list(b) for b in batch_list]
        raise _StopAfterParsing

    monkeypatch.setattr(fusion_choice, "resolve_setcover_weight_mode", capture)
    with pytest.raises(_StopAfterParsing):
        run_multiarrangement_experiment(str(_image_folder(tmp_path / "media", 9)), str(batch_file),
                                        str(tmp_path / "out"), fullscreen=False, instructions=None)

    assert seen["batches"] == batches


def test_video_instruction_screens_still_draw_when_a_clip_cannot_be_read(tmp_path, monkeypatch, headless):
    import multiarrangement.utils.file_utils as file_utils
    from multiarrangement.experiment_runner import show_instructions_pygame

    unreadable = tmp_path / "broken.mp4"
    unreadable.write_text("not a video", encoding="utf-8")
    monkeypatch.setattr(file_utils, "resolve_packaged_file", lambda subdir, name: unreadable)

    state = {"flips_since_space": 0, "polls_since_flip": 0, "screens": 0}

    def flip():
        state["flips_since_space"] += 1
        state["polls_since_flip"] = 0

    def poll(*args, **kwargs):
        state["polls_since_flip"] += 1
        if state["polls_since_flip"] > 500:
            raise AssertionError(f"instruction screen {state['screens'] + 1} never drew")
        # press SPACE once the current screen has been drawn (one flip may be the previous screen's last frame)
        if state["flips_since_space"] >= 2:
            state["flips_since_space"] = 0
            state["screens"] += 1
            return [pygame.event.Event(pygame.KEYDOWN, key=pygame.K_SPACE)]
        return []

    monkeypatch.setattr(pygame.display, "flip", flip)
    monkeypatch.setattr(pygame.event, "get", poll)
    show_instructions_pygame(mode="video", language="en")

    assert state["screens"] == 9


def _scripted_events(monkeypatch, script):
    """Feed one scripted event list per pygame.event.get() call; fail instead of hanging when the script runs out."""
    script = list(script)
    idle = {"polls": 0}

    def poll(*args, **kwargs):
        if script:
            return script.pop(0)
        idle["polls"] += 1
        if idle["polls"] > 2000:
            raise AssertionError("the experiment kept waiting after the scripted events ran out")
        return []

    monkeypatch.setattr(pygame.event, "get", poll)


SPACE = pygame.event.Event(pygame.KEYDOWN, key=pygame.K_SPACE)
ESC = pygame.event.Event(pygame.KEYDOWN, key=pygame.K_ESCAPE)
FOUR_ITEM_BATCHES = [[0, 1, 2], [1, 2, 3], [0, 1, 3], [0, 2, 3]]


def _saved_meta(folder: Path) -> dict:
    import json

    (meta_path,) = folder.glob("*_meta_*.json")
    return json.loads(meta_path.read_text(encoding="utf-8"))


def test_escape_after_a_trial_saves_it_and_returns_results(tmp_path, monkeypatch, headless):
    import matplotlib

    matplotlib.use("Agg")
    import multiarrangement as ma
    import multiarrangement.experiment_runner as runner

    media = _image_folder(tmp_path / "media", 4)
    out = tmp_path / "out" / "nested"
    done = pygame.event.Event(pygame.MOUSEBUTTONDOWN, pos=(190, 835), button=1)  # windowed Done button centre
    # start screen, three image previews, Done; then three previews and ESC on the second arrangement
    _scripted_events(monkeypatch, [[SPACE], [SPACE], [SPACE], [SPACE], [done], [SPACE], [SPACE], [SPACE], [ESC]])
    monkeypatch.setattr(runner, "check_all_inside_improved", lambda *args, **kwargs: True)

    results = ma.multiarrangement(str(media), FOUR_ITEM_BATCHES, str(out), fullscreen=False, instructions=None)

    meta = _saved_meta(out)
    assert meta["completed"] is False
    assert meta["trials_completed"] == 1 and len(meta["trials"]) == 1
    assert np.count_nonzero(results.matrix) > 0
    results.savefig(out / "rdm_setcover.png", title="Set-cover RDM")
    assert (out / "rdm_setcover.png").exists()


def test_escape_during_a_video_preview_saves_instead_of_exiting(tmp_path, monkeypatch, headless):
    import shutil

    import multiarrangement as ma
    from multiarrangement.utils.file_utils import resolve_packaged_dir

    media = tmp_path / "media"
    media.mkdir()
    for clip in sorted(resolve_packaged_dir("15videos").glob("*.avi"))[:4]:
        shutil.copy(clip, media / clip.name)
    out = tmp_path / "out"
    _scripted_events(monkeypatch, [[SPACE], [ESC]])  # start screen, then ESC while the first clip plays

    results = ma.multiarrangement(str(media), FOUR_ITEM_BATCHES, str(out), fullscreen=False, instructions=None)

    meta = _saved_meta(out)
    assert meta["completed"] is False and meta["trials_completed"] == 0
    assert results.matrix.shape == (4, 4)
