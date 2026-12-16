package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

var errEngine = errors.New("unverified AMC runtime")
var reserved = regexp.MustCompile(`(?i)^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[1-9¹²³])$`)

func digest(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }

// Also validate Windows names on the cross-build host, before a single file is written.
func portable(name string) bool {
	if !fs.ValidPath(name) || name == "." || strings.ContainsAny(name, `\:*?"<>|`) || strings.IndexFunc(name, func(r rune) bool { return r < 32 }) >= 0 {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		stem, _, _ := strings.Cut(part, ".")
		if strings.TrimRight(part, ". ") != part || reserved.MatchString(strings.TrimRight(stem, " ")) {
			return false
		}
	}
	return true
}

type archiveIndex struct {
	files map[string]*zip.File
	dirs  map[string]bool
}

func indexArchive(body []byte, expected string) (*archiveIndex, error) {
	if digest(body) != expected {
		return nil, errEngine
	}
	z, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		return nil, err
	}
	idx := &archiveIndex{map[string]*zip.File{}, map[string]bool{".": true}}
	// Case-fold all names, even on systems with case-sensitive directories.
	seen := map[string]string{}
	for _, file := range z.File {
		name := file.Name
		if !file.Mode().IsRegular() || file.UncompressedSize64 > 160<<20 || !portable(name) {
			return nil, errEngine
		}
		if _, ok := seen[strings.ToLower(name)]; ok {
			return nil, errEngine
		}
		idx.files[name] = file
		seen[strings.ToLower(name)] = name
		for parent := path.Dir(name); parent != "."; parent = path.Dir(parent) {
			key := strings.ToLower(parent)
			if previous, ok := seen[key]; ok && (previous != parent || !idx.dirs[parent]) {
				return nil, errEngine
			}
			idx.dirs[parent] = true
			seen[key] = parent
		}
	}
	for _, name := range []string{"runtime/bin/node.exe", "recorder.mjs", "windowsSession.mjs",
		"runtime/node_modules/better-sqlite3/build/Release/better_sqlite3.node", "runtime/node_modules/agent-maturity-compass/dist/amc.js"} {
		if idx.files[name] == nil {
			return nil, errEngine
		}
	}
	return idx, nil
}

func copyEntry(root *os.Root, name string, file *zip.File) error {
	entry, err := file.Open()
	if err != nil {
		return err
	}
	defer entry.Close()
	out, err := root.OpenFile(filepath.FromSlash(name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	if _, err = io.Copy(out, entry); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

func (idx *archiveIndex) extract(folder string) error {
	root, err := os.OpenRoot(folder)
	if err != nil {
		return err
	}
	defer root.Close()
	for name := range idx.dirs {
		if name == "." {
			continue
		}
		if err := root.MkdirAll(filepath.FromSlash(name), 0700); err != nil {
			return err
		}
	}
	for name, file := range idx.files {
		if err := copyEntry(root, name, file); err != nil {
			return err
		}
	}
	return nil
}

func hashStream(reader io.ReadCloser) ([]byte, error) {
	defer reader.Close()
	h := sha256.New()
	if _, err := io.Copy(h, reader); err != nil {
		return nil, err
	}
	return h.Sum(nil), nil
}

// Verify every path and every byte on each launch. Never run a drop-in DLL, linked file, or a partial extraction.
func (idx *archiveIndex) verify(folder string) error {
	root, err := os.OpenRoot(folder)
	if err != nil {
		return err
	}
	defer root.Close()
	count := 0
	err = fs.WalkDir(root.FS(), ".", func(name string, d fs.DirEntry, visitErr error) error {
		if visitErr != nil {
			return visitErr
		}
		if d.IsDir() && idx.dirs[name] {
			return nil
		}
		file := idx.files[name]
		if file == nil || !d.Type().IsRegular() {
			return errEngine
		}
		info, err := d.Info()
		if err != nil || !info.Mode().IsRegular() || info.Size() != int64(file.UncompressedSize64) {
			return errEngine
		}
		entry, err := file.Open()
		if err != nil {
			return err
		}
		expected, err := hashStream(entry)
		if err != nil {
			return err
		}
		installed, err := root.Open(filepath.FromSlash(name))
		if err != nil {
			return err
		}
		actual, err := hashStream(installed)
		if err != nil || !bytes.Equal(actual, expected) {
			return errEngine
		}
		count++
		return nil
	})
	if err != nil || count != len(idx.files) {
		return errEngine
	}
	return nil
}

func installEngine(profile string, body []byte, expected string) (string, error) {
	idx, err := indexArchive(body, expected)
	if err != nil {
		return "", err
	}
	folder := filepath.Join(profile, "engine-"+expected[:24])
	info, err := os.Lstat(folder)
	if os.IsNotExist(err) {
		stage, err := os.MkdirTemp(profile, "install-")
		if err != nil {
			return "", err
		}
		if err = idx.extract(stage); err != nil {
			return "", err
		}
		if err = os.Rename(stage, folder); err != nil {
			return "", err
		}
	} else if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return "", errEngine
	}
	if err = idx.verify(folder); err != nil {
		return "", err
	}
	return folder, nil
}
