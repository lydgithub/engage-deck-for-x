# Privacy Policy — Engage Deck for X

**Last updated:** 2026-11-29

## Summary

**Engage Deck for X** processes data **only on your device**, inside the X (Twitter) tab you already have open. It does **not** operate a backend, analytics pipeline, or third-party tracker.

(Formerly referred to in early builds as “X Follow Status”; same local-only model.)

## Data we access (locally)

When you use the extension on `x.com` / `twitter.com`:

1. **Public profile stats** already present in X page network responses  
   (e.g. follower count, following count, screen name, user id).
2. **Your follow relationship flags** with visible authors  
   (whether you follow them / they follow you), from X responses or the official `friendships/show` endpoint.
3. **Session cookies already set by X** (`ct0` CSRF, login session)  
   used solely to call X’s own APIs in your browser when you click Follow / Unfollow, or to fill missing relationship flags.

We do **not** read your password, DMs content for upload, payment info, or contacts outside what X already loads in that tab.

Future modules will follow the same rule: process in-page data locally unless a feature description explicitly says otherwise.

## Data we do NOT collect

- No data is sent to the extension developer
- No external analytics (Google Analytics, etc.)
- No advertising identifiers
- No sale of personal data
- No cloud sync of your follow graph

## Storage

The current build does not use `chrome.storage` and does not write your social graph to disk beyond normal in-memory page state (cleared when the tab is closed).  
If a later version adds optional settings storage, it will remain on-device unless the privacy policy is updated.

## Network

Outbound requests go only to:

- `https://x.com/*`
- `https://twitter.com/*`
- (same-origin API hosts used by the X web app, e.g. `api.x.com`, when triggered by the page or by an explicit follow action)

No other domains.

## Hardcoded client token

The source may include X’s **public web client bearer token** (the same token embedded in X’s own frontend). This is not a user secret and is not your password. Live requests prefer the `Authorization` header already used by the page.

## Your controls

- Uninstall the extension to stop all processing
- Log out of X to invalidate session cookies

## Contact

If you distribute this extension, replace this section with your support email or site before Chrome Web Store submission.

## Changes

Material privacy changes will be reflected in an updated version of this document and the extension version number.
