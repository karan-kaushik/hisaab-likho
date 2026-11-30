FROM python:3.12-slim

# FFmpeg is needed for audio handling (Sarvam STT upgrade path); tzdata lets
# TZ=Asia/Kolkata (set in docker-compose) resolve so the OS clock is IST.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg tzdata \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app

EXPOSE 8080

CMD ["python", "-m", "app.main"]
