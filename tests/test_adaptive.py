import numpy as np
import pytest

from multiarrangement.adaptive.adaptive_experiment import (
    AdaptiveConfig,
    AdaptiveMultiarrangementExperiment,
)
from multiarrangement.adaptive.lift_weakest import (
    TrialArrangement,
    estimate_rdm_weighted_average,
    refine_rdm_inverse_mds,
    select_next_subset_lift_weakest,
)


def _simulate_positions_from_rdm(D_sub: np.ndarray, noise=0.01, seed=0):
    rng = np.random.default_rng(seed)
    # Simple classical MDS to 2D
    from multiarrangement.adaptive.lift_weakest import _classical_mds_2d

    X = _classical_mds_2d(D_sub)
    # Scale to RMS ~ 1 for distances
    m = D_sub.shape[0]
    Ds = np.zeros_like(D_sub)
    for i in range(m):
        for j in range(i+1, m):
            Ds[i, j] = Ds[j, i] = np.linalg.norm(X[i]-X[j])
    iu = np.triu_indices(m, 1)
    rms = float(np.sqrt(np.mean(Ds[iu]**2))) if iu[0].size else 1.0
    if rms > 0:
        X = X / rms
    # Add small isotropic noise
    X = X + noise * rng.standard_normal(size=X.shape)
    return X


def test_weighted_average_and_inverse_mds_small():
    n = 6
    # Ground truth distances from random 3D points
    rng = np.random.default_rng(42)
    Xtrue = rng.standard_normal((n, 3))
    Dtrue = np.zeros((n, n))
    for i in range(n):
        for j in range(i+1, n):
            Dtrue[i, j] = Dtrue[j, i] = np.linalg.norm(Xtrue[i]-Xtrue[j])
    # Normalize
    iu = np.triu_indices(n, 1)
    Dtrue = Dtrue / float(np.sqrt(np.mean(Dtrue[iu]**2)))

    # Simulate trials: full + 2 subsets
    trials = []
    # Trial 1: full
    Xfull = _simulate_positions_from_rdm(Dtrue, noise=0.02, seed=1)
    pos_full = {i: (float(Xfull[i,0]), float(Xfull[i,1])) for i in range(n)}
    trials.append(TrialArrangement(subset=list(range(n)), positions=pos_full))
    # Trial 2: subset of 4
    subset2 = [0, 1, 2, 3]
    D2 = Dtrue[np.ix_(subset2, subset2)]
    X2 = _simulate_positions_from_rdm(D2, noise=0.02, seed=2)
    pos2 = {subset2[i]: (float(X2[i,0]), float(X2[i,1])) for i in range(len(subset2))}
    trials.append(TrialArrangement(subset=subset2, positions=pos2))
    # Trial 3: subset of 4
    subset3 = [2, 3, 4, 5]
    D3 = Dtrue[np.ix_(subset3, subset3)]
    X3 = _simulate_positions_from_rdm(D3, noise=0.02, seed=3)
    pos3 = {subset3[i]: (float(X3[i,0]), float(X3[i,1])) for i in range(len(subset3))}
    trials.append(TrialArrangement(subset=subset3, positions=pos3))

    Dest, W = estimate_rdm_weighted_average(n, trials)
    # Correlate upper triangles
    iu = np.triu_indices(n, 1)
    r_before = np.corrcoef(Dtrue[iu], Dest[iu])[0,1]
    # Inverse MDS refinement should not degrade correlation notably
    Dref = refine_rdm_inverse_mds(Dest, trials, max_iter=10, step_c=0.3, tol=1e-4)
    r_after = np.corrcoef(Dtrue[iu], Dref[iu])[0,1]
    assert r_after >= r_before - 0.05


def test_arena_geometry_makes_raw_weighting_scale_invariant():
    small = TrialArrangement(
        subset=[0, 1, 2],
        positions={0: (300.0, 300.0), 1: (580.0, 300.0), 2: (300.0, 580.0)},
        arena_center=(300.0, 300.0),
        arena_radius=280.0,
    )
    large = TrialArrangement(
        subset=[0, 1, 2],
        positions={0: (375.0, 375.0), 1: (730.0, 375.0), 2: (375.0, 730.0)},
        arena_center=(375.0, 375.0),
        arena_radius=355.0,
    )

    D_small, W_small = estimate_rdm_weighted_average(3, [small], weight_mode="k2012")
    D_large, W_large = estimate_rdm_weighted_average(3, [large], weight_mode="k2012")

    np.testing.assert_allclose(D_small, D_large, atol=1e-9)
    np.testing.assert_allclose(W_small, W_large, atol=1e-9)


def test_lift_the_weakest_basic():
    # Small synthetic D and W
    n = 5
    D = np.ones((n, n)) - np.eye(n)
    W = np.zeros((n, n))
    # Make pair (0,1) the weakest (tie with others), should pick it as start
    subset = select_next_subset_lift_weakest(D, W, min_size=3)
    assert len(subset) >= 3
    assert 0 in subset and 1 in subset


def test_smacof_converges_beyond_first_iteration():
    """Regression: SMACOF must iterate to convergence, not stop after one step."""
    from multiarrangement.adaptive.lift_weakest import _smacof_mds_2d

    rng = np.random.default_rng(7)
    X_true = rng.standard_normal((12, 2))
    D = np.sqrt(((X_true[:, None, :] - X_true[None, :, :]) ** 2).sum(axis=2))
    D_noisy = D + rng.uniform(0, 0.8, size=D.shape)
    D_noisy = (D_noisy + D_noisy.T) / 2
    np.fill_diagonal(D_noisy, 0.0)

    X = _smacof_mds_2d(D_noisy)
    Dhat = np.sqrt(((X[:, None, :] - X[None, :, :]) ** 2).sum(axis=2))
    iu = np.triu_indices(12, 1)
    stress = float(np.sum((Dhat[iu] - D_noisy[iu]) ** 2))
    assert stress < 5.4


