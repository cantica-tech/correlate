#!/usr/bin/env bash
# Fixtures of correlate-app's live scenarios, run on the test host
# (`SCN_HOST`) from its copy in ~/correlate-scenarios.
#
# Everything this script makes is its own and named so: containers, images,
# volumes and networks are named `scn-...` and labeled `correlate-scenarios=1`;
# the Multipass VM is `scn-vm`; a key it authorizes carries the comment
# `correlate-scenarios`. `clean` removes exactly those, and nothing else (the
# host's own `loggingalot` and `filebeat` containers are never touched).
#
# Usage: fixtures.sh <command> [args...]; `fixtures.sh help` lists them.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
LABEL="correlate-scenarios=1"
MARK="correlate-scenarios"
LOGGINGALOT_SRC="$HOME/sources/loggingalot"
IMAGE="scn-loggingalot:latest"
FILEBEAT_IMAGE="docker.elastic.co/beats/filebeat:9.6.0"
LOGSTASH_IMAGE="docker.elastic.co/logstash/logstash:9.6.0"
LOGSUMP_TAG="v0.4.2"
LOGSUMP_IMAGE="scn-log-sump:0.4.2"
VM="scn-vm"
SHARED="$HOME/correlate-scenarios/shared"

die() { echo "fixtures: $*" >&2; exit 1; }

# The command a loggingalot instance runs, by mode, set in MODE_CMD:
#   normal     -- loggingalot as shipped (a record every 1 to 55 s)
#   quick      -- a record every 1 to 3 s, so a 30 s watch sees a dozen
#   burst      -- a record every 20 to 80 ms (some 20 a second)
#   exceptions -- only exceptions with their tracebacks, every 0.5 to 2 s
#   ansi       -- not loggingalot: two lines a second with ANSI colours,
#                 styles, an erase and a window title (REQ-000124)
#   steady     -- loggingalot's logger, one INFO line a second and nothing
#                 else; an exception of a kind (zero, key, value, runtime,
#                 timeout, io) only when /tmp/raise names it (vm-raise), and
#                 a busy CPU while /tmp/hog exists (vm-hog), for the events
# The source is never changed: the modes set the module's own constants.
mode_cmd() {
  local py
  case "$1" in
    normal) MODE_CMD=(loggingalot); return ;;
    quick) py="import loggingalot.app as a; a.MIN_INTERVAL_SECONDS=1; a.MAX_INTERVAL_SECONDS=3; a.main()" ;;
    burst) py="import loggingalot.app as a; a.MIN_INTERVAL_SECONDS=0.02; a.MAX_INTERVAL_SECONDS=0.08; a.main()" ;;
    exceptions) py="import random, loggingalot.app as a; c = random.choices; random.choices = lambda p, weights=None, k=1, **kw: ['exception'] if 'exception' in p else c(p, weights=weights, k=k, **kw); a.MIN_INTERVAL_SECONDS=0.5; a.MAX_INTERVAL_SECONDS=2; a.main()" ;;
    ansi) py="import time
i = 0
while True:
    i += 1
    print(f'\x1b[32mINFO\x1b[0m request {i} \x1b[1;34mok\x1b[0m\x1b[K', flush=True)
    print(f'\x1b]0;title {i}\x07\x1b[38;5;196mERROR\x1b[0m failed {i} \x1b[38;2;255;200;0mwarn\x1b[0m', flush=True)
    time.sleep(1)" ;;
    steady) py="import logging, os, time, loggingalot.app as a
a.configure_logging()
log = logging.getLogger('loggingalot')
def boom(kind):
    if kind == 'zero': return 1 / 0
    if kind == 'key': return {}['frank']
    if kind == 'value': return int('not-a-number')
    if kind == 'timeout': raise TimeoutError('Operation timed out after 1234ms')
    if kind == 'io': raise OSError('I/O error communicating with edge-1')
    raise RuntimeError('Unexpected state in billing worker')
