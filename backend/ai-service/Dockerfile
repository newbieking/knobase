FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py .

ENV PYTHONIOENCODING=utf-8 \
    RAG_INDEX_PATH=/data/index/retrieval.db

RUN mkdir -p /data/index

EXPOSE 9001

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "9001"]
