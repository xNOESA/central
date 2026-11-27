#!/bin/sh
# Builds mac/build/Central.app and copies it to ~/Applications.
#   sh mac/build.sh            build and install
#   sh mac/build.sh --no-install
set -e
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
BUILD="$ROOT/mac/build"
APP="$BUILD/Central.app"
NODE="$(command -v node || true)"

mkdir -p "$BUILD"
rm -rf "$APP" "$BUILD/Central.iconset"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

echo "Drawing the icon…"
swift "$ROOT/mac/Icon.swift" "$BUILD/Central.iconset"
iconutil -c icns "$BUILD/Central.iconset" -o "$APP/Contents/Resources/AppIcon.icns"

echo "Compiling…"
swiftc -O -o "$APP/Contents/MacOS/Central" "$ROOT/mac/Central.swift" -framework AppKit -framework WebKit

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Central</string>
  <key>CFBundleDisplayName</key><string>Central</string>
  <key>CFBundleIdentifier</key><string>local.central.dashboard</string>
  <key>CFBundleExecutable</key><string>Central</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSSupportsAutomaticGraphicsSwitching</key><true/>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>CentralRoot</key><string>$ROOT</string>
  <key>CentralNode</key><string>${NODE:-/usr/bin/env node}</string>
</dict>
</plist>
PLIST

codesign --force --sign - "$APP" >/dev/null 2>&1 || true
echo "Built $APP"

if [ "$1" != "--no-install" ]; then
  mkdir -p "$HOME/Applications"
  rm -rf "$HOME/Applications/Central.app"
  cp -R "$APP" "$HOME/Applications/Central.app"
  echo "Installed ~/Applications/Central.app"
fi
