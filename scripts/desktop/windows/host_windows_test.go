package main

import (
	"bytes"
	"crypto/rand"
	"golang.org/x/sys/windows"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unsafe"
)

func TestProtectedWindowsProfile(t *testing.T) {
	p := windowsAccount{}
	input := make([]byte, 96)
	if _, err := rand.Read(input); err != nil {
		t.Fatal(err)
	}
	sealed, err := p.protect(input)
	if err != nil || bytes.Contains(sealed, input) {
		t.Fatal("DPAPI protection failed")
	}
	copy, err := p.unprotect(sealed)
	if err != nil || !bytes.Equal(copy, input) {
		t.Fatal("DPAPI restore failed")
	}
	sealed[len(sealed)-1] ^= 1
	if _, err = p.unprotect(sealed); err == nil {
		t.Fatal("modified DPAPI data")
	}
	testRoot := t.TempDir()
	folder := filepath.Join(testRoot, "AMC Preview ü")
	if err = privateFolder(folder); err != nil {
		t.Fatal(err)
	}
	if err = privateFolder(folder); err != nil {
		t.Fatal(err)
	}
	lock, err := lockProfile(folder)
	if err != nil {
		t.Fatal(err)
	}
	if duplicate, err := lockProfile(folder); err == nil {
		duplicate.Close()
		t.Fatal("multiple open")
	}
	first, err := loadProfile(folder, p)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Mkdir(filepath.Join(folder, "workspace", ".amc"), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err = first.accept(strings.Repeat("4", 64)); err != nil {
		t.Fatal(err)
	}
	if err = lock.Close(); err != nil {
		t.Fatal(err)
	}
	again, err := lockProfile(folder)
	if err != nil {
		t.Fatal(err)
	}
	defer again.Close()
	restored, err := loadProfile(folder, p)
	if err != nil || restored.Pin != first.Pin || restored.Vault != first.Vault {
		t.Fatal("Windows profile restart failed")
	}
}

func TestWindowsEnvironmentAndJob(t *testing.T) {
	t.Setenv("AMC_VAULT_PASSPHRASE", "dummy")
	t.Setenv("OPENAI_API_KEY", "dummy")
	t.Setenv("NODE_OPTIONS", "dummy")
	env, err := childEnvironment(t.TempDir(), t.TempDir())
	if err != nil || strings.Contains(strings.Join(env, "\n"), "dummy") {
		t.Fatal("launcher inherited secrets or Node flags")
	}
	job, err := sessionJob()
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(job)
	var limit windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	if err := windows.QueryInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limit)), uint32(unsafe.Sizeof(limit)), nil); err != nil || limit.BasicLimitInformation.LimitFlags&windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE == 0 {
		t.Fatal("job must contain Studio and children")
	}
}
