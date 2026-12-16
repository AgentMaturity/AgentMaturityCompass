package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

type event struct {
	Kind        string `json:"kind"`
	Phase       string `json:"phase,omitempty"`
	Fingerprint string `json:"fingerprint,omitempty"`
	Port        int    `json:"port,omitempty"`
	Code        string `json:"code,omitempty"`
	ExpiresAtMs int64  `json:"expiresAtMs,omitempty"`
}

const studioPort = 33232

var challenge = regexp.MustCompile("^[A-Za-z0-9_-]{32}$")

func readStudio(ctx context.Context, stream io.Reader, events chan<- event) {
	defer close(events)
	scanner := bufio.NewScanner(stream)
	for scanner.Scan() {
		value, ok := strings.CutPrefix(scanner.Text(), "AMC_UI ")
		if !ok {
			continue
		}
		var e event
		if json.Unmarshal([]byte(value), &e) != nil {
			return
		}
		select {
		case events <- e:
		case <-ctx.Done():
			return
		}
	}
}

// A blocked or failed launch cannot control the shell, choose the browser address, or receive credentials before isolation.
// The app may close during first setup. Finish pinning its recorder before telling the runtime to stop.
func serveSession(ctx context.Context, cmd *exec.Cmd, p *profile, attach func(*os.Process) error, notify func(event), startup time.Duration) (phase string) {
	input, err := cmd.StdinPipe()
	if err != nil {
		return "studio"
	}
	defer input.Close()
	output, err := cmd.StdoutPipe()
	if err != nil {
		return "studio"
	}
	defer output.Close()
	if cmd.Start() != nil {
		return "studio"
	}
	// Only the channel owner signals a clean exit. On any other exit reap the child without waiting for a command reply.
	clean := false
	defer func() {
		if !clean {
			_ = cmd.Process.Kill()
		} else {
			// stdout EOF does not imply the process exited. Bound Wait as well as the protocol.
			reap := time.AfterFunc(5*time.Second, func() { _ = cmd.Process.Kill() })
			defer reap.Stop()
		}
		if err := cmd.Wait(); err != nil && phase == "" {
			phase = "close"
		}
	}()
	if attach(cmd.Process) != nil {
		return "isolate"
	}
	sender := json.NewEncoder(input)
	if sender.Encode(p.credentials) != nil {
		return "profile"
	}
	readerCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	events := make(chan event)
	go readStudio(readerCtx, output, events)
	deadline := time.NewTimer(startup)
	defer deadline.Stop()
	var stop <-chan struct{}
	accepted, ready, claimed, stopping := false, false, false, false
	for {
		select {
		case <-deadline.C:
			if stopping {
				return "close"
			}
			return "startup"
		case <-stop:
			stop = nil
			stopping = true
			_ = input.Close()
			deadline.Reset(20 * time.Second)
		case message, ok := <-events:
			if !ok {
				if stopping {
					clean = true
					return ""
				}
				return "studio"
			}
			switch message.Kind {
			case "recorder":
				if accepted {
					return "studio"
				}
				reply, err := p.accept(message.Fingerprint)
				if err != nil || sender.Encode(reply) != nil {
					return "profile"
				}
				accepted = true
			case "ready":
				if !accepted || ready || message.Port != studioPort ||
					(p.Setup && (!challenge.MatchString(message.Code) || message.ExpiresAtMs <= 0)) ||
					(!p.Setup && (message.Code != "" || message.ExpiresAtMs != 0)) {
					return "studio"
				}
				deadline.Stop()
				ready = true
				stop = ctx.Done()
				if ctx.Err() == nil {
					notify(event{Kind: "ready", Port: studioPort, Code: message.Code, ExpiresAtMs: message.ExpiresAtMs, Fingerprint: p.Pin})
				}
			case "claimed":
				if !ready || !p.Setup || claimed {
					return "studio"
				}
				claimed = true
				if !stopping {
					notify(event{Kind: "claimed", Fingerprint: p.Pin})
				}
			case "failure":
				if message.Phase == "" {
					return "studio"
				}
				return message.Phase
			default:
				return "studio"
			}
		}
	}
}
