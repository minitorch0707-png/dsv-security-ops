import { Buffer } from 'buffer';

export const native = (globalThis as any).DsvNative as {
  root(): string;
  pid(): number;
  sync(request: string): string;
  async(request: string): void;
};

type Reply = { value?: any; error?: string };
const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
let nextRequest = 0;
(globalThis as any).dsvNativeReply = (id: number, reply: Reply) => {
  const request = pending.get(id);
  if (!request) return;
  pending.delete(id);
  if (reply.error) request.reject(new Error(reply.error));
  else request.resolve(reply.value);
};
export function sync<T = any>(op: string, ...args: unknown[]): T {
  const reply = JSON.parse(native.sync(JSON.stringify({ op, args }))) as Reply;
  if (reply.error) throw new Error(reply.error);
  return reply.value;
}
export function asyncOp<T = any>(op: string, ...args: unknown[]): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = ++nextRequest;
    pending.set(id, { resolve, reject });
    try { native.async(JSON.stringify({ id, op, args })); }
    catch (error) { pending.delete(id); reject(error); }
  });
}

class DatabaseSync {
  private id: number;
  constructor(filename: string) { this.id = sync('dbOpen', filename); }
  exec(sql: string) { sync('dbExec', this.id, sql); }
  prepare(sql: string) {
    const query = (method: string, args: unknown[]) => sync('dbQuery', this.id, method, sql, args);
    return {
      all: (...args: unknown[]) => query('all', args),
      get: (...args: unknown[]) => query('get', args) ?? undefined,
      run: (...args: unknown[]) => query('run', args),
    };
  }
  close() { sync('dbClose', this.id); }
}

export function createRequire() { return () => ({ DatabaseSync }); }
export const fs = {
  mkdirSync: (path: string, options?: { recursive?: boolean }) => sync('mkdir', path, !!options?.recursive),
  chmodSync: () => {}, // All files are inside app-private storage.
  writeFileSync: (path: string, bytes: string | Buffer) => sync('write', path, Buffer.from(bytes).toString('base64')),
  appendFileSync: (path: string, bytes: string | Buffer) => sync('append', path, Buffer.from(bytes).toString('base64')),
  readFileSync: (path: string, encoding?: BufferEncoding) => {
    const data = Buffer.from(sync<string>('read', path), 'base64');
    return encoding ? data.toString(encoding) : data;
  },
  existsSync: (path: string) => sync<boolean>('exists', path),
  copyFileSync: (from: string, to: string) => sync('copy', from, to),
  rmSync: (path: string, options?: { recursive?: boolean; force?: boolean }) => sync('remove', path, !!options?.recursive, !!options?.force),
};

export const os = {
  homedir: () => native.root(),
  hostname: () => 'Android',
};

export function randomUUID() { return globalThis.crypto.randomUUID(); }
export function randomBytes(size: number) { return Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(size))); }
export function createHash(name: string) {
  if (name !== 'sha256') throw new Error('Unsupported digest');
  const chunks: Buffer[] = [];
  const hash = {
    update(data: string | Buffer | Uint8Array) { chunks.push(Buffer.from(data)); return hash; },
    digest(encoding: BufferEncoding) { return Buffer.from(sync<string>('sha256', Buffer.concat(chunks).toString('base64')), 'base64').toString(encoding); },
  };
  return hash;
}
