package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

var essentials = []string{"runtime/bin/node.exe", "windowsSession.mjs", "recorder.mjs", "runtime/node_modules/better-sqlite3/build/Release/better_sqlite3.node", "runtime/node_modules/agent-maturity-compass/dist/amc.js"}

func sample(t *testing.T, names ...string) ([]byte, string) {
	t.Helper()
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	for _, name := range names {
		h := &zip.FileHeader{Name: name}
		if name == "symlink" {
			h.SetMode(os.ModeSymlink | 0777)
		}
		w, err := z.CreateHeader(h)
		if err != nil {
			t.Fatal(err)
		}
		if name[len(name)-1] == '/' {
			continue
		}
		if _, err = w.Write([]byte("expected")); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes(), fmt.Sprintf("%x", sha256.Sum256(buf.Bytes()))
}

func TestChecksEveryLaunch(t *testing.T) {
	payload, digest := sample(t, essentials...)
	root := t.TempDir()
	engine, err := installEngine(root, payload, digest)
	if err != nil {
		t.Fatal(err)
	}
	same, err := installEngine(root, payload, digest)
	if err != nil || engine != same {
		t.Fatalf("verified relaunch %v", err)
	}
	node := filepath.Join(engine, "runtime", "bin", "node.exe")
	if err := os.WriteFile(node, []byte("replaced"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := installEngine(root, payload, digest); err == nil {
		t.Fatal("changed executable")
	}
	if data, err := os.ReadFile(node); err != nil || string(data) != "replaced" {
		t.Fatal("do not repair or run a changed installation")
	}
}

func TestUnexpectedEngineContents(t *testing.T) {
	payload, digest := sample(t, essentials...)
	for _, item := range []string{"extra", "missing", "link", "folder"} {
		t.Run(item, func(t *testing.T) {
			dir := t.TempDir()
			engine, err := installEngine(dir, payload, digest)
			if err != nil {
				t.Fatal(err)
			}
			script := filepath.Join(engine, "recorder.mjs")
			switch item {
			case "extra":
				err = os.WriteFile(filepath.Join(engine, "runtime/bin/extra.dll"), nil, 0600)
			case "folder":
				err = os.Mkdir(filepath.Join(engine, "node_modules"), 0700)
			case "missing":
				err = os.Rename(script, filepath.Join(dir, "original"))
			case "link":
				if err = os.Rename(script, filepath.Join(dir, "original")); err == nil {
					err = os.Symlink(filepath.Join(dir, "original"), script)
					if err != nil && os.PathSeparator == '\\' {
						t.Skip("no symlink privilege")
					}
				}
			}
			if err != nil {
				t.Fatal(err)
			}
			if _, err := installEngine(dir, payload, digest); err == nil {
				t.Fatal("unchecked engine")
			}
		})
	}
}

func TestRefusesBadPayloadBeforeExtraction(t *testing.T) {
	for i, bad := range []string{"..", "../bad", "nested/../bad", "/bad", "\\bad", "a\\b", "c:bad", "file:config", "nul.txt", "AUX", "aux .txt", "conin$", "com1", "lpt9", "a. ", ".//", "symlink", "RECORDER.mjs", "recorder.mjs", "recorder.mjs/foo", "trailing/", "bad*", "line\nname"} {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			payload, digest := sample(t, append(essentials, bad)...)
			dir := t.TempDir()
			if _, err := installEngine(dir, payload, digest); err == nil {
				t.Errorf("untrusted name %q", bad)
			}
			if files, err := os.ReadDir(dir); err != nil || len(files) != 0 {
				t.Errorf("extracted %q", bad)
			}
		})
	}
	payload, digest := sample(t, "lonely")
	if _, err := installEngine(t.TempDir(), payload, digest); err == nil {
		t.Fatal("missing node")
	}
	payload, digest = sample(t, essentials...)
	payload[0] ^= 0x10
	if _, err := installEngine(t.TempDir(), payload, digest); err == nil {
		t.Fatal("changed bytes")
	}
}

func TestPackagedEngine(t *testing.T) {
	archive := os.Getenv("AMC_TEST_WINDOWS_PAYLOAD")
	if archive == "" {
		t.Skip("optional real package")
	}
	body, err := os.ReadFile(archive)
	if err != nil {
		t.Fatal(err)
	}
	path, err := installEngine(t.TempDir(), body, os.Getenv("AMC_TEST_WINDOWS_HASH"))
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range append([]string{"runtime/GO-WEBVIEW2-LICENSE", "runtime/GO-WEBVIEW2-LOADER-LICENSE"}, essentials...) {
		data, err := os.ReadFile(filepath.Join(path, name))
		if err != nil || len(data) < 128 {
			t.Errorf("unexpected component %q", name)
		}
	}
}
