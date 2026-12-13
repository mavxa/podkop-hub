#!/usr/bin/env bash
set -euo pipefail
: "${STAGING_DIR_HOST:?Set STAGING_DIR_HOST to the SDK staging_dir/host directory}"
APK="$STAGING_DIR_HOST/bin/apk"
version=0.1.0_alpha1-r1
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p dist
package() {
 local name=$1 arch=$2 depends=$3
 install -Dm644 LICENSE "$root/$arch/usr/share/licenses/$name/LICENSE"
 "$STAGING_DIR_HOST/bin/fakeroot" -- bash -c 'chown -R 0:0 "$1" && shift && exec "$@"' _ "$root/$arch" "$APK" mkpkg --files "$root/$arch" --info "name:$name" --info "version:$version" \
   --info "arch:$arch" --info "license:MIT" --info "depends:$depends" \
   --info "description:Podkop Hub server status preview" \
   --output "dist/${name}-${version}.${arch}.apk"
}
for cpu in x86_64 aarch64; do
 arch=$cpu
 if [[ $cpu == aarch64 ]]; then arch=aarch64_cortex-a53; fi
 install -Dm755 "backend/target/$cpu-unknown-linux-musl/release/podkop-hub" "$root/$arch/usr/libexec/rpcd/podkop-hub"
 install -Dm644 packages/podkop-hub/acl.json "$root/$arch/usr/share/rpcd/acl.d/podkop-hub.json"
 install -Dm755 packages/podkop-hub/init "$root/$arch/etc/init.d/podkop-hub"
 mkdir -p "$root/$arch/etc/rc.d"
 ln -s ../init.d/podkop-hub "$root/$arch/etc/rc.d/S94podkop-hub"
 package podkop-hub "$arch" "rpcd uci curl"
done
version=0.1.0_alpha1-r2
ui=packages/luci-app-podkop-hub
static="$root/noarch/www/luci-static/resources"
install -Dm644 "$ui/menu.json" "$root/noarch/usr/share/luci/menu.d/luci-app-podkop-hub.json"
install -Dm644 "$ui/view.js" "$static/view/podkop-hub.js"
install -Dm644 frontend/dist/hub.{js,css} -t "$static/podkop-hub"
package luci-app-podkop-hub noarch "luci-base podkop-hub"
