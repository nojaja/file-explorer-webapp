# ---- ビルドステージ ----
FROM node:24-alpine AS builder
WORKDIR /app
# 設定ファイルと依存関係をコピー
COPY package.json package-lock.json webpack.backend.config.js sea-config.json ./
# ソースコードをコピー
COPY src/ ./src/
COPY conf/ ./conf/
# 依存関係をインストール
# package-lock.json と package.json が同期していない CI 環境向けに
# ビルドでは npm install を使う（最小変更でビルドを通す）
RUN npm install
# postjectとwebpack-cliをグローバルインストール
RUN npm install -g postject webpack webpack-cli
# バックエンドをビルドしてバンドル（CommonJS）
RUN webpack --config webpack.backend.config.js
# フロントエンドをビルドしてバンドル（UMD）
COPY webpack.frontend.config.js ./
RUN webpack --config webpack.frontend.config.js
# 証明書・ツールを追加（定義ファイル取得用にcurlを含む）
RUN apk add --no-cache ca-certificates coreutils curl
# scratch イメージでアップロードの一時領域を使えるようにする
RUN mkdir -p /runtime-root && mkdir -m 1777 /runtime-root/tmp

# SEA (Single Executable Application) の生成
RUN node --experimental-sea-config sea-config.json
RUN cp $(which node) app.bin
RUN postject app.bin NODE_SEA_BLOB sea-prep.blob --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2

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
COPY --from=builder /lib/libc.musl-x86_64.so.1 /lib/libc.musl-x86_64.so.1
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
