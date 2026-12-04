import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Is the Ollama runtime installed on this computer? (null = cannot tell.) Looks only at well-known install locations. */
export function ollamaInstalled(): boolean | null {
  const home = os.homedir();
  const c: string[] = process.platform === 'darwin'
    ? ['/Applications/Ollama.app', path.join(home, 'Applications', 'Ollama.app'), '/usr/local/bin/ollama', '/opt/homebrew/bin/ollama']
    : process.platform === 'win32'
      ? [path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Ollama', 'ollama.exe'), path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Ollama', 'ollama.exe'), path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Ollama', 'ollama.exe')]
      : ['/usr/local/bin/ollama', '/usr/bin/ollama', path.join(home, 'bin', 'ollama')];
  try { return c.some((x) => x && fs.existsSync(x)); } catch { return null; }
}
