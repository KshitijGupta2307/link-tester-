# How Instagram Link Checking Works

This explains, in plain language, how the app decides if an Instagram link
(profile, post, or reel) is **Active** or **Removed**.

## Why Instagram needs special handling

Instagram doesn't give a simple, official way to check if a link still
works. On top of that, its "Sorry, this page isn't available" message isn't
present in the raw page — it only appears after Instagram's own code
finishes running inside a browser. A plain web request never sees it.

So the app opens the link in a real, invisible browser (the same way a
person would see it), and reads what actually shows up on screen.

## Step by step

1. **Figure out the link type.** Is it a profile (`instagram.com/username`)
   or a post/reel (`instagram.com/p/...`, `/reel/...`)?
2. **Open it in a real, invisible browser** running in the background.
3. **Skip the heavy stuff.** Photos, videos, fonts, and page styling are
   blocked from loading — none of that is needed to answer "is this active
   or removed?", and skipping it makes each check faster and more reliable.
4. **Wait for the page's own text to appear.** Instagram fills in the real
   follower count, or the "isn't available" message, using its own code
   after the page opens — so the app waits a few seconds for that to happen
   before reading anything.
5. **Read the text on the page:**
   - Says *"isn't available"* → the link is **Removed**.
   - Shows real content (a follower count on a profile, or a Follow
     button/timestamp on a post) → the link is **Active**.
   - Neither shows up in time → marked **Unverified** (the app honestly
     couldn't tell).
6. **If the browser itself has a problem** (it crashes or runs out of
   resources), the app restarts it and tries that same link once more.
7. **If a browser check still isn't possible**, the app falls back to a
   plain, simple web request with no browser involved. That can only
   reliably catch a link Instagram flatly doesn't recognize (404) —
   everything else comes back **Unverified**, since a plain request can
   never see the "isn't available" message and would otherwise just be
   guessing. (An earlier version of this app defaulted that guess to
   "Active" instead — dropped by explicit decision on 2026-08-17 after it
   caused real removed links to be misreported as Active whenever the
   browser check itself wasn't working. Never guess "Active" is now the
   rule everywhere in this app, not just here.)

## Flowchart

```mermaid
flowchart TD
    A[Instagram link] --> B{Profile or Post/Reel?}
    B -->|Profile| C[Open the link in a real,\ninvisible browser]
    B -->|Post or Reel| C
    C --> D[Skip photos, videos, fonts, styling\n- only the page text is needed]
    D --> E[Wait a few seconds for the\nreal text to appear]
    E --> F{What does the text say?}
    F -->|"Isn't available"| G[Removed]
    F -->|Follower count /\nFollow button| H[Active]
    F -->|Neither appears in time| I[Unverified]

    C -.->|Browser crashed or\nran out of resources| J[Restart the browser\nand try once more]
    J -->|Works this time| D
    J -->|Fails again| K[Fall back to a plain web request\n- no browser, can't read the page's text]
    K -->|Link returns a flat 404| G
    K -->|Anything else| I
```

## In short

- Most links get a real, trustworthy answer (**Active** or **Removed**)
  because a real browser reads the actual page.
- A small number may come back **Unverified** if the page was unusually
  slow to finish loading, or if the browser check itself couldn't run at
  all. The app never guesses "Active" to force a binary answer — an
  Unverified result means exactly what it says: this one honestly couldn't
  be checked, not "probably fine."
- If a batch comes back with a large number of Unverified Instagram
  results, that's a signal the headless browser isn't working in that
  environment (check the server logs for `[instagram] headless check
  failed` — see `lib/checkInstagram.js`), not that those links are actually
  in some in-between state.
