# Engage Deck for X

Chrome extension — an **engagement toolkit** for [X (Twitter)](https://x.com).

Chrome 扩展：面向 X 的互动工具台。当前已上线关注关系模块，后续会继续加更多能力。

## Current module — Follow & stats

- Badge next to timeline authors: **following · followers · relation · action**
- Primarily **passive**: reads JSON the X web app already loaded
- Missing relation only: slow `friendships/show` (relation flags, not counts)
- Follow / unfollow via your logged-in X session
- **No data uploaded** to third-party servers

## Roadmap (planned)

Not limited to follow status. Possible next modules:

- Reply / engage helpers on timeline
- Author quality signals beyond raw counts
- Filters, mute shortcuts, batch-friendly UI
- Lightweight settings panel for which modules are on

## Install (developer mode)

1. Clone this repo  
   `git clone https://github.com/lydgithub/engage-deck-for-x.git`
2. Open `chrome://extensions`
3. Enable **Developer mode**
4. **Load unpacked** → select this folder
5. Open https://x.com and hard-refresh

If you previously loaded **X Follow Status** from this folder, click **Reload** on the card — the name should show **Engage Deck for X** (v1.0.0).

## Package for Chrome Web Store

```bash
python3 gen_icons.py   # optional; icons/ already committed
zip -r engage-deck-for-x.zip . \
  -x "*.git*" -x "*.DS_Store" -x "*gen_icons.py" -x "*__pycache__*" -x "*~"
```

Upload the zip in [Chrome Developer Dashboard](https://chrome.google.com/webstore/devconsole).  
Store listing still needs screenshots and a public Privacy Policy URL ([PRIVACY.md](./PRIVACY.md)).

## Permissions

| Permission | Why |
|------------|-----|
| Host access to `x.com` / `twitter.com` | Inject UI; call X APIs in your browser session |
| No `storage`, no background worker, no remote code | Least privilege (storage may return when settings land) |

## Privacy

See [PRIVACY.md](./PRIVACY.md).

## License

MIT — see [LICENSE](./LICENSE).

## Version

- **1.0.0** — initial public release as **Engage Deck for X** (follow & stats module)
