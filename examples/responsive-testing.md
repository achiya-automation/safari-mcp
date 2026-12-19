# Responsive Testing

Check how a page adapts to an iPhone preset and a wider window. Both `safari_emulate` and `safari_resize` change the actual Safari window, not just one tab. Use a test window and note its original size and position.

## 1. Open the page in a new tab

```json
{ "tool": "safari_new_tab", "arguments": { "url": "https://example.com" } }
```

Wait for the page to load and keep this tab current throughout the test. Use the returned `receipt` for the screenshots and close call below. If `receipt` is `null`, omit that argument.

## 2. Emulate an iPhone

```json
{ "tool": "safari_emulate", "arguments": { "device": "iphone-18-pro" } }
```

**Expected output:** `viewport.requested` is `[402, 874]` in CSS pixels. Check `viewport.actual` and `notes` before judging a breakpoint: Safari may keep the window wider or the screen may be too short. If `actual` is `null`, Safari MCP couldn't measure the viewport.

The preset overrides `navigator.userAgent`, `navigator.platform` and `navigator.maxTouchPoints` for JavaScript on this page only. It doesn't change the HTTP `User-Agent` header. Reloading or navigating clears the overrides.

## 3. Capture the narrow layout

```json
{ "tool": "safari_screenshot", "arguments": { "receipt": "<receipt from step 1>" } }
```

**Expected output:** A JPEG of the visible viewport. Look for clipped text, overlapping buttons or navigation that runs off the right edge.

## 4. Check the viewport and safe areas

```json
{ "tool": "safari_inspect_viewport", "arguments": {} }
```

**Expected output:** The parsed viewport meta tag (`attrs`) and a list of `issues`. Check for a missing `width=device-width` or a setting that disables zoom.

```json
{ "tool": "safari_safe_area_insets", "arguments": {} }
```

**Expected output:** `insets` gives the live CSS values for all four edges. `viewportFitCover` tells you whether the page sets `viewport-fit=cover`, and `usedInCSS` reports whether the tool found safe-area insets in the stylesheets. The preset doesn't simulate a notch, so zero insets are normal on a Mac.

## 5. Reset emulation

```json
{ "tool": "safari_reset_emulation", "arguments": {} }
```

**Expected output:** Safari restores the saved window bounds and removes the navigator overrides without reloading the page.

## 6. Compare a custom window width

```json
{ "tool": "safari_resize", "arguments": { "width": 768, "height": 900 } }
```

**Expected output:** `Resized to 768x900`. These are window dimensions, not the page's viewport dimensions.

```json
{ "tool": "safari_screenshot", "arguments": { "receipt": "<receipt from step 1>" } }
```

Compare the two screenshots. Does the navigation fit at both widths? Can you still read the text and reach the buttons?

## 7. Restore the window and close the test tab

Move and resize the window back to its original bounds. `safari_reset_emulation` doesn't undo a standalone `safari_resize`.

```json
{ "tool": "safari_close_tab", "arguments": { "receipt": "<receipt from step 1>" } }
```
