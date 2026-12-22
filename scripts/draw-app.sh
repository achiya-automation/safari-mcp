#!/bin/bash
# Draws the window of the Mac app in every state, in English and Hebrew, light and dark, as PNG files.
# It compiles the views into a plain command-line tool. Nothing is built, signed or installed.
#
#   scripts/draw-app.sh <folder for the pictures>
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
pictures="${1:?Say where the pictures go: scripts/draw-app.sh <folder>}"
app="$root/xcode/Safari MCP"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

xcrun swiftc -parse-as-library -swift-version 5 -target "$(uname -m)-apple-macos13.0" -o "$work/draw" \
  "$root/test/app/draw.swift" "$root/test/app/samples.swift" "$app/Shared/ControlStatus.swift" "$app/App/Look.swift" \
  "$app/App/Guide.swift" "$app/App/GuidePage.swift" "$app/App/GuideView.swift" "$app/App/StepPicture.swift" \
  "$app/App/Sentence.swift" "$app/App/Paragraph.swift" "$app/App/SentenceView.swift"
# The tool finds its words beside itself, the way an app finds them in its bundle.
xcrun xcstringstool compile "$app/App/Localizable.xcstrings" --output-directory "$work"
"$(xcode-select -p)/../Applications/Icon Composer.app/Contents/Executables/ictool" "$app/App/AppIcon.icon" --export-image \
  --output-file "$work/icon.png" --platform macOS --rendition Default --width 128 --height 128 --scale 2 >/dev/null
"$work/draw" "$pictures" "$work/icon.png"
echo "$(find "$pictures" -name '*.png' | wc -l | tr -d ' ') pictures in $pictures"
