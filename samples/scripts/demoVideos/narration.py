"""Local text-to-speech for recordDemo.py, using the Kokoro voice model."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
from pathlib import Path
import urllib.request
import wave

import click

DEFAULT_VOICE = "af_heart"
CACHE = Path.home() / ".cache" / "dive-demo-videos"
RELEASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1"
MODEL = "kokoro-v1.0.fp16.onnx"
VOICES = "voices-v1.0.bin"
SHA256 = {
    MODEL: "f3a290d384fbb27966d462905c71a46cef9e5fd00516b40df32a0b4afe77ac96",
    VOICES: "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d",
}
SAMPLE_RATE = 24000


def obtain(name):
    """Return a model file, downloading and verifying it on first use."""
    path = CACHE / name
    if path.exists():
        return path
    CACHE.mkdir(parents=True, exist_ok=True)
    partial = path.with_name(name + ".part")
    click.echo(f"Downloading {name} to {CACHE} (first use only)", err=True)
    checksum = hashlib.sha256()
    with urllib.request.urlopen(f"{RELEASE}/{name}", timeout=60) as response:
        with open(partial, "wb") as out:
            while chunk := response.read(1 << 20):
                checksum.update(chunk)
                out.write(chunk)
    if checksum.hexdigest() != SHA256[name]:
        raise click.ClickException(f"{name} does not match its checksum")
    partial.replace(path)
    return path


class Narrator:
    def __init__(self, voice):
        # Imported here because only narrated recordings need it.
        import onnxruntime

        onnxruntime.set_default_logger_severity(3)
        from kokoro_onnx import Kokoro

        self.model = Kokoro(str(obtain(MODEL)), str(obtain(VOICES)))
        # The first letter is the language: American or British English.
        english = [name for name in self.model.get_voices() if name[0] in "ab"]
        if voice not in english:
            raise click.ClickException(f"Unknown voice {voice}. Choose from: {', '.join(english)}")
        self.voice = voice
        self.language = "en-us" if voice[0] == "a" else "en-gb"
        self.worker = ThreadPoolExecutor(1)
        self.lines = []

    def speak(self, text, start):
        """Generate a line in the background, so the recording never waits for it to begin."""
        line = self.worker.submit(self.model.create, text, voice=self.voice, lang=self.language)
        self.lines.append((start, line))
        return line

    def write_track(self, path):
        """Write every line at its start time as one WAV file."""
        import numpy as np

        lines = [(round(start * SAMPLE_RATE), line.result()[0]) for start, line in self.lines]
        track = np.zeros(max((at + len(audio) for at, audio in lines), default=1), np.float32)
        for at, audio in lines:
            track[at : at + len(audio)] += audio
        with wave.open(str(path), "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(SAMPLE_RATE)
            out.writeframes((np.clip(track, -1, 1) * 32767).astype("<i2").tobytes())
