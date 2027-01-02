#!/bin/sh
# Installs consens connect for the current user, into ~/.consens. Never asks for
# an administrator password. Running it again repairs or updates the installation.
#
#   curl -fsSL https://www.consens.io/static/connect/install.sh | sh -s -- CODE
#
# All of it is one function called on the last line, so that a download cut off
# in the middle does nothing.

main() {
  set -eu
  umask 077
  [ -z "${ZSH_VERSION:-}" ] || setopt LOCAL_OPTIONS NONOMATCH
  required=24

  node_version=26.15.1
  base=${CONSENS_BASE:-https://www.consens.io}
  mirror=${CONSENS_NODE_MIRROR:-https://nodejs.org/dist}
  home=${CONSENS_HOME:-$HOME/.consens}

  language=${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}
  case $language in
    '' | C | C.* | POSIX) [ "$(uname -s)" != Darwin ] || language=$(defaults read -g AppleLanguages 2>/dev/null | sed -n '2s/[^a-zA-Z-]//gp') ;;
  esac
  case $language in de*) german=1 ;; *) german= ;; esac

  [ "$(id -u)" != 0 ] || stop \
    "Bitte ohne sudo und nicht als root starten: Das Programm gehört zu deinem eigenen Benutzer." \
    "Please run this without sudo and not as root: the program belongs to your own user."

  case $(uname -s) in
    Darwin) system=darwin ;;
    Linux) system=linux ;;
    *) stop "Dieses System wird nicht unterstützt." "This system is not supported." ;;
  esac
  case $(uname -m) in
    arm64 | aarch64) processor=arm64 ;;
    x86_64 | amd64) processor=x64 ;;
    *) stop "Du brauchst einen 64-Bit-Computer mit Intel, AMD oder ARM64." "Use a 64-bit computer with Intel, AMD or ARM64." ;;
  esac
  # A terminal running under Rosetta reports the wrong processor.
  if [ "$system" = darwin ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then processor=arm64; fi
  if [ "$system" = linux ] && (ldd --version 2>&1 || true) | grep -qi musl; then
    stop "Alpine und andere Systeme mit musl werden nicht unterstützt." "Alpine and other systems with musl are not supported."
  fi

  case $system-$processor in
    darwin-arm64) node_sum=61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515 ;;
    darwin-x64) node_sum=e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32 ;;
    linux-arm64) node_sum=445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5 ;;
    linux-x64) node_sum=1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd ;;
  esac

  if [ "$system" = darwin ]; then
    release=$(sw_vers -productVersion 2>/dev/null || true)
    printf '%s\n' "$release" | awk -F. '($1+0 > 13 || ($1 == 13 && $2+0 >= 5)) { ok=1 } END { exit !ok }' ||
      stop "Du brauchst mindestens macOS 13.5. Öffne in den Systemeinstellungen das Softwareupdate." \
           "You need macOS 13.5 or later. Open Software Update in System Settings."
  fi
  unset NODE_OPTIONS NODE_PATH
  mkdir -p "$home" && chmod 700 "$home" || storage
  name=node-v$node_version-$system-$processor
  # Only an installer with this private directory name and a dead owner left it behind.
  for old in "$home/node"/install.??????; do
    mark=$old/.consens-install
    [ -d "$old" ] && [ ! -L "$old" ] && [ -f "$mark" ] && [ ! -L "$mark" ] || continue
    read -r label owner < "$mark" || continue
    [ "$label" = "${old##*/}" ] || continue
    case $owner in ''|*[!0-9]*|0) continue ;; esac
    kill -0 "$owner" 2>/dev/null && continue
    rm -f "$old/node.tar.gz" "$old/manifest.json" "$old/consens-connect.mjs" "$old/launcher" "$old/candidate" "$old/choice" "$old/start" "$old/named" || continue
    rm -rf "$old/$name" || continue
    rm -f "$mark" && rmdir "$old" 2>/dev/null || true
  done

  for dir in "$home" "$home/node" "$home/bin" "$home/app"; do
    mkdir -p "$dir" && probe=$(mktemp "$dir/.write.XXXXXX") && rm -f "$probe" || storage
  done

  # A running service has an absolute path. Its runtime must stay there even after a power cut.
  runtime=
  for candidate in "$home/node/$name" "$home/node/$name".* "$home/node"; do
    if usable "$candidate/bin/node"; then runtime=$candidate; break; fi
  done
  if [ -z "$runtime" ]; then
    # Compressed archive, unpacked runtime and, on a Mac, room for the named copy.
    if [ "$system" = darwin ]; then required=448; else required=320; fi
  elif [ "$system" = darwin ] && ! cmp -s "$runtime/bin/node" "$runtime/bin/consens"; then
    required=$((required + $(wc -c < "$runtime/bin/node") / 1048576 + 1))
  fi
  space=$(df -Pk "$home" | awk 'END {print $4}')
  case $space in ''|*[!0-9]*) storage ;; esac
  [ "$space" -ge "$((required * 1024))" ] || full
  work=$(mktemp -d "$home/node/install.XXXXXX") || storage
  trap 'rm -rf "$work"' EXIT
  trap 'exit 130' INT TERM HUP
  printf '%s %s\n' "${work##*/}" "$$" > "$work/.consens-install" || storage
  say "consens wird eingerichtet." "Setting up consens."
  if [ -z "$runtime" ]; then
    fetch "$mirror/v$node_version/$name.tar.gz" "$work/node.tar.gz"
    check "$work/node.tar.gz" "$node_sum"
    tar -xzf "$work/node.tar.gz" -C "$work" || storage
    usable "$work/$name/bin/node" || blocked
    runtime=$home/node/$name
    if [ -e "$runtime" ]; then runtime=$runtime.${work##*.}; fi
    mv "$work/$name" "$runtime" || storage
  fi
  node=$runtime/bin/node
  # The Mac lists this name in Privacy & Security. Keep Node's code signature.
  if [ "$system" = darwin ] && ! cmp -s "$node" "$runtime/bin/consens"; then
    cp -c "$node" "$work/named" 2>/dev/null || cp "$node" "$work/named" || storage
    usable "$work/named" || blocked
    mv -f "$work/named" "$runtime/bin/consens" || storage
  fi

  fetch "$base/static/connect/manifest.json" "$work/manifest.json"
  file=$(value file)
  sum=$(value sha256)
  printf '%s\n' "$file" | grep -Eq '^consens-connect-[0-9]+\.[0-9]+\.[0-9]+\.mjs$' || broken
  [ ${#sum} = 64 ] || broken
  fetch "$base/static/connect/$file" "$work/consens-connect.mjs"
  check "$work/consens-connect.mjs" "$sum"
  action=$("$node" --input-type=commonjs - "$work" "$home" <<'VERIFY'
// BEGIN signature
const fs = require('node:fs'), crypto = require('node:crypto'), path = require('node:path');
const [work, home] = process.argv.slice(2);
const program = path.join(work, 'consens-connect.mjs');
const key = 'gx6qUm1vMJdLW3GSgPNOSSbLGm+vz0Y5/VhXT6QGk3Q=';
let release;
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
try {
  const {version, size, file, sha256, signature} = JSON.parse(fs.readFileSync(path.join(work, 'manifest.json')));
  const publicKey = crypto.createPublicKey({type:'spki', format:'der', key:Buffer.concat([
    Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key, 'base64')])});
  const signed = Buffer.from(['consens-connect', version, sha256, size, ''].join('\n'));
  if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version) || file !== 'consens-connect-' + version + '.mjs'
    || !size || size > 10485760 || fs.statSync(program).size !== size || digest(fs.readFileSync(program)) !== sha256
    || !crypto.verify(null, signed, publicKey, Buffer.from(signature, 'base64'))) process.exit(2);
  release = { version, sha256 };
  const started = require('node:child_process').spawnSync(process.execPath, [program, '--version'], {encoding:'utf8', timeout:20000, windowsHide:true});
  if (started.status !== 0 || started.stdout.trim() !== version) process.exit(3);
} catch { process.exit(2); }
function read(name) {
  try { return JSON.parse(fs.readFileSync(path.join(home, name))); }
  catch (error) { if (error.code !== 'ENOENT') process.exit(4); }
}
const token = read('device.json')?.token;
const paired = token && digest(token) !== read('left.json')?.token;
// An active worker manages its own update, including the rollback choice.
// This is the same local address as in control.mjs. Send it no command.
function stopped() {
  const root = path.resolve(home);
  const id = digest(root).slice(0, 16);
  const file = path.join(root, 'connect.sock');
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\consens-connect-' + id
    : Buffer.byteLength(file) < 100 ? file : '/tmp/consens-' + id + '.sock';
  return new Promise(resolve => {
    const socket = require('node:net').connect(address);
    const finish = free => { socket.destroy(); resolve(free); };
    socket.setTimeout(3000, () => finish(false));
    socket.on('connect', () => finish(false));
    socket.on('error', error => finish(['ENOENT', 'ECONNREFUSED', 'ENOTSOCK'].includes(error.code)));
  });
}
async function install() {
  const app = path.join(home, 'app');
  const current = path.join(app, 'current.json');
  const entry = path.join(app, 'consens-connect.mjs');
  const bytes = file => {
    try { return fs.readFileSync(file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  };
  const launcher = bytes(entry);
  let state;
  const selection = paired && bytes(current);
  try { state = paired && JSON.parse(selection || '{}'); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  const matches = (file, sum) => file?.length && digest(file) === sum;
  const valid = state && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(state.version) && /^[a-f0-9]{64}$/.test(state.sha256);
  const selected = valid && bytes(path.join(app, 'versions', state.version + '.mjs'));
  const keep = valid && (matches(selected, state.sha256) || matches(launcher, state.sha256));
  // A trial still needs the old launcher for rollback. Never run a damaged file to identify it.
  const previous = keep && (state.trial || state.pending) && matches(launcher, state.previousSha256);
  const ready = keep ? (previous || matches(launcher, state.sha256) ? launcher : selected) : fs.readFileSync(program);
  if (!launcher?.equals(ready)) {
    const staged = path.join(work, 'launcher');
    fs.writeFileSync(staged, ready, { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(staged, entry);
  }
  // A stable older selection can try the verified release at its next idle
  // restart. Leave the working launcher in place for rollback.
  const paused = state?.refused === release.version && !(Date.now() - state.refused_at >= 24 * 60 * 60_000);
  if (keep && !state.trial && !state.pending && !paused) {
    const next = release.version.split('.').map(Number), old = state.version.split('.').map(Number);
    const i = next.findIndex((part, index) => part !== old[index]);
    if (i >= 0 && next[i] > old[i] && await stopped()) {
      const versions = path.join(app, 'versions');
      fs.mkdirSync(versions, { recursive: true, mode: 0o700 });
      const stage = (name, data, target) => {
        const temp = path.join(work, name);
        fs.writeFileSync(temp, data, { flag: 'wx', mode: 0o600, flush: true });
        fs.renameSync(temp, target);
      };
      stage('candidate', fs.readFileSync(program), path.join(versions, release.version + '.mjs'));
      if (bytes(current)?.equals(selection)) stage('choice', JSON.stringify({
        ...release, previous: state.version, previousSha256: state.sha256, trial: true
      }), current);
    }
  }
  // With no selection the supervisor runs the verified launcher itself.
  if (!keep) fs.rmSync(current, { force: true });
}
install().then(() => console.log(paired ? 'repair' : 'pair'), () => process.exit(4));
// END signature
VERIFY
  ) || case $? in 2) broken ;; 4) storage ;; *) blocked ;; esac
  case $action in pair|repair) ;; *) blocked ;; esac

  # Only the small launcher changes the selected runtime, in one rename.
  relative=${node#"$home/"}
  {
    printf '%s\n' '#!/bin/sh' 'home=$(cd "$(dirname "$0")/.." && pwd)' 'export CONSENS_HOME="$home"'
    printf 'exec "$home/%s" "$home/app/consens-connect.mjs" "$@"\n' "$relative"
  } >"$work/start" || storage
  chmod 700 "$work/start" || storage
  mv -f "$work/start" "$home/bin/consens-connect" || storage
  if [ "$action" = repair ]; then
    entry=$work/consens-connect.mjs
    result=0
    # Questions must reach the terminal before the installer waits for an answer.
    if [ -t 1 ]; then
      CONSENS_HOME="$home" "$node" "$entry" repair "${1:-}" || result=$?
    else
      message=$(CONSENS_HOME="$home" "$node" "$entry" repair "${1:-}") || result=$?
      [ "$result" = 2 ] || printf '%s\n' "$message"
    fi
    if [ "$result" = 2 ]; then
      CONSENS_HOME="$home" "$node" "$entry" status
      return
    fi
    return "$result"
  fi
  rm -rf "$work"
  trap - EXIT
  if [ $# -gt 0 ]; then exec "$home/bin/consens-connect" pair "$1"; fi
  exec "$home/bin/consens-connect" pair
}

usable() {
  [ -x "$1" ] && [ "$("$1" --version 2>/dev/null || true)" = "v$node_version" ] &&
    [ "$("$1" -p process.arch 2>/dev/null || true)" = "$processor" ]
}

full() {
  stop "Zu wenig Platz. Gib mindestens $required MiB auf dem Laufwerk von $home frei und starte die Installation erneut." \
       "Not enough space. Free at least $required MiB on the drive containing $home and run the installer again."
}

storage() {
  free=$(df -Pk "$home" 2>/dev/null | awk 'END {print $4+0}')
  if [ -n "$free" ] && [ "$free" -lt "$((required * 1024))" ]; then full; fi
  stop "Schreiben in $home fehlgeschlagen. Prüfe deine Schreibrechte und versuche es erneut. Ist eine Datei gesperrt, warte auf den Virenscan oder frage die IT." \
       "Cannot write to $home. Check write permissions and retry. If a file is locked, wait for the antivirus scan or ask IT."
}

blocked() {
  stop "Das Programm startet nicht. Prüfe die Meldung des Virenschutzes und versuche es erneut. Frage bei einer Sperre die IT." \
       "The program cannot start. Check antivirus notifications and retry. Ask IT if it is blocked."
}

say() {
  if [ -n "$german" ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi
}

stop() {
  say "$1" "$2" >&2
  exit 1
}

broken() {
  stop "Prüfsumme oder Signatur ungültig. Es wurde nichts verändert. Lade das Programm erneut von consens.io." \
    "Invalid checksum or signature. Nothing was changed. Download again from consens.io."
}

fetch() {
  result=0
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 2 --connect-timeout 20 -o "$2" "$1" 2>/dev/null || result=$?
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$2" "$1" || result=$?
  else
    stop "Für den Download brauchst du curl oder wget. Bitte deine IT um die Installation." \
         "Downloading requires curl or wget. Ask IT to install one of them."
  fi
  case $result in 0) return ;; 23|3) storage ;; esac
  stop "Download von $1 fehlgeschlagen. Prüfe Netzwerk, Firewall, VPN und Proxy. Bitte im Firmennetz die IT, diese Adresse zu prüfen." \
    "Download from $1 failed. Check your network, firewall, VPN and proxy. On a company network ask IT to check this address."
}

check() {
  if command -v sha256sum >/dev/null 2>&1; then found=$(sha256sum "$1"); else found=$(shasum -a 256 "$1"); fi
  [ "${found%% *}" = "$2" ] || broken
}

value() {
  sed -n "s/.*\"$1\": *\"\([^\"]*\)\".*/\1/p" "$work/manifest.json" | head -n 1
}

main "$@"
