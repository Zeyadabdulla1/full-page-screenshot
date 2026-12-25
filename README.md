# Full Page Screenshot

A Chrome extension that works like Firefox's screenshot tool: capture a selected area, the visible screen or the whole page.

Created by [Zeyad Abdulla](https://github.com/Zeyadabdulla1).

![Demo of selecting an area and saving a full page](docs/demo.gif)

## Features

- Select an area by dragging, then copy or download it
- Save the visible area
- Save the full page, including pages that scroll inside an inner panel
- Keeps a sticky header once instead of repeating it on pages that scroll as a whole
- Splits very tall pages into several images

## Installation

1. On this page, click **Code > Download ZIP** and unzip it.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and pick the `extension` folder.

## Usage

Right-click any page and choose **Take a screenshot**, or press `Alt+Shift+S`.

## How it works

For a full page, the extension scrolls, captures each frame through Chrome's debugger interface, aligns the frames by matching pixels and stitches them into one image.

## Limitations

- Chrome shows a "started debugging this browser" bar during each capture.
- `chrome://` pages and the Chrome Web Store cannot be captured.
- Copy to clipboard is blocked on some pages, so the image downloads instead.
- On pages that scroll inside an inner panel, only the panel is captured, not the bars around it.
- Unusual page layouts may not stitch perfectly.

## Repository layout

| Path | Contents |
|---|---|
| `extension/manifest.json` | Name, permissions and shortcut |
| `extension/background.js` | Menu, capture, stitching and downloads |
| `extension/overlay.js` | The on-page selection overlay |
| `extension/icons/` | Toolbar icons |
| `docs/` | Demo animation |

## License

[MIT](LICENSE.md). Copyright (c) 2026 Zeyad Abdulla.
