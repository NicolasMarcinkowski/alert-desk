FROM python:3.12-slim
RUN pip install --no-cache-dir ib_async==2.1.0 && mkdir /quotes /wanted && chown 1001:1001 /quotes /wanted
COPY feed.py /feed.py
USER 1001:1001
CMD ["python", "-u", "/feed.py"]
