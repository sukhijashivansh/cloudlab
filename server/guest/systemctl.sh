#!/bin/sh
# PocketCloud systemctl stand-in.
# Lab instances are containers without systemd (PID 1 isn't an init system), so the real
# systemctl can't talk to a service manager. This maps the everyday verbs onto the
# instance's SysV/OpenRC service scripts so tutorials written for EC2 keep working.

if [ "$(cat /proc/1/comm 2>/dev/null)" = "systemd" ] && [ -x /bin/systemctl ]; then
  exec /bin/systemctl "$@"
fi

verb=""
units=""
for a in "$@"; do
  case "$a" in
    -*) ;;                                   # --now, --no-pager, -l, ... are accepted and ignored
    *) if [ -z "$verb" ]; then verb=$a; else units="$units ${a%.service}"; fi ;;
  esac
done

# Run through cloudlab-init when it's up, so started daemons get a parent that reaps them.
via() {
  if [ -S /run/cloudlab-init.sock ] && [ -x /usr/local/sbin/cloudlab-init ]; then /usr/local/sbin/cloudlab-init run "$*"
  else sh -c "$*"; fi
}

run() { # run <unit> <action>
  if command -v service >/dev/null 2>&1; then service "$1" "$2"   # the service wrapper already uses cloudlab-init
  elif command -v rc-service >/dev/null 2>&1; then via rc-service "$1" "$2"
  elif [ -x "/etc/init.d/$1" ]; then via "/etc/init.d/$1" "$2"
  else echo "Failed to $2 $1.service: Unit $1.service not found." >&2; return 5
  fi
}

running() { run "$1" status >/dev/null 2>&1; }

status() {
  u=$1
  if ! command -v service >/dev/null 2>&1 && ! command -v rc-service >/dev/null 2>&1 && [ ! -x "/etc/init.d/$u" ]; then
    echo "Unit $u.service could not be found." >&2; return 4
  fi
  if running "$u"; then dot="\033[0;32m●\033[0m"; state="active (running)"; rc=0
  else dot="●"; state="inactive (dead)"; rc=3; fi
  printf "%b %s.service - %s\n" "$dot" "$u" "$u"
  printf "     Loaded: loaded (/etc/init.d/%s, enabled)\n" "$u"
  printf "     Active: %s\n" "$state"
  printf "       Note: PocketCloud instance (no systemd), managed through /etc/init.d/%s\n" "$u"
  return $rc
}

case "$verb" in
  start|stop|restart|reload|force-reload)
    rc=0; for u in $units; do run "$u" "$verb" >/dev/null || rc=$?; done; exit $rc ;;
  try-restart|condrestart)
    for u in $units; do running "$u" && run "$u" restart >/dev/null; done; exit 0 ;;
  reload-or-restart)
    for u in $units; do run "$u" reload >/dev/null 2>&1 || run "$u" restart >/dev/null; done; exit 0 ;;
  status)
    rc=0; for u in $units; do status "$u" || rc=$?; echo; done; exit $rc ;;
  is-active)
    rc=0; for u in $units; do if running "$u"; then echo active; else echo inactive; rc=3; fi; done; exit $rc ;;
  is-enabled)
    for u in $units; do echo enabled; done; exit 0 ;;
  enable|disable)
    for u in $units; do
      if command -v update-rc.d >/dev/null 2>&1; then update-rc.d "$u" "$([ "$verb" = enable ] && echo defaults || echo remove)" >/dev/null 2>&1; fi
      echo "Synchronizing state of $u.service with SysV service script."
    done
    case " $* " in *" --now "*) [ "$verb" = enable ] && a=start || a=stop; for u in $units; do run "$u" $a >/dev/null; done ;; esac
    exit 0 ;;
  daemon-reload|daemon-reexec|reset-failed)
    exit 0 ;;
  list-units|list-unit-files|"")
    if command -v service >/dev/null 2>&1; then service --status-all 2>/dev/null; else ls /etc/init.d 2>/dev/null; fi; exit 0 ;;
  *)
    echo "systemctl $verb is not available on PocketCloud instances (no systemd). Supported: start, stop, restart, reload, status, enable, disable, is-active, is-enabled, daemon-reload." >&2
    exit 1 ;;
esac