i = 0
while True:
    i += 1
    log.info('steady %d', i)
    try:
        with open('/tmp/raise') as f:
            kind = f.read().strip()
        os.remove('/tmp/raise')
    except FileNotFoundError:
        kind = ''
    if kind:
        try:
            boom(kind)
        except Exception:
            log.exception('Unhandled exception in steady %d (%s)', i, kind)
    end = time.time() + 1
    if os.path.exists('/tmp/hog'):
        while time.time() < end:
            pass
    else:
        time.sleep(1)" ;;
    *) die "unknown mode $1 (normal, quick, burst, exceptions, ansi, steady)" ;;
  esac
  MODE_CMD=(python -c "$py")
}

# `docker run` of a loggingalot instance: NAME MODE [docker run options...].
run_instance() {
  local name="$1" mode="$2"; shift 2
  docker rm -f "$name" >/dev/null 2>&1 || true
  mode_cmd "$mode"
  docker run -d --name "$name" --label "$LABEL" --restart unless-stopped "$@" "$IMAGE" "${MODE_CMD[@]}" >/dev/null
  echo "$name ($mode) started"
}

# A Filebeat that reads TARGET's Docker log and prints it, with CONFIG
# (a file of ./filebeat/): NAME CONFIG TARGET [docker run options...].
# Filebeat containers running here, but NAME (one Filebeat at most per host).
other_filebeats() { docker ps --filter ancestor="$FILEBEAT_IMAGE" --format '{{.Names}}' | grep -vx "$1" || true; }
vm_other_filebeats() { vm_exec docker ps --filter ancestor="$FILEBEAT_IMAGE" --format '{{.Names}}' | grep -vx "$1" || true; }

run_filebeat() {
  local name="$1" config="$2" target="$3"; shift 3
  [[ -z "$(other_filebeats "$name")" ]] || die "a Filebeat already runs on the host: $(other_filebeats "$name" | tr '\n' ' ')"
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker run -d --name "$name" --label "$LABEL" --user root \
    -e "FB_TARGET=$target" \
    -v "$HERE/filebeat/$config:/usr/share/filebeat/filebeat.yml:ro" \
    -v /var/lib/docker/containers:/var/lib/docker/containers:ro \
    -v /var/run/docker.sock:/var/run/docker.sock:ro \
    "$@" "$FILEBEAT_IMAGE" --strict.perms=false >/dev/null
  echo "$name (filebeat $config, reading $target) started"
}

vm_exec() { multipass exec "$VM" -- "$@"; }

# Run one command in the VM, its words kept whole: the command line goes to
# the VM's bash on stdin, quoted here (multipass exec joins its arguments).
vm_run() { printf '%q ' "$@" | multipass exec "$VM" -- bash -s; }

# Temporary files go under ~/correlate-scenarios: snap-confined Multipass
# cannot read the host's /tmp.

# Copy a host image into the VM: saved to a file and transferred
# (`docker save | multipass exec` cuts the stream short).
vm_load() {
  local tar="$HOME/correlate-scenarios/image.tar"
  docker save -o "$tar" "$1"
  multipass transfer "$tar" "$VM:/home/ubuntu/scn/image.tar"
  vm_exec docker load -q -i /home/ubuntu/scn/image.tar >/dev/null
  vm_exec rm -f /home/ubuntu/scn/image.tar
  rm -f "$tar"
}

vm_ip() { multipass info "$VM" --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["info"]["'"$VM"'"]["ipv4"][0])'; }

# The host's address on Multipass's bridge, where the VM reaches it (the
# source address of the host's route to the VM: bridges are named per zone).
bridge_ip() { ip -4 route get "$(vm_ip)" | sed -n 's/.* src \([0-9.]*\).*/\1/p'; }

