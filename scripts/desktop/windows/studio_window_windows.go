package main

import (
	"path/filepath"
	"time"
	"unsafe"

	"github.com/wailsapp/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
)

// Keep the launcher available through Alt+Tab for the private first-use code,
// recorder fingerprint and Stop action. Closing this window keeps Studio alive.
type studioWindow struct {
	handle                 uintptr
	controller, core       *webObject
	deadline               time.Time
	loaded, failed, closed bool
	login                  string
}

func workspaceFolder() (string, error) {
	local, err := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
	if err != nil {
		return "", err
	}
	return filepath.Join(local, "AMC Preview"), nil
}

func workspaceAvailable() bool {
	version, err := webviewloader.GetAvailableCoreWebView2BrowserVersionString("")
	return err == nil && evergreenRuntime(version)
}

func (w *window) openWorkspace() {
	if v := w.studio; v != nil {
		if minimized, _, _ := user.NewProc("IsIconic").Call(v.handle); minimized != 0 {
			showWindow.Call(v.handle, windows.SW_RESTORE)
		}
		user.NewProc("SetForegroundWindow").Call(v.handle)
		return
	}
	w.model.workspaceFailed = false
	data := filepath.Join(w.folder, "Workspace View")
	if !filepath.IsAbs(w.folder) || !workspaceAvailable() || privateFolder(data) != nil {
		w.model.workspaceFailed = true
		return
	}
	const style = 0x02cf0000 // WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN
	h, _, _ := createWindow.Call(0, uintptr(unsafe.Pointer(utf16(launcherClass))), uintptr(unsafe.Pointer(utf16("Opening AMC…"))),
		style, cwUseDefault, cwUseDefault, w.scale(1160), w.scale(810), 0, 0, uintptr(w.instance), 0)
	if h == 0 {
		w.model.workspaceFailed = true
		return
	}
	v := &studioWindow{handle: h, deadline: time.Now().Add(45 * time.Second)}
	w.studio = v
	showWindow.Call(h, windows.SW_SHOWMAXIMIZED)
	err := webviewloader.CreateCoreWebView2EnvironmentWithOptions(v,
		webviewloader.WithUserDataFolder(data), webviewloader.WithExclusiveUserDataFolderAccess(true))
	if err != nil {
		v.failed = true
	}
}

// WebView2 invokes callbacks on the launcher's STA thread. Don't run a nested
// message loop, close the controller, or hand off to another app in a callback.
func (v *studioWindow) EnvironmentCompleted(code webviewloader.HRESULT, env *webviewloader.ICoreWebView2Environment) webviewloader.HRESULT {
	if !v.closed && (code < 0 || !beginController(env, v.handle, v.ready)) {
		v.failed = true
	}
	return 0
}

func (v *studioWindow) ready(code int32, c *webObject) {
	// The callback lends this reference. Without AddRef or any subscriptions
	// WebView2 closes a late controller as the callback returns.
	if v.closed || v.failed || code < 0 || c == nil {
		v.failed = true
		return
	}
	c.AddRef()
	v.controller = c
	v.core = getCore.object(c)
	if !v.configure() || !resizeView(c, v.handle) || !setVisible.call(c, 1) ||
		!navigateTo.call(v.core, uintptr(unsafe.Pointer(utf16(workspaceAddress())))) {
		v.failed = true
	}
}

func (v *studioWindow) configure() bool {
	settings := getSettings.object(v.core)
	if settings == nil {
		return false
	}
	defer settings.Release()
	if !desktopIdentity(settings) {
		return false
	}
	for _, option := range []method{webMessages, developerTools, defaultMenus, hostObjects, builtInErrors} {
		if !option.call(settings, 0) {
			return false
		}
	}
	version4 := webInterface(v.core, iidCore4)
	if version4 == nil {
		return false
	}
	defer version4.Release()
	return subscribe(v.core, onNavigation, navigationHandler(v.navigation)) &&
		subscribe(v.core, onFrame, navigationHandler(v.navigation)) &&
		subscribe(v.core, onLoaded, loadedHandler(v.completion)) &&
		subscribe(v.core, onPopup, popupHandler(v.popup)) &&
		subscribe(v.core, onPermission, permissionHandler(v.permission)) &&
		subscribe(v.core, onProcessFailed, failedHandler(func(_, _ *webObject) { v.failed = true })) &&
		subscribe(version4, onDownload, downloadHandler(v.download))
}

