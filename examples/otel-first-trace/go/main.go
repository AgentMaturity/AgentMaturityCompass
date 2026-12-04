// Command trace-fixture exports the same finished SDK span twice to a loopback collector.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"time"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracegrpc"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
)

type selectors struct {
	Transport string `json:"transport"`
	Since     int64  `json:"since"`
	TraceID   string `json:"traceId"`
	SpanID    string `json:"spanId"`
	Attempts  int    `json:"attempts"`
}

func run(transport string, port int) (err error) {
	if transport != "grpc" && transport != "http-protobuf" {
		return errors.New("choose grpc or http-protobuf")
	}
	if port == 0 {
		port = 4317
		if transport == "http-protobuf" {
			port = 4318
		}
	}
	if port < 1 || port > 65535 {
		return errors.New("invalid loopback port")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	endpoint := fmt.Sprintf("127.0.0.1:%d", port)
	var exporter sdktrace.SpanExporter
	if transport == "grpc" {
		exporter, err = otlptracegrpc.New(ctx, otlptracegrpc.WithEndpoint(endpoint), otlptracegrpc.WithInsecure(), otlptracegrpc.WithHeaders(nil))
	} else {
		client := &http.Client{
			Timeout:       10 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}
		exporter, err = otlptracehttp.New(ctx, otlptracehttp.WithEndpoint(endpoint), otlptracehttp.WithInsecure(),
			otlptracehttp.WithURLPath("/v1/traces"), otlptracehttp.WithHeaders(nil), otlptracehttp.WithHTTPClient(client))
	}
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, exporter.Shutdown(ctx)) }()
	recorder := tracetest.NewSpanRecorder()
	provider := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(recorder))
	defer func() { err = errors.Join(err, provider.Shutdown(ctx)) }()
	since := time.Now().UnixMilli()
	_, span := provider.Tracer("amc.go.fixture").Start(ctx, "synthetic SDK fixture")
	span.SetAttributes(attribute.String("openinference.span.kind", "TOOL"), attribute.Int64("gen_ai.usage.input_tokens", 0))
	span.SetStatus(codes.Error, "")
	identity := span.SpanContext()
	span.End()
	finished := recorder.Ended()
	if len(finished) != 1 {
		return errors.New("expected one finished SDK span")
	}
	for attempt := 0; attempt < 2; attempt++ {
		if err := exporter.ExportSpans(ctx, finished); err != nil {
			return err
		}
	}
	return json.NewEncoder(os.Stdout).Encode(selectors{transport, since, identity.TraceID().String(), identity.SpanID().String(), 2})
}

func main() {
	transport := flag.String("transport", "grpc", "grpc or http-protobuf")
	port := flag.Int("port", 0, "loopback collector port (zero chooses the protocol default)")
	flag.Parse()
	if err := run(*transport, *port); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