def _adaptive_experiment(tmp_path, monkeypatch, config):
    for index in range(8):
        (tmp_path / f"clip_{index}.mp4").write_bytes(b"")
    monkeypatch.setattr(
        AdaptiveMultiarrangementExperiment,
        "_estimate_durations",
        lambda self: np.ones(self.n, dtype=float),
    )
    return AdaptiveMultiarrangementExperiment(
        input_directory=str(tmp_path),
        config=config,
    )


def test_adaptive_default_starts_with_all_item_orientation(tmp_path, monkeypatch):
    experiment = _adaptive_experiment(
        tmp_path,
        monkeypatch,
        AdaptiveConfig(min_subset_size=3, max_subset_size=4),
    )

    assert experiment.current_subset_indices == list(range(8))
    assert experiment.trial_counter == 0
    assert experiment.trials == []


@pytest.mark.parametrize("flag", ["skip_initial", "skip_first"])
def test_skip_initial_starts_immediately_with_ltw_subset(tmp_path, monkeypatch, flag):
    experiment = _adaptive_experiment(
        tmp_path,
        monkeypatch,
        AdaptiveConfig(
            min_subset_size=3,
            max_subset_size=4,
            **{flag: True},
        ),
    )

    assert 3 <= len(experiment.current_subset_indices) <= 4
    assert set(experiment.current_subset_indices) != set(range(8))
    assert experiment.trial_counter == 0
    assert experiment.trials == []


def test_repeat_avoidance_never_exceeds_max_subset_size(tmp_path, monkeypatch):
    import multiarrangement.adaptive.adaptive_experiment as ae

    experiment = _adaptive_experiment(
        tmp_path,
        monkeypatch,
        AdaptiveConfig(min_subset_size=4, max_subset_size=4, skip_initial=True),
    )
    # the selector proposes exactly the subset just shown, already at the size cap
    monkeypatch.setattr(ae, "select_next_subset_lift_weakest", lambda *a, **k: [0, 1, 2, 3])
    experiment.current_subset_indices = [0, 1, 2, 3]
    nxt = experiment._select_adaptive_subset(trials_so_far=1)

    assert len(nxt) == 4
    assert set(nxt) != {0, 1, 2, 3}
    assert nxt[:2] == [0, 1]  # the anchor pair stays


def test_adaptive_accepts_images_and_shows_them_like_set_cover(tmp_path, monkeypatch):
    import cv2
    import pygame

    monkeypatch.setenv("SDL_VIDEODRIVER", "dummy")
    monkeypatch.setenv("SDL_AUDIODRIVER", "dummy")
    from multiarrangement.ui.interface import MultiarrangementInterface

    for index in range(4):
        cv2.imwrite(str(tmp_path / f"img_{index}.png"), np.full((60, 80, 3), 50 * index, dtype=np.uint8))

    experiment = AdaptiveMultiarrangementExperiment(input_directory=str(tmp_path))
    assert sorted(experiment.video_files) == [f"img_{index}.png" for index in range(4)]

    interface = MultiarrangementInterface(experiment)
    try:
        interface.setup_display()
        interface.load_current_batch()
        # images count as viewed, as in set-cover, and their tokens show the image itself
        assert all(interface.video_clicked.values())
        assert all(isinstance(interface.video_thumbnails[f"img_{index}"], pygame.Surface) for index in range(4))
    finally:
        pygame.quit()


def test_adaptive_escape_saves_completed_trials_and_creates_the_output_folder(tmp_path, monkeypatch):
    import json

    import cv2
    import matplotlib
    import pygame

    matplotlib.use("Agg")
    monkeypatch.setenv("SDL_VIDEODRIVER", "dummy")
    monkeypatch.setenv("SDL_AUDIODRIVER", "dummy")
    import multiarrangement as ma
    from multiarrangement.ui.interface import BaseInterface

    media = tmp_path / "media"
    media.mkdir()
    for index in range(4):
        cv2.imwrite(str(media / f"img_{index}.png"), np.full((60, 80, 3), 50 * index, dtype=np.uint8))
    out = tmp_path / "out" / "nested"

    space = pygame.event.Event(pygame.KEYDOWN, key=pygame.K_SPACE)
    escape = pygame.event.Event(pygame.KEYDOWN, key=pygame.K_ESCAPE)
    done = pygame.event.Event(pygame.MOUSEBUTTONDOWN, pos=(100, 925), button=1)  # windowed Done button centre
    # nine instruction screens, one frame to lay out the tokens, Done, one frame, ESC
    script = [[space]] * 9 + [[], [done], [], [escape]]
    idle = {"polls": 0}

    def poll(*args, **kwargs):
        if script:
            return script.pop(0)
        idle["polls"] += 1
        if idle["polls"] > 2000:
            raise AssertionError("the experiment kept waiting after the scripted events ran out")
        return []

    monkeypatch.setattr(pygame.event, "get", poll)
    monkeypatch.setattr(BaseInterface, "check_completion_criteria", lambda self, *args, **kwargs: True)
    try:
        results = ma.multiarrangement_adaptive(str(media), str(out), fullscreen=False, evidence_threshold=100.0)
    finally:
        pygame.quit()

    (meta_path,) = out.glob("*_meta.json")
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    assert meta["completed"] is False and len(meta["trials"]) == 1
    assert np.count_nonzero(results.matrix) > 0
    results.savefig(out / "rdm_adaptive.png", title="Adaptive LTW RDM")
    assert (out / "rdm_adaptive.png").exists()
