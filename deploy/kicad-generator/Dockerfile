FROM kicad/kicad:9.0

USER root
ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        python3 \
        python3-pip \
        python3-venv \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt /app/requirements.txt
COPY patch_traceforge.py /app/patch_traceforge.py
# traceforge-pcb 要求 Python 3.11+（kicad/kicad:9.0 基于 Debian 12，自带 3.11）
RUN python3 -c "import sys; assert sys.version_info >= (3, 11), 'traceforge-pcb 需要 Python 3.11+，当前 %s' % sys.version" \
    && python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir --disable-pip-version-check -r /app/requirements.txt \
    && /opt/venv/bin/python /app/patch_traceforge.py

COPY generate.py antenna.py datasheet.py topology.py quality.py quality_score.py schematic_review.py placement.py layout_rules.py layout_search.py layout_trials.py layout_labels.py /app/
COPY design.yaml /app/design.yaml

ENV PATH="/opt/venv/bin:${PATH}"
ENV KICAD_CLI=/usr/bin/kicad-cli

ENTRYPOINT ["python3", "/app/generate.py"]
