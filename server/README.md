# Error report server

`error-report-server.js` receives the reports that **Send Report** in the extension sends and saves each one as a JSON file. It runs on any computer that is always on, with Node.js 18 or later and no other packages. It is not part of the extension package.

**Tailscale Funnel** gives it a public HTTPS address without opening ports on the router and without showing your home IP address. The address looks like `https://<computer>.<tailnet>.ts.net` and stays the same.

## 1. Run the server

1. Install Node.js (LTS) from nodejs.org.
2. Copy `error-report-server.js` into a folder of its own, for example `C:\wfo-reports` or `/opt/wfo-reports`.
3. Start it with `node error-report-server.js`. It listens on `http://127.0.0.1:8787`, on this computer only.
4. In another terminal, check it with `curl http://127.0.0.1:8787/health`. It should print `{"ok":true}`.

## 2. Start it with the computer

**Windows.** In an Administrator PowerShell, run the block below. It creates a task that starts the server at boot under the low-privilege Local Service account (SID `S-1-5-19`, so it works in every Windows language). The task has no time limit, because tasks otherwise stop after 3 days, and it restarts the server if it stops. The block also gives Local Service write access to the reports folder:

```powershell
New-Item -ItemType Directory -Force C:\wfo-reports\reports | Out-Null
icacls C:\wfo-reports\reports /grant "*S-1-5-19:(OI)(CI)M"
$action = New-ScheduledTaskAction -Execute (Get-Command node).Source -Argument 'C:\wfo-reports\error-report-server.js' -WorkingDirectory 'C:\wfo-reports'
$principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-19' -LogonType ServiceAccount
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'WFO error reports' -Action $action -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $principal -Settings $settings -Force
Start-ScheduledTask -TaskName 'WFO error reports'
```

Check it with `curl.exe http://127.0.0.1:8787/health`. If the check fails, look at `(Get-ScheduledTaskInfo 'WFO error reports').LastTaskResult`.

**Ubuntu, Debian, Lubuntu, Linux Mint, Raspberry Pi OS.** Copy `error-report-server.js`, `wfo-error-reports.service` and `setup-linux.sh` into one folder, then run `sudo bash setup-linux.sh`. It does steps 1–3 for you:
- installs Node.js (and curl) when they are missing;
- installs the server as the `wfo-error-reports` systemd service;
- installs Tailscale and turns on Funnel.

Run it again after updating the server file. `sudo wfo-reports` shows the newest reports. They are saved in `/var/lib/wfo-reports`.

**Other Linux with systemd.** Copy the script to `/opt/wfo-reports/` and `wfo-error-reports.service` to `/etc/systemd/system/`, then run `sudo systemctl daemon-reload && sudo systemctl enable --now wfo-error-reports`.

## 3. Make it reachable with Tailscale Funnel

1. Install Tailscale from tailscale.com/download and sign in. The free Personal plan includes Funnel.
2. Run `tailscale funnel --bg 8787`. On Windows, run it in an Administrator terminal; on Linux, use `sudo`. The first time, Tailscale opens a page where you approve Funnel for your tailnet. It then sets up the HTTPS certificate itself. `--bg` keeps the Funnel running, also after a restart.
3. Run `tailscale funnel status` to see the public address.
4. From a phone on mobile data, open `https://<computer>.<tailnet>.ts.net/health`. It should show `{"ok":true}`.

The extension's report address is that address with `/report` at the end. Put it in `errorReportUrl` in the extension's `package.json` and build a new version. To stop the Funnel, run `tailscale funnel --bg 8787 off`.

## 4. Read the reports

- `node error-report-server.js list` shows the newest 10 reports. Use `list 50` for more.
- Each report is also a file in the `reports` folder (`/var/lib/wfo-reports` on Linux). Set `REPORTS_DIR` to point `list` at another folder.

## What it accepts

- **Requests:** only `POST /report`, plus `GET /health`. Any other request gets 404.
- **Size and rate:** at most 16 KB per report, 30 reports in 10 minutes and 500 a day, in total. Funnel does not pass on the sender's IP address, so the limits cannot be counted per sender.
- **Content:** only the known report fields are saved, with fixed length limits. The server picks file names itself, and nothing in a report is ever run.
- **Disk use:** the newest 5000 reports are kept, and older ones are deleted.

A report holds:
- the extension, VS Code and OS versions;
- the feature and the error message, with keys, e-mail addresses and the user name removed;
- the Enhancer mode and provider label, and the file type;
- the description the sender typed.

It never holds code or file contents. The sender sees the whole report before it is sent.
