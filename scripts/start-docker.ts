import net from 'net';
import { spawn } from 'child_process';

const DEFAULT_GITLAB_HOST_PORT = 8929;
const DEFAULT_GITLAB_SSH_HOST_PORT = 2222;
const MAX_PORT_SCAN = 20;

/**
 * 対象ポートで一時的に待ち受け、Docker 起動前に競合を確認する。
 * @param port 確認するポート番号
 * @returns 対象ポートで待ち受けできるかどうか
 */
async function isPortAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();

    server.once('error', () => {
      resolve(false);
    });

    server.once('listening', () => {
      server.close(() => resolve(true));
    });

    server.listen(port);
  });
}

/**
 * 環境変数の指定を優先し、未指定の場合は既定値付近の空きポートを選ぶ。
 * @param envName ポートを指定する環境変数の名前
 * @param defaultPort ポート探索を始める番号
 * @returns Compose に渡すポート番号
 */
async function resolvePort(envName, defaultPort) {
  const explicitPort = process.env[envName];
  if (explicitPort) {
    return explicitPort;
  }

  for (let offset = 0; offset < MAX_PORT_SCAN; offset += 1) {
    const candidate = defaultPort + offset;
    if (await isPortAvailable(candidate)) {
      return String(candidate);
    }
  }

  throw new Error(`${envName} に利用可能なポートが見つかりませんでした。`);
}

/** GitLab の公開ポートを予約できる範囲で選び、Compose に起動設定を渡す。 */
async function main() {
  const gitlabHostPort = await resolvePort('GITLAB_HOST_PORT', DEFAULT_GITLAB_HOST_PORT);
  const gitlabSshHostPort = await resolvePort('GITLAB_SSH_HOST_PORT', DEFAULT_GITLAB_SSH_HOST_PORT);
  const gitlabPublicUrl = `http://gitlab.localhost:${gitlabHostPort}`;

  console.log(`[start-docker] GitLab HTTP公開ポート: ${gitlabHostPort}`);
  console.log(`[start-docker] GitLab SSH公開ポート: ${gitlabSshHostPort}`);

  const child = spawn(
    'docker-compose',
    ['up', '-d', '--force-recreate', '--build', 'app'],
    {
      stdio: 'inherit',
      shell: true,
      env: {
        ...process.env,
        GITLAB_HOST_PORT: gitlabHostPort,
        GITLAB_SSH_HOST_PORT: gitlabSshHostPort,
        GITLAB_PUBLIC_URL: gitlabPublicUrl
      }
    }
  );

  child.on('exit', (code) => {
    process.exit(code ?? 1);
  });

  child.on('error', (error) => {
    console.error('[start-docker] docker-compose 実行エラー:', error);
    process.exit(1);
  });
}

main().catch((error) => {
  console.error('[start-docker] 起動準備エラー:', error);
  process.exit(1);
});
