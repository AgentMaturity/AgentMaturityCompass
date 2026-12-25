package main

import (
	"context"
	"os"
	"runtime"
	"strings"
	"testing"
	"time"
)

// This opt-in test opens the actual window with dummy data. It never opens a browser or changes the clipboard.
func TestNativeWindow(t *testing.T) {
	if os.Getenv("AMC_TEST_WINDOWS_UI") != "1" {
		t.Skip("requires an interactive Windows desktop")
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	completed := make(chan bool, 1)
	if !showLauncher(t.TempDir(), func(ctx context.Context, _ string, notify func(event)) string {
		w := launcher
		pin := strings.Repeat("2", 64)
		code := strings.Repeat("a", 32)
		// Window handles were initialized before the launch goroutine started. Read controls through Win32 messages.
		length := func(handle uintptr) uintptr {
			n, _, _ := sendMessage.Call(handle, 0xe, 0, 0) // WM_GETTEXTLENGTH
			return n
		}
		waitFor := func(size uintptr) bool {
			until := time.Now().Add(8 * time.Second)
			for time.Now().Before(until) {
				if length(w.code) == size && length(w.recorder) == 64 {
					return true
				}
				time.Sleep(50 * time.Millisecond)
			}
			return false
		}
		notify(event{Kind: "ready", Port: studioPort, Fingerprint: pin, Code: code, ExpiresAtMs: time.Now().Add(10 * time.Minute).UnixMilli()})
		ok := waitFor(32)
		notify(event{Kind: "claimed", Fingerprint: pin})
		ok = waitFor(0) && ok
		user.NewProc("PostMessageW").Call(w.handle, wmClose, 0, 0)
		select {
		case <-ctx.Done():
			completed <- ok
		case <-time.After(5 * time.Second):
			completed <- false
		}
		return ""
	}) {
		t.Fatal("could not show the Windows launcher")
	}
	select {
	case ok := <-completed:
		if !ok {
			t.Fatal("check setup, recorder display and shutdown")
		}
	default:
		t.Fatal("window ended before the test completed")
	}
}
