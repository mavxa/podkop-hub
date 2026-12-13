#!/bin/sh
# Fixture for a disposable VM without Podkop.
set -eu
[ "$1" = clash_api ]
case "$2" in
 get_proxies)
   tag=$(cat /tmp/mock-selector 2>/dev/null || echo main-urltest-out)
   printf '{"proxies":{"main-out":{"now":"%s"},"main-urltest-out":{"now":"main-1-out","all":["main-1-out"]}}}\n' "$tag"
   ;;
 get_proxy_latency) echo '{"delay":52}' ;;
 set_group_proxy)
   [ "$3" = main-out ]
   echo "$4" >/tmp/mock-selector
   echo '{"success":true}'
   ;;
 *) exit 1 ;;
esac
