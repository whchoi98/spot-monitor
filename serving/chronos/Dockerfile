# The Chronos-3 serving server. Built for amd64 by CodeBuild (buildspec.yml): the torch wheel
# of that platform carries the CUDA libraries, and the node's NVIDIA driver is mounted in by
# the container runtime.
#
# The base is pinned by digest. To move to a newer one:
#   docker buildx imagetools inspect public.ecr.aws/docker/library/python:3.12-slim
ARG PYTHON=public.ecr.aws/docker/library/python:3.12-slim@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14
FROM ${PYTHON}

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_ROOT_USER_ACTION=ignore
WORKDIR /app

COPY requirements.txt ./
RUN pip install -r requirements.txt

COPY server.py validate.py pipeline.py model_store.py models.json ./
COPY contract ./contract
# The build runs these inside the finished image before it pushes it.
COPY tests ./tests

# Which GPU the container sees is set by the cluster's device plugin, not here.
ENV PORT=8080 NVIDIA_DRIVER_CAPABILITIES=compute,utility
EXPOSE 8080
USER 65532:65532
CMD ["python", "server.py"]
