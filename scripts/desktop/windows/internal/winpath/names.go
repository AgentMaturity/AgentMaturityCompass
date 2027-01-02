// Package winpath checks runtime paths on both the build host and the destination.
package winpath

import (
	"io/fs"
	"path"
	"regexp"
	"strings"
)

var reserved = regexp.MustCompile(`(?i)^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[1-9¹²³])$`)

// Portable reports whether name can be unpacked as a relative file on Windows.
func Portable(name string) bool {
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

// Index keeps the original spelling of files and folders while comparing case-insensitively.
type Index struct {
	seen map[string]string
	Dirs map[string]bool
}

func New() *Index {
	return &Index{seen: make(map[string]string), Dirs: map[string]bool{".": true}}
}

// AddFile registers each file once, with a consistent spelling for every parent.
// A false result invalidates the inventory and the caller must stop.
func (i *Index) AddFile(name string) bool {
	key := strings.ToLower(name)
	if !Portable(name) || i.seen[key] != "" {
		return false
	}
	i.seen[key] = name
	for parent := path.Dir(name); parent != "."; parent = path.Dir(parent) {
		key := strings.ToLower(parent)
		if previous, ok := i.seen[key]; ok && (previous != parent || !i.Dirs[parent]) {
			return false
		}
		i.Dirs[parent] = true
		i.seen[key] = parent
	}
	return true
}
