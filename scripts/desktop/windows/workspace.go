package main

import (
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

// The loader appends a channel name for preview builds. Use the installed
// Evergreen Runtime so opening AMC never selects a preview browser.
var runtimeVersion = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$`)

func evergreenRuntime(version string) bool { return runtimeVersion.MatchString(version) }

func studioHost() string       { return "127.0.0.1:" + strconv.Itoa(studioPort) }
func workspaceAddress() string { return "http://" + studioHost() + "/console/a4?try=1" }

// Only the app's supervised Studio belongs in the workspace. A different port
// on the same PC can belong to an entirely different application.
func inWorkspace(address string) bool {
	u, err := url.Parse(address)
	return err == nil && u.Scheme == "http" && u.Host == studioHost() && u.User == nil
}

// Use the provider's own sign-in screen only after a user click. Never forward
// an AMC page, setup code, cookie, or arbitrary link to the system handler.
func providerSignIn(address string, clicked bool) bool {
	if !clicked {
		return false
	}
	u, err := url.Parse(address)
	return err == nil && u.Scheme == "https" && u.Host == "auth.openai.com" && u.User == nil &&
		u.EscapedPath() == "/api/accounts/authorize" && u.Fragment == "" && u.RawQuery != ""
}

// Keep the same evidence formats as the Mac preview's StudioDownloads.h.
// WebView2 handles the file picker and chooses the destination on this PC.
var exportName = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{M}\p{N}_. +()-]*\.(json|csv|txt|pdf|md|zip|jsonl|yaml|yml|amcaudit)$`)

func workspaceDownload(address, name string) bool {
	root := "http://" + studioHost()
	if address == root+"/console/assets/check-evidence.html" {
		return strings.EqualFold(name, "Check AMC evidence.html") || strings.EqualFold(name, "check-evidence.html")
	}
	return strings.HasPrefix(address, "blob:"+root+"/") && utf8.RuneCountInString(name) <= 180 && exportName.MatchString(name)
}
