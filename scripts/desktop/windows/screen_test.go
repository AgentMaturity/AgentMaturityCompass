package main

import (
	"strings"
	"testing"
	"time"
)

func TestWindowShowsOnlyALiveCode(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	expires := now.Add(4*time.Minute + 21*time.Millisecond)
	ready := event{Kind: "ready", Port: studioPort, Code: strings.Repeat("a", 32), ExpiresAtMs: expires.UnixMilli()}
	s := screen{}
	if s.page(now).open {
		t.Fatal("not ready")
	}
	s.receive(ready)
	if !s.page(now).open || s.page(now).code != ready.Code {
		t.Fatal("setup")
	}
	if !s.page(expires.Add(-time.Millisecond)).open {
		t.Fatal("closed early")
	}
	expired := s.page(expires)
	if expired.code != "" || expired.open || !strings.Contains(expired.body, "again") {
		t.Fatal("expired")
	}
	s.receive(event{Kind: "claimed"})
	if s.page(now).code != "" || !s.page(now).open {
		t.Fatal("consumed")
	}
	s.close()
	if s.page(now).open || s.page(now).code != "" {
		t.Fatal("closing")
	}
}

func TestWindowExplainsFailuresWithoutDisplayingOutput(t *testing.T) {
	now := time.Now()
	for _, phase := range []string{"profile", "accounts", "recorder", "initialize", "studio", "engine", "lock", "isolate", "startup", "close", "example secret"} {
		s := screen{}
		s.receive(event{Kind: "ready", Port: studioPort})
		if !s.page(now).open || s.page(now).code != "" {
			t.Fatal("returning owner")
		}
		s.receive(event{Kind: "finished", Phase: phase})
		failure := s.page(now)
		if failure.open || failure.code != "" || !s.finished || strings.Contains(failure.body, "example secret") || failure.body == "" {
			t.Fatal(phase)
		}
	}
}

func TestLauncherDisplaysOnlyThePinnedRecorder(t *testing.T) {
	now := time.Now()
	s := screen{}
	pin := strings.Repeat("f", 64)
	s.receive(event{Kind: "ready", Code: strings.Repeat("b", 32), ExpiresAtMs: now.Add(time.Minute).UnixMilli(), Fingerprint: pin})
	if s.page(now).recorder != pin || s.page(now.Add(11*time.Minute)).recorder != "" {
		t.Fatal("missing or expired setup identity")
	}
	s.receive(event{Kind: "claimed", Fingerprint: pin})
	if s.page(now).recorder != pin || s.page(now).code != "" {
		t.Fatal("copy the pin, never the spent code")
	}
	s.receive(event{Kind: "ready", Fingerprint: "unknown"})
	if s.page(now).recorder != "" {
		t.Fatal("invalid identity")
	}
	s.receive(event{Kind: "ready", Fingerprint: pin})
	if s.page(now).recorder != pin {
		t.Fatal("signed-in identity")
	}
	s.close()
	if s.page(now).recorder != "" {
		t.Fatal("stale identity")
	}
}

func TestStartWordsFollowTheLauncher(t *testing.T) {
	now := time.Now()
	s := screen{}
	if p := s.page(now); p.title != "Starting AMC" || p.body != "Checking AMC on this computer" || p.open {
		t.Fatal("check the files before starting")
	}
	s.receive(event{Kind: "starting"})
	if p := s.page(now); p.title != "Starting AMC" || p.body != "Starting the record book" || p.open {
		t.Fatal("opening before the recorder is ready")
	}
	s.receive(event{Kind: "ready", Port: studioPort})
	if p := s.page(now); p.title != "Your workspace is ready" || !p.open {
		t.Fatal("the window can open only when ready")
	}
	for phase := range failureText {
		failed := screen{}
		failed.receive(event{Kind: "finished", Phase: phase})
		if p := failed.page(now); (p.title != "AMC is stopped" && phase != "close" && phase != "lock") || p.open || p.body == "" || strings.Contains(p.body, "Studio") {
			t.Fatal(phase)
		}
	}
}

func TestFailureNeverClaimsShutdown(t *testing.T) {
	for _, phase := range []string{"close", "lock"} {
		s := screen{}
		s.receive(event{Kind: "finished", Phase: phase})
		if s.page(time.Now()).title == "AMC is stopped" {
			t.Fatal(phase)
		}
	}
}
