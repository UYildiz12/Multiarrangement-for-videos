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
