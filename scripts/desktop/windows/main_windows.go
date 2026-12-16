// The portable Windows preview contains one verified runtime. Only package builds provide the embedded ZIP.
package main

import (
	"context"
	"golang.org/x/sys/windows"
	"os"
	"path/filepath"
	"runtime"
)

var runtimeBody []byte
var runtimeDigest string

func start(ctx context.Context, notify func(event)) string {
	local, err := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
	if err != nil {
		return "profile"
	}
	folder := filepath.Join(local, "AMC Preview")
	if err := privateFolder(folder); err != nil {
		return "profile"
	}
	lock, err := lockProfile(folder)
	if err != nil {
		return "lock"
	}
	defer lock.Close()
	if len(runtimeBody) == 0 {
		return "engine"
	}
	engine, err := installEngine(folder, runtimeBody, runtimeDigest)
	if err != nil {
		return "engine"
	}
	if ctx.Err() != nil {
		return ""
	}
	notify(event{Kind: "starting"})
	return launchStudio(ctx, engine, folder, notify)
}

func main() {
	runtime.LockOSThread()
	if windows.SetDefaultDllDirectories(windows.LOAD_LIBRARY_SEARCH_SYSTEM32) != nil || !showLauncher(start) {
		_, _ = windows.MessageBox(0, utf16("The AMC window could not open. Use Windows 10 or 11 and a trusted copy of AMC Preview."),
			utf16("AMC Preview"), windows.MB_OK|windows.MB_ICONERROR)
		os.Exit(1)
	}
}
