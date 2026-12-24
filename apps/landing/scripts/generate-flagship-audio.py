"""Render the labeled example tracks with FFmpeg and flite. Run from any directory."""
import array
import json
from pathlib import Path
import subprocess
import tempfile
import wave

root = Path(__file__).resolve().parents[1] / "flagship/src"
scenarios = json.loads((root / "lib/scenarios.json").read_text())
voices = {"Receptionist": "slt", "Caller": "awb"}
rate = 16000
metadata = {}


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args], check=True)


for scenario in scenarios:
    track = array.array("h", [0]) * (rate // 4)
    starts = []
    with tempfile.TemporaryDirectory() as directory:
        temp = Path(directory)
        for line in scenario["lines"]:
            text = temp / "line.txt"
            text.write_text(line["text"])
            audio = temp / "line.wav"
            ffmpeg("-f", "lavfi", "-i", f"flite=textfile={text}:voice={voices[line['speaker']]}",
                   "-af", "highpass=f=120,lowpass=f=4200,volume=1.3", "-ar", str(rate), "-ac", "1", str(audio))
            with wave.open(str(audio), "rb") as segment:
                samples = array.array("h", segment.readframes(segment.getnframes()))
            starts.append(round(len(track) / rate, 3))
            track.extend(samples)
            track.extend(array.array("h", [0]) * (rate // 5))
        track_file = temp / "track.wav"
        with wave.open(str(track_file), "wb") as wav:
            wav.setparams((1, 2, rate, 0, "NONE", "not compressed"))
            wav.writeframes(track.tobytes())
        ffmpeg("-i", str(track_file), "-codec:a", "libmp3lame", "-b:a", "40k", str(root / f"media/{scenario['id']}.mp3"))
    levels = []
    for index in range(82):
        samples = track[len(track) * index // 82:len(track) * (index + 1) // 82]
        mean = (sum(value * value for value in samples) / len(samples)) ** .5
        levels.append(min(9, max(1, round(mean / 205))))
    metadata[scenario["id"]] = {"starts": starts, "duration": round(len(track) / rate, 3), "levels": levels}

(root / "lib/audio-timing.json").write_text(json.dumps(metadata, indent=2) + "\n")
