const x = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/**
 * Windows Task Scheduler definition for the production worker on a managed always-on host.
 * Runs every N minutes whether or not a user is logged on (service account), catches up
 * after missed runs (StartWhenAvailable), never runs two instances (IgnoreNew).
 * Import with:  schtasks /Create /TN "DSV Security Operations Worker" /XML task.xml /RU <svc-account>
 */
export function windowsTaskXml(exe: string, env: string, intervalMinutes: number): string {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>DSV Security Operations headless worker (${x(env)}): sync, coverage, alerts outbox, weekly publication, heartbeat.</Description></RegistrationInfo>
  <Triggers>
    <TimeTrigger><StartBoundary>2026-01-01T00:05:00</StartBoundary><Enabled>true</Enabled>
      <Repetition><Interval>PT${intervalMinutes}M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition></TimeTrigger>
    <BootTrigger><Enabled>true</Enabled><Delay>PT2M</Delay></BootTrigger>
  </Triggers>
  <Principals><Principal id="Worker"><LogonType>Password</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <WakeToRun>true</WakeToRun>
    <ExecutionTimeLimit>PT30M</ExecutionTimeLimit>
    <RestartOnFailure><Interval>PT5M</Interval><Count>3</Count></RestartOnFailure>
  </Settings>
  <Actions Context="Worker"><Exec><Command>${x(exe)}</Command><Arguments>--worker --env ${x(env)} cycle</Arguments></Exec></Actions>
</Task>`;
}

/** macOS launchd agent for local automated testing (a sleeping laptop is NOT an unattended deployment). */
export function launchdPlist(exe: string, env: string, intervalMinutes: number): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.dsv.securityops.worker.${x(env)}</string>
  <key>ProgramArguments</key><array><string>${x(exe)}</string><string>--worker</string><string>--env</string><string>${x(env)}</string><string>cycle</string></array>
  <key>StartInterval</key><integer>${intervalMinutes * 60}</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>/tmp/dsv-ops-worker.log</string>
  <key>StandardErrorPath</key><string>/tmp/dsv-ops-worker.err</string>
</dict></plist>
<!-- Save as ~/Library/LaunchAgents/com.dsv.securityops.worker.${x(env)}.plist, then: launchctl load -w <that file> -->`;
}
