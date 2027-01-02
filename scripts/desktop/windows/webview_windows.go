package main

import (
	"runtime"
	"syscall"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/combridge"
	"golang.org/x/sys/windows"
)

// Only the 64-bit Windows builds use this adapter. The loader and combridge
// own callback lifetimes. The view owns one reference to each retained COM
// object and releases those on the launcher thread.
type webObject = combridge.IUnknownImpl
type method uintptr

//go:uintptrescapes
func (m method) call(obj *webObject, args ...uintptr) bool {
	if obj == nil {
		return false
	}
	table := *(*unsafe.Pointer)(unsafe.Pointer(obj))
	entry := *(*uintptr)(unsafe.Add(table, uintptr(m)*unsafe.Sizeof(uintptr(0))))
	argv := append([]uintptr{uintptr(unsafe.Pointer(obj))}, args...)
	hr, _, _ := syscall.SyscallN(entry, argv...)
	runtime.KeepAlive(obj)
	return int32(hr) >= 0
}

func (m method) object(obj *webObject) *webObject {
	var out *webObject
	if !m.call(obj, uintptr(unsafe.Pointer(&out))) {
		return nil
	}
	return out
}

func webInterface(obj *webObject, id string) *webObject {
	var out *webObject
	guid, err := windows.GUIDFromString(id)
	if obj == nil || err != nil || obj.QueryInterface(&guid, &out) != nil {
		return nil
	}
	return out
}

func (m method) text(obj *webObject) string {
	var value *uint16
	if !m.call(obj, uintptr(unsafe.Pointer(&value))) || value == nil {
		return ""
	}
	defer windows.CoTaskMemFree(unsafe.Pointer(value))
	return windows.UTF16PtrToString(value)
}

func (m method) flag(obj *webObject) bool {
	var value int32
	return m.call(obj, uintptr(unsafe.Pointer(&value))) && value != 0
}

// RECT has four signed 32-bit fields. Windows ARM64 passes a 16-byte value
// in two registers. Windows x64 passes a pointer to the value instead.
func resizeView(controller *webObject, hwnd uintptr) bool {
	var box [4]int32
	if ok, _, _ := user.NewProc("GetClientRect").Call(hwnd, uintptr(unsafe.Pointer(&box))); ok == 0 {
		return false
	}
	if box[2] <= 0 || box[3] <= 0 {
		return true
	}
	if runtime.GOARCH == "arm64" {
		return setBounds.call(controller, 0, uintptr(uint32(box[2]))|uintptr(uint32(box[3]))<<32)
	}
	return setBounds.call(controller, uintptr(unsafe.Pointer(&box)))
}

type controllerHandler func(int32, *webObject)
type eventCallback func(*webObject, *webObject)
type navigationHandler eventCallback
type loadedHandler eventCallback
type popupHandler eventCallback
type permissionHandler eventCallback
type failedHandler eventCallback
type downloadHandler eventCallback

func registerEvent[T ~func(*webObject, *webObject)](id string) {
	combridge.RegisterVTable[combridge.IUnknown, T](id, func(this uintptr, sender, args *webObject) uintptr {
		combridge.Resolve[T](this)(sender, args)
		return 0
	})
}

func init() {
	combridge.RegisterVTable[combridge.IUnknown, controllerHandler](iidReady, func(this uintptr, code int32, c *webObject) uintptr {
		combridge.Resolve[controllerHandler](this)(code, c)
		return 0
	})
	registerEvent[navigationHandler](iidNavigate)
	registerEvent[loadedHandler](iidLoaded)
	registerEvent[popupHandler](iidPopup)
	registerEvent[permissionHandler](iidPermission)
	registerEvent[failedHandler](iidFailed)
	registerEvent[downloadHandler](iidDownload)
}

func subscribe[T ~func(*webObject, *webObject)](obj *webObject, event method, handler T) bool {
	cb := combridge.New[T](handler)
	defer cb.Close()
	// The controller closes all subscriptions together. No handler is shared
	// with the next window, even if Windows reuses the window handle.
	var token int64
	return event.call(obj, cb.Ref(), uintptr(unsafe.Pointer(&token)))
}

func beginController(environment *webObject, hwnd uintptr, handler controllerHandler) bool {
	env := webInterface(environment, iidEnvironment10)
	if env == nil {
		return false
	}
	defer env.Release()
	options := createControllerOptions.object(env)
	if options == nil {
		return false
	}
	defer options.Release()
	cb := combridge.New[controllerHandler](handler)
	defer cb.Close()
	return privateMode.call(options, 1) && createController.call(env, hwnd, uintptr(unsafe.Pointer(options)), cb.Ref())
}

// Preserve the runtime's normal identity and add the same download format
// hint as Mac. The Windows-only hint replaces unsupported links with copyable
// addresses. Neither marker is used to grant access.
func desktopIdentity(settings *webObject) bool {
	extended := webInterface(settings, iidSettings2)
	if extended == nil {
		return false
	}
	defer extended.Release()
	agent := getAgent.text(extended)
	return agent != "" && setAgent.call(extended, uintptr(unsafe.Pointer(utf16(agent+" AMCStudio/1 AMCWindows/1"))))
}

