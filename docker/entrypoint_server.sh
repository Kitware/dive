#!/bin/sh

# The placeholders in .env.default and the defaults of earlier versions are public, so only a
# development server may use them
if [ "$DEVELOPMENT_MODE" != "True" ]; then
  defaults=
  check_default() {
    case "$2" in
      userchangeme | passchangeme | admin | letmein | guest | mytoken | customtokenstring)
        case " $defaults " in
          *" $1 "*) ;;
          *) defaults="$defaults $1" ;;
        esac
        ;;
    esac
  }
  # Checks the username and password of a URL such as amqp://user:password@host
  check_url() {
    case "$3" in
      *://*@*)
        login="${3#*://}"
        login="${login%@*}"
        check_default "$1" "${login%%:*}"
        check_default "$2" "${login#*:}"
        ;;
    esac
  }
  check_default GIRDER_ADMIN_USER "$GIRDER_ADMIN_USER"
  check_default GIRDER_ADMIN_PASS "$GIRDER_ADMIN_PASS"
  check_url RABBITMQ_DEFAULT_USER RABBITMQ_DEFAULT_PASS "$GIRDER_WORKER_BROKER"
  check_default RABBITMQ_MANAGEMENT_USERNAME "$RABBITMQ_MANAGEMENT_USERNAME"
  check_default RABBITMQ_MANAGEMENT_PASSWORD "$RABBITMQ_MANAGEMENT_PASSWORD"
  check_url REDIS_USERNAME REDIS_PASSWORD "$GIRDER_NOTIFICATION_REDIS_URL"
  check_default WATCHTOWER_API_TOKEN "$WATCHTOWER_API_TOKEN"
  if [ -n "$defaults" ]; then
    echo "ERROR: DIVE will not start with placeholder or default usernames and passwords." >&2
    echo "Set your own values for these in .env, then run docker compose up -d again:" >&2
    for name in $defaults; do
      echo "  $name" >&2
    done
    echo "RABBITMQ_MANAGEMENT_ values follow RABBITMQ_DEFAULT_ unless .env sets them." >&2
    echo "Generate a password with: openssl rand -hex 24" >&2
    exit 1
  fi
fi

if [ "$DEVELOPMENT_MODE" = "True" ]; then
  echo "Development mode is enabled, syncing client builds..."
  echo "Syncing Dive client..."
  cp -r /opt/dive/clients/dive/ /opt/dive/src/dive_server/dive_client/
fi

set -e

# Ensure reload/watch paths stay in project source, not filesystem root.
cd /opt/dive/src

# Remove stale project virtualenvs from mounted source trees.
# Runtime uses /opt/dive/local/venv; stale .venv paths can crash uvicorn reload scanning.
if [ -e /opt/dive/src/.venv ] || [ -L /opt/dive/src/.venv ]; then
    rm -rf /opt/dive/src/.venv
fi

# Backward compatibility for older compose overrides.
if [ "$1" = "--dev" ]; then
    shift
    set -- --mode development "$@"
fi

python /server_setup.py
exec girder serve --host 0.0.0.0 $@
