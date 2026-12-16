// Build-only icon, version and non-elevating manifest for the Windows preview.
package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"

	"github.com/tc-hib/winres"
	"github.com/tc-hib/winres/version"
)

func main() {
	if len(os.Args) != 6 {
		panic("need icon, package version, architecture, executable name and object path")
	}
	in, err := os.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	defer in.Close()
	icon, err := winres.LoadICO(in)
	if err != nil {
		panic(err)
	}
	var rs winres.ResourceSet
	if err := rs.SetIcon(winres.ID(1), icon); err != nil {
		panic(err)
	}
	number := strings.Split(os.Args[2], ".")
	if len(number) != 3 {
		panic("need numeric major.minor.patch")
	}
	var parts [4]uint16
	for i, n := range number {
		v, err := strconv.ParseUint(n, 10, 16)
		if err != nil {
			panic(err)
		}
		parts[i] = uint16(v)
	}
	vi := version.Info{FileVersion: parts, ProductVersion: parts}
	for _, pair := range [][2]string{
		{version.ProductName, "Agent Maturity Compass"},
		{version.FileDescription, "AMC Preview for Windows"},
		{version.OriginalFilename, os.Args[4]},
		{version.FileVersion, os.Args[2]},
		{version.ProductVersion, fmt.Sprintf("%s preview", os.Args[2])},
	} {
		if err := vi.Set(0x0409, pair[0], pair[1]); err != nil {
			panic(err)
		}
	}
	rs.SetVersionInfo(vi)
	rs.SetManifest(winres.AppManifest{
		Identity:            winres.AssemblyIdentity{Name: "AgentMaturity.Compass.Preview", Version: parts},
		Description:         "AMC Preview",
		ExecutionLevel:      winres.AsInvoker,
		Compatibility:       winres.Win10AndAbove,
		DPIAwareness:        winres.DPIAware,
		LongPathAware:       true,
		UseCommonControlsV6: true,
	})
	file, err := os.OpenFile(os.Args[5], os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		panic(err)
	}
	if err := rs.WriteObject(file, winres.Arch(os.Args[3])); err != nil {
		panic(err)
	}
	if err := file.Close(); err != nil {
		panic(err)
	}
}
