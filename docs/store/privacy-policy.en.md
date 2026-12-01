# Privacy Policy — Generic Video Sniffer & Downloader

Last updated: 2026-12-01 · Applies to version 0.2.5 and later

This extension (Chrome and Edge builds) runs entirely on your device. **We operate no servers and do not collect, upload, or sell any of your data.**

## 1. Information the extension touches

| Data | Purpose | Where it lives | Leaves your device |
|---|---|---|---|
| Media URLs found on the current page (mp4 / m3u8 / mpd / vtt) | Show the candidate list so you can pick one | `chrome.storage.session`; cleared when the browser closes | No |
| Download tasks and progress | Show progress in the popup and task panel | Same session storage | No |
| A few preferences (panel state) | Remember your choices | `chrome.storage.local` | No |
| Downloaded files | Save to your chosen Downloads folder | Your local disk | No |

The extension does **not** read your history, bookmarks, passwords, keystrokes, contacts, or credentials. The injected page script only reads media URLs already present on the page; page content is never reported anywhere.

## 2. Why each permission is needed

- **storage** — keep the candidate list and preferences, locally only.
- **downloads** — write the finished file to your Downloads folder when you click Download.
- **offscreen** — Manifest V3 service workers have no DOM; segment merging needs an offscreen document.
- **scripting** — re-inject the sniffer into already-open tabs after an extension reload.
- **webRequest (read-only)** — observe request URLs and response types to identify media. Requests are never modified or blocked.
- **All sites** — the extension is site-agnostic; any domain may host media.

## 3. What we never do

- No analytics, no telemetry SDKs;
- No ads, no injected promotions;
- No sharing, transfer, or sale of your data to third parties;
- No use of your data for creditworthiness, profiling, or targeting;
- No remote code — every executable script ships inside the package; nothing is fetched or evaluated at runtime.

## 4. Out of scope by design

For compliance reasons the extension **blocks YouTube and its media hosts**, and refuses DRM-protected content (Widevine / PlayReady / FairPlay / CENC) outright — it provides no decryption. It does not bypass logins, paywalls, or region locks.

## 5. Retention and deletion

- Session data (candidates, progress) is cleared when the browser closes, or manually from the popup.
- Preferences are removed by the browser when you uninstall.
- Downloaded files are yours to manage; the extension keeps no copy.

## 6. Children

The extension is not directed to children under 13 and collects no age-related information.

## 7. Changes

If a future version adds any network capability (e.g., an update check), this page will be updated first and the change will be noted in the release notes. Data handling will not change without notice.

## 8. Contact

Questions about this policy: open an issue at <https://github.com/yylcdsl/video-grabber/issues> or email `yylcdsl@163.com`.

---

This policy covers the same extension distributed via the Chrome Web Store and Microsoft Edge Add-ons.
