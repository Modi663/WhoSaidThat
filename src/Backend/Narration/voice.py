"""Silero runtime used by the game server. JSON text in, base64 WAV out."""

import base64
from contextlib import redirect_stdout
import io
import json
import sys
import textwrap
import wave
from pathlib import Path

import torch

MODEL = Path(__file__).with_name("v5_6_ru.pt")
SAMPLE_RATE = 24_000


class QuoteVoice:
    def __init__(self, model=MODEL):
        torch.set_num_threads(4)
        self.model = torch.package.PackageImporter(model).load_pickle("tts_models", "model")
        self.model.to(torch.device("cpu"))

    def wav(self, text):
        chunks = textwrap.wrap(" ".join(text.split()), width=420)
        with torch.inference_mode():
            audio = [self.model.apply_tts(
                text=chunk, speaker="eugene", sample_rate=SAMPLE_RATE,
                put_accent=True, put_yo=True,
            ) for chunk in chunks]
        waveform = torch.cat(audio).detach().cpu()
        frames = (waveform.clamp(-1, 1) * 32767).to(torch.int16).numpy().tobytes()
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as output:
            output.setparams((1, 2, SAMPLE_RATE, 0, "NONE", "not compressed"))
            output.writeframes(frames)
        return buffer.getvalue()


def serve(model):
    with redirect_stdout(sys.stderr):
        voice = QuoteVoice(model)
    for line in sys.stdin:
        try:
            text = json.loads(line)
            if not isinstance(text, str) or not text.strip():
                raise ValueError("Expected nonempty text")
            with redirect_stdout(sys.stderr):
                wav = voice.wav(text)
            print(base64.b64encode(wav).decode("ascii"), flush=True)
        except Exception as error:
            print(type(error).__name__, file=sys.stderr, flush=True)
            print(flush=True)


if __name__ == "__main__":
    serve(Path(sys.argv[1]) if len(sys.argv) > 1 else MODEL)
