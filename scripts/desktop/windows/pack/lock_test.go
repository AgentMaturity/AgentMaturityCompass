package main

import (
	"crypto/sha512"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestLockedDependencies(t *testing.T) {
	type row map[string]any
	type lock map[string]row
	for name, change := range map[string]func(lock){
		"supported":       nil,
		"install script":  func(items lock) { items["node_modules/addon"]["hasInstallScript"] = true },
		"os":              func(items lock) { items["node_modules/addon"]["os"] = []string{"darwin"} },
		"cpu":             func(items lock) { items["node_modules/addon"]["cpu"] = []string{"!arm64"} },
		"registry":        func(items lock) { items["node_modules/addon"]["resolved"] = "https://registry.npmjs.org.invalid/addon" },
		"sqlite":          func(items lock) { items["node_modules/better-sqlite3"]["version"] = "1.0.0" },
		"missing sqlite":  func(items lock) { delete(items, "node_modules/better-sqlite3") },
		"missing product": func(items lock) { delete(items, "node_modules/"+product) },
		"hash length":     func(items lock) { items["node_modules/addon"]["integrity"] = "sha512-Zm9v" },
		"hash algorithm": func(items lock) {
			items["node_modules/addon"]["integrity"] = items["node_modules/addon"]["integrity"].(string)[7:]
		},
		"duplicate":      func(items lock) { items["../consumer/node_modules/addon"] = items["node_modules/addon"] },
		"different case": func(items lock) { items["node_modules/ADDON"] = items["node_modules/addon"] },
		"bad location":   func(items lock) { items["node_modules/../a"] = items["node_modules/addon"] },
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			tarball := filepath.Join(dir, "amc.tgz")
			sum := sha512.Sum512([]byte("fixture"))
			items := lock{"": {}}
			for _, pkg := range []string{product, "better-sqlite3", "addon"} {
				v := "1.2.0"
				if pkg == "better-sqlite3" {
					v = sqliteVersion
				}
				items["node_modules/"+pkg] = row{"version": v, "resolved": "https://registry.npmjs.org/" + pkg,
					"integrity": "sha512-" + base64.StdEncoding.EncodeToString(sum[:]), "hasInstallScript": pkg != "addon"}
			}
			if change != nil {
				change(items)
			}
			data, err := json.Marshal(map[string]lock{"packages": items})
			if err != nil {
				t.Fatal(err)
			}
			if err = os.WriteFile(filepath.Join(dir, "package-lock.json"), data, 0600); err != nil {
				t.Fatal(err)
			}
			got, err := readComponents(dir, tarball)
			if change != nil {
				if err == nil {
					t.Error("unsafe dependency inventory accepted")
				}
			} else if err != nil || len(got) != 3 || got[1].File != tarball || got[1].Name != product {
				t.Errorf("invalid clean inventory: %v", err)
			}
		})
	}
}
