package main

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
)

type protector interface {
	protect([]byte) ([]byte, error)
	unprotect([]byte) ([]byte, error)
}

type credentials struct {
	Vault string `json:"vault"`
	Pin   string `json:"pin"`
	Setup bool   `json:"setup"`
}

type record struct {
	Version int `json:"version"`
	credentials
}

type profile struct {
	credentials
	account    protector
	sealedHash string
	file       string
}

type authorization struct {
	Kind   string `json:"kind"`
	Digest string `json:"digest"`
	Owned  string `json:"owned"`
}

var errProfile = errors.New("cannot open the protected AMC profile")
var fingerprint = regexp.MustCompile("^[0-9a-f]{64}$")

func isDir(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.IsDir() && info.Mode()&os.ModeSymlink == 0
}

func absent(path string) bool {
	_, err := os.Lstat(path)
	return os.IsNotExist(err)
}

func readSealed(path string) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() < 64 || info.Size() > 16384 {
		return nil, errProfile
	}
	return os.ReadFile(path)
}

func (p *profile) seal(c credentials) ([]byte, error) {
	data, err := json.Marshal(record{1, c})
	if err != nil {
		return nil, err
	}
	defer clear(data)
	blob, err := p.account.protect(data)
	if err != nil || len(blob) < 64 || len(blob) > 16384 {
		return nil, errProfile
	}
	return blob, nil
}

func (p *profile) save(c credentials) error {
	sealed, err := p.seal(c)
	if err != nil {
		return err
	}
	next := p.file + ".next"
	f, err := os.OpenFile(next, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	if _, err = f.Write(sealed); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err != nil || closeErr != nil {
		return errProfile
	}
	if p.sealedHash == "" {
		if !absent(p.file) {
			return errProfile
		}
	} else if !p.unchanged() {
		return errProfile
	}
	if err = os.Rename(next, p.file); err != nil {
		return err
	}
	p.sealedHash = digest(sealed)
	p.credentials = c
	return nil
}

func (p *profile) unchanged() bool {
	old, err := readSealed(p.file)
	return err == nil && digest(old) == p.sealedHash
}

// Called only under the per-account launch lock. Never adopt an existing workspace or silently replace lost keys.
func loadProfile(folder string, account protector) (*profile, error) {
	p := &profile{account: account, file: filepath.Join(folder, "preview.dat")}
	workspace := filepath.Join(folder, "workspace")
	if !isDir(folder) || !absent(p.file+".next") {
		return nil, errProfile
	}
	for _, name := range []string{"home", "checkpoints"} {
		path := filepath.Join(folder, name)
		if !absent(path) && !isDir(path) {
			return nil, errProfile
		}
	}
	if absent(p.file) {
		for _, name := range []string{"workspace", "home", "checkpoints"} {
			if !absent(filepath.Join(folder, name)) {
				return nil, errProfile
			}
		}
		key := make([]byte, 32)
		if _, err := rand.Read(key); err != nil {
			return nil, err
		}
		defer clear(key)
		if err := p.save(credentials{Vault: hex.EncodeToString(key), Setup: true}); err != nil {
			return nil, err
		}
		if err := os.Mkdir(workspace, 0700); err != nil {
			return nil, err
		}
		return p, nil
	}
	sealed, err := readSealed(p.file)
	if err != nil {
		return nil, err
	}
	plain, err := account.unprotect(sealed)
	if err != nil {
		return nil, errProfile
	}
	defer clear(plain)
	var r record
	if json.Unmarshal(plain, &r) != nil || r.Version != 1 || !fingerprint.MatchString(r.Vault) || !isDir(workspace) {
		return nil, errProfile
	}
	if r.Pin == "" {
		entries, err := os.ReadDir(workspace)
		if !r.Setup || err != nil || len(entries) > 0 {
			return nil, errProfile
		}
	} else if !fingerprint.MatchString(r.Pin) || !isDir(filepath.Join(workspace, ".amc")) {
		return nil, errProfile
	}
	p.credentials = r.credentials
	p.sealedHash = digest(sealed)
	return p, nil
}

// Acknowledge the recorder only after its pin is durable. Studio receives only a sealed replacement to close setup.
func (p *profile) accept(pin string) (authorization, error) {
	if !fingerprint.MatchString(pin) || !p.unchanged() {
		return authorization{}, errProfile
	}
	if p.Pin == "" && p.Setup {
		c := p.credentials
		c.Pin = pin
		if err := p.save(c); err != nil {
			return authorization{}, err
		}
	}
	if pin != p.Pin {
		return authorization{}, errProfile
	}
	ack := authorization{Kind: "accept", Digest: p.sealedHash}
	if p.Setup {
		c := p.credentials
		c.Setup = false
		sealed, err := p.seal(c)
		if err != nil {
			return authorization{}, err
		}
		ack.Owned = base64.StdEncoding.EncodeToString(sealed)
	}
	return ack, nil
}