// From the Microsoft WebView2 Win32 interfaces. Indices include inherited COM methods.
const (
	iidSettings2                   = "{ee9a0f68-f46c-4e32-ac23-ef8cac224d2a}" // ICoreWebView2Settings2
	getAgent                method = 21                                       // ICoreWebView2Settings2.get_UserAgent
	setAgent                method = 22                                       // ICoreWebView2Settings2.put_UserAgent
	createControllerOptions method = 20                                       // ICoreWebView2Environment10.CreateCoreWebView2ControllerOptions
	createController        method = 21                                       // ICoreWebView2Environment10.CreateCoreWebView2ControllerWithOptions
	privateMode             method = 6                                        // ICoreWebView2ControllerOptions.put_IsInPrivateModeEnabled
	setVisible              method = 4                                        // ICoreWebView2Controller.put_IsVisible
	setBounds               method = 6                                        // ICoreWebView2Controller.put_Bounds
	moveFocus               method = 12                                       // ICoreWebView2Controller.MoveFocus
	notifyMove              method = 23                                       // ICoreWebView2Controller.NotifyParentWindowPositionChanged
	closeController         method = 24                                       // ICoreWebView2Controller.Close
	getCore                 method = 25                                       // ICoreWebView2Controller.get_CoreWebView2
	getSettings             method = 3                                        // ICoreWebView2.get_Settings
	getSource               method = 4                                        // ICoreWebView2.get_Source
	navigateTo              method = 5                                        // ICoreWebView2.Navigate
	onNavigation            method = 7                                        // ICoreWebView2.add_NavigationStarting
	onLoaded                method = 15                                       // ICoreWebView2.add_NavigationCompleted
	onFrame                 method = 17                                       // ICoreWebView2.add_FrameNavigationStarting
	onPermission            method = 23                                       // ICoreWebView2.add_PermissionRequested
	onProcessFailed         method = 25                                       // ICoreWebView2.add_ProcessFailed
	onPopup                 method = 44                                       // ICoreWebView2.add_NewWindowRequested
	webMessages             method = 6                                        // ICoreWebView2Settings.put_IsWebMessageEnabled
	developerTools          method = 12                                       // ICoreWebView2Settings.put_AreDevToolsEnabled
	defaultMenus            method = 14                                       // ICoreWebView2Settings.put_AreDefaultContextMenusEnabled
	hostObjects             method = 16                                       // ICoreWebView2Settings.put_AreHostObjectsAllowed
	builtInErrors           method = 20                                       // ICoreWebView2Settings.put_IsBuiltInErrorPageEnabled
	getDestination          method = 3                                        // ICoreWebView2NavigationStartingEventArgs.get_Uri
	cancelNavigation        method = 8                                        // ICoreWebView2NavigationStartingEventArgs.put_Cancel
	getSuccess              method = 3                                        // ICoreWebView2NavigationCompletedEventArgs.get_IsSuccess
	getWebError             method = 4                                        // ICoreWebView2NavigationCompletedEventArgs.get_WebErrorStatus
	getPopupURI             method = 3                                        // ICoreWebView2NewWindowRequestedEventArgs.get_Uri
	popupHandled            method = 6                                        // ICoreWebView2NewWindowRequestedEventArgs.put_Handled
	popupClicked            method = 8                                        // ICoreWebView2NewWindowRequestedEventArgs.get_IsUserInitiated
	setPermission           method = 7                                        // ICoreWebView2PermissionRequestedEventArgs.put_State
	onDownload              method = 75                                       // ICoreWebView2_4.add_DownloadStarting
	getOperation            method = 3                                        // ICoreWebView2DownloadStartingEventArgs.get_DownloadOperation
	getFilePath             method = 6                                        // ICoreWebView2DownloadStartingEventArgs.get_ResultFilePath
	cancelDownload          method = 5                                        // ICoreWebView2DownloadStartingEventArgs.put_Cancel
	getDownloadURI          method = 9                                        // ICoreWebView2DownloadOperation.get_Uri
	iidEnvironment10               = "{ee0eb9df-6f12-46ce-b53f-3f47b9c928e0}" // ICoreWebView2Environment10
	iidCore4                       = "{20d02d59-6df2-42dc-bd06-f98a694b1302}" // ICoreWebView2_4
	iidReady                       = "{6c4819f3-c9b7-4260-8127-c9f5bde7f68c}" // ICoreWebView2CreateCoreWebView2ControllerCompletedHandler
	iidNavigate                    = "{9adbe429-f36d-432b-9ddc-f8881fbd76e3}" // ICoreWebView2NavigationStartingEventHandler
	iidPopup                       = "{d4c185fe-c81c-4989-97af-2d3fa7ab5651}" // ICoreWebView2NewWindowRequestedEventHandler
	iidPermission                  = "{15e1c6a3-c72a-4df3-91d7-d097fbec6bfd}" // ICoreWebView2PermissionRequestedEventHandler
	iidLoaded                      = "{d33a35bf-1c49-4f98-93ab-006e0533fe1c}" // ICoreWebView2NavigationCompletedEventHandler
	iidFailed                      = "{79e0aea4-990b-42d9-aa1d-0fcc2e5bc7f1}" // ICoreWebView2ProcessFailedEventHandler
	iidDownload                    = "{efedc989-c396-41ca-83f7-07f845a55724}" // ICoreWebView2DownloadStartingEventHandler
)
