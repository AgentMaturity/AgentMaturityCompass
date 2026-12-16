package main

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSessionSubprocess(t *testing.T) {
	mode := os.Getenv("AMC_DUMMY_JOB")
	if mode == "" {
		return
	}
	input := json.NewDecoder(os.Stdin)
	var start credentials
	if input.Decode(&start) != nil || start.Vault == "" || !start.Setup {
		os.Exit(2)
	}
	if mode == "early" {
		printlnFrame(event{Kind: "ready", Port: 33232})
		os.Exit(2)
	}
	if mode == "bad" {
		os.Stdout.WriteString("AMC_UI not-json\n")
		os.Exit(2)
	}
	if mode == "error" {
		printlnFrame(event{Kind: "failure", Phase: "recorder"})
		os.Exit(1)
	}
	if mode == "timeout" {
		time.Sleep(time.Minute)
		os.Exit(1)
	}
	os.Stdout.WriteString("ordinary output\n")
	printlnFrame(event{Kind: "recorder", Fingerprint: strings.Repeat("2", 64)})
	var accept authorization
	if input.Decode(&accept) != nil || accept.Kind != "accept" || accept.Owned == "" {
		os.Exit(2)
	}
	if mode == "wrong-port" {
		printlnFrame(event{Kind: "ready", Port: 22, Code: strings.Repeat("a", 32)})
		os.Exit(2)
	}
	if mode == "no-code" {
		printlnFrame(event{Kind: "ready", Port: 33232})
		os.Exit(2)
	}
	if mode == "duplicate" {
		printlnFrame(event{Kind: "recorder", Fingerprint: strings.Repeat("2", 64)})
		os.Exit(2)
	}
	deadline := time.Now().Add(7 * time.Minute).UnixMilli()
	if mode == "no-deadline" {
		deadline = 0
	}
	printlnFrame(event{Kind: "ready", Port: 33232, Code: strings.Repeat("a", 32), ExpiresAtMs: deadline})
	if mode == "crash" {
		os.Exit(1)
	}
	printlnFrame(event{Kind: "claimed"})
	if mode == "claim-twice" {
		printlnFrame(event{Kind: "claimed"})
		os.Exit(1)
	}
	_, _ = bufio.NewReader(os.Stdin).ReadByte()
	if mode == "hung-after-eof" {
		_ = os.Stdout.Close()
		time.Sleep(8 * time.Second)
	}
	os.Exit(0)
}

func printlnFrame(e event) {
	data, _ := json.Marshal(e)
	os.Stdout.WriteString("AMC_UI " + string(data) + "\n")
}

func TestSession(t *testing.T) {
	tests := []struct {
		mode string
		fail string
	}{
		{"normal", ""}, {"early", "studio"}, {"bad", "studio"}, {"error", "recorder"}, {"timeout", "startup"},
		{"hung-after-eof", "close"},
		{"wrong-port", "studio"}, {"no-code", "studio"}, {"no-deadline", "studio"}, {"duplicate", "studio"}, {"crash", "studio"}, {"claim-twice", "studio"}, {"restrict", "isolate"},
	}
	for _, tc := range tests {
		t.Run(tc.mode, func(t *testing.T) {
			dir := t.TempDir()
			p, err := loadProfile(dir, mockAccount("alice"))
			if err != nil {
				t.Fatal(err)
			}
			if err := os.Mkdir(filepath.Join(dir, "workspace", ".amc"), 0700); err != nil {
				t.Fatal(err)
			}
			cmd := exec.Command(os.Args[0], "-test.run=^TestSessionSubprocess$")
			cmd.Env = append(os.Environ(), "AMC_DUMMY_JOB="+tc.mode, "GORACE=atexit_sleep_ms=0")
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			attach := func(proc *os.Process) error {
				if tc.mode == "restrict" {
					return os.ErrPermission
				}
				return nil
			}
			seen := ""
			notify := func(f event) {
				seen += f.Kind
				if f.Kind == "ready" && (f.ExpiresAtMs == 0 || tc.mode == "no-deadline") {
					t.Error("missing or invented deadline")
				}
				if f.Kind == "ready" && f.Fingerprint != strings.Repeat("2", 64) {
					t.Error("missing the verified recorder identity")
				}
				if f.Kind == "claimed" && (tc.mode == "normal" || tc.mode == "hung-after-eof") {
					cancel()
				}
			}
			timeout := time.Duration(5) * time.Second
			if tc.mode == "timeout" {
				timeout = 100 * time.Millisecond
			}
			phase := serveSession(ctx, cmd, p, attach, notify, timeout)
			if phase != tc.fail {
				t.Errorf("got %s want %s", phase, tc.fail)
			}
			if tc.mode == "normal" && (seen != "readyclaimed" || len(p.Pin) != 64) {
				t.Fatal("handshake")
			}
			if tc.mode == "restrict" && p.Pin != "" {
				t.Fatal("handshake before isolation")
			}
		})
	}
}
