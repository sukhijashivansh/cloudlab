#!/bin/sh
# PocketCloud: run SysV "service" through cloudlab-init so the daemons it starts are reaped
# (instances have no real init system). Falls back to the real binary if the helper is down.
real=/usr/sbin/service
[ -x "$real" ] || real=/sbin/service
if [ -S /run/cloudlab-init.sock ] && [ -x /usr/local/sbin/cloudlab-init ]; then
  exec /usr/local/sbin/cloudlab-init run "$real $*"
fi
exec "$real" "$@"
