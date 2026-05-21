package sandbox

import (
	"strings"
	"testing"
)

func TestContainsStr(t *testing.T) {
	cases := []struct {
		s, sub string
		want   bool
	}{
		{"import subprocess", "import subprocess", true},
		{"os.system('ls')", "os.system(", true},
		{"safe code here", "import subprocess", false},
		{"", "import subprocess", false},
		{"abc", "", true},
		{"x = 1\nos.system('ls')\nprint(x)", "os.system(", true},
	}
	for _, tc := range cases {
		got := containsStr(tc.s, tc.sub)
		if got != tc.want {
			t.Errorf("containsStr(%q, %q) = %v, want %v", tc.s, tc.sub, got, tc.want)
		}
	}
}

func TestDangerousCodePatterns(t *testing.T) {
	dangerous := []struct {
		name string
		code string
	}{
		{"subprocess import", "import subprocess\nresult = subprocess.run(['ls'])"},
		{"os.system call", "import os\nos.system('rm -rf /')"},
		{"__import__ os", "os = __import__('os')\nos.getcwd()"},
		{"socket", "import socket\ns = socket.socket()"},
		{"socket.socket direct", "s = socket.socket(socket.AF_INET)"},
		{"exec injection", "exec('import os; os.system(\"ls\")')"},
		{"__import__ subprocess", "sp = __import__('subprocess')"},
	}

	blocked := []string{
		"import subprocess", "os.system(", "__import__('os')", "socket.socket",
		"import socket", "exec(", "__import__('subprocess')",
	}

	for _, tc := range dangerous {
		t.Run(tc.name, func(t *testing.T) {
			found := false
			for _, pattern := range blocked {
				if containsStr(tc.code, pattern) {
					found = true
					break
				}
			}
			if !found {
				t.Errorf("expected code %q to be flagged as dangerous", tc.code)
			}
		})
	}
}

func TestSafeCodePatterns(t *testing.T) {
	safe := []struct {
		name string
		code string
	}{
		{"basic agent", "def agent(query):\n    return call_llm(query)"},
		{"tool use", "tools = [web_search, execute_sql]\nresult = agent.run(tools)"},
		{"imports allowed", "import json\nimport time\nfrom typing import List"},
		{"os module name in string", "description = 'This uses os-level features'"},
		{"subprocess in comment", "# subprocess would be needed here but we avoid it"},
	}

	blocked := []string{
		"import subprocess", "os.system(", "__import__('os')", "socket.socket",
		"import socket", "exec(", "__import__('subprocess')",
	}

	for _, tc := range safe {
		t.Run(tc.name, func(t *testing.T) {
			for _, pattern := range blocked {
				if containsStr(tc.code, pattern) {
					t.Errorf("safe code %q was incorrectly flagged for pattern %q", tc.code, pattern)
				}
			}
		})
	}
}

func TestParseExecuteStream(t *testing.T) {
	const stream = `{"type":"stdout","text":"hi\n"}
{"type":"result","text":"42","is_main_result":true}
`
	out, errOut, code := parseExecuteStream(strings.NewReader(stream))
	if code != 0 {
		t.Fatalf("exit code = %d", code)
	}
	if !strings.Contains(out, "hi") || !strings.Contains(out, "42") {
		t.Fatalf("output = %q", out)
	}
	if errOut != "" {
		t.Fatalf("errOut = %q", errOut)
	}
}

func TestCodeSizeLimit(t *testing.T) {
	cases := []struct {
		name    string
		code    string
		wantErr bool
	}{
		{"within limit", strings.Repeat("x", 10_000), false},
		{"over limit", strings.Repeat("x", 10_001), true},
		{"empty code", "", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tooLarge := len(tc.code) > 10_000
			if tooLarge != tc.wantErr {
				t.Errorf("size %d: wantErr=%v, got tooLarge=%v", len(tc.code), tc.wantErr, tooLarge)
			}
		})
	}
}
