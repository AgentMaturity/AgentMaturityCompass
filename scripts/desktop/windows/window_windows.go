package main

import (
	"context"
	"runtime"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Win32 controls keep text selectable, keyboard accessible and available to assistive technology.
// Supported builds are 64-bit. The message loop and all HWND operations stay on one locked OS thread.
var (
	user          = windows.NewLazySystemDLL("user32.dll")
	gdi           = windows.NewLazySystemDLL("gdi32.dll")
	createWindow  = user.NewProc("CreateWindowExW")
	defWindowProc = user.NewProc("DefWindowProcW")
	setWindowText = user.NewProc("SetWindowTextW")
	showWindow    = user.NewProc("ShowWindow")
	sendMessage   = user.NewProc("SendMessageW")
	enableWindow  = user.NewProc("EnableWindow")
	destroyWindow = user.NewProc("DestroyWindow")
	setFocus      = user.NewProc("SetFocus")
	launcher      *window
)

func utf16(s string) *uint16 { result, _ := windows.UTF16PtrFromString(s); return result }

type windowClass struct {
	size, style              uint32
	proc                     uintptr
	classExtra, windowExtra  int32
	instance                 windows.Handle
	icon, cursor, background uintptr
	menu, class              *uint16
	smallIcon                uintptr
}

type message struct {
	handle         uintptr
	id             uint32
	wParam, lParam uintptr
	time           uint32
	x, y           int32
	private        uint32
}

type window struct {
	model                                 screen
	studio                                *studioWindow
	folder                                string
	handle, title, body, code, open, stop uintptr
	idLabel, recorder                     uintptr
	instance                              windows.Handle
	dpi                                   int
	last                                  page
	cancel                                context.CancelFunc
	queue                                 chan event
}

const (
	launcherClass = "AmcPreviewStudio"
	wmDestroy     = 2
	wmClose       = 0x10
	wmCommand     = 0x111
	wmTimer       = 0x113
	wmSetFont     = 0x30
	emSetSel      = 0xb1
	openID        = 101
	stopID        = 102
	recorderID    = 103
	enSetFocus    = 0x100
	wsChild       = 0x40000000
	wsVisible     = 0x10000000
	wsTabStop     = 0x10000
	cwUseDefault  = 0x80000000
)

func (w *window) requestClose() {
	if w.model.finished {
		destroyWindow.Call(w.handle)
		return
	}
	if w.model.closing {
		return
	}
	w.model.close()
	w.closeWorkspace()
	w.cancel()
	w.paint()
}

func windowProc(hwnd uintptr, id uint32, wp, lp uintptr) uintptr {
	w := launcher
	if w != nil && w.studio != nil && hwnd == w.studio.handle {
		return w.studioMessage(id, wp, lp)
	}
	if w != nil && hwnd == w.handle {
		switch id {
		case wmCommand:
			switch wp & 0xffff {
			case recorderID:
				if wp>>16 == enSetFocus {
					sendMessage.Call(w.recorder, emSetSel, 0, ^uintptr(0))
				}
			case openID:
				if w.model.page(time.Now()).open {
					w.openWorkspace()
				}
			case stopID, 2: // IDCANCEL, including Escape
				w.requestClose()
			}
			return 0
		case wmClose:
			w.requestClose()
			return 0
		case wmTimer:
			select {
			case e := <-w.queue:
				w.model.receive(e)
				if e.Kind == "finished" && e.Phase == "" {
					destroyWindow.Call(hwnd)
					return 0
				}
			default:
			}
			w.tickWorkspace()
			w.paint()
			return 0
		case wmDestroy:
			w.closeWorkspace()
			user.NewProc("PostQuitMessage").Call(0)
			return 0
		}
	}
	result, _, _ := defWindowProc.Call(hwnd, uintptr(id), wp, lp)
	return result
}

func setText(handle uintptr, s string) { setWindowText.Call(handle, uintptr(unsafe.Pointer(utf16(s)))) }

func yes(b bool) uintptr {
	if b {
		return 1
	}
	return 0
}

func (w *window) paint() {
	p := w.model.page(time.Now())
	if p == w.last {
		return
	}
	w.last = p
	setText(w.title, p.title)
	setText(w.body, p.body)
	setText(w.code, p.code)
	setText(w.recorder, p.recorder)
	showWindow.Call(w.idLabel, yes(p.recorder != "")*windows.SW_SHOW)
	showWindow.Call(w.recorder, yes(p.recorder != "")*windows.SW_SHOW)
	showWindow.Call(w.code, yes(p.code != "")*windows.SW_SHOW)
	enableWindow.Call(w.open, yes(p.open))
	enableWindow.Call(w.stop, yes(!w.model.closing || w.model.finished))
	if w.model.finished {
		setText(w.stop, "Close")
	} else if w.model.closing {
		setText(w.stop, "Closing…")
	}
	if w.studio != nil {
		return
	}
	if p.code != "" {
		setFocus.Call(w.code)
		sendMessage.Call(w.code, emSetSel, 0, ^uintptr(0))
	} else if p.open {
		setFocus.Call(w.open)
	} else if w.model.finished {
		setFocus.Call(w.stop)
	}
}

func (w *window) scale(v int) uintptr { return uintptr((v*w.dpi + 48) / 96) }

func (w *window) font(size int, bold bool) uintptr {
	weight := uintptr(400)
	if bold {
		weight = 600
	}
	value, _, _ := gdi.NewProc("CreateFontW").Call(-w.scale(size), 0, 0, 0, weight, 0, 0, 0, 1, 0, 0, 5, 0,
		uintptr(unsafe.Pointer(utf16("Segoe UI"))))
	return value
}

func (w *window) control(kind, label string, id, style, font uintptr, x, y, width, height int) uintptr {
	ex := uintptr(0)
	if kind == "EDIT" {
		ex = 0x200
	} // WS_EX_CLIENTEDGE
	h, _, _ := createWindow.Call(ex, uintptr(unsafe.Pointer(utf16(kind))), uintptr(unsafe.Pointer(utf16(label))),
		wsChild|wsVisible|style, w.scale(x), w.scale(y), w.scale(width), w.scale(height), w.handle, id, uintptr(w.instance), 0)
	if h != 0 {
		sendMessage.Call(h, wmSetFont, font, 1)
	}
	return h
}

func (w *window) create() bool {
	if err := windows.GetModuleHandleEx(windows.GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, nil, &w.instance); err != nil {
		return false
	}
	dpi := user.NewProc("GetDpiForSystem")
	w.dpi = 96
	if dpi.Find() == nil {
		value, _, _ := dpi.Call()
		if value >= 96 && value <= 768 {
			w.dpi = int(value)
		}
	}
	wc := windowClass{instance: w.instance, proc: windows.NewCallback(windowProc), class: utf16(launcherClass), background: 16}
	wc.size = uint32(unsafe.Sizeof(wc))
	wc.cursor, _, _ = user.NewProc("LoadCursorW").Call(0, 32512)
	wc.icon, _, _ = user.NewProc("LoadIconW").Call(uintptr(w.instance), 1)
	if atom, _, _ := user.NewProc("RegisterClassExW").Call(uintptr(unsafe.Pointer(&wc))); atom == 0 {
		return false
	}
	const style = 0x00c00000 | 0x00080000 | 0x00020000 // caption, system menu, minimize
	w.handle, _, _ = createWindow.Call(0, uintptr(unsafe.Pointer(wc.class)), uintptr(unsafe.Pointer(utf16("AMC Preview"))),
		style, cwUseDefault, cwUseDefault, w.scale(548), w.scale(425), 0, 0, uintptr(w.instance), 0)
	runtime.KeepAlive(wc)
	return w.handle != 0
}

func showLauncher(folder string, run func(context.Context, string, func(event)) string) bool {
	// The caller locks this thread. S_FALSE means COM was initialized in the same mode.
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED); err != nil && err != syscall.Errno(1) {
		return false
	}
	defer windows.CoUninitialize()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	w := &window{folder: folder, cancel: cancel, queue: make(chan event, 8)}
	launcher = w
	defer func() { launcher = nil }()
	if !w.create() {
		return false
	}
	defer user.NewProc("UnregisterClassW").Call(uintptr(unsafe.Pointer(utf16(launcherClass))), uintptr(w.instance))
	defer w.closeWorkspace()
	plain, title := w.font(16, false), w.font(23, true)
	defer gdi.NewProc("DeleteObject").Call(plain)
	defer gdi.NewProc("DeleteObject").Call(title)
	w.title = w.control("STATIC", "", 0, 0, title, 26, 20, 478, 36)
	w.body = w.control("STATIC", "", 0, 0, plain, 26, 67, 475, 84)
	w.code = w.control("EDIT", "", 0, wsTabStop|0x800|1, plain, 26, 157, 474, 33) // read-only centered edit
	w.open = w.control("BUTTON", "&Open workspace", openID, wsTabStop|1, plain, 26, 218, 222, 42)
	w.stop = w.control("BUTTON", "&Stop AMC", stopID, wsTabStop, plain, 340, 218, 160, 42)
	w.idLabel = w.control("STATIC", "&Recorder fingerprint  ·  Save a copy to check receipts later.", 0, 0, plain, 26, 272, 475, 24)
	w.recorder = w.control("EDIT", "", recorderID, wsTabStop|0x800|0x80, plain, 26, 299, 474, 30)
	note := w.control("STATIC", "Local preview  ·  Use made-up data while testing.", 0, 0, plain, 26, 344, 475, 24)
	if w.title == 0 || w.body == 0 || w.code == 0 || w.open == 0 || w.stop == 0 || w.idLabel == 0 || w.recorder == 0 || note == 0 {
		return false
	}
	if timer, _, _ := user.NewProc("SetTimer").Call(w.handle, 1, 150, 0); timer == 0 {
		return false
	}
	w.paint()
	showWindow.Call(w.handle, windows.SW_SHOWNORMAL)
	go func() {
		phase := run(ctx, folder, func(e event) { w.queue <- e })
		w.queue <- event{Kind: "finished", Phase: phase}
	}()
	receive, dialog, translate, dispatch := user.NewProc("GetMessageW"), user.NewProc("IsDialogMessageW"), user.NewProc("TranslateMessage"), user.NewProc("DispatchMessageW")
	isChild := user.NewProc("IsChild")
	for {
		var m message
		result, _, _ := receive.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(result) <= 0 {
			return int32(result) == 0
		}
		// The launcher owns its hotkeys. Let WebView2 handle Tab, Escape and text input inside the workspace.
		if child, _, _ := isChild.Call(w.handle, m.handle); child != 0 || m.handle == w.handle {
			if handled, _, _ := dialog.Call(w.handle, uintptr(unsafe.Pointer(&m))); handled != 0 {
				continue
			}
		}
		translate.Call(uintptr(unsafe.Pointer(&m)))
		dispatch.Call(uintptr(unsafe.Pointer(&m)))
	}
}
