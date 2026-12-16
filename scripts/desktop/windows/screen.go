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
	"webview":    "AMC needs Microsoft Edge WebView2 Runtime. Install or update the Evergreen Runtime from Microsoft or ask your IT team. Then open AMC Preview again.",
	"enrollment": "Setup stopped before AMC could confirm the first account and its sign-in link. Keep your protected profile and workspace together. Recover the account before trying to sign in.",
	"policy":     "Studio could not verify your workspace settings. Keep your records intact. Restore the matching signed settings from a trusted backup before opening AMC again.",
	"profile":    "Sign in to Windows with the account you used for AMC. Keep the entire AMC Preview folder together, including preview.dat. Restore a matching backup if files are missing.",
	"accounts":   "AMC could not verify the saved accounts. First setup stays closed. Restore the matching workspace and protected profile from a trusted backup.",
	"recorder":   "The recorder could not prove its identity. Your records stay in place. Check that this workspace and its Windows profile came from the same backup.",
	"initialize": "AMC could not finish creating the workspace. Keep your AMC Preview folder intact for recovery. Check that your account can write to its local application folder.",
	"engine":     "AMC could not verify its runtime. Keep your workspace intact and obtain a trusted copy of the app. Check the file’s published fingerprint before opening it.",
	"lock":       "Look for another AMC Preview window and use it to open Studio. If the previous window just closed, wait a moment and try again.",
	"isolate":    "Windows could not start the supervised session. Check your organization’s app settings with your administrator.",
	"startup":    "Studio took too long to start. Wait a moment and open AMC Preview again. Keep the workspace and profile together.",
	"close":      "Studio could not confirm a clean shutdown. Reopen AMC and check your latest run before trying it again.",
	"studio":     "Close any other AMC Preview instance and try again. AMC needs local ports 33230–33232 and 39464. Keep your existing workspace intact.",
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
		return page{title: "Studio stopped", body: body}
	}
	if s.closing {
		return page{title: "Closing Studio", body: "Wait while AMC finishes saving your workspace."}
	}
	switch s.current.Kind {
	case "ready":
		if s.current.Code == "" {
			return page{title: "Your workspace is ready", body: "Choose Open workspace. Sign in and choose an Industry Pack. Keep this window open while you work.", open: true}
		}
		if now.UnixMilli() >= s.current.ExpiresAtMs {
			return page{title: "Your setup code expired", body: "Stop AMC and open it again for a fresh code. Your workspace will be here when you return."}
		}
		return page{title: "Set up your first account", body: "Copy this private code with Ctrl+C. Choose Open workspace. Paste the code within 10 minutes. Choose a password and pair your authenticator.", code: s.current.Code, open: true}
	case "claimed":
		return page{title: "Finish signing in", body: "Continue in the AMC workspace. Pair your authenticator, then save the recovery codes somewhere private before you continue.", open: true}
	case "starting":
		return page{title: "Opening your workspace", body: "AMC is checking the recorder that signs your receipts. Keep this window open until Studio is ready."}
	}
	return page{title: "Preparing AMC", body: "AMC is checking the files that run Studio. The first start takes longer while Windows sets up the app for your account."}
}
