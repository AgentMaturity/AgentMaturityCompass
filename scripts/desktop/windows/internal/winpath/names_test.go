package winpath

import "testing"

func TestDirectoriesAndNames(t *testing.T) {
	accepted := []string{"runtime/core/node.exe", "runtime/core/worker.js", "runtime/@team/module/.index", "Session.exe"}
	for _, bad := range []string{"", ".", "../skip", "/outside", "x//x", "data/a:b", "con.txt", "x/Nul", "x/COM².in", "x/space ", "x/side.", "x/\x01",
		"runtime/core", "runtime/core/NODE.exe", "runtime/core/node.exe", "runtime/core/node.exe/other", "Runtime/tool", "runtime/@Team/b/other", "session.exe/a"} {
		t.Run(bad, func(t *testing.T) {
			index := New()
			for _, name := range accepted {
				if !index.AddFile(name) {
					t.Fatal(name)
				}
			}
			if !index.Dirs["runtime/@team"] || index.Dirs["Session.exe"] {
				t.Fatal(index.Dirs)
			}
			if index.AddFile(bad) {
				t.Fatal("accepted", bad)
			}
		})
	}
}
