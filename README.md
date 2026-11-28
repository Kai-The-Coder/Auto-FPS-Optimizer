# Auto FPS Optimizer

![Version](https://img.shields.io/badge/version-0.0.4-62f0ed)
![License](https://img.shields.io/badge/license-AGPL--3.0-blue)

A dependency-free userscript that watches a page's frame rate and applies invisible rendering optimizations only when the frame rate drops. It pauses offscreen CSS animations and skips rendering for large offscreen sections, then restores everything as soon as the content comes back into view.

The goal is simple: smoother scrolling on heavy pages without changing the page's layout, appearance, or behavior.

---

## Table of Contents

- [Overview](#overview)
- [Features](#features)
- [How It Works](#how-it-works)
  - [FPS Detection](#fps-detection)
  - [Optimization Levels](#optimization-levels)
  - [Safety Rules](#safety-rules)
  - [Recovery Behavior](#recovery-behavior)
- [Requirements](#requirements)
- [Installation](#installation)
  - [ScriptCat](#scriptcat)
  - [Tampermonkey](#tampermonkey)
  - [Violentmonkey](#violentmonkey)
  - [Manual Installation](#manual-installation)
- [Using the Widget](#using-the-widget)
- [Verifying That It Works](#verifying-that-it-works)
- [Configuration](#configuration)
- [Performance Results](#performance-results)
- [Limitations](#limitations)
- [Privacy and Permissions](#privacy-and-permissions)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [Contributing](#contributing)
- [License](#license)
- [Disclaimer](#disclaimer)

---

## Overview

Modern pages often keep dozens of CSS animations running and keep large sections of the document rendered even when they are far outside the viewport. Both cost frames, especially on long pages with many images, SVG elements, or cards.

Auto FPS Optimizer measures the actual frame rate with `requestAnimationFrame`. When the page stays below a smooth threshold, it:

1. Pauses animations attached to elements that are well outside the viewport.
2. Applies `content-visibility: auto` to large offscreen sections, using a measured `contain-intrinsic-size` so the scrollbar and layout do not change.
3. Releases both optimizations as soon as the affected content approaches the viewport.

Nothing is applied while the page is already running smoothly. Nothing is applied when the feature is switched off in the widget.

Current version: **0.0.4**

---

## Features

- **Automatic detection.** No manual tuning is required; the script reacts to real frame times.
- **Two optimization levels.** It starts conservatively and becomes more aggressive only if the frame rate stays low.
- **Invisible by design.** No layout shift, no visible content removal, and no changes to the page's own styles after release.
- **Safe by default.** Media, lazy-loaded images, fixed headers, sticky elements, dialogs, popups, and overlays are skipped.
- **Reversible.** Every modified property is restored with its original value and priority.
- **Per-origin toggle.** A floating widget lets you enable or disable the optimizer on the current origin.
- **Draggable widget.** The panel can be moved anywhere on screen and stays within the viewport.
- **Style isolation.** The widget uses Shadow DOM, so page CSS cannot break it and its CSS cannot leak into the page.
- **No dependencies.** Plain DOM, CSS, and Web Animations APIs. No `GM_*` functions, no remote code, and no network requests.
- **Lightweight.** One file, no build step, no background process, and no polling when the feature is disabled.

---

## How It Works

### FPS Detection

The script samples frame deltas with `requestAnimationFrame` and keeps an exponential moving average of the frame time. The average is converted to FPS and evaluated about once per second.

Key thresholds:

| Setting | Default | Meaning |
| --- | ---: | --- |
| `FPS_LOW` | 50 | Below this value the page is considered to be dropping frames. |
| `FPS_VERY_LOW` | 38 | Below this value the script jumps directly to the most aggressive level. |
| `FPS_RECOVER` | 55 | At or above this value the page is considered recovered. |
| `SMOOTHING` | 0.12 | Weight of the newest sample in the moving average. |

The script also ignores gaps larger than 400 ms, which usually mean the tab was backgrounded or the main thread was blocked. In that case the measurement resets instead of triggering an optimization based on a single stalled frame.

### Optimization Levels

| Level | Entered when | Offscreen block threshold | Actions |
| --- | --- | ---: | --- |
| `0` | Idle, or fully recovered | — | No changes. Everything released. |
| `1` | FPS below 50 for 2 seconds | Sections at least 700 px tall | Pause offscreen animations, apply `content-visibility: auto` |
| `2` | FPS below 38, or still low after level 1 | Sections at least 220 px tall | Same actions with broader block coverage |

At both levels the script:

- Finds animations through `document.getAnimations()`.
- Observes their target elements with an `IntersectionObserver` using a 400 px vertical margin.
- Pauses animations whose targets leave the viewport and resumes them when the targets come back.
- Re-evaluates large offscreen blocks on scroll (throttled to 550 ms), on resize, and on a 1.8-second maintenance scan while active.

For each optimized block, the script measures the content-box height and writes:

```css
content-visibility: auto;
contain-intrinsic-size: auto <measured-height>px;
```

Using the measured height instead of a fixed placeholder keeps the document height stable, so the scrollbar does not jump when sections stop rendering.

### Safety Rules

The script intentionally skips work that could change what the user sees or break page behavior:

- Blocks must be at least 180 px wide.
- Blocks must be at least 1.2 viewport heights away from the visible area before they are considered.
- Blocks containing `iframe`, `video`, `canvas`, `[loading="lazy"]`, or images that have not finished loading are skipped.
- Elements that are `position: fixed` or `position: sticky` are skipped.
- Common overlay patterns are skipped: headers, navigation, sidebars, dialogs, modals, popups, toasts, tooltips, and widgets.
- A block that is skipped for one of these reasons is rechecked after 15 seconds instead of being retried every scan.
- At most 600 animation targets and 280 blocks are tracked at once.
- Removed elements and finished animations are pruned from the internal tracking maps.
- Original inline values and `!important` priorities are stored and restored exactly.

### Recovery Behavior

Recovery is intentionally conservative:

- The page must stay at or above 55 FPS for 5 seconds.
- The script only steps down when no paused animations and no optimized blocks remain.

This prevents the optimize/release oscillation that occurs when a page jumps back to 60 FPS while the offscreen work still exists. If the heavy content is removed from the page, the script detects that the work is gone and releases normally.

Turning the widget switch off releases everything immediately, stops frame sampling, and leaves the page untouched until it is switched on again.

---

## Requirements

- A userscript manager such as [ScriptCat](https://scriptcat.org/), [Tampermonkey](https://www.tampermonkey.net/), [Violentmonkey](https://violentmonkey.github.io/), or Greasemonkey.
- A modern browser with `requestAnimationFrame`, `IntersectionObserver`, and the Web Animations API.
- Current versions of Chrome, Edge, Firefox, and Safari support the CSS used here. Older browsers ignore `content-visibility` and still benefit from animation pausing.

The script uses `@grant none` and only standard web APIs, so it behaves the same across managers and does not depend on manager-specific sandbox behavior.

It does not run on browser internal pages such as `chrome://`, `edge://`, or `about:`, and it does not run inside frames because of `@noframes`.

---

## Installation

### ScriptCat

1. Install the ScriptCat extension and open its dashboard.
2. Choose **Create script** (or the **+** button, then **New script**).
3. Replace the template with the contents of `auto-fps-optimizer.user.js`.
4. Save the script and make sure it is enabled.
5. Open or reload any regular web page.

### Tampermonkey

1. Install Tampermonkey and open the dashboard.
2. Open **Utilities**, then **Import from file**, and select `auto-fps-optimizer.user.js`.
   - Alternatively, create a new script and paste the file contents.
3. Save the script and confirm that it is enabled.
4. Reload the page you want to test.

### Violentmonkey

1. Install Violentmonkey and open the dashboard.
2. Click **+**, then **New script**.
3. Paste the contents of `auto-fps-optimizer.user.js` and save.

### Manual Installation

If your manager supports importing a local file, point it at the file you downloaded. Replace the example path with your own.

**Windows**

```text
C:\Users\<your-name>\Downloads\auto-fps-optimizer.user.js
```

**macOS**

```text
/Users/<your-name>/Downloads/auto-fps-optimizer.user.js
```

On macOS, you can also drag the `.user.js` file into the browser window, or use the manager's own import option.

The script has no `@updateURL` or `@downloadURL`, so updates are manual. Replace the installed script with the new file contents when a new version is released.

After installation, the script logs this line once per page:

```text
Auto FPS Optimizer is working.
```

---

## Using the Widget

After the page reaches `document-idle`, a floating panel appears in the bottom-right corner, 20 px from the edges.

The panel contains:

- **Title:** `Auto FPS Optimizer - Widget`
- **Status dot:** cyan when the optimizer is enabled, dimmed when it is disabled
- **Switch:** enables or disables the optimizer for the current origin
- **Label:** `Enable Auto FPS Optimizer`

Behavior:

- **Toggle:** click or tap the switch. Keyboard users can focus it and press Space or Enter.
- **Drag:** press and hold anywhere on the panel except the switch, then move the pointer. The whole panel is draggable.
- **Viewport clamping:** the panel stays at least 8 px inside the viewport. If the window is resized, the panel is pulled back into view.
- **Default position:** bottom-right, 20 px from each edge. The position is not persisted, so a reload returns the widget to the default corner.
- **Persistence of the switch:** the enabled/disabled state is stored per origin in `localStorage` under the key `kai-the-coder.auto-fps-optimizer.enabled`. When no value exists, the optimizer starts enabled.
- **Isolation:** the widget lives in a Shadow DOM with adopted stylesheets, so page styles cannot affect it.

When the switch is turned off:

1. Frame sampling stops.
2. All paused animations resume.
3. All `content-visibility` and `contain-intrinsic-size` overrides are removed.
4. The optimization level resets to zero.

---

## Verifying That It Works

Open the browser console and confirm the startup message:

```text
Auto FPS Optimizer is working.
```

Then inspect the page state:

```js
// Number of paused animations
document.getAnimations().filter((a) => a.playState === "paused").length;

// Number of elements currently optimized with content-visibility
// Warning: slow on large pages. Use only for debugging.
[...document.querySelectorAll("*")].filter(
  (el) => el.style.getPropertyValue("content-visibility") === "auto"
).length;
```

On a page with heavy offscreen content, the first value should rise after a few seconds and the second should match the number of optimized blocks. Scroll toward one of those sections and the counts should drop as the content is restored.

You can also compare behavior with the switch on and off. With the switch off, both counts should return to zero within about a second.

---

## Configuration

There is no settings UI beyond the on/off switch. To tune the script, edit the constants near the top of the file.

| Constant | Default | Purpose |
| --- | ---: | --- |
| `FPS_LOW` | 50 | FPS threshold for starting optimization. |
| `FPS_VERY_LOW` | 38 | FPS threshold for jumping to level 2. |
| `FPS_RECOVER` | 55 | FPS threshold for recovery. |
| `HOLD_UP` | 2000 ms | How long FPS must stay low before optimizing. |
| `HOLD_DOWN` | 5000 ms | How long FPS must stay high before releasing. |
| `COOLDOWN` | 2500 ms | Minimum time between level changes. |
| `SCAN_INTERVAL` | 1800 ms | How often offscreen animations are rescanned. |
| `SCROLL_INTERVAL` | 550 ms | Minimum time between block updates while scrolling. |
| `ANIM_MARGIN` | 400 px | Vertical margin used by the IntersectionObserver. |
| `BLOCK_MARGIN` | 1.2 | Distance from the viewport, in viewport heights. |
| `BLOCK_MIN` | `[0, 700, 220]` | Minimum block height for each level. |
| `MAX_TARGETS` | 600 | Maximum animation targets tracked at once. |
| `MAX_BLOCKS` | 280 | Maximum optimized blocks tracked at once. |

To reset the switch state for a site, run this in the console:

```js
localStorage.removeItem("kai-the-coder.auto-fps-optimizer.enabled");
```

Reload the page afterward. With no stored value, the optimizer starts enabled.

---

## Performance Results

The script was tested against a local stress page containing 20 sections and 140 SVG shapes per section, for a total of 2,800 vector elements. Every section also ran a CSS `@property` animation that continuously triggered style recalculation. The document height was 41,813 px.

| State | Measured FPS |
| --- | ---: |
| Without the script | 19.2 – 28.7 |
| With the script, after warm-up | 60.0 – 60.3 |
| After waiting 15 more seconds | 60.0 |
| After scrolling to a heavy section | 60.0 |
| After removing all content | 60.0 |

Internal state during the test:

```json
{
  "anims": 20,
  "paused": 19,
  "cv": 19,
  "sections": 20,
  "scrollHeight": 41813
}
```

Only the section in the viewport kept running. The other 19 sections had their animations paused and `content-visibility` applied. The document height stayed at 41,813 px throughout, so the scrollbar did not shift.

These numbers describe one specific synthetic workload. Real pages vary widely, and the script only helps when the bottleneck is offscreen rendering or offscreen animation.

---

## Limitations

Auto FPS Optimizer is not a general performance fix. It will not help when the bottleneck is:

- Heavy JavaScript on the main thread.
- Large in-viewport canvases or WebGL rendering.
- Layout thrashing or frequent forced reflows.
- Network latency, slow image decoding, or server response time.
- GPU limits caused by content that is already visible.

Additional behavior to keep in mind:

- Pages with no offscreen animations and no large offscreen blocks have nothing to optimize.
- Some sites drive logic with animation events. Pausing an offscreen animation can delay `animationend` until the element comes back into view. The script skips fixed and sticky UI, but it cannot detect every custom dependency.
- Dynamically added content is picked up on the next scan, which runs at most every 1.8 seconds while optimization is active.
- Browsers pause `requestAnimationFrame` in background tabs, so the script does not measure or optimize while the tab is hidden. It resumes when the tab becomes visible.
- The widget's position is not saved. Reloading returns it to the bottom-right corner.
- The script runs on all `http` and `https` pages by default. You can narrow this with `@exclude` rules or your manager's per-site settings.

---

## Privacy and Permissions

- **No network activity.** The script makes no requests and loads no remote code, fonts, or images.
- **No tracking.** There is no analytics, telemetry, or reporting.
- **No privileged APIs.** It uses `@grant none`, avoids `unsafeWindow`, and does not call any `GM_*` function.
- **Local storage only.** The only stored value is the per-origin on/off switch:
  `kai-the-coder.auto-fps-optimizer.enabled`
- **No page data collection.** DOM inspection happens locally in the page and is never transmitted.
- **Broad match scope.** `@match *://*/*` is required for a general-purpose optimizer. If you prefer, restrict it to specific sites in your userscript manager.

---

## Troubleshooting

**The widget does not appear**

- Confirm the manager is enabled and the script is enabled for the current site.
- Check the console for `Auto FPS Optimizer is working.`
- Browser internal pages, extension pages, and the PDF viewer do not run userscripts.
- If another extension hides fixed elements, try disabling it temporarily.

**The FPS does not improve**

- The bottleneck may be JavaScript, canvas, WebGL, network, or visible content. See [Limitations](#limitations).
- Make sure the tab is in the foreground while measuring. Background tabs pause `requestAnimationFrame`.
- Check the paused animation and `content-visibility` counts from [Verifying That It Works](#verifying-that-it-works). If both stay at zero, the script found nothing safe to optimize.
- Some pages use very small sections. Level 1 only targets blocks at least 700 px tall; level 2 lowers that to 220 px.

**The switch does not stay off**

- Private browsing modes and strict storage settings can block `localStorage`.
- Site data clearing removes the stored value.
- When no value is stored, the script defaults to enabled.

**The page looks different after optimization**

- Turn the switch off. All changes are released immediately.
- Report the site with the URL and a short description of what changed.

**The widget is in the way**

- Drag it anywhere on screen. It will be clamped to the viewport.
- Reloading returns it to the bottom-right corner.

---

## Development

- **File:** `auto-fps-optimizer.user.js`
- **Language:** plain JavaScript (ES2020+), no transpiler, no bundler, no dependencies.
- **Architecture:** one IIFE with a single guard symbol (`Symbol.for("kai-the-coder.auto-fps-optimizer")`) that prevents duplicate instances.
- **State:** module-level variables and `WeakMap` / `Map` trackers for animations and blocks.
- **Styling:** a template string injected into a Shadow DOM through `adoptedStyleSheets`, with a `<style>` fallback for older engines.
- **Versioning:** metadata `@version` is the source of truth. Update it whenever behavior or metadata changes.

Testing is done in a real browser against both normal pages and a synthetic stress page. When testing FPS logic without a visible window, replace `requestAnimationFrame` with a `setTimeout` shim, but remember that such a shim does not measure real rendering performance.

---

## Contributing

Bug reports and pull requests are welcome through the repository where this script is hosted.

When reporting an issue, include:

- Browser name and version.
- Userscript manager name and version.
- The page URL, or a minimal reproduction.
- Console output, especially the startup line and any errors.
- Whether the widget switch was on.
- The values from [Verifying That It Works](#verifying-that-it-works), if possible.

Please do not include personal data, account details, or private page content in reports.

---

## License

This project is licensed under the **GNU Affero General Public License, version 3 (GNU AGPLv3)**.

SPDX identifier: `AGPL-3.0-only`

- License text: <https://www.gnu.org/licenses/agpl-3.0.html>
- Plain-text copy: <https://www.gnu.org/licenses/agpl-3.0.txt>
- GNU license FAQ: <https://www.gnu.org/licenses/gpl-faq.html>

### What the license allows

You are free to:

- **Run** — use the script for any purpose, including commercial purposes.
- **Study and modify** — read the source and change it to suit your needs.
- **Share** — redistribute the original script or your modified version.
- **Charge** — ask for money for copies, support, or warranty, as long as you follow the license.

### What the license requires

- **Share the source.** If you distribute the script or a modified version, provide the complete source under the same license.
- **Keep it open.** Modified versions must stay under the GNU AGPLv3.
- **Mark your changes.** Say what you changed and when.
- **Network use.** If you offer a modified version as a network service, its users must be able to get the source.
- **Keep the notices.** Leave the copyright, license, and warranty notices in place.
- **No extra restrictions.** Do not add terms that block what the license allows.

The script runs in the user's browser, so the network rule normally does not apply. It matters only if you host a modified version for other people to use.

### Attribution example

```text
Auto FPS Optimizer by kai-the-coder
Copyright (C) 2026 kai-the-coder
Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0-only):
https://www.gnu.org/licenses/agpl-3.0.html
Changes: <describe any modifications you made and the date>
```

### Commercial use

Commercial use is allowed under the GNU AGPLv3. You do not need a separate license to use the script in a commercial product or a paid service, as long as you comply with the license: release the complete corresponding source of the covered work under the AGPLv3, keep the notices intact, and mark any changes you made.

If your organization cannot accept copyleft terms, contact the author through <https://github.com/kai-the-coder> to discuss separate terms.

### Note on software licensing

The GNU AGPLv3 is a software license written by the Free Software Foundation. It is recognized by GitHub, the Open Source Initiative, and SPDX, and it includes an express patent grant. Its main trade-off is copyleft: anyone who distributes a modified version, or offers one over a network, must share the corresponding source under the same license.

GitHub's license picker does not offer Creative Commons BY-NC licenses. The AGPLv3 is the closest supported license for keeping this project open while requiring derivative works to stay open.

---

## Disclaimer

This software is provided "as is", without warranty of any kind, express or implied, including but not limited to the warranties of merchantability, fitness for a particular purpose, and noninfringement. In no event shall the author be liable for any claim, damages, or other liability arising from, out of, or in connection with the software or its use.

The script changes rendering behavior on pages where it runs. Test it on critical sites before relying on it, and turn the widget switch off if a page behaves unexpectedly.
