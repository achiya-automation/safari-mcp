#!/bin/sh
# Puts the whole extension/ folder into the extension of the Mac app. Xcode runs it as a build phase.
#
# The files are not listed in the Xcode project, so that a new one cannot be forgotten there. Safari refuses
# an extension with a missing file, and that would show only after it was installed.
set -eu

from="${SRCROOT}/../../extension"
to="${TARGET_BUILD_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}"

/bin/mkdir -p "${to}"
# --delete: a file that is gone from the folder must not stay behind from an earlier build.
/usr/bin/rsync --recursive --perms --times --delete --exclude .DS_Store "${from}/" "${to}/"
echo "Safari MCP: copied the extension from ${from}"
