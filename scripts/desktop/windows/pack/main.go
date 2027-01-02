// Run with go run ./pack from scripts/desktop/windows. The output is an unsigned local preview.
package main

import (
	"bytes"
	"debug/pe"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

func goTool(dir, arch string, vars []string, args ...string) (string, error) {
	cmd := exec.Command(filepath.Join(runtime.GOROOT(), "bin", "go"), args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GOWORK=off", "GOFLAGS=-mod=readonly", "CGO_ENABLED=0")
	if arch != "" {
		cmd.Env = append(cmd.Env, "GOOS=windows", "GOARCH="+arch)
	}
	cmd.Env = append(cmd.Env, vars...)
	data, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("go %s failed: %s", args[0], data)
	}
	return string(data), nil
}

func copySources(dir, folder string) error {
	info, err := os.Lstat(folder)
	if err != nil || !info.IsDir() {
		return fmt.Errorf("missing launcher source folder %s", folder)
	}
	if err = os.MkdirAll(filepath.Join(dir, folder), 0700); err != nil {
		return err
	}
	files, err := os.ReadDir(folder)
	if err != nil {
		return err
	}
	for _, file := range files {
		name := file.Name()
		if strings.HasSuffix(name, "_test.go") || !(name == "go.mod" || name == "go.sum" || strings.HasSuffix(name, ".go")) {
			continue
		}
		if !file.Type().IsRegular() {
			return fmt.Errorf("unexpected source type for %s", name)
		}
		data, err := os.ReadFile(filepath.Join(folder, name))
		if err != nil {
			return err
		}
		if err = os.WriteFile(filepath.Join(dir, folder, name), data, 0600); err != nil {
			return err
		}
	}
	return nil
}

func stage(dir, hash string) error {
	for _, folder := range []string{".", "internal/winpath"} {
		if err := copySources(dir, folder); err != nil {
			return err
		}
	}
	embedded := fmt.Sprintf("package main\nimport _ \"embed\"\n//go:embed runtime.zip\nvar packed []byte\nfunc init(){runtimeBody=packed; runtimeDigest=%q}\n", hash)
	return os.WriteFile(filepath.Join(dir, "preview_bundle_windows.go"), []byte(embedded), 0600)
}

func checkApp(app, folder, hash string, t target) (string, error) {
	data, err := os.ReadFile(app)
	if err != nil {
		return "", err
	}
	file, err := pe.NewFile(bytes.NewReader(data))
	if err != nil {
		return "", err
	}
	defer file.Close()
	head, ok := file.OptionalHeader.(*pe.OptionalHeader64)
	if file.Machine != t.Machine || !ok || head.Subsystem != pe.IMAGE_SUBSYSTEM_WINDOWS_GUI || file.Section(".rsrc") == nil {
		return "", fmt.Errorf("unexpected launcher architecture, subsystem or icon resources")
	}
	body, err := verified(filepath.Join(folder, "runtime.zip"), hash)
	if err != nil || !bytes.Contains(data, body) || !bytes.Contains(data, []byte(hash)) {
		return "", fmt.Errorf("embedded runtime mismatch")
	}
	return digest(data), nil
}

func produce(in inputs, out, scratch, arch string) (string, error) {
	folder := filepath.Join(scratch, arch)
	if err := os.Mkdir(folder, 0700); err != nil {
		return "", err
	}
	t := builds[arch]
	name := "AMC Preview Windows " + arch + ".exe"
	app := filepath.Join(out, name)
	hash, err := writePayload(folder, in, arch)
	if err != nil {
		return "", err
	}
	// Real archive check uses the same guarded installer as the Windows launcher.
	vars := []string{"AMC_TEST_WINDOWS_PAYLOAD=" + filepath.Join(folder, "runtime.zip"), "AMC_TEST_WINDOWS_HASH=" + hash}
	if _, err = goTool(".", "", vars, "test", "-count=1", "-run", "^TestPackagedEngine$", "."); err != nil {
		return "", err
	}
	if err = stage(folder, hash); err != nil {
		return "", err
	}
	resource := filepath.Join(folder, "rsrc_windows_"+t.GoArch+".syso")
	if _, err = goTool(".", "", nil, "run", "./branding", "../../brand/amc-studio.ico", in.version, t.GoArch, name, resource); err != nil {
		return "", err
	}
	if _, err = goTool(folder, t.GoArch, nil, "build", "-trimpath", "-buildvcs=false", "-ldflags=-H windowsgui -s -w", "-o", app, "."); err != nil {
		return "", err
	}
	fingerprint, err := checkApp(app, folder, hash, t)
	if err != nil {
		return "", err
	}
	fmt.Printf("%s runtime %s verified\n", arch, hash)
	return fingerprint + "  " + name + "\n", nil
}

func build() error {
	out := os.Getenv("AMC_DESKTOP_PACKAGE_OUT")
	if !filepath.IsAbs(out) {
		return fmt.Errorf("set AMC_DESKTOP_PACKAGE_OUT to a fresh absolute folder path")
	}
	if _, err := goTool(".", "", nil, "mod", "verify"); err != nil {
		return err
	}
	in, err := prepare()
	if err != nil {
		return err
	}
	if err = os.Mkdir(out, 0700); err != nil {
		return err
	}
	scratch, err := os.MkdirTemp("", "amc-build-windows-")
	if err != nil {
		return err
	}
	fmt.Printf("AMC %s from package %s, %d verified components expected\nBuild folder: %s\n", in.version, in.packageHash, len(in.modules), scratch)
	checksums := ""
	for _, arch := range []string{"x64", "arm64"} {
		line, err := produce(in, out, scratch, arch)
		if err != nil {
			return err
		}
		checksums += line
	}
	fmt.Print(checksums)
	return os.WriteFile(filepath.Join(out, "SHA256SUMS.txt"), []byte(checksums), 0600)
}

func main() {
	if err := build(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
