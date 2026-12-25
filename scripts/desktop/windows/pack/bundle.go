package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

type inputs struct {
	modules                                         []component
	version, packageHash, nodeSource, systemLicense string
	webviewRoot, webviewVersion                     string
}

func prepare() (inputs, error) {
	consumer := os.Getenv("AMC_PREVIEW_CONSUMER")
	tarball := os.Getenv("AMC_DESKTOP_NPM_TARBALL")
	distribution := os.Getenv("AMC_WINDOWS_RUNTIME_SOURCE")
	if !filepath.IsAbs(consumer) || !filepath.IsAbs(tarball) || !filepath.IsAbs(distribution) {
		return inputs{}, fmt.Errorf("supply absolute paths for the packed consumer, checked tarball and Windows distributions")
	}
	modules, err := readComponents(consumer, tarball)
	if err != nil {
		return inputs{}, err
	}
	version := ""
	for _, c := range modules {
		if c.Name == product && c.Location == product {
			version = c.Version
		}
	}
	if version == "" {
		return inputs{}, fmt.Errorf("missing AMC version")
	}
	pkg, err := os.ReadFile(tarball)
	if err != nil {
		return inputs{}, err
	}
	system, err := goTool(".", "", nil, "list", "-m", "-f", "{{.Dir}}", "golang.org/x/sys")
	if err != nil {
		return inputs{}, err
	}
	webview, err := goTool(".", "", nil, "list", "-m", "-f", "{{.Version}} {{.Dir}}", "github.com/wailsapp/go-webview2")
	if err != nil {
		return inputs{}, err
	}
	v, root, ok := strings.Cut(strings.TrimSpace(webview), " ")
	if !ok || v == "" || !filepath.IsAbs(root) {
		return inputs{}, fmt.Errorf("missing WebView2 adapter license location")
	}
	return inputs{modules: modules, version: version, packageHash: digest(pkg), nodeSource: distribution,
		webviewRoot: root, webviewVersion: v,
		systemLicense: filepath.Join(strings.TrimSpace(system), "LICENSE")}, nil
}

func buildPayload(in inputs, arch string, out *zip.Writer) error {
	t, ok := builds[arch]
	if !ok {
		return fmt.Errorf("unrecognized architecture %s", arch)
	}
	for _, module := range in.modules {
		if err := writePackage(out, module); err != nil {
			return err
		}
	}
	if err := addNode(out, in.nodeSource, arch, t); err != nil {
		return err
	}
	if err := addSQLite(out, in.nodeSource, arch, t); err != nil {
		return err
	}

	for _, file := range [][2]string{
		{"../recorder.mjs", "recorder.mjs"}, {"../windowsSession.mjs", "windowsSession.mjs"},
		{filepath.Join(runtime.GOROOT(), "LICENSE"), "runtime/GO-LICENSE"},
		{in.systemLicense, "runtime/GO-SYS-LICENSE"},
		{filepath.Join(in.webviewRoot, "LICENSE"), "runtime/GO-WEBVIEW2-LICENSE"},
		{filepath.Join(in.webviewRoot, "webviewloader", "LICENSE"), "runtime/GO-WEBVIEW2-LOADER-LICENSE"},
	} {
		b, err := os.ReadFile(file[0])
		if err != nil {
			return err
		}
		if err = add(out, file[1], bytes.NewReader(b)); err != nil {
			return err
		}
	}
	inventory, err := json.MarshalIndent(map[string]any{
		"release": "local preview", "platform": "win32", "arch": arch, "version": in.version, "packageSha256": in.packageHash,
		"node": "v" + nodeVersion, "nodeSha256": t.Node, "sqlite": sqliteVersion, "sqliteSha256": t.SQLite,
		"go": runtime.Version(), "github.com/wailsapp/go-webview2": in.webviewVersion, "components": in.modules,
	}, "", "  ")
	if err != nil {
		return err
	}
	return add(out, "runtime/components.json", bytes.NewReader(inventory))
}

func writePayload(folder string, in inputs, arch string) (string, error) {
	tmp := filepath.Join(folder, "runtime.zip")
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", err
	}
	archive := zip.NewWriter(f)
	if err = buildPayload(in, arch, archive); err != nil {
		f.Close()
		return "", err
	}
	if err = archive.Close(); err != nil {
		f.Close()
		return "", err
	}
	if err = f.Close(); err != nil {
		return "", err
	}
	data, err := os.ReadFile(tmp)
	if err != nil {
		return "", err
	}
	return digest(data), nil
}
