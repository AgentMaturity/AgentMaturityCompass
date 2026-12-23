package main

import "time"

type screen struct {
	current                            event
	finished, closing, workspaceFailed bool
}

type page struct {
	title, body, code string
	recorder          string
	open              bool
}

func (s *screen) receive(e event) {
	s.current = e
	if e.Kind == "finished" {
		s.finished = true
	}
}

func (s *screen) close() {
	s.closing = true
	s.current.Code = ""
}

var failureText = map[string]string{
	"webview":    "AMC needs Microsoft Edge WebView2. Install or update the Evergreen Runtime from Microsoft, then open AMC again.",
	"enrollment": "AMC could not confirm your first account. Recover it before trying again. Keep the workspace and Windows profile together.",
	"policy":     "AMC could not check your workspace settings. Restore the signed settings from a trusted backup.",
	"profile":    "Open AMC with the same Windows account as before. If files are missing, restore the whole AMC Preview folder, including preview.dat.",
	"accounts":   "AMC could not check the saved accounts. Restore the workspace and protected profile from the same backup.",
	"recorder":   "AMC could not match your recorder to this workspace. Restore the workspace and Windows profile together.",
	"initialize": "AMC could not save your workspace. Check free space and whether Windows lets you write to the local app folder.",
	"engine":     "AMC could not check its files. Get a fresh copy from a trusted source and check its fingerprint.",
	"lock":       "Another copy of AMC is running. Use that window or wait for it to close and try again.",
	"isolate":    "Windows could not start AMC. Ask your administrator to check which apps you can run.",
	"startup":    "AMC took too long to start. Wait a moment and open AMC again.",
	"close":      "AMC could not confirm it stopped. Reopen AMC and check your latest run before trying it again.",
	"studio":     "AMC could not start. Close any other copy and check that ports 33230–33232 and 39464 are free.",
}

func (s screen) page(now time.Time) page {
	p := s.content(now)
	if p.open && s.workspaceFailed {
		p.title = "The workspace could not open"
		p.body = "Choose Open workspace to try again. If this continues, stop AMC and update Microsoft Edge WebView2 Runtime. Keep your workspace files in place."
	}
	if p.open && fingerprint.MatchString(s.current.Fingerprint) {
		p.recorder = s.current.Fingerprint
	}
	return p
}

func (s screen) content(now time.Time) page {
	if s.finished {
		body := failureText[s.current.Phase]
		if body == "" {
			body = "Keep the AMC Preview folder intact and try opening AMC again. Contact support if this keeps happening."
		}
		title := "AMC is stopped"
		if s.current.Phase == "close" || s.current.Phase == "lock" {
			title = "Check the running copy of AMC"
		}
		return page{title: title, body: body}
	}
	if s.closing {
		return page{title: "Stopping AMC", body: "Wait while AMC finishes saving your workspace."}
	}
	switch s.current.Kind {
	case "ready":
		if s.current.Code == "" {
			return page{title: "Your workspace is ready", body: "Choose Open workspace and sign in. Keep this window open while you work.", open: true}
		}
		if now.UnixMilli() >= s.current.ExpiresAtMs {
			return page{title: "Your setup code expired", body: "Stop AMC and open it again for a fresh code. Your workspace will be here when you return."}
		}
		return page{title: "Set up your first account", body: "Copy this private code with Ctrl+C. Choose Open workspace. Paste the code within 10 minutes. Choose a password and pair your authenticator.", code: s.current.Code, open: true}
	case "claimed":
		return page{title: "Finish signing in", body: "Continue in the AMC workspace. Pair your authenticator, then save the recovery codes somewhere private before you continue.", open: true}
	case "starting":
		return page{title: "Starting AMC", body: "Starting the record book"}
	}
	return page{title: "Starting AMC", body: "Checking AMC on this computer"}
}
