package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Only a test boundary. DPAPI is exercised separately on Windows.
type mockAccount string

func (p mockAccount) protect(b []byte) ([]byte, error) {
	result := []byte(p)
	for _, v := range b {
		result = append(result, v^0x73)
	}
	return result, nil
}
func (p mockAccount) unprotect(b []byte) ([]byte, error) {
	if !bytes.HasPrefix(b, []byte(p)) {
		return nil, errors.New("wrong account")
	}
	return mockAccount("").protect(b[len(p):])
}

func TestFreshProfile(t *testing.T) {
	folder := t.TempDir()
	p := mockAccount("user A")
	first, err := loadProfile(folder, p)
	if err != nil {
		t.Fatal(err)
	}
	if !first.Setup || first.Pin != "" || len(first.Vault) != 64 {
		t.Fatal("unexpected new profile")
	}
	// Restart before Studio began initializing is safe if nothing has been written.
	next, err := loadProfile(folder, p)
	if err != nil || next.Vault != first.Vault {
		t.Fatal("passphrase changed")
	}
	workspace := filepath.Join(folder, "workspace")
	if err := os.Mkdir(filepath.Join(workspace, ".amc"), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := loadProfile(folder, p); err == nil {
		t.Fatal("cannot trust an interrupted, unpinned creation")
	}
	monitor := strings.Repeat("ab", 32)
	if _, err := first.accept("bad"); err == nil {
		t.Fatal("accepted a bad monitor")
	}
	consent, err := first.accept(monitor)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(folder, "preview.dat")
	stored, err := os.ReadFile(file)
	if err != nil || digest(stored) != consent.Digest || bytes.Contains(stored, []byte(first.Vault)) {
		t.Fatal("invalid setup record")
	}
	if _, err := loadProfile(folder, mockAccount("user B")); err == nil {
		t.Fatal("accepted wrong user")
	}
	again, err := loadProfile(folder, p)
	if err != nil || !again.Setup || again.Pin != monitor {
		t.Fatal("lost setup")
	}
	if _, err := again.accept(strings.Repeat("d", 64)); err == nil {
		t.Fatal("changed recorder")
	}
	if _, err := again.accept(monitor); err != nil {
		t.Fatal(err)
	}
	closed, err := base64.StdEncoding.DecodeString(consent.Owned)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, closed, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := again.accept(monitor); err == nil {
		t.Fatal("accepted stale launch")
	}
	owner, err := loadProfile(folder, p)
	if err != nil || owner.Setup || owner.Pin != monitor || owner.Vault != first.Vault {
		t.Fatal("lost account")
	}
	reply, err := owner.accept(monitor)
	if err != nil || reply.Owned != "" || reply.Digest != digest(closed) {
		t.Fatal("reopened enrollment")
	}
}

func TestProfileRefusesUnexpectedFiles(t *testing.T) {
	for _, name := range []string{"workspace", "home", "checkpoints", "preview.dat.next", "preview.dat"} {
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			if name == "preview.dat" {
				if err := os.WriteFile(filepath.Join(root, name), []byte("bad"), 0600); err != nil {
					t.Fatal(err)
				}
			} else if err := os.Mkdir(filepath.Join(root, name), 0700); err != nil {
				t.Fatal(err)
			}
			if _, err := loadProfile(root, mockAccount("account")); err == nil {
				t.Fatal("unexpected first launch")
			}
		})
	}
}

func TestProfileReadsOnlyAnIntactWorkspace(t *testing.T) {
	for _, name := range []string{"preview.dat", "workspace", "workspace/.amc"} {
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			p := mockAccount("account")
			first, err := loadProfile(root, p)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.Mkdir(filepath.Join(root, "workspace/.amc"), 0700); err != nil {
				t.Fatal(err)
			}
			if _, err := first.accept(strings.Repeat("d", 64)); err != nil {
				t.Fatal(err)
			}
			if err := os.Rename(filepath.Join(root, name), filepath.Join(root, "preserved")); err != nil {
				t.Fatal(err)
			}
			if _, err := loadProfile(root, p); err == nil {
				t.Fatal("missing file")
			}
		})
	}
}
