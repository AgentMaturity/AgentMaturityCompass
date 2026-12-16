// Assemble production modules from the exact npm tarballs in a clean installed consumer's cache.
// Never walk the development checkout or package binaries selected by the build host's OS.
package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/AgentMaturity/AgentMaturityCompass/scripts/desktop/windows/internal/winpath"
)

const product = "agent-maturity-compass"

type component struct {
	Name      string `json:"name"`
	Location  string `json:"location"`
	Version   string `json:"version"`
	Integrity string `json:"integrity"`
	License   string `json:"license,omitempty"`
	File      string `json:"-"`
}

var npmName = regexp.MustCompile(`^(@[A-Za-z0-9._-]+/)?[A-Za-z0-9_-][A-Za-z0-9._-]*$`)
var privateFile = regexp.MustCompile(`(?i)(^|/)(\.env(\..*)?|\.amc|\.npmrc|[^/]+\.(node|exe|dll|so|dylib|sqlite|pem|p12|key|amcvault|log))($|/)`)

// npm sometimes records the full relative path of a consumer outside the repo.
// Only the validated module suffix becomes an archive name. No lockfile key becomes a disk path.
func componentPath(key string) string {
	_, name, found := strings.Cut("/"+key, "/node_modules/")
	if !found || !winpath.Portable(name) {
		return ""
	}
	for _, id := range strings.Split(name, "/node_modules/") {
		if !npmName.MatchString(id) {
			return ""
		}
	}
	return name
}

func readComponents(consumer, tarball string) ([]component, error) {
	var lock struct {
		Packages map[string]struct {
			component
			Resolved         string
			HasInstallScript bool
			OS, CPU          []string
		}
	}
	raw, err := os.ReadFile(filepath.Join(consumer, "package-lock.json"))
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal(raw, &lock); err != nil {
		return nil, err
	}
	names := winpath.New()
	modules := make(map[string]bool)
	var inventory []component
	for key, row := range lock.Packages {
		if key == "" {
			continue
		}
		location := componentPath(key)
		// Every package owns one manifest. Validate that path and all of its
		// parents before opening any tarball, including the product's.
		if location == "" || !names.AddFile(location+"/package.json") || row.Version == "" || len(row.OS)+len(row.CPU) > 0 {
			return nil, errors.New("unexpected locked runtime dependency")
		}
		modules[location] = true
		name := strings.Split(location, "/node_modules/")
		c := row.component
		c.Name, c.Location = name[len(name)-1], location
		if row.HasInstallScript && location != product && location != "better-sqlite3" {
			return nil, fmt.Errorf("review install lifecycle for %s", location)
		}
		if location == "better-sqlite3" && c.Version != sqliteVersion {
			return nil, errors.New("wrong SQLite version")
		}
		sumText, sha := strings.CutPrefix(c.Integrity, "sha512-")
		hash, err := base64.StdEncoding.DecodeString(sumText)
		if !sha || err != nil || len(hash) != sha512.Size || base64.StdEncoding.EncodeToString(hash) != sumText {
			return nil, errors.New("expected locked SHA-512")
		}
		if location == product {
			c.File = tarball
		} else {
			if !strings.HasPrefix(row.Resolved, "https://registry.npmjs.org/") {
				return nil, fmt.Errorf("unexpected package registry for %s", location)
			}
			sum := hex.EncodeToString(hash)
			c.File = filepath.Join(consumer, "..", "home", ".npm", "_cacache", "content-v2", "sha512", sum[:2], sum[2:4], sum[4:])
		}
		inventory = append(inventory, c)
	}
	if !modules[product] || !modules["better-sqlite3"] {
		return nil, errors.New("missing installed AMC or SQLite")
	}
	sort.Slice(inventory, func(i, j int) bool { return inventory[i].Location < inventory[j].Location })
	return inventory, nil
}

func add(out *zip.Writer, name string, data io.Reader) error {
	entry, err := out.Create(name)
	if err != nil {
		return err
	}
	_, err = io.Copy(entry, data)
	return err
}

func writePackage(out *zip.Writer, c component) error {
	data, err := os.ReadFile(c.File)
	if err != nil {
		return err
	}
	hash := sha512.Sum512(data)
	if "sha512-"+base64.StdEncoding.EncodeToString(hash[:]) != c.Integrity {
		return fmt.Errorf("different bytes for %s", c.Name)
	}
	g, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return err
	}
	defer g.Close()
	reader := tar.NewReader(g)
	checked := false
	var total int64
	for {
		h, err := reader.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		if h.Typeflag == tar.TypeDir {
			continue
		}
		name, ok := strings.CutPrefix(h.Name, "package/")
		total += h.Size
		if !ok || !winpath.Portable(name) ||
			privateFile.MatchString(name) || h.Typeflag != tar.TypeReg || total > 350<<20 || h.Size > 128<<20 {
			return fmt.Errorf("unexpected file in %s: %s", c.Name, h.Name)
		}
		file := path.Join("runtime/node_modules", c.Location, name)
		if name == "package.json" {
			manifest, err := io.ReadAll(reader)
			var meta struct {
				Name, Version   string
				DesktopProtocol string `json:"amcDesktopProtocol"`
			}
			if err != nil || json.Unmarshal(manifest, &meta) != nil || meta.Name != c.Name || meta.Version != c.Version || checked {
				return fmt.Errorf("different manifest for %s", c.Name)
			}
			// Package versions can be shared by incompatible local preview builds.
			if c.Name == product && meta.DesktopProtocol != "amc-studio-desktop/1" {
				return fmt.Errorf("AMC package does not support this desktop setup protocol")
			}
			checked = true
			if err = add(out, file, bytes.NewReader(manifest)); err != nil {
				return err
			}
		} else if err = add(out, file, reader); err != nil {
			return err
		}
	}
	if !checked {
		return fmt.Errorf("missing manifest for %s", c.Name)
	}
	return nil
}
