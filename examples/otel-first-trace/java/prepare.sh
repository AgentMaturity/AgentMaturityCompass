#!/bin/sh
# Download four versioned artifacts into a fresh directory. Return its path after verification and compilation.
set -eu
lib=$(mktemp -d "${TMPDIR:-/tmp}/amc-java-trace.XXXXXXXX")
trap 'rm -rf "$lib"' EXIT
base=https://repo.maven.apache.org/maven2/io/opentelemetry
get() {
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' "$base/$1" -o "$lib/$2"
  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum "$lib/$2")
  else
    actual=$(shasum -a 256 "$lib/$2")
  fi
  if [ "${actual%% *}" != "$3" ]; then echo "Invalid SHA-256 for $2" >&2; return 1; fi
}
get 'javaagent/opentelemetry-javaagent/2.34.0/opentelemetry-javaagent-2.34.0.jar' javaagent.jar da44154cea128257779c8a782b9651fd7c0c6aa177cd3810f9a867ac8509555d
get 'opentelemetry-api/1.68.0/opentelemetry-api-1.68.0.jar' otel-api.jar 921398d19e2723a356a4e86442daa8e7cb3d8edd84e97e44f5e34807e9b46c2a
get 'opentelemetry-context/1.68.0/opentelemetry-context-1.68.0.jar' otel-context.jar 9ca2a322fbe6736c610086e2fecec8d292daca6fd755bd5670f751bb373c2b70
get 'opentelemetry-common/1.68.0/opentelemetry-common-1.68.0.jar' otel-common.jar c69addeb5de9c96c4ca036ed6935f21c12949032d2798698d76c5931f2b4bc2a
javac=${JAVA_HOME:+$JAVA_HOME/bin/}javac
"$javac" -cp "$lib/otel-api.jar:$lib/otel-context.jar:$lib/otel-common.jar" -d "$lib" "$(dirname "$0")/SendTrace.java"
trap - EXIT
printf '%s\n' "$lib"
