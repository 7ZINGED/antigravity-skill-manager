import { spawn } from 'node:child_process';
import readline from 'node:readline';

export function startMcpClient({ scriptPath, dataDir, env = {}, timeoutMs = 10000 }) {
  const child = spawn(process.execPath, [scriptPath, `--data-dir=${dataDir}`], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  let seq = 1;
  let stderrBuf = '';

  child.stderr.on('data', (d) => {
    stderrBuf += d.toString('utf8');
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const msg = JSON.parse(trimmed);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  const sendReq = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = seq++;
      const timer = setTimeout(
        () => reject(new Error(`Timeout waiting for ${method}. stderr=${stderrBuf}`)),
        timeoutMs,
      );
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  const sendNotification = (method, params = {}) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  };

  return {
    sendReq,
    sendNotification,
    close() {
      rl.close();
      child.kill();
    },
  };
}
