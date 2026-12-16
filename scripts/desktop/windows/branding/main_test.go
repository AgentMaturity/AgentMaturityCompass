package main

import (
	"bytes"
	"debug/pe"
	"os"
	"path/filepath"
	"testing"
)

func TestNonElevatingLauncherResources(t *testing.T) {
	for arch, want := range map[string]uint16{"amd64": pe.IMAGE_FILE_MACHINE_AMD64, "arm64": pe.IMAGE_FILE_MACHINE_ARM64} {
		t.Run(arch, func(t *testing.T) {
			saved := os.Args
			t.Cleanup(func() { os.Args = saved })
			target := filepath.Join(t.TempDir(), "preview.syso")
			os.Args = []string{"branding", "../../../brand/amc-studio.ico", "2.0.0", arch, "AMC Preview.exe", target}
			main()
			data, err := os.ReadFile(target)
			if err != nil {
				t.Fatal(err)
			}
			obj, err := pe.NewFile(bytes.NewReader(data))
			if err != nil {
				t.Fatal(err)
			}
			defer obj.Close()
			if obj.Machine != want || !bytes.Contains(data, []byte("asInvoker")) || !bytes.Contains(data, []byte("longPathAware")) || bytes.Contains(data, []byte("requireAdministrator")) {
				t.Error("expected a standard-user launcher with long path support")
			}
		})
	}
}
