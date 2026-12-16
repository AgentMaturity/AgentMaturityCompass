package main

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
	"unsafe"
)

// A Windows-only acceptance check. No real workspace, account, browser launch
// or provider. A successful HTTP request alone does not count as a loaded view.
func TestNativeWorkspace(t *testing.T) {
	if os.Getenv("AMC_TEST_WINDOWS_UI") != "1" {
		t.Skip("requires an interactive Windows desktop with WebView2")
	}
	if !workspaceAvailable() {
		t.Fatal("install the Evergreen WebView2 Runtime")
	}
	listener, err := net.Listen("tcp4", studioHost())
	if err != nil {
		t.Fatal(err)
	}
	assets := make(map[string][]byte)
	for _, name := range []string{"a4Sources.js", "a4Updates.js", "a4Html.js", "checkSheet.mjs"} {
		file := filepath.Join("..", "..", "..", "src", "console", "assets", name)
		if name == "checkSheet.mjs" {
			file = filepath.Join("testdata", name)
		}
		assets["/console/assets/"+name], err = os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
	}
	loaded := make(chan error, 2)
	report := func(err error) {
		select {
		case loaded <- err:
		default:
			t.Error("unexpected extra workspace result", err)
		}
	}
	server := &http.Server{ReadHeaderTimeout: 5 * time.Second, Handler: http.HandlerFunc(func(out http.ResponseWriter, r *http.Request) {
		if r.Host != studioHost() || r.Method != http.MethodGet {
			http.NotFound(out, r)
			return
		}
		if module, found := assets[r.URL.RequestURI()]; found {
			out.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			out.Header().Set("Cache-Control", "no-store")
			if _, err := out.Write(module); err != nil {
				report(fmt.Errorf("serving %s: %w", r.URL.Path, err))
			}
			return
		}
		switch r.URL.RequestURI() {
		case "/console/a4?try=1":
			if !strings.Contains(r.UserAgent(), "AMCStudio/1 AMCWindows/1") {
				t.Error("missing desktop download and link format hints")
			}
			out.Header().Set("Content-Type", "text/html; charset=utf-8")
			out.Header().Set("Cache-Control", "no-store")
			fmt.Fprint(out, `<!doctype html><title>AMC test workspace</title><h1>Test workspace</h1>
<script type="module">
try {
  const { mountSources } = await import('./assets/a4Sources.js');
  const { checkSheet } = await import('./assets/checkSheet.mjs');
  checkSheet(mountSources);
  const fresh = !localStorage.getItem('seen');
  localStorage.setItem('seen','yes');
  await fetch('/view-ready?isolated='+fresh);
} catch {
  await fetch('/sheet-failed');
}
</script>`)
		case "/sheet-failed":
			report(fmt.Errorf("native workspace could not produce a text review sheet with the source address"))
			out.WriteHeader(http.StatusNoContent)
		case "/view-ready?isolated=true", "/view-ready?isolated=false":
			if r.URL.Query().Get("isolated") == "true" {
				report(nil)
			} else {
				report(fmt.Errorf("closed view retained the prior private session"))
			}
			out.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(out, r)
		}
	})}
	go server.Serve(listener)
	defer server.Close()
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	folder := t.TempDir()
	result := make(chan error, 1)
	if !showLauncher(folder, func(ctx context.Context, _ string, notify func(event)) string {
		w := launcher
		notify(event{Kind: "ready", Fingerprint: strings.Repeat("3", 64), Port: studioPort})
		result <- exerciseWorkspace(w.handle, w.open, loaded)
		user.NewProc("PostMessageW").Call(w.handle, wmClose, 0, 0)
		select {
		case <-ctx.Done():
		case <-time.After(8 * time.Second):
		}
		return ""
	}) {
		t.Fatal("launcher did not start")
	}
	select {
	case outcome := <-result:
		if outcome != nil {
			t.Fatal(outcome)
		}
		if workspaceHandle() != 0 {
			t.Fatal("workspace survived shutdown")
		}
	default:
		t.Fatal("launcher closed before the workspace check finished")
	}
}

func workspaceHandle() uintptr {
	h, _, _ := user.NewProc("FindWindowW").Call(uintptr(unsafe.Pointer(utf16(launcherClass))), uintptr(unsafe.Pointer(utf16("AMC Preview · Workspace"))))
	var pid uint32
	if h != 0 {
		user.NewProc("GetWindowThreadProcessId").Call(h, uintptr(unsafe.Pointer(&pid)))
		if pid == uint32(os.Getpid()) {
			return h
		}
	}
	return 0
}

func waitForWindow(condition func() bool) bool {
	until := time.Now().Add(10 * time.Second)
	for time.Now().Before(until) {
		if condition() {
			return true
		}
		time.Sleep(60 * time.Millisecond)
	}
	return false
}

func exerciseWorkspace(main, open uintptr, loaded <-chan error) error {
	enabled := user.NewProc("IsWindowEnabled")
	if !waitForWindow(func() bool { ok, _, _ := enabled.Call(open); return ok != 0 }) {
		return fmt.Errorf("Open workspace did not become available")
	}
	for attempt := 1; attempt <= 2; attempt++ {
		sendMessage.Call(main, wmCommand, openID, open)
		select {
		case err := <-loaded:
			if err != nil {
				return fmt.Errorf("workspace check %d: %w", attempt, err)
			}
		case <-time.After(50 * time.Second):
			return fmt.Errorf("the workspace did not render on attempt %d", attempt)
		}
		if !waitForWindow(func() bool { return workspaceHandle() != 0 }) {
			return fmt.Errorf("missing native workspace window")
		}
		h := workspaceHandle()
		sendMessage.Call(main, wmCommand, openID, open)
		if h == 0 || workspaceHandle() != h {
			return fmt.Errorf("the existing view should receive focus")
		}
		if attempt == 1 {
			sendMessage.Call(h, wmClose, 0, 0)
			if !waitForWindow(func() bool { return workspaceHandle() == 0 }) {
				return fmt.Errorf("could not close the first view")
			}
		}
	}
	return nil
}
