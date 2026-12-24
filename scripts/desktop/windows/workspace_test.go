package main

import (
	"strings"
	"testing"
	"time"
)

func TestWorkspaceOnlyOpensTheLocalApp(t *testing.T) {
	now := time.Now()
	s := screen{}
	s.receive(event{Kind: "ready", Port: studioPort, Code: strings.Repeat("a", 32), ExpiresAtMs: now.Add(time.Minute).UnixMilli()})
	if !s.page(now).open || !strings.Contains(s.page(now).body, "Open workspace") {
		t.Fatal("setup directions must use the desktop action")
	}
	s.receive(event{Kind: "claimed"})
	if !s.page(now).open || strings.Contains(s.page(now).body, "browser") {
		t.Fatal("setup must stay in AMC")
	}
	const root = "http://127.0.0.1:33232"
	if workspaceAddress() != root+"/console/chat" {
		t.Fatal("unexpected workspace page")
	}
	for _, address := range []string{workspaceAddress(), root + "/console/login?return=%2Fconsole%2Fa4", root + "/console/a4Project?project=one#stage"} {
		if !inWorkspace(address) {
			t.Error("expected local workspace", address)
		}
	}
	for _, address := range []string{"", root + "0/console", root + "@another.invalid/console", "https://127.0.0.1:33232/console", "http://127.0.0.1:33231/console", "http://user@127.0.0.1:33232/", "file:///console", "https://example.com/", "blob:" + root + "/id"} {
		if inWorkspace(address) {
			t.Error("unexpected navigation", address)
		}
	}
}

func TestOnlyExplicitProviderSignInLeavesAMC(t *testing.T) {
	login := "https://auth.openai.com/api/accounts/authorize?state=fictional"
	if !providerSignIn(login, true) || providerSignIn(login, false) {
		t.Fatal("require the owner's link click")
	}
	for _, link := range []string{workspaceAddress(), "https://example.com/", "http://auth.openai.com/api/accounts/authorize", login + "#fragment", "https://auth.openai.com/unknown", "https://auth.openai.com:9876/api/accounts/authorize"} {
		if providerSignIn(link, true) {
			t.Error("unexpected handoff", link)
		}
	}
}

func TestDesktopReceiptTypes(t *testing.T) {
	const base = "http://127.0.0.1:33232"
	const blob = "blob:" + base + "/abc"
	for _, name := range []string{"AMC-drafts.zip", "Check list (1).csv", "run.json", "sample.txt", "AMC-reply-checks.json", "actions.jsonl",
		"Größe.md", "résumé.txt", "- fix this list.md", "_plan.md", "見積もり.csv", "case-0123456789abcdef.amcaudit", "north-clinic.amcaudit", strings.Repeat("見", 170) + ".csv"} {
		if !workspaceDownload(blob, name) {
			t.Error("valid AMC export", name)
		}
	}
	if !workspaceDownload(base+"/console/assets/check-evidence.html", "Check AMC evidence.html") {
		t.Error("offline checker")
	}
	for _, row := range [][2]string{{blob, "other.html"}, {blob, "bad.exe"}, {blob, "report.pdf.exe"}, {blob, "../x.md"}, {blob, ".hidden.txt"}, {blob, "good\u202Etxt.md"}, {blob, strings.Repeat("a", 180) + ".csv"}, {"blob:https://other.invalid/file", "reply.txt"}, {base + "/another", "report.csv"}, {base + "/console/assets/check-evidence.html", "setup.exe"}} {
		if workspaceDownload(row[0], row[1]) {
			t.Error("unexpected file", row)
		}
	}
}

func TestWorkspacePrerequisiteAndRecovery(t *testing.T) {
	now := time.Now()
	for _, v := range []string{"", "1.0", "122.2.1.2 beta", "110.0.123.4 canary"} {
		if evergreenRuntime(v) {
			t.Errorf("unexpected runtime %q", v)
		}
	}
	if !evergreenRuntime("130.0.2849.80") {
		t.Fatal("missing Evergreen runtime")
	}
	s := screen{}
	s.receive(event{Kind: "finished", Phase: "webview"})
	if p := s.page(now); p.open || !strings.Contains(p.body, "WebView2") || !strings.Contains(p.body, "Evergreen") {
		t.Fatal("show a local recovery path before setup")
	}
	s = screen{}
	pin, code := strings.Repeat("1", 64), strings.Repeat("a", 32)
	s.receive(event{Kind: "ready", Port: studioPort, Fingerprint: pin, Code: code, ExpiresAtMs: now.Add(time.Minute).UnixMilli()})
	s.workspaceFailed = true
	if p := s.page(now); !p.open || !strings.Contains(p.body, "Open workspace") || p.code != code || p.recorder != pin {
		t.Fatal("retry must keep the current code and recorder available")
	}
	if p := s.page(now.Add(2 * time.Minute)); p.open || p.code != "" || p.recorder != "" {
		t.Fatal("an expired code cannot be retried")
	}
	s.receive(event{Kind: "claimed", Fingerprint: pin})
	if p := s.page(now); p.code != "" || !p.open || p.recorder != pin {
		t.Fatal("do not show a used code")
	}
	s.close()
	if p := s.page(now); p.open || p.code != "" || p.recorder != "" {
		t.Fatal("closing must override workspace recovery")
	}
}
