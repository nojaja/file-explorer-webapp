# ---- ビルドステージ ----
FROM node:24-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json vite.frontend.config.ts vite.backend.config.ts tsconfig.json sea-config.json ./
RUN npm ci --ignore-scripts --no-audit
COPY src/ ./src/
COPY conf/ ./conf/
RUN test -f conf/authorization-provider-config.json || cp conf/authorization-provider-config.example.json conf/authorization-provider-config.json
RUN npm run build
# 実行時の証明書と GNU df、およびビルド時の strip を用意する
RUN apk add --no-cache binutils ca-certificates coreutils
# scratch の一時領域を用意し、musl の libc 名はローダーへのリンクにする
RUN mkdir -p /runtime-root/lib && mkdir -m 1777 /runtime-root/tmp \
    && ln -s ld-musl-x86_64.so.1 /runtime-root/lib/libc.musl-x86_64.so.1

# SEA (Single Executable Application) の生成
RUN npm run build:sea
# postject が追加する SEA データを保持するため、注入前にシンボルを削減する
RUN strip --strip-unneeded -o app.bin "$(command -v node)"
RUN ./node_modules/.bin/postject app.bin NODE_SEA_BLOB sea-prep.blob --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2

# ---- ランタイムステージ ----
FROM scratch
WORKDIR /app
COPY --from=builder /runtime-root/ /
# バイナリと証明書をコピー
COPY --from=builder /app/app.bin /app/app.bin
COPY --from=builder /app/conf/ ./conf/
COPY --from=builder /app/conf/authorization-config.json /conf/authorization-config.json
COPY --from=builder /app/conf/authorization-provider-config.json /conf/authorization-provider-config.json
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
# dist配下のバンドルをコピー
COPY --from=builder /app/dist/ ./dist/
# フロントエンドのファイルをコピー
COPY --from=builder /app/src/frontend/ ./src/frontend/
# CSSファイルをコピー
COPY --from=builder /app/src/styles/ ./src/styles/
# dfコマンドおよびNode.js動的リンク依存ライブラリをビルダーイメージからコピー
COPY --from=builder /bin/df /bin/df
COPY --from=builder /lib/ld-musl-x86_64.so.1 /lib/ld-musl-x86_64.so.1
COPY --from=builder /usr/lib/libstdc++.so.6 /usr/lib/libstdc++.so.6
COPY --from=builder /usr/lib/libgcc_s.so.1 /usr/lib/libgcc_s.so.1
COPY --from=builder /usr/lib/libcrypto.so.3 /usr/lib/libcrypto.so.3
COPY --from=builder /usr/lib/libacl.so.1 /usr/lib/libacl.so.1
COPY --from=builder /usr/lib/libattr.so.1 /usr/lib/libattr.so.1
COPY --from=builder /usr/lib/libutmps.so.0.1 /usr/lib/libutmps.so.0.1
COPY --from=builder /usr/lib/libskarnet.so.2.15 /usr/lib/libskarnet.so.2.15

# ポートを公開
EXPOSE 3000
# エントリポイント
ENTRYPOINT ["./app.bin"]
