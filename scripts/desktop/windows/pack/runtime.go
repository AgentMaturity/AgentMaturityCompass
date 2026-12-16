package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"debug/pe"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

const nodeVersion = "22.23.1"
const sqliteVersion = "12.11.1"
const nodeLicenseHash = "8cc9bb466b19fc7e7cc99d03e9df1132021fda8b01eea2624c58bb372dbef576"

type target struct {
	GoArch                                   string
	Machine                                  uint16
	NodePackage, SQLitePackage, Node, SQLite string
}

// SHA-256 from nodejs.org/dist/v22.23.1/SHASUMS256.txt and the better-sqlite3 v12.11.1 release asset digests.
// Also pin the uncompressed Windows members. No downloads or automatic version selection during packaging.
var builds = map[string]target{
	"x64": {"amd64", pe.IMAGE_FILE_MACHINE_AMD64,
		"7df0bc9375723f4a86b3aa1b7cc73342423d9677a8df4538aca31a049e309c29", "927b34496e946dc7c9a45636a03a039df72f10191ccc4960b8616d1a9319e45b",
		"f8d162c0641dcee512132f3bcf8a68169c7ecb852efd8e1a46c9fec5a0f469ed", "c4b95a94a963258a9ef41b12fd3bb86f0b08a2ac5c5b499fe94de57a5443682d"},
	"arm64": {"arm64", pe.IMAGE_FILE_MACHINE_ARM64,
		"b470fdfe3502c05151656e06d495e3f47544f2ee8b1d9c8705090f2dd5996bd0", "895af65f470351e6252b03249dbea123f3246175471c3f59801b87a22e6ed5bf",
		"f55db97c9924b0b37b05e8cf1be4e04c72aec01dc1c22420b5c31ab9cd118b89", "0c781d78e879196571c5701bd060045411462aec784bf7910b4177227ac1fd99"},
}

func digest(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func verified(file, expected string) ([]byte, error) {
	b, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	if digest(b) != expected {
		return nil, fmt.Errorf("unexpected digest for %s", filepath.Base(file))
	}
	return b, nil
}

func checkPE(data []byte, machine uint16) error {
	file, err := pe.NewFile(bytes.NewReader(data))
	if err != nil {
		return err
	}
	defer file.Close()
	if file.Machine != machine {
		return errors.New("incorrect Windows architecture")
	}
	return nil
}

func member(out *zip.Writer, name string, src io.Reader, expected string, machine uint16) error {
	bytesIn, err := io.ReadAll(io.LimitReader(src, 160<<20))
	if err != nil {
		return err
	}
	if digest(bytesIn) != expected {
		return fmt.Errorf("unexpected Windows member %s", name)
	}
	if machine != 0 {
		if err = checkPE(bytesIn, machine); err != nil {
			return err
		}
	}
	return add(out, name, bytes.NewReader(bytesIn))
}

func addNode(out *zip.Writer, folder, arch string, t target) error {
	base := "node-v" + nodeVersion + "-win-" + arch
	body, err := verified(filepath.Join(folder, base+".zip"), t.NodePackage)
	if err != nil {
		return err
	}
	z, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		return err
	}
	for _, file := range []struct {
		source, destination, hash string
		machine                   uint16
	}{
		{"node.exe", "runtime/bin/node.exe", t.Node, t.Machine}, {"LICENSE", "runtime/NODE-LICENSE", nodeLicenseHash, 0},
	} {
		input, err := z.Open(base + "/" + file.source)
		if err != nil {
			return err
		}
		err = member(out, file.destination, input, file.hash, file.machine)
		input.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

func addSQLite(out *zip.Writer, folder, arch string, t target) error {
	file := "better-sqlite3-v" + sqliteVersion + "-node-v127-win32-" + arch + ".tar.gz"
	body, err := verified(filepath.Join(folder, file), t.SQLitePackage)
	if err != nil {
		return err
	}
	g, err := gzip.NewReader(bytes.NewReader(body))
	if err != nil {
		return err
	}
	defer g.Close()
	reader := tar.NewReader(g)
	h, err := reader.Next()
	if err != nil || h.Typeflag != tar.TypeReg || h.Name != "build/Release/better_sqlite3.node" {
		return errors.New("missing Windows SQLite")
	}
	return member(out, "runtime/node_modules/better-sqlite3/"+h.Name, reader, t.SQLite, t.Machine)
}
