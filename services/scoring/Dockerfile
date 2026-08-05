# syntax=docker/dockerfile:1

# 3.14 to match the local toolchain and CI. The originally chosen 3.13 has a
# broken pip bootstrap on the development machine, so pinning it here would have
# meant three environments running two different interpreters.
FROM python:3.14-slim
WORKDIR /service

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml ./
COPY src ./src

RUN pip install --no-cache-dir .

EXPOSE 8000
CMD ["uvicorn", "beacon_scoring.app:app", "--host", "0.0.0.0", "--port", "8000"]