func (v *studioWindow) navigation(_, args *webObject) {
	if v.closed || v.failed || !inWorkspace(getDestination.text(args)) {
		if !cancelNavigation.call(args, 1) {
			v.failed = true
		}
	}
}

func (v *studioWindow) completion(sender, args *webObject) {
	if v.closed || v.failed {
		return
	}
	if getSuccess.flag(args) && inWorkspace(getSource.text(sender)) {
		if !v.loaded {
			v.loaded = true
			setText(v.handle, "AMC Preview · Workspace")
			if active, _, _ := user.NewProc("GetForegroundWindow").Call(); active == v.handle {
				moveFocus.call(v.controller, 0)
			}
		}
		return
	}
	// A refused link must leave the last good view available.
	var status int32
	if !v.loaded || !getWebError.call(args, uintptr(unsafe.Pointer(&status))) || status != 14 {
		v.failed = true
	} // OPERATION_CANCELED
}

func (v *studioWindow) popup(sender, args *webObject) {
	if !popupHandled.call(args, 1) {
		v.failed = true
		return
	}
	if v.closed || v.failed || !v.loaded || !inWorkspace(getSource.text(sender)) {
		return
	}
	address := getPopupURI.text(args)
	if providerSignIn(address, popupClicked.flag(args)) {
		v.login = address
	}
}

func (v *studioWindow) permission(_, args *webObject) {
	if !setPermission.call(args, 2) {
		v.failed = true
	} // COREWEBVIEW2_PERMISSION_STATE_DENY
}

func (v *studioWindow) download(sender, args *webObject) {
	operation := getOperation.object(args)
	if operation != nil {
		defer operation.Release()
		if !v.closed && !v.failed && v.loaded && inWorkspace(getSource.text(sender)) &&
			workspaceDownload(getDownloadURI.text(operation), filepath.Base(getFilePath.text(args))) {
			return
		}
	}
	if !cancelDownload.call(args, 1) {
		v.failed = true
	}
}

func (v *studioWindow) dispose() {
	if v.closed {
		return
	}
	v.closed = true
	v.login = ""
	if v.controller != nil {
		closeController.call(v.controller)
	}
	if v.core != nil {
		v.core.Release()
		v.core = nil
	}
	if v.controller != nil {
		v.controller.Release()
		v.controller = nil
	}
}

func (w *window) closeWorkspace() {
	if v := w.studio; v != nil {
		w.studio = nil
		v.dispose()
		destroyWindow.Call(v.handle)
	}
}

func (w *window) tickWorkspace() {
	v := w.studio
	if v == nil {
		return
	}
	now := time.Now()
	if !w.model.page(now).open {
		w.closeWorkspace()
		return
	}
	if v.failed || (!v.loaded && !now.Before(v.deadline)) {
		w.closeWorkspace()
		w.model.workspaceFailed = true
		return
	}
	if address := v.login; address != "" {
		v.login = ""
		if windows.ShellExecute(windows.Handle(v.handle), utf16("open"), utf16(address), nil, nil, windows.SW_SHOWNORMAL) != nil {
			_, _ = windows.MessageBox(windows.HWND(v.handle), utf16("Windows could not open the ChatGPT sign-in page. Check your default app for secure links and try again."), utf16("AMC Preview"), windows.MB_OK)
		}
	}
}

func (w *window) studioMessage(id uint32, wp, lp uintptr) uintptr {
	v := w.studio
	switch id {
	case wmClose:
		w.closeWorkspace()
		return 0
	case wmDestroy:
		w.studio = nil
		v.dispose()
		return 0
	case 0x05: // WM_SIZE
		if v.controller != nil && !resizeView(v.controller, v.handle) {
			v.failed = true
		}
		return 0
	case 0x03: // WM_MOVE
		if v.controller != nil {
			notifyMove.call(v.controller)
		}
		return 0
	case 0x07: // WM_SETFOCUS
		if v.loaded {
			moveFocus.call(v.controller, 0)
		}
		return 0
	}
	result, _, _ := defWindowProc.Call(v.handle, uintptr(id), wp, lp)
	return result
}
