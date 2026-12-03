#!/bin/sh
# Pass the directory containing compiled SendTrace.class and the four pinned JARs.
set -eu
case "${1:-}" in
  grpc) protocol=grpc; port=${2:-4317}; request_path='' ;;
  http-protobuf) protocol=http/protobuf; port=${2:-4318}; request_path='/v1/traces' ;;
  *) echo 'Choose grpc or http-protobuf.' >&2; exit 2 ;;
esac
case "$port" in ''|*[!0-9]*) echo 'Invalid port.' >&2; exit 2 ;; esac
if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then echo 'Invalid port.' >&2; exit 2; fi
lib=${OTEL_FIXTURE_LIB:?Set OTEL_FIXTURE_LIB to the local fixture build directory}
java=${JAVA_HOME:+$JAVA_HOME/bin/}java
# The agent reads exporter settings when the JVM starts. Keep ambient endpoints and headers out of that process.
exec env -i PATH="$PATH" HOME="$HOME" NO_PROXY=127.0.0.1,localhost "$java" \
  "-javaagent:$lib/javaagent.jar" -Dotel.traces.exporter=otlp -Dotel.logs.exporter=none -Dotel.metrics.exporter=none \
  -Dotel.instrumentation.common.default-enabled=false -Dotel.instrumentation.opentelemetry-api.enabled=true \
  "-Dotel.exporter.otlp.traces.protocol=$protocol" "-Dotel.exporter.otlp.traces.endpoint=http://127.0.0.1:$port$request_path" \
  -cp "$lib:$lib/otel-api.jar:$lib/otel-context.jar:$lib/otel-common.jar" SendTrace
