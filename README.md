# AI Usage Monitor

A small Windows desktop widget that shows how much of your **Claude** and **ChatGPT / Codex** plan limits you have used, for several accounts at once.

For each account it shows:

- **Session** and **weekly** usage, as a percentage
- Time left until each limit renews
- Whether the account is **active** (its usage rose recently) or idle

> **Unofficial project.** Not affiliated with or endorsed by Anthropic or OpenAI. It relies on undocumented endpoints that can change or stop working at any time. Check that your use complies with each provider's terms.

## Requirements

- Windows
- [Node.js](https://nodejs.org) 22.12 or later
- A Claude or ChatGPT account whose plan has usage limits

## Getting started

```bat
git clone https://github.com/synaxes0223/usage-monitor.git
cd usage-monitor
start.cmd
```

The first run installs dependencies and downloads Electron. Later runs start the widget directly, with no console window.

To run it from a terminal instead: `npm install`, then `npm start`.

**On first launch, the app:**

- **Looks for existing CLI logins** and adds them as accounts. It checks `%CLAUDE_CONFIG_DIR%`, `%USERPROFILE%\claude\*`, `%USERPROFILE%\.claude` and `%USERPROFILE%\.codex\auth.json`.
- **Registers itself to start with Windows.** Turn this off under ⚙ → *Start with Windows*.

## Adding accounts

Open ⚙, choose a provider and a connection method, then select **Add account**.

| Method | Providers | How it works |
| --- | --- | --- |
| Browser window | Claude, ChatGPT | Sign in on the provider's own page. Each account has a separate browser session, so several can stay signed in. |
| CLI credential file | Claude, ChatGPT | Reads the login saved by Claude Code (`.credentials.json`) or Codex (`auth.json`). The file is never modified. If the login expires, open that CLI to renew it. |
| Long-lived token | Claude | Paste the token created by `claude setup-token`. |

**Long-lived tokens can use a little of your quota.** If the token isn't allowed to read usage directly, the app sends a one-token message, at most every 5 minutes, and reads the limits from the response. This can also start a new session window.

## Using the widget

- **–** shrinks the widget to a small tab at the screen edge. Click the tab to bring it back. The tab's arrow is green while any account is active.
- **↻** refreshes now.
- **⚙** opens accounts and settings: refresh interval, active threshold, compact layout, always on top, start with Windows, and account names and colours.
- The **tray icon** expands or collapses the widget. Right-click it to refresh or quit.

## Privacy and security

- The app has no server, analytics or telemetry of its own. It contacts Anthropic and OpenAI services to sign in and read usage. Sign-in pages may load third-party content, as they would in a browser.
- Settings and browser sessions are stored in `%APPDATA%\ai-usage-monitor`, outside this repository.
- Pasted tokens are encrypted with Electron `safeStorage` (Windows DPAPI) before being saved.
- For credential-file accounts, only the file's path is saved, not its contents.
- **Treat `%APPDATA%\ai-usage-monitor` as sensitive.** It holds signed-in browser sessions. Don't share it or attach it to an issue.
- Removing a browser account clears its stored session. Removing a credential-file account leaves the file alone.

## Uninstalling

1. Turn off *Start with Windows* in ⚙, then select **Quit app**.
2. Delete the project folder and `%APPDATA%\ai-usage-monitor`.

## Project structure

```text
start.cmd           Launcher; installs dependencies on first run
src/main.js         Window, tray, settings, polling
src/providers.js    Sign-in methods and usage requests per provider
src/preload.js      Bridge between the main process and the interface
src/renderer/       Widget interface
```
