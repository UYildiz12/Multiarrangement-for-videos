import os
import platform
import subprocess
import sys
import threading
import time
import types

import pytest

from multiarrangement.utils.video_processing import VideoProcessor


class _InlineThread:
    def __init__(self, target=None, args=(), **kwargs):
        self._target, self._args = target, args
        self.daemon = False

    def start(self):
        self._target(*self._args)


@pytest.mark.parametrize("name", ["clip.wav", "clip.mp3"])
def test_windows_audio_fallback_never_kills_other_processes(tmp_path, monkeypatch, name):
    audio = tmp_path / name
    audio.write_bytes(b"RIFF")
    commands = []
    played = []
    opened = []

    def record(cmd, *args, **kwargs):
        commands.append(cmd)
        return subprocess.CompletedProcess(cmd, 0)

    fake_winsound = types.SimpleNamespace(SND_FILENAME=0x20000, SND_ASYNC=0x1,
                                          PlaySound=lambda sound, flags: played.append((sound, flags)))
    monkeypatch.setitem(sys.modules, "winsound", fake_winsound)
    monkeypatch.setattr(platform, "system", lambda: "Windows")
    monkeypatch.setattr(subprocess, "run", record)
    monkeypatch.setattr(subprocess, "Popen", record)
    monkeypatch.setattr(os, "system", record)
    monkeypatch.setattr(os, "startfile", lambda path, *a: opened.append(path), raising=False)
    monkeypatch.setattr(time, "sleep", lambda seconds: None)
    monkeypatch.setattr(threading, "Thread", _InlineThread)

    VideoProcessor()._play_audio_file(audio)

    assert not any("taskkill" in str(cmd) for cmd in commands)
    assert not any("wmplayer" in str(cmd) for cmd in commands)
    if name.endswith(".wav"):
        assert played == [(str(audio), fake_winsound.SND_FILENAME | fake_winsound.SND_ASYNC)]
    else:
        assert opened == [str(audio)]
