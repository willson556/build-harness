# syntax=docker/dockerfile:1
FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg curl \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir faster-whisper kokoro-onnx soundfile fastapi uvicorn python-multipart \
    && pip install --no-cache-dir pocket-tts==4.0.1 torch==2.15.0 --extra-index-url https://download.pytorch.org/whl/cpu

COPY server.py /app/server.py
WORKDIR /app

# Models (HF cache, optional Kokoro files) live in the /models volume and download on first start.
ENV VOICE_SVC_HOME=/ HF_HOME=/models/hf STT_MODEL=small.en TTS_ENGINE=pocket STT_THREADS=4 \
    VOICE_HOST=0.0.0.0 VOICE_PORT=8110 PYTHONUNBUFFERED=1
VOLUME /models
EXPOSE 8110
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=5 \
  CMD curl -fsS http://127.0.0.1:8110/health >/dev/null || exit 1
CMD ["sh", "-c", "exec uvicorn server:app --host $VOICE_HOST --port $VOICE_PORT"]
