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
    *) stop "Dieser Prozessor wird nicht unterstützt." "This processor is not supported." ;;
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

  mkdir -p "$home"
  chmod 700 "$home"
  work=$(mktemp -d "$home/install.XXXXXX")
  trap 'rm -rf "$work"' EXIT
  trap 'exit 130' INT TERM HUP

  if [ "$("$home/node/bin/node" --version 2>/dev/null || true)" != "v$node_version" ]; then
    say "Node wird geladen, etwa 50 MB." "Downloading Node, about 50 MB."
    name=node-v$node_version-$system-$processor
    fetch "$mirror/v$node_version/$name.tar.gz" "$work/node.tar.gz"
    check "$work/node.tar.gz" "$node_sum"
    tar -xzf "$work/node.tar.gz" -C "$work"
    "$work/$name/bin/node" --version >/dev/null 2>&1 || stop \
      "Node startet auf diesem System nicht. Es ist vermutlich zu alt." \
      "Node does not start on this system. It is probably too old."
    [ ! -e "$home/node" ] || mv "$home/node" "$work/old"
    mv "$work/$name" "$home/node"
  fi
  # macOS lists a program by its file name where the user allows it to control the Mac, and "node" says nothing there.
  if [ "$system" = darwin ] && [ ! -e "$home/node/bin/consens" ]; then
    cp -c "$home/node/bin/node" "$work/named" 2>/dev/null || cp "$home/node/bin/node" "$work/named"
    mv "$work/named" "$home/node/bin/consens"
  fi

  say "consens connect wird installiert." "Installing consens connect."
  fetch "$base/static/connect/manifest.json" "$work/manifest.json"
  file=$(value file)
  sum=$(value sha256)
  printf '%s\n' "$file" | grep -Eq '^consens-connect-[0-9]+\.[0-9]+\.[0-9]+\.mjs$' || broken
  [ ${#sum} = 64 ] || broken
  fetch "$base/static/connect/$file" "$work/consens-connect.mjs"
  check "$work/consens-connect.mjs" "$sum"

  mkdir -p "$home/app" "$home/bin"
  action=$("$home/node/bin/node" --input-type=commonjs - "$work" "$home" <<'VERIFY'
// BEGIN signature
const fs = require('node:fs'), crypto = require('node:crypto'), path = require('node:path');
const [work, home] = process.argv.slice(2);
const program = path.join(work, 'consens-connect.mjs');
const key = 'gx6qUm1vMJdLW3GSgPNOSSbLGm+vz0Y5/VhXT6QGk3Q=';
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
try {
  const {version, size, file, sha256, signature} = JSON.parse(fs.readFileSync(path.join(work, 'manifest.json')));
  const publicKey = crypto.createPublicKey({type:'spki', format:'der', key:Buffer.concat([
    Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key, 'base64')])});
  const signed = Buffer.from(['consens-connect', version, sha256, size, ''].join('\n'));
  if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version) || file !== 'consens-connect-' + version + '.mjs'
    || !size || size > 10485760 || fs.statSync(program).size !== size || digest(fs.readFileSync(program)) !== sha256
    || !crypto.verify(null, signed, publicKey, Buffer.from(signature, 'base64'))) process.exit(2);
  const started = require('node:child_process').spawnSync(process.execPath, [program, '--version'], {encoding:'utf8', timeout:20000, windowsHide:true});
  if (started.status !== 0 || started.stdout.trim() !== version) process.exit(3);
} catch { process.exit(2); }
function read(name) {
  try { return JSON.parse(fs.readFileSync(path.join(home, name))); }
  catch (error) { if (error.code !== 'ENOENT') process.exit(4); }
}
const token = read('device.json')?.token;
const paired = token && digest(token) !== read('left.json')?.token;
try {
  const app = path.join(home, 'app');
  const current = path.join(app, 'current.json');
  const entry = path.join(app, 'consens-connect.mjs');
  const bytes = file => {
    try { return fs.readFileSync(file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  };
  const launcher = bytes(entry);
  let state;
  try { state = paired && JSON.parse(bytes(current) || '{}'); }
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
  // With no selection the supervisor runs the verified launcher itself.
  if (!keep) fs.rmSync(current, { force: true });
} catch { process.exit(4); }
console.log(paired ? 'repair' : 'pair');
// END signature
VERIFY
  ) || broken
  case $action in pair|repair) ;; *) broken ;; esac
  cat >"$work/start" <<'END'
#!/bin/sh
home=$(cd "$(dirname "$0")/.." && pwd)
export CONSENS_HOME="$home"
exec "$home/node/bin/node" "$home/app/consens-connect.mjs" "$@"
END
  chmod 700 "$work/start"
  mv "$work/start" "$home/bin/consens-connect"

  # A previous launcher may be pinned for rollback. Pair with the verified download.
  CONSENS_HOME="$home" "$home/node/bin/node" "$work/consens-connect.mjs" pair "$@"
}

say() {
  if [ -n "$german" ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi
}

stop() {
  say "$1" "$2" >&2
  exit 1
}

broken() {
  stop "Der Download war fehlerhaft. Es wurde nichts verändert. Bitte versuche es noch einmal." \
    "The download was damaged. Nothing was changed. Please try again."
}

fetch() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 2 --connect-timeout 20 -o "$2" "$1" 2>/dev/null
  else
    wget -q -O "$2" "$1"
  fi || stop "Der Download hat nicht geklappt. Prüfe die Internetverbindung und versuche es noch einmal." \
    "The download did not work. Check the internet connection and try again."
}

check() {
  if command -v sha256sum >/dev/null 2>&1; then found=$(sha256sum "$1"); else found=$(shasum -a 256 "$1"); fi
  [ "${found%% *}" = "$2" ] || broken
}

value() {
  sed -n "s/.*\"$1\": *\"\([^\"]*\)\".*/\1/p" "$work/manifest.json" | head -n 1
}

main "$@"
