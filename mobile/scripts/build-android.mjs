import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ANDROID_DIR = path.resolve(__dirname, '../android');
const mode = process.argv[2] === 'release' ? 'assembleRelease' : 'assembleDebug';

const env = { ...process.env };
if (!env.ANDROID_HOME) {
  const localSdk = path.join(env.LOCALAPPDATA || '', 'Android', 'Sdk');
  if (localSdk) env.ANDROID_HOME = localSdk;
}

const isWin = process.platform === 'win32';
if (isWin) {
  const curJava = env.JAVA_HOME || '';
  const needsJdk21 = !curJava || !fs.existsSync(curJava) || /(1\.8|jdk-11|jdk11|jre)/i.test(curJava);
  const jdk21Path = 'C:\\Program Files\\Java\\jdk-21';
  if (needsJdk21 && fs.existsSync(jdk21Path)) {
    env.JAVA_HOME = jdk21Path;
    env.PATH = `${path.join(jdk21Path, 'bin')};${env.PATH || ''}`;
  }
}

const res = isWin
  ? spawnSync('cmd.exe', ['/d', '/s', '/c', 'gradlew.bat', mode], {
      cwd: ANDROID_DIR,
      env,
      stdio: 'inherit',
      shell: false,
    })
  : spawnSync('./gradlew', [mode], {
      cwd: ANDROID_DIR,
      env,
      stdio: 'inherit',
      shell: false,
    });

if (res.status !== 0) {
  process.exit(res.status || 1);
}