# A log-sump config file watching one Docker daemon over SSH.
logsump_config() {
  local id="$1" host="$2" user="$3"
  cat <<EOF
daemons:
  - id: $id
    host: $host
    user: $user
    transport: ssh
    enabled: true
listener:
  listing_interval_s: 5
  tracker_interval_s: 10
  missing_threshold_cycles: 3
  stats_interval_s: 15
EOF
}

cmd="${1:-help}"; shift || true
case "$cmd" in
  help)
    sed -n '/^  [a-z-]*)$/s/)$//p' "$0" | tr -d ' ' | paste -sd' ' -
    ;;

  # --- On the host ---------------------------------------------------------
  image)  # Build scn-loggingalot from the host's loggingalot source.
    docker build -q -t "$IMAGE" --label "$LABEL" "$LOGGINGALOT_SRC" >/dev/null
    echo "$IMAGE built from $LOGGINGALOT_SRC"
    ;;
  run)  # NAME MODE [docker options...]: a loggingalot instance.
    run_instance "$@"
    ;;
  rm)  # NAME...: remove those containers of ours.
    for n in "$@"; do
      [[ "$n" == scn-* ]] || die "refusing to remove $n: not a scenario container"
      docker rm -f "$n" >/dev/null 2>&1 || true
    done
    ;;
  rm-scn-subsumps)  # The sub-Sumps a scenario left here (B07 stopped early):
    # only those running one of the suite's own images (scn-correlate-sump:*),
    # each with its Compose project, volume, network, folder and the host
    # container it made; then those images if nothing uses them. A Sump of a
    # published image (the user's) is never touched.
    for c in $(docker ps -a --format '{{.Names}} {{.Image}}' | awk '$1 ~ /^correlate-sump-child-[0-9a-f]+-sump-1$/ && $2 ~ /^scn-correlate-sump:/ {print $1}'); do
      p="${c%-sump-1}"
      d="$HOME/.$p"
      if [[ -f "$d/docker-compose.yml" || -f "$d/compose.yml" || -f "$d/compose.yaml" ]]; then
        (cd "$d" && docker compose -p "$p" down -v >/dev/null 2>&1) || true
      fi
      docker rm -f "$c" >/dev/null 2>&1 || true
      docker volume rm "${p}_sump-data" >/dev/null 2>&1 || true
      docker network rm "${p}_default" >/dev/null 2>&1 || true
      [[ -d "$d" ]] && rm -rf "${d:?}"
      echo "removed sub-Sump $p"
    done
    for c in $(docker ps -a --format '{{.Names}} {{.Image}}' | awk '$1 ~ /^correlate-sump-host-[0-9a-f]+$/ && $2 ~ /^scn-correlate-sump:/ {print $1}'); do
      docker rm -f "$c" >/dev/null 2>&1 || true
      echo "removed host container $c"
    done
    for i in $(docker images --format '{{.Repository}}:{{.Tag}}' | grep '^scn-correlate-sump:' || true); do
      [[ -z "$(docker ps -a -q --filter "ancestor=$i")" ]] && docker rmi "$i" >/dev/null 2>&1 && echo "removed image $i"
    done
    true
    ;;
  stand-in-sump)  # NAME: a container labeled as Compose project correlate-sump,
    # as another user's Sump shows to Docker (BUG-000118); it only sleeps.
    docker rm -f "$1" >/dev/null 2>&1 || true
    docker run -d --name "$1" --label "$LABEL" \
      --label com.docker.compose.project=correlate-sump busybox:1.37 sleep 86400 >/dev/null
    echo "$1 (a stand-in for another user's Sump) started"
    ;;
  host-filebeat)  # Whether the host's own `filebeat` runs ("running"); it is only read.
    docker inspect -f '{{.State.Status}}' filebeat 2>/dev/null || echo absent
    ;;
  restart)  # NAME
    docker restart "$1" >/dev/null && echo "$1 restarted"
    ;;
  filebeat)  # NAME CONFIG TARGET [docker options...]
    run_filebeat "$@"
    ;;
  filebeat-syslog)  # NAME: Filebeat taking syslog over TCP on the bridge, port 5514.
    [[ -z "$(other_filebeats "$1")" ]] || die "a Filebeat already runs on the host: $(other_filebeats "$1" | tr '\n' ' ')"
    docker rm -f "$1" >/dev/null 2>&1 || true
    docker run -d --name "$1" --label "$LABEL" --user root \
      -p "$(bridge_ip):5514:5514" \
      -v "$HERE/filebeat/syslog.yml:/usr/share/filebeat/filebeat.yml:ro" \
      "$FILEBEAT_IMAGE" --strict.perms=false >/dev/null
    echo "$1 (filebeat syslog on $(bridge_ip):5514) started"
    ;;
  logstash)  # NAME: Logstash taking Beats on the bridge, port 5044, printing each message.
    docker rm -f "$1" >/dev/null 2>&1 || true
    docker run -d --name "$1" --label "$LABEL" \
      -p "$(bridge_ip):5044:5044" \
      -e XPACK_MONITORING_ENABLED=false -e "LS_JAVA_OPTS=-Xms256m -Xmx256m" \
      -v "$HERE/logstash/pipeline.conf:/usr/share/logstash/pipeline/logstash.conf:ro" \
      "$LOGSTASH_IMAGE" >/dev/null
    echo "$1 (logstash beats on $(bridge_ip):5044) started"
    ;;
  tail)  # NAME: a container printing what lands in the shared folder (emptied first).
    docker rm -f "$1" >/dev/null 2>&1 || true
    rm -rf "${SHARED:?}/fb"
    mkdir -p "$SHARED/fb"
    docker run -d --name "$1" --label "$LABEL" -v "$SHARED:/shared:ro" busybox:1.37 \
      sh -c 'while [ -z "$(ls /shared/fb)" ]; do sleep 1; done; exec tail -n 0 -F $(ls -d /shared/fb/*)' >/dev/null
    echo "$1 (tail of $SHARED/fb) started"
    ;;
  now)  # The host's time, as journalctl's --since reads it.
    date '+%F %T'
    ;;
  sshd-from)  # SINCE: sshd's lines since then about clients on a Docker bridge (a Sump).
    journalctl -u ssh --since "$1" --no-pager -o short-iso 2>/dev/null \
      | grep -E '(from|user [^ ]+) \[?172\.(1[6-9]|2[0-9]|3[01])\.' || true
    ;;
  logs)  # NAME SINCE UNTIL: the container's lines in that window, with their times.
    docker logs --timestamps --since "$2" --until "$3" "$1" 2>&1
    ;;
  authorize)  # "KEYLINE": let that key log in here, marked as ours.
    key="$(printf %s "$1" | awk '{print $1" "$2}')"
    [[ "$key" == ssh-* || "$key" == ecdsa-* ]] || die "not a public key: $1"
    mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys
    [[ -f ~/.ssh/authorized_keys.scn-backup ]] || cp ~/.ssh/authorized_keys ~/.ssh/authorized_keys.scn-backup
    grep -qF "$key" ~/.ssh/authorized_keys || echo "$key $MARK" >> ~/.ssh/authorized_keys
    echo "authorized on the host"
    ;;
  unauthorize)  # Drop every key this script authorized here.
    if [[ -f ~/.ssh/authorized_keys ]]; then
      grep -v " $MARK\$" ~/.ssh/authorized_keys > ~/.ssh/authorized_keys.scn-tmp || true
      cat ~/.ssh/authorized_keys.scn-tmp > ~/.ssh/authorized_keys && rm -f ~/.ssh/authorized_keys.scn-tmp
    fi
    rm -f ~/.ssh/authorized_keys.scn-backup
    echo "scenario keys removed from the host"
    ;;

  # --- log-sump ---------------------------------------------------------------
  logsump-image)  # Build log-sump $LOGSUMP_TAG as scn-log-sump, and its SSH key.
    mkdir -p "$HOME/correlate-scenarios/build" "$HOME/correlate-scenarios/logsump-ssh"
    src="$HOME/correlate-scenarios/build/log-sump"
    [[ -d "$src" ]] || git clone -q --depth 1 --branch "$LOGSUMP_TAG" https://github.com/oliben67/log-sump.git "$src"
    docker build -q -t "$LOGSUMP_IMAGE" --label "$LABEL" -f "$src/docker/Dockerfile" "$src" >/dev/null
    k="$HOME/correlate-scenarios/logsump-ssh/id_ed25519"
    [[ -f "$k" ]] || ssh-keygen -q -t ed25519 -N "" -C "$MARK-logsump" -f "$k"
    echo "$LOGSUMP_IMAGE built; its key: $(cat "$k.pub")"
    ;;
  sudo-docker)  # Whether Docker runs here under sudo without a password (log-sump needs it).
    if sudo -n docker info >/dev/null 2>&1; then echo yes; else echo no; fi
    ;;
  logsump-pub)  # The log-sump containers' public key.
    cat "$HOME/correlate-scenarios/logsump-ssh/id_ed25519.pub"
    ;;
  logsump)  # NAME PORT ID HOST USER: a log-sump watching HOST's Docker over SSH, on PORT.
    name="$1" port="$2" id="$3" host="$4" user="$5"
    docker rm -f "$name" >/dev/null 2>&1 || true
    conf="$HOME/correlate-scenarios/$name.yaml"
    logsump_config "$id" "$host" "$user" > "$conf"
    docker run -d --name "$name" --label "$LABEL" -p "$port:8080" \
      -e LOG_SUMP_CONFIG_FILE=/config/config.yaml \
      -v "$conf:/config/config.yaml:ro" \
      -v "$HOME/correlate-scenarios/logsump-ssh/id_ed25519:/root/.ssh/id_ed25519:ro" \
      "$LOGSUMP_IMAGE" >/dev/null
    echo "$name (log-sump on :$port watching $user@$host as $id) started"
    ;;
  logsump-key)  # NAME KEY ID: let KEY read the Docker host ID on log-sump NAME.
    digest="$(printf %s "$2" | sha256sum | cut -d' ' -f1)"
    for _ in $(seq 1 60); do
      docker exec "$1" redis-cli -p 16379 SADD "logsump:auth:$digest" "$3" >/dev/null 2>&1 && { echo "key set on $1"; exit 0; }
      sleep 2
    done
    die "log-sump $1's Redis never answered"
    ;;

  # --- The Multipass VM -------------------------------------------------------
  vm-up)  # Launch scn-vm (Ubuntu 24.04, Docker) and load scn-loggingalot into it.
    if ! multipass info "$VM" >/dev/null 2>&1; then
      multipass launch 24.04 --name "$VM" --cpus 2 --memory 4G --disk 20G \
        --cloud-init "$HERE/vm/cloud-init.yaml" --timeout 900
    fi
    multipass start "$VM" >/dev/null 2>&1 || true
    for _ in $(seq 1 90); do vm_exec docker info >/dev/null 2>&1 && break; sleep 5; done
    vm_exec docker info >/dev/null 2>&1 || die "Docker never came up in $VM"
    # The host user's authorized keys (the test computer's among them) let
    # the same keys reach ubuntu@scn-vm.
    vm_exec mkdir -p /home/ubuntu/scn/filebeat /home/ubuntu/scn/logsump-ssh
    keys="$(mktemp -p "$HOME/correlate-scenarios")"
    grep -v " $MARK\$" ~/.ssh/authorized_keys > "$keys" || true
    multipass transfer "$keys" "$VM:/home/ubuntu/scn/host-keys" && rm -f "$keys"
    vm_run bash -c 'cat ~/scn/host-keys >> ~/.ssh/authorized_keys && sort -u -o ~/.ssh/authorized_keys ~/.ssh/authorized_keys'
    vm_load "$IMAGE"
    for f in "$HERE"/filebeat/*.yml; do multipass transfer "$f" "$VM:/home/ubuntu/scn/filebeat/"; done
    echo "$VM up at $(vm_ip), host bridge $(bridge_ip)"
    ;;
  vm-ip)
    vm_ip
    ;;
  bridge-ip)
    bridge_ip
    ;;
  vm-mount)  # Mount the host's shared folder at /shared in the VM.
    mkdir -p "$SHARED/fb"
    multipass info "$VM" | grep -q "$SHARED" || multipass mount "$SHARED" "$VM:/shared"
    echo "$SHARED mounted at $VM:/shared"
    ;;
  vm-run)  # NAME MODE [docker options...]: a loggingalot instance in the VM.
    name="$1" mode="$2"; shift 2
    vm_exec docker rm -f "$name" >/dev/null 2>&1 || true
    mode_cmd "$mode"
    vm_run docker run -d --name "$name" --label "$LABEL" --restart unless-stopped "$@" "$IMAGE" "${MODE_CMD[@]}" >/dev/null
    echo "$name ($mode) started in $VM"
    ;;
  vm-rm)  # NAME...
    for n in "$@"; do
      [[ "$n" == scn-* ]] || die "refusing to remove $n: not a scenario container"
      vm_exec docker rm -f "$n" >/dev/null 2>&1 || true
    done
    ;;
  vm-filebeat)  # NAME CONFIG TARGET [docker options...]: Filebeat in the VM.
    name="$1" config="$2" target="$3"; shift 3
    [[ -z "$(vm_other_filebeats "$name")" ]] || die "a Filebeat already runs in $VM: $(vm_other_filebeats "$name" | tr '\n' ' ')"
    vm_exec docker rm -f "$name" >/dev/null 2>&1 || true
    vm_run docker run -d --name "$name" --label "$LABEL" --user root \
      -e "FB_TARGET=$target" -e "FB_LOGSTASH=$(bridge_ip):5044" \
      -v "/home/ubuntu/scn/filebeat/$config:/usr/share/filebeat/filebeat.yml:ro" \
      -v /var/lib/docker/containers:/var/lib/docker/containers:ro \
      -v /var/run/docker.sock:/var/run/docker.sock:ro \
      "$@" "$FILEBEAT_IMAGE" --strict.perms=false >/dev/null
    echo "$name (filebeat $config, reading $target) started in $VM"
    ;;
  vm-compose)  # off|on: take Docker Compose v2 out of the VM, or put it back.
    case "$1" in
      off) vm_run sudo DEBIAN_FRONTEND=noninteractive apt-get remove -y -q docker-compose-v2 >/dev/null ;;
      on) vm_run sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q docker-compose-v2 >/dev/null ;;
      *) die "vm-compose off|on" ;;
    esac
    vm_run docker compose version >/dev/null 2>&1 && echo "compose in $VM" || echo "no compose in $VM"
    ;;
  vm-logs)  # NAME SINCE UNTIL
    vm_exec docker logs --timestamps --since "$2" --until "$3" "$1" 2>&1
    ;;
  vm-authorize)  # "KEYLINE": let that key log in to ubuntu@scn-vm.
    key="$(printf %s "$1" | awk '{print $1" "$2}')"
    [[ "$key" == ssh-* || "$key" == ecdsa-* ]] || die "not a public key: $1"
    printf 'grep -qF %q ~/.ssh/authorized_keys || echo %q >> ~/.ssh/authorized_keys\n' "$key" "$key $MARK" | multipass exec "$VM" -- bash -s
    echo "authorized on $VM"
    ;;
  vm-logsump)  # NAME PORT ID: a log-sump inside the VM watching the VM's own Docker.
    name="$1" port="$2" id="$3"
    vm_exec docker rm -f "$name" >/dev/null 2>&1 || true
    if ! vm_exec docker image inspect "$LOGSUMP_IMAGE" >/dev/null 2>&1; then
      vm_load "$LOGSUMP_IMAGE"
    fi
    conf="$(mktemp -p "$HOME/correlate-scenarios")"
    logsump_config "$id" 172.17.0.1 ubuntu > "$conf"
    multipass transfer "$conf" "$VM:/home/ubuntu/scn/$name.yaml" && rm -f "$conf"
    multipass transfer "$HOME/correlate-scenarios/logsump-ssh/id_ed25519" "$VM:/home/ubuntu/scn/logsump-ssh/id_ed25519"
    vm_exec chmod 600 /home/ubuntu/scn/logsump-ssh/id_ed25519
    "$0" vm-authorize "$("$0" logsump-pub)" >/dev/null
    vm_run docker run -d --name "$name" --label "$LABEL" -p "$port:8080" \
      -e LOG_SUMP_CONFIG_FILE=/config/config.yaml \
      -v "/home/ubuntu/scn/$name.yaml:/config/config.yaml:ro" \
      -v "/home/ubuntu/scn/logsump-ssh/id_ed25519:/root/.ssh/id_ed25519:ro" \
      "$LOGSUMP_IMAGE" >/dev/null
    echo "$name (log-sump in $VM on :$port watching its Docker as $id) started"
    ;;
  vm-logsump-key)  # NAME KEY ID
    digest="$(printf %s "$2" | sha256sum | cut -d' ' -f1)"
    for _ in $(seq 1 60); do
      vm_exec docker exec "$1" redis-cli -p 16379 SADD "logsump:auth:$digest" "$3" >/dev/null 2>&1 && { echo "key set on $1 in $VM"; exit 0; }
      sleep 2
    done
    die "log-sump $1's Redis in $VM never answered"
    ;;
  vm-restart)  # NAME
    vm_exec docker restart "$1" >/dev/null && echo "$1 restarted in $VM"
    ;;
  vm-raise)  # NAME KIND: a steady instance in the VM logs one exception of KIND.
    vm_exec docker exec "$1" sh -c "echo $2 > /tmp/raise" && echo "$1 raises $2"
    ;;
  vm-hog)  # NAME on|off: a steady instance in the VM keeps a CPU busy, or stops.
    case "$2" in
      on) vm_exec docker exec "$1" touch /tmp/hog ;;
      off) vm_exec docker exec "$1" rm -f /tmp/hog ;;
      *) die "vm-hog NAME on|off" ;;
    esac
    echo "$1 hog $2"
    ;;
  vm-now)  # The VM's time, as journalctl's --since reads it.
    vm_exec date '+%F %T'
    ;;
  vm-sshd-from)  # SINCE: the VM's sshd lines since then about clients on a Docker bridge (a Sump).
    vm_run journalctl -u ssh --since "$1" --no-pager -o short-iso 2>/dev/null \
      | grep -E '(from|user [^ ]+) \[?172\.(1[6-9]|2[0-9]|3[01])\.' || true
    ;;
  vm-unauthorize)  # Drop every key this script authorized in the VM.
    printf 'f=~/.ssh/authorized_keys; [ -f "$f" ] && { grep -v " %s$" "$f" > "$f.scn-tmp"; cat "$f.scn-tmp" > "$f"; rm -f "$f.scn-tmp"; }; true\n' "$MARK" | multipass exec "$VM" -- bash -s
    echo "scenario keys removed from $VM"
    ;;
  vm-stand-in-sump)  # NAME: in the VM, a container labeled as Compose project
    # correlate-sump, as another user's Sump shows to Docker (BUG-000118).
    vm_exec docker rm -f "$1" >/dev/null 2>&1 || true
    vm_run docker run -d --name "$1" --label "$LABEL" \
      --label com.docker.compose.project=correlate-sump busybox:1.37 sleep 86400 >/dev/null
    echo "$1 (a stand-in for another user's Sump) started in $VM"
    ;;
  vm-filebeat-syslog)  # NAME: Filebeat in the VM taking syslog over TCP on its Docker bridge, port 5514.
    [[ -z "$(vm_other_filebeats "$1")" ]] || die "a Filebeat already runs in $VM: $(vm_other_filebeats "$1" | tr '\n' ' ')"
    vm_exec docker rm -f "$1" >/dev/null 2>&1 || true
    vm_run docker run -d --name "$1" --label "$LABEL" --user root \
      -p 172.17.0.1:5514:5514 \
      -v /home/ubuntu/scn/filebeat/syslog.yml:/usr/share/filebeat/filebeat.yml:ro \
      "$FILEBEAT_IMAGE" --strict.perms=false >/dev/null
    # Docker dials a syslog address when a container starts: wait until it listens.
    for _ in $(seq 1 60); do
      vm_exec timeout 2 bash -c 'echo > /dev/tcp/172.17.0.1/5514' 2>/dev/null && break
      sleep 2
    done
    vm_exec timeout 2 bash -c 'echo > /dev/tcp/172.17.0.1/5514' 2>/dev/null || die "Filebeat in $VM never listened on 172.17.0.1:5514"
    echo "$1 (filebeat syslog on 172.17.0.1:5514) started in $VM"
    ;;
  vm-status)  # What of ours is in the VM now.
    echo "containers:"; vm_exec docker ps -a --filter "label=$LABEL" --format '  {{.Names}}\t{{.Status}}'
    echo "keys: $(vm_exec grep -c " $MARK\$" /home/ubuntu/.ssh/authorized_keys 2>/dev/null || true)"
    echo "sumps:"; vm_exec docker ps -a --format '  {{.Names}}' | grep -i correlate-sump || true
    ;;
  vm-clean)  # Remove every container of ours in the VM, and our keys there.
    vm_run bash -c "ids=\$(docker ps -aq --filter label=$LABEL); [ -z \"\$ids\" ] || docker rm -f \$ids >/dev/null"
    "$0" vm-unauthorize >/dev/null
    echo "scenario containers and keys removed from $VM"
    ;;
  vm-down)  # Delete scn-vm for good.
    multipass delete --purge "$VM" 2>/dev/null || true
    echo "$VM deleted"
    ;;

  # --- Everything ---------------------------------------------------------------
  status)  # What of ours is on the host now.
    echo "containers:"; docker ps -a --filter "label=$LABEL" --format '  {{.Names}}\t{{.Status}}'
    echo "images:"; docker images --filter "label=$LABEL" --format '  {{.Repository}}:{{.Tag}}'
    echo "vm:"; multipass list 2>/dev/null | grep "$VM" | sed 's/^/  /' || true
    echo "keys: $(grep -c " $MARK\$" ~/.ssh/authorized_keys 2>/dev/null || true)"
    echo "sumps:"; docker ps -a --format '  {{.Names}}' | grep -i correlate-sump || true
    ;;
  clean)  # Remove every container of ours (not the images), and our keys.
    mapfile -t ids < <(docker ps -aq --filter "label=$LABEL")
    [[ ${#ids[@]} -eq 0 ]] || docker rm -f "${ids[@]}" >/dev/null
    rm -rf "${SHARED:?}/fb"
    "$0" unauthorize >/dev/null
    echo "scenario containers and keys removed from the host"
    if multipass info "$VM" >/dev/null 2>&1; then "$0" vm-clean; fi
    ;;
  purge)  # clean, then the VM, our images and build folder too.
    "$0" clean
    "$0" vm-down
    mapfile -t imgs < <(docker images -q --filter "label=$LABEL")
    [[ ${#imgs[@]} -eq 0 ]] || docker rmi -f "${imgs[@]}" >/dev/null
    rm -rf "$HOME/correlate-scenarios/build"
    echo "scenario images and build folder removed"
    ;;
  *)
    die "unknown command $cmd ($0 help)"
    ;;
esac
