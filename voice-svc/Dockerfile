# syntax=docker/dockerfile:1
# build's speech service (speech/): Parakeet STT, Smart Turn end of turn, Silero VAD, Pocket TTS (streamed), Kokoro optional.
# The models are NOT in the image: each downloads on first use into the /models volume, SHA-256-checked (speech/models.py).
FROM python:3.13-slim

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg curl \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir torch==2.15.0 --index-url https://download.pytorch.org/whl/cpu \
    && pip install --no-cache-dir -r /app/requirements.txt --extra-index-url https://download.pytorch.org/whl/cpu

COPY speech /app/speech
COPY roundtrip.py LICENSES.md VOICES.md /app/
WORKDIR /app

# The release's version (release.sh passes it), shown on /health and in build's Settings → Updates.
ARG VOICE_VERSION=dev
ENV VOICE_VERSION=$VOICE_VERSION VOICE_SVC_HOME=/ HF_HOME=/models/hf TTS_ENGINE=pocket STT_THREADS=4 \
    SPEECH_HOST=0.0.0.0 SPEECH_PORT=8110 PYTHONUNBUFFERED=1
VOLUME /models
EXPOSE 8110
# the first start downloads about 0.9 GB of models before /health answers
HEALTHCHECK --interval=30s --timeout=5s --start-period=600s --retries=5 \
  CMD curl -fsS http://127.0.0.1:8110/health >/dev/null || exit 1
CMD ["python", "-m", "speech"]
