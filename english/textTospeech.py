from pathlib import Path
from openai import OpenAI
import os

# APIキーは環境変数 `OPENAI_API_KEY` から取得する
API_KEY = os.getenv("OPENAI_API_KEY")

if not API_KEY:
    raise RuntimeError("環境変数 OPENAI_API_KEY が設定されていません。")

client = OpenAI(api_key=API_KEY)
speech_file_path = Path(__file__).parent / "speech.mp3"

with client.audio.speech.with_streaming_response.create(
    model="gpt-4o-mini-tts",
    voice="coral",
    input="This is a single-tube volumetric display that renders patterns along the tube by conveying colored droplets within a transparent liquid. A single continuous tube is folded back and forth and laid out in parallel runs, functioning as a one-dimensional display that can express patterns ranging from discrete dot trains to smooth gradients by controlling droplet density and advection speed.",
) as response:
    response.stream_to_file(speech_file_path)
    print(f"Saved: {speech_file_path}")
