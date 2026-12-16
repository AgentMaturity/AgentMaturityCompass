package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"crypto/sha512"
	"encoding/base64"
	"os"
	"path/filepath"
	"testing"
)

func archive(t *testing.T, name string, kind byte, manifest string) []byte {
	t.Helper()
	var output bytes.Buffer
	g := gzip.NewWriter(&output)
	tr := tar.NewWriter(g)
	for _, f := range []string{"package/package.json", name} {
		data := []byte(manifest)
		h := &tar.Header{Name: f, Size: int64(len(data)), Mode: 0644}
		if f == name && kind != 0 {
			h.Typeflag = kind
			h.Size = 0
			data = nil
			h.Linkname = "target"
		}
		if err := tr.WriteHeader(h); err != nil {
			t.Fatal(err)
		}
		if _, err := tr.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if tr.Close() != nil || g.Close() != nil {
		t.Fatal("archive")
	}
	return output.Bytes()
}

func TestProductRequiresDesktopProtocol(t *testing.T) {
	for _, tc := range []struct {
		name   string
		marker string
		ok     bool
	}{
		{"previous build with the same version", "", false},
		{"different launcher", `,"amcDesktopProtocol":"amc-studio-desktop/2"`, false},
		{"current launcher", `,"amcDesktopProtocol":"amc-studio-desktop/1"`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			manifest := `{"name":"agent-maturity-compass","version":"1.2.0"` + tc.marker + "}"
			data := archive(t, "package/dist/studio/studioSupervisor.js", 0, manifest)
			path := filepath.Join(t.TempDir(), "product.tgz")
			if err := os.WriteFile(path, data, 0600); err != nil {
				t.Fatal(err)
			}
			hash := sha512.Sum512(data)
			c := component{Name: product, Location: product, Version: "1.2.0", Integrity: "sha512-" + base64.StdEncoding.EncodeToString(hash[:]), File: path}
			var buffer bytes.Buffer
			out := zip.NewWriter(&buffer)
			if err := writePackage(out, c); (err == nil) != tc.ok {
				t.Fatalf("accepted %v: %v", err == nil, err)
			}
			if err := out.Close(); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestVerifiedPackage(t *testing.T) {
	for _, tc := range []struct {
		name string
		code byte
		ok   bool
	}{
		{"package/index.js", 0, true}, {"package/.npmrc", 0, false}, {"package/file.key", 0, false},
		{"package/.env.local", 0, false}, {"package/profile.sqlite", 0, false},
		{"package/native.node", 0, false}, {"package/lib/../file", 0, false}, {"outside", 0, false},
		{"package/node.exe", 0, false}, {"package/sub/x.dll", 0, false}, {"package/m", tar.TypeSymlink, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data := archive(t, tc.name, tc.code, `{"name":"example","version":"1.0.0"}`)
			path := filepath.Join(t.TempDir(), "component.tgz")
			if err := os.WriteFile(path, data, 0600); err != nil {
				t.Fatal(err)
			}
			hash := sha512.Sum512(data)
			c := component{Name: "example", Location: "example", Version: "1.0.0", Integrity: "sha512-" + base64.StdEncoding.EncodeToString(hash[:]), File: path}
			var buffer bytes.Buffer
			out := zip.NewWriter(&buffer)
			if err := writePackage(out, c); (err == nil) != tc.ok {
				t.Errorf("%v %v", tc.name, err)
			}
			c.Integrity = "sha512-NO"
			if err := writePackage(out, c); err == nil {
				t.Fatal("tampered component")
			}
		})
	}
}

func TestValidComponentPaths(t *testing.T) {
	for input, want := range map[string]string{
		"node_modules/foo": "foo", "../../p/node_modules/@foo/x/node_modules/dep": "@foo/x/node_modules/dep",
		"node_modules/A_B": "A_B", "no_modules/a": "", "node_modules/../x": "", "node_modules/a/package.json": "",
		"node_modules/x/node_modules/../../foo": "", "node_modules/a\\\\b": "",
	} {
		if result := componentPath(input); result != want {
			t.Errorf("%s gave %s", input, result)
		}
	}
}

// Exercise production inputs only when the developer requests a full release rehearsal.
// The normal test does not package anything or access the npm cache.
func TestRehearsePackage(t *testing.T) {
	if os.Getenv("AMC_TEST_WINDOWS_PACKAGE") != "1" {
		t.Skip("opt in with a clean installed consumer and pinned distributions")
	}
	t.Chdir("..")
	if err := build(); err != nil {
		t.Fatal(err)
	}
	out := os.Getenv("AMC_DESKTOP_PACKAGE_OUT")
	sums, err := os.ReadFile(filepath.Join(out, "SHA256SUMS.txt"))
	if err != nil {
		t.Fatal(err)
	}
	var want string
	for _, arch := range []string{"x64", "arm64"} {
		name := "AMC Preview Windows " + arch + ".exe"
		data, err := os.ReadFile(filepath.Join(out, name))
		if err != nil {
			t.Fatal(err)
		}
		if checkPE(data, builds[arch].Machine) != nil {
			t.Error("wrong architecture")
		}
		want += digest(data) + "  " + name + "\n"
	}
	if string(sums) != want {
		t.Fatal("incorrect release hashes")
	}
}

func TestRuntimeSourcePins(t *testing.T) {
	fake := []byte("not a Windows binary")
	var b bytes.Buffer
	out := zip.NewWriter(&b)
	if member(out, "runtime/bin/node.exe", bytes.NewReader(fake), digest(fake), builds["x64"].Machine) == nil ||
		member(out, "LICENSE", bytes.NewReader(fake), nodeLicenseHash, 0) == nil {
		t.Fatal("invalid payload accepted")
	}
	dir := t.TempDir()
	for arch, build := range builds {
		if err := os.WriteFile(filepath.Join(dir, "node-v"+nodeVersion+"-win-"+arch+".zip"), fake, 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "better-sqlite3-v"+sqliteVersion+"-node-v127-win32-"+arch+".tar.gz"), fake, 0600); err != nil {
			t.Fatal(err)
		}
		if addNode(out, dir, arch, build) == nil || addSQLite(out, dir, arch, build) == nil {
			t.Errorf("expected locked %s packages", arch)
		}
	}
}
