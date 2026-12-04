/**
 * Background job registration. The app, started with `--background --once`, performs one sync + briefing cycle
 * and exits; the operating system's scheduler runs it every few minutes, so submissions are collected and
 * briefings produced even while the app window is closed. Per-user, no administrator rights, no stored password:
 * it runs while that user is logged on (documented limitation).
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const WIN_TASK = 'DSV Shift Briefings';
export const MAC_LABEL = 'com.dsv.shiftbriefings';
const q = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** Arguments for `schtasks /Create` (run every N minutes as the current user, only while logged on). */
export function schtasksCreateArgs(exe: string, minutes = 5): string[] {
  return ['/Create', '/TN', WIN_TASK, '/TR', `${q(exe)} --background --once`, '/SC', 'MINUTE', '/MO', String(minutes), '/F'];
}

export function launchAgentPlist(exe: string, minutes = 5): string {
  const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${MAC_LABEL}</string>
<key>ProgramArguments</key><array><string>${x(exe)}</string><string>--background</string><string>--once</string></array>
<key>StartInterval</key><integer>${minutes * 60}</integer>
<key>RunAtLoad</key><true/>
<key>ProcessType</key><string>Background</string>
</dict></plist>
`;
}

const run = (cmd: string, args: string[]) => new Promise<{ code: number; out: string }>((resolve) => execFile(cmd, args, { windowsHide: true, timeout: 30_000 }, (err, stdout, stderr) => resolve({ code: err ? ((err as any).code ?? 1) : 0, out: `${stdout}${stderr}`.trim() })));

export function backgroundService(exe: string) {
  const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', `${MAC_LABEL}.plist`);
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  return {
    async status(): Promise<{ installed: boolean; supported: boolean; detail: string }> {
      if (process.platform === 'win32') { const r = await run('schtasks', ['/Query', '/TN', WIN_TASK]); return { installed: r.code === 0, supported: true, detail: r.code === 0 ? 'Scheduled task is installed (runs every 5 minutes while you are logged on).' : 'Not installed.' }; }
      if (process.platform === 'darwin') { const ok = fs.existsSync(plistPath); return { installed: ok, supported: true, detail: ok ? 'LaunchAgent is installed (runs every 5 minutes while you are logged in).' : 'Not installed.' }; }
      return { installed: false, supported: false, detail: 'Background job is supported on Windows and macOS only.' };
    },
    async install(): Promise<{ installed: boolean; detail: string }> {
      if (process.platform === 'win32') { const r = await run('schtasks', schtasksCreateArgs(exe)); if (r.code !== 0) throw new Error(`Could not create the scheduled task: ${r.out}`); return { installed: true, detail: 'Scheduled task created.' }; }
      if (process.platform === 'darwin') {
        fs.mkdirSync(path.dirname(plistPath), { recursive: true }); fs.writeFileSync(plistPath, launchAgentPlist(exe));
        await run('launchctl', ['bootout', `gui/${uid}/${MAC_LABEL}`]);
        const r = await run('launchctl', ['bootstrap', `gui/${uid}`, plistPath]); if (r.code !== 0) throw new Error(`launchctl failed: ${r.out}`);
        return { installed: true, detail: 'LaunchAgent installed.' };
      }
      throw new Error('Background job is supported on Windows and macOS only.');
    },
    async remove(): Promise<{ installed: boolean; detail: string }> {
      if (process.platform === 'win32') { await run('schtasks', ['/Delete', '/TN', WIN_TASK, '/F']); return { installed: false, detail: 'Scheduled task removed.' }; }
      if (process.platform === 'darwin') { await run('launchctl', ['bootout', `gui/${uid}/${MAC_LABEL}`]); fs.rmSync(plistPath, { force: true }); return { installed: false, detail: 'LaunchAgent removed.' }; }
      return { installed: false, detail: 'Nothing to remove.' };
    },
  };
}
