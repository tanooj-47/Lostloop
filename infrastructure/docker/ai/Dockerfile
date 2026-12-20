FROM python:3.12-slim
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/app/.cache/huggingface

COPY services/ai/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu "torch>=2.2.0" && \
    pip install --no-cache-dir -r requirements.txt

COPY services/ai/app ./app

RUN mkdir -p /app/.cache/huggingface && useradd -m -u 10001 lostloop && chown -R lostloop:lostloop /app
USER lostloop

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
