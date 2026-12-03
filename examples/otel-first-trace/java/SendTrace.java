import io.opentelemetry.api.GlobalOpenTelemetry;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.StatusCode;
import java.net.URI;

/** Uses the SDK installed by the OpenTelemetry Java agent. Its shutdown hook flushes the span. */
public final class SendTrace {
    public static void main(String[] args) {
        String protocol = System.getProperty("otel.exporter.otlp.traces.protocol");
        URI endpoint = URI.create(System.getProperty("otel.exporter.otlp.traces.endpoint", ""));
        String expectedPath = "grpc".equals(protocol) ? "" : "/v1/traces";
        if (!("grpc".equals(protocol) || "http/protobuf".equals(protocol)) || !"http".equals(endpoint.getScheme())
                || !"127.0.0.1".equals(endpoint.getHost()) || endpoint.getPort() < 1 || endpoint.getPort() > 65535
                || !expectedPath.equals(endpoint.getPath()) || endpoint.getUserInfo() != null || endpoint.getQuery() != null || endpoint.getFragment() != null) {
            throw new IllegalArgumentException("Configure grpc or http/protobuf and a loopback collector endpoint.");
        }
        long since = System.currentTimeMillis();
        Span span = GlobalOpenTelemetry.getTracer("amc.java.fixture").spanBuilder("synthetic SDK fixture").startSpan();
        span.setAttribute("openinference.span.kind", "TOOL");
        span.setAttribute("gen_ai.usage.input_tokens", 0L);
        span.setStatus(StatusCode.ERROR);
        String traceId = span.getSpanContext().getTraceId();
        String spanId = span.getSpanContext().getSpanId();
        if (!span.getSpanContext().isValid()) {
            throw new IllegalStateException("The Java agent did not register a working SDK.");
        }
        span.end();
        System.out.printf("{\"transport\":\"%s\",\"since\":%d,\"traceId\":\"%s\",\"spanId\":\"%s\",\"attempts\":1}%n",
                protocol, since, traceId, spanId);
    }
}
