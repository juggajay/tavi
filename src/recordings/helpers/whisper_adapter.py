"""Types up one recording on this PC with the faster-whisper library, for Tavi's recordings tool.

Tavi starts this with one argument: the path of a small JSON file saying which recording to read and which model
file to use. Each timed piece is printed as one line of JSON ({"start", "end", "text"}) as soon as it is ready.
Nothing is sent anywhere: the library is told to stay offline and the model is read from disk.

The model setting points at the model's own file (model.bin); its folder holds the files that go with it.
"""
import json
import os
import sys

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ.setdefault("OMP_NUM_THREADS", str(max(1, min(8, (os.cpu_count() or 4) - 2))))


def sound(path: str):
    """The recording as one channel of numbers at 16,000 a second, which is what the model listens to.

    Read here, with the sound library directly, so that it does not matter which version of that library the speech
    library was written against. A recording of ten hours is the most that is read.
    """
    import av
    import numpy as np

    chunks, total, limit = [], 0, 16000 * 3600 * 10
    with av.open(path, mode="r") as container:
        stream = next(s for s in container.streams if s.type == "audio")
        resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
        for frame in container.decode(stream):
            for out in resampler.resample(frame):
                data = out.to_ndarray().reshape(-1)
                chunks.append(data)
                total += data.shape[0]
            if total > limit:
                break
        for out in resampler.resample(None):
            chunks.append(out.to_ndarray().reshape(-1))
    if not chunks:
        raise ValueError("no sound")
    return np.concatenate(chunks).astype(np.float32) / 32768.0


def main() -> int:
    with open(sys.argv[1], encoding="utf-8") as f:
        spec = json.load(f)
    if spec.get("version") != 1 or spec.get("format") != "timed-json-lines" or spec.get("local_only") is not True:
        return 2
    folder = os.path.dirname(os.path.abspath(spec["model"]))
    from faster_whisper import WhisperModel

    model = WhisperModel(folder, device="cpu", compute_type="int8", local_files_only=True)
    # A model made for English only is told nothing about language; any other works the language out itself.
    pieces, _ = model.transcribe(sound(spec["input"]), vad_filter=True, beam_size=5, condition_on_previous_text=False)
    last = 0.0
    for piece in pieces:
        text = " ".join(str(piece.text).split())
        if not text:
            continue
        start = max(last, round(float(piece.start), 2))
        end = max(start, round(float(piece.end), 2))
        last = end
        sys.stdout.write(json.dumps({"start": start, "end": end, "text": text[:12000]}, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    return 0


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        code = main()
    except Exception:
        code = 1
    sys.exit(code)
