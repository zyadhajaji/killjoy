#!/bin/sh
# Packs "KILLJOY Free.app" into the macOS installer package.
#   build-pkg.sh "<path to KILLJOY Free.app>" <version> <output.pkg>
# The package puts the app in /Applications; its postinstall script then runs the bundled
# install-agent.sh, which installs and starts the lock service.
set -eu

APP="${1:?path to KILLJOY Free.app}"
VERSION="${2:?version}"
OUT="${3:?output .pkg}"
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/root/Applications" "$WORK/scripts"
ditto "$APP" "$WORK/root/Applications/KILLJOY Free.app"
chmod 755 "$WORK/root/Applications/KILLJOY Free.app/Contents/Resources/agent/killjoy-agent" \
          "$WORK/root/Applications/KILLJOY Free.app/Contents/Resources/agent/install-agent.sh" \
          "$WORK/root/Applications/KILLJOY Free.app/Contents/Resources/agent/uninstall.sh"

cat > "$WORK/scripts/postinstall" <<'EOF'
#!/bin/sh
AGENT="/Applications/KILLJOY Free.app/Contents/Resources/agent"
exec /bin/sh "$AGENT/install-agent.sh" "$AGENT"
EOF
chmod 755 "$WORK/scripts/postinstall"

# Always install to /Applications, even if another copy of the app exists elsewhere on the disk.
pkgbuild --analyze --root "$WORK/root" "$WORK/component.plist" >/dev/null
/usr/libexec/PlistBuddy -c "Set :0:BundleIsRelocatable false" "$WORK/component.plist"

pkgbuild --root "$WORK/root" \
         --component-plist "$WORK/component.plist" \
         --identifier com.killjoy.free \
         --version "$VERSION" \
         --install-location / \
         --ownership recommended \
         --scripts "$WORK/scripts" \
         "$WORK/killjoy-component.pkg" >/dev/null

sed "s/@VERSION@/$VERSION/g" "$HERE/distribution.xml" > "$WORK/distribution.xml"
productbuild --distribution "$WORK/distribution.xml" \
             --package-path "$WORK" \
             "$OUT" >/dev/null
echo "built $OUT"
