FROM node:22-slim
# Versions figées : les options des deux lignes de commande changent d'une version à l'autre.
# bubblewrap : bac à sable de Codex (voir README si Docker le refuse).
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates bubblewrap \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g @anthropic-ai/claude-code@2.1.308 @openai/codex@0.180.0 \
    && npm cache clean --force \
    && mkdir -p /home/node/.claude /home/node/.codex \
    && chown -R node:node /home/node
COPY run.mjs /runner/run.mjs
USER node
WORKDIR /home/node
ENTRYPOINT ["node", "/runner/run.mjs"]
CMD ["loop"]
