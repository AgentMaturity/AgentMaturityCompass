//go:build windows

package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"debug/pe"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Test the actual Windows runtime with a fresh, private account. The launcher has no test switch.
// Set both package variables from the trusted build and run one architecture at a time on a native host.
func TestNativeStudioRestart(t *testing.T) {
	archive := os.Getenv("AMC_TEST_WINDOWS_PAYLOAD")
	if archive == "" {
		t.Skip("supply a verified Windows runtime ZIP")
	}
	body, err := os.ReadFile(archive)
	if err != nil {
		t.Fatal(err)
	}
	folder := filepath.Join(t.TempDir(), "AMC Preview ü")
	if err = privateFolder(folder); err != nil {
		t.Fatal(err)
	}
	lock, err := lockProfile(folder)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	engine, err := installEngine(folder, body, os.Getenv("AMC_TEST_WINDOWS_HASH"))
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]uint16{"amd64": pe.IMAGE_FILE_MACHINE_AMD64, "arm64": pe.IMAGE_FILE_MACHINE_ARM64}[runtime.GOARCH]
	for _, name := range []string{"bin/node.exe", "node_modules/better-sqlite3/build/Release/better_sqlite3.node"} {
		file, err := pe.Open(filepath.Join(engine, "runtime", name))
		if err != nil {
			t.Fatal(err)
		}
		_ = file.Close()
		if want == 0 || file.Machine != want {
			t.Fatal("package architecture differs from native test host")
		}
	}
	const origin = "http://127.0.0.1:33232"
	client := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 20 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	var secret [32]byte
	if _, err = rand.Read(secret[:]); err != nil {
		t.Fatal(err)
	}
	claim := func(code string, expected int) {
		data, err := json.Marshal(map[string]string{"username": "native-owner", "password": hex.EncodeToString(secret[:]), "code": code})
		if err != nil {
			t.Error("request format")
			return
		}
		req, err := http.NewRequest(http.MethodPost, origin+"/auth/first-owner", bytes.NewReader(data))
		if err != nil {
			t.Error("request setup")
			return
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", origin)
		res, err := client.Do(req)
		if err != nil {
			t.Error("local account request failed")
			return
		}
		defer res.Body.Close()
		if res.StatusCode != expected {
			t.Errorf("account response %d, expected %d", res.StatusCode, expected)
		}
	}
	launch := func(wantFailure string, onReady func(string)) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
		defer cancel()
		ready := false
		phase := launchStudio(ctx, engine, folder, func(e event) {
			if e.Kind != "ready" {
				return
			}
			ready = true
			defer cancel()
			if onReady == nil {
				t.Error("setup opened with invalid profile")
				return
			}
			expected := "terminal-code"
			if e.Code == "" {
				expected = "closed"
			}
			status, err := client.Get(origin + "/auth/first-owner")
			if err != nil {
				t.Error("no account setup status")
				return
			}
			defer status.Body.Close()
			var state struct{ Setup string }
			if status.StatusCode != 200 || json.NewDecoder(io.LimitReader(status.Body, 1024)).Decode(&state) != nil || state.Setup != expected {
				t.Error("unexpected first-owner mode")
				return
			}
			res, err := client.Get(origin + "/console/a4?try=1")
			if err != nil {
				t.Error("no response from Studio")
				return
			}
			defer res.Body.Close()
			data, err := io.ReadAll(io.LimitReader(res.Body, 2<<20))
			if err != nil || res.StatusCode != 200 || len(data) == 0 || !strings.Contains(res.Header.Get("Content-Type"), "text/html") {
				t.Errorf("start page returned %d", res.StatusCode)
				return
			}
			onReady(e.Code)
		})
		if phase != wantFailure || ready != (onReady != nil) || t.Failed() {
			t.Fatalf("Studio stopped in phase %q, ready=%v", phase, ready)
		}
	}
	var oldCode string
	launch("", func(code string) { oldCode = code })
	launch("", func(code string) {
		if !challenge.MatchString(oldCode) || code == oldCode {
			t.Error("setup code did not rotate")
			return
		}
		claim(oldCode, 403)
		claim(code, 201)
		claim(code, 403)
	})
	p, err := loadProfile(folder, windowsAccount{})
	if err != nil || p.Setup || !fingerprint.MatchString(p.Pin) {
		t.Fatal("missing permanent recorder or enrollment lock")
	}
	launch("", func(code string) {
		if code != "" {
			t.Error("issued another setup code")
		}
		claim(oldCode, 403)
	})
	original := p.credentials
	other := p.credentials
	other.Pin = strings.Repeat("1", 64)
	if err := p.save(other); err != nil {
		t.Fatal(err)
	}
	launch("recorder", nil)
	if err := p.save(original); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(folder, "workspace", ".amc", "users.yaml")
	if err := os.Rename(path, path+".aside"); err != nil {
		t.Fatal(err)
	}
	launch("accounts", nil)
}
