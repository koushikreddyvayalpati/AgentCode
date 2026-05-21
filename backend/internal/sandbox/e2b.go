package sandbox

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/agentcode/backend/pkg/config"
)

// Current E2B platform API (not legacy api.e2b.dev).
const (
	e2bPlatformURL             = "https://api.e2b.app"
	codeInterpreterJupyterPort = 49999
	defaultE2BTemplate         = "code-interpreter-v1"

	// maxConcurrentSandboxes caps simultaneous in-flight E2B sandbox
	// creations. Each creation ties up an HTTP connection and counts
	// against the E2B API quota. Without this, a traffic spike can
	// exhaust the quota for all users simultaneously.
	maxConcurrentSandboxes = 12

	// sandboxCreateTimeout is separate from the overall execution timeout.
	// If E2B's control plane is slow, we fail fast rather than blocking
	// the user's request for the full execution window.
	sandboxCreateTimeout = 20 * time.Second

	// maxRetries is the number of times RunCode retries on transient E2B
	// 5xx errors before giving up. Does not retry on 4xx (user errors).
	maxRetries = 2
)

var (
	ErrCodeTooLarge     = errors.New("code exceeds 10KB limit")
	ErrDangerousCode    = errors.New("code contains dangerous patterns")
	ErrE2BNotConfigured = errors.New("E2B_API_KEY is not set")
)

// runtimeVersions documents the runtime versions installed in the
// E2B code-interpreter-v1 template. Surfaced to users so they know
// exactly what environment executed their code.
var runtimeVersions = map[string]string{
	"python":     "Python 3.11",
	"javascript": "Node.js 18",
	"typescript": "Node.js 18 / ts-node 10",
	"bash":       "Bash 5.2",
	"go":         "Go 1.21",
	"java":       "OpenJDK 17",
	"r":          "R 4.3",
	"rust":       "Rust 1.75",
	"cpp":        "g++ 12 (C++17)",
}

type E2BClient struct {
	apiKey     string
	templateID string
	maxRuntime int
	http       *http.Client
	// sem limits concurrent sandbox creations to maxConcurrentSandboxes.
	// Buffered channel: acquiring = send, releasing = receive.
	sem chan struct{}
}

func NewE2BClient(cfg *config.Config) *E2BClient {
	tpl := cfg.E2BTemplateID
	if tpl == "" {
		tpl = defaultE2BTemplate
	}
	return &E2BClient{
		apiKey:     cfg.E2BAPIKey,
		templateID: tpl,
		maxRuntime: cfg.E2BMaxRuntimeSecs,
		http:       &http.Client{Timeout: time.Duration(cfg.E2BMaxRuntimeSecs+45) * time.Second},
		sem:        make(chan struct{}, maxConcurrentSandboxes),
	}
}

// acquire blocks until a concurrency slot is available or ctx is done.
func (c *E2BClient) acquire(ctx context.Context) error {
	select {
	case c.sem <- struct{}{}:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("sandbox queue full — too many concurrent executions, please retry")
	}
}

func (c *E2BClient) release() { <-c.sem }

type RunResult struct {
	Output         string `json:"output"`
	Error          string `json:"error"`
	ExitCode       int    `json:"exit_code"`
	Duration       int    `json:"duration_ms"`
	RuntimeVersion string `json:"runtime_version"` // e.g. "Python 3.11"
}

type createSandboxReq struct {
	TemplateID           string `json:"templateID"`
	Timeout              int    `json:"timeout"`
	Secure               bool   `json:"secure"`
	AllowInternetAccess  bool   `json:"allow_internet_access"`
}

type createSandboxResp struct {
	SandboxID            string  `json:"sandboxID"`
	EnvdAccessToken      *string `json:"envdAccessToken"`
	TrafficAccessToken   *string `json:"trafficAccessToken"`
}

// RunCode creates a code-interpreter sandbox, runs code via the Jupyter /execute HTTP API
// (same path as @e2b/code-interpreter), then deletes the sandbox.
//
// Concurrency: at most maxConcurrentSandboxes creations are in-flight simultaneously.
// Retries: up to maxRetries on transient E2B 5xx errors (not retried on 4xx or user errors).
func (c *E2BClient) RunCode(ctx context.Context, code, language string) (*RunResult, error) {
	start := time.Now()
	if c.apiKey == "" {
		return nil, ErrE2BNotConfigured
	}
	if len(code) > 10_000 {
		return nil, ErrCodeTooLarge
	}

	lang, err := normalizeE2BLanguage(language)
	if err != nil {
		return nil, err
	}

	// Dangerous-pattern check only applies to user-supplied Python code.
	// Non-Python code is wrapped in our own controlled Python subprocess shim
	// (see buildExecutionCode) so user code never runs as Python directly.
	if lang == "python" {
		blocked := []string{
			"import subprocess", "os.system(", "__import__('os')", "socket.socket",
			"import socket", "exec(", "__import__('subprocess')",
		}
		for _, pattern := range blocked {
			if containsStr(code, pattern) {
				return nil, ErrDangerousCode
			}
		}
	}

	// Build the code that will actually be sent to E2B's Jupyter Python kernel.
	// For Python this is the user's code unchanged; for all other languages it
	// is a base64-based subprocess shim that runs the code with the correct runtime.
	execCode := buildExecutionCode(code, lang)

	// Enforce concurrency cap. This blocks until a slot is free or ctx is cancelled.
	if err := c.acquire(ctx); err != nil {
		return nil, err
	}
	defer c.release()

	// Retry loop: transient E2B 5xx errors are retried with exponential backoff.
	// 4xx errors and user-code errors are not retried.
	var lastErr error
	for attempt := 0; attempt <= maxRetries; attempt++ {
		if attempt > 0 {
			backoff := time.Duration(100<<uint(attempt-1)) * time.Millisecond // 100ms, 200ms
			slog.Info("e2b retry", "attempt", attempt, "backoff_ms", backoff.Milliseconds(), "lang", lang)
			select {
			case <-time.After(backoff):
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}

		result, err := c.runOnce(ctx, execCode, lang, start)
		if err == nil {
			result.RuntimeVersion = runtimeVersions[lang]
			return result, nil
		}

		// Do not retry on non-transient errors.
		if isNonTransient(err) {
			return nil, err
		}
		slog.Warn("e2b transient error", "attempt", attempt, "err", err)
		lastErr = err
	}
	return nil, fmt.Errorf("e2b failed after %d attempts: %w", maxRetries+1, lastErr)
}

// isNonTransient returns true for errors that should not be retried.
func isNonTransient(err error) bool {
	if errors.Is(err, ErrCodeTooLarge) || errors.Is(err, ErrDangerousCode) ||
		errors.Is(err, ErrUnsupportedLanguage) || errors.Is(err, ErrE2BNotConfigured) {
		return true
	}
	// 4xx HTTP errors embedded in error string are non-transient.
	msg := err.Error()
	for _, code := range []string{"http 400", "http 401", "http 403", "http 404", "http 422"} {
		if strings.Contains(msg, code) {
			return true
		}
	}
	return false
}

// runOnce performs a single sandbox-create → execute → delete cycle.
func (c *E2BClient) runOnce(ctx context.Context, execCode, lang string, start time.Time) (*RunResult, error) {
	// Use a tighter timeout for sandbox creation to fail fast when E2B's
	// control plane is slow, without cancelling the broader execution context.
	createCtx, createCancel := context.WithTimeout(ctx, sandboxCreateTimeout)
	defer createCancel()

	sandboxID, envdTok, trafficTok, err := c.createSandbox(createCtx)
	if err != nil {
		return nil, err
	}
	defer c.deleteSandbox(sandboxID)

	execURL := fmt.Sprintf("https://%d-%s.e2b.app/execute", codeInterpreterJupyterPort, sandboxID)
	body := map[string]any{"code": execCode}

	b, err := json.Marshal(body)
	if err != nil {
		return nil, fmt.Errorf("marshal execute body: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, execURL, bytes.NewReader(b))
	if err != nil {
		return nil, fmt.Errorf("create execute request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if envdTok != "" {
		req.Header.Set("X-Access-Token", envdTok)
	}
	if trafficTok != "" {
		req.Header.Set("E2B-Traffic-Access-Token", trafficTok)
	}

	resp, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("e2b execute request: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 400 {
		slurp, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return nil, fmt.Errorf("e2b execute http %d: %s", resp.StatusCode, strings.TrimSpace(string(slurp)))
	}

	out, errStr, exitCode := parseExecuteStream(resp.Body)
	duration := int(time.Since(start).Milliseconds())
	return &RunResult{
		Output:   stripE2BInternalLines(out),
		Error:    stripE2BInternalLines(errStr),
		ExitCode: exitCode,
		Duration: duration,
	}, nil
}

func (c *E2BClient) createSandbox(ctx context.Context) (sandboxID, envdTok, trafficTok string, err error) {
	timeout := c.maxRuntime
	if timeout < 60 {
		timeout = 60
	}
	payload := createSandboxReq{
		TemplateID:          c.templateID,
		Timeout:             timeout,
		Secure:              true,
		AllowInternetAccess: true,
	}
	b, err := json.Marshal(payload)
	if err != nil {
		return "", "", "", fmt.Errorf("marshal create sandbox: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e2bPlatformURL+"/sandboxes", bytes.NewReader(b))
	if err != nil {
		return "", "", "", fmt.Errorf("create sandbox request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-API-Key", c.apiKey)

	resp, err := c.http.Do(req)
	if err != nil {
		return "", "", "", fmt.Errorf("e2b create sandbox: %w", err)
	}
	defer resp.Body.Close()

	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
	if resp.StatusCode >= 400 {
		return "", "", "", fmt.Errorf("e2b create sandbox http %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}

	var created createSandboxResp
	if err := json.Unmarshal(raw, &created); err != nil {
		return "", "", "", fmt.Errorf("decode create sandbox: %w", err)
	}
	if created.SandboxID == "" {
		return "", "", "", fmt.Errorf("e2b create sandbox: empty sandboxID")
	}
	if created.EnvdAccessToken != nil {
		envdTok = *created.EnvdAccessToken
	}
	if created.TrafficAccessToken != nil {
		trafficTok = *created.TrafficAccessToken
	}
	return created.SandboxID, envdTok, trafficTok, nil
}

func (c *E2BClient) deleteSandbox(sandboxID string) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, e2bPlatformURL+"/sandboxes/"+sandboxID, nil)
	if err != nil {
		return
	}
	req.Header.Set("X-API-Key", c.apiKey)
	_, _ = c.http.Do(req)
}

// parseExecuteStream reads newline-delimited JSON from POST /execute (see @e2b/code-interpreter messaging.ts).
func parseExecuteStream(r io.Reader) (output string, errOut string, exitCode int) {
	var stdout, stderr strings.Builder
	var execErrName, execErrVal, execErrTB string
	var mainText string

	sc := bufio.NewScanner(r)
	buf := make([]byte, 0, 64*1024)
	sc.Buffer(buf, 1024*1024)

	for sc.Scan() {
		line := bytes.TrimSpace(sc.Bytes())
		if len(line) == 0 {
			continue
		}
		var head struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal(line, &head); err != nil {
			continue
		}
		switch head.Type {
		case "stdout":
			var m struct {
				Text string `json:"text"`
			}
			_ = json.Unmarshal(line, &m)
			stdout.WriteString(m.Text)
		case "stderr":
			var m struct {
				Text string `json:"text"`
			}
			_ = json.Unmarshal(line, &m)
			stderr.WriteString(m.Text)
		case "error":
			var m struct {
				Name      string `json:"name"`
				Value     string `json:"value"`
				Traceback string `json:"traceback"`
			}
			_ = json.Unmarshal(line, &m)
			execErrName, execErrVal, execErrTB = m.Name, m.Value, m.Traceback
		case "result":
			var m struct {
				Text         string `json:"text"`
				IsMainResult bool   `json:"is_main_result"`
			}
			_ = json.Unmarshal(line, &m)
			if m.IsMainResult && m.Text != "" {
				mainText = m.Text
			}
		}
	}

	out := stdout.String()
	if mainText != "" {
		if out != "" {
			out = out + "\n" + mainText
		} else {
			out = mainText
		}
	}

	errMsg := stderr.String()
	if execErrName != "" || execErrVal != "" {
		chunk := strings.TrimSpace(fmt.Sprintf("%s: %s", execErrName, execErrVal))
		if execErrTB != "" {
			if chunk != "" {
				chunk += "\n" + execErrTB
			} else {
				chunk = execErrTB
			}
		}
		if errMsg != "" {
			errMsg = errMsg + "\n" + chunk
		} else {
			errMsg = chunk
		}
		exitCode = 1
	} else if errMsg != "" {
		exitCode = 1
	}

	return out, strings.TrimSpace(errMsg), exitCode
}

// ErrUnsupportedLanguage is returned when the requested language is not
// supported by the E2B code-interpreter Jupyter kernel.
var ErrUnsupportedLanguage = errors.New("unsupported language for sandbox execution")

// langSpec describes how to execute a language inside the E2B sandbox.
// Non-Python languages are executed by a Python subprocess shim that:
//  1. base64-decodes the user's code (no injection risk)
//  2. writes it to a temp file with the correct extension
//  3. runs it with the language runtime via subprocess
//  4. streams stdout/stderr back through the Jupyter cell
type langSpec struct {
	suffix string   // temp file extension
	args   []string // argv prefix: args + [filename] forms the full command
	// javaClass is set for Java so the correct class name is compiled/run
	javaClass string
}

// e2bLanguages is the supported set. All runtimes are pre-installed in the
// E2B code-interpreter-v1 template (Debian-based full Linux VM).
var e2bLanguages = map[string]langSpec{
	"python":     {suffix: ".py"},                                                 // native Jupyter — no subprocess needed
	"javascript": {suffix: ".js",   args: []string{"node"}},
	"typescript": {suffix: ".ts",   args: []string{"npx", "--yes", "ts-node", "--skipProject"}},
	"bash":       {suffix: ".sh",   args: []string{"bash"}},
	"go":         {suffix: ".go",   args: []string{"go", "run"}},
	"java":       {suffix: ".java", javaClass: "Main"},                            // special: javac + java
	"r":          {suffix: ".r",    args: []string{"Rscript"}},
	"rust":       {suffix: ".rs",   args: []string{"sh", "-c"}},                   // special: rustc + run
	"cpp":        {suffix: ".cpp",  args: []string{"sh", "-c"}},                   // special: g++ + run
}

// normalizeE2BLanguage returns the canonical language key or an error for
// unsupported languages.
func normalizeE2BLanguage(s string) (string, error) {
	l := strings.ToLower(strings.TrimSpace(s))
	if l == "" {
		return "python", nil
	}
	if _, ok := e2bLanguages[l]; ok {
		return l, nil
	}
	supported := make([]string, 0, len(e2bLanguages))
	for k := range e2bLanguages {
		supported = append(supported, k)
	}
	return "", fmt.Errorf("%w: %q (supported: %s)", ErrUnsupportedLanguage, s, strings.Join(supported, ", "))
}

// pyList renders a Go string slice as a Python list literal: ["a","b","c"]
func pyList(args []string) string {
	q := make([]string, len(args))
	for i, a := range args {
		q[i] = fmt.Sprintf("%q", a)
	}
	return "[" + strings.Join(q, ", ") + "]"
}

// buildExecutionCode returns the code that will be submitted to E2B's Jupyter
// Python kernel. For Python, this is the user's code unchanged. For every
// other language, it is a small Python subprocess shim that:
//   - embeds the user code as base64 (safe against any injection)
//   - writes it to a temp file
//   - executes it with the correct runtime binary
//   - forwards stdout/stderr and exit code
func buildExecutionCode(userCode, language string) string {
	if language == "python" {
		return userCode
	}

	b64 := base64.StdEncoding.EncodeToString([]byte(userCode))
	spec := e2bLanguages[language]

	switch language {
	case "java":
		// Java requires: javac Main.java && java -cp <dir> Main
		return fmt.Sprintf(`
import base64, subprocess, tempfile, os, sys, shutil
_c = base64.b64decode(%q).decode()
_d = tempfile.mkdtemp()
_fn = os.path.join(_d, 'Main.java')
try:
    with open(_fn, 'w') as f: f.write(_c)
    r1 = subprocess.run(['javac', _fn], capture_output=True, text=True, timeout=30)
    if r1.returncode != 0:
        sys.stderr.write(r1.stderr); sys.exit(r1.returncode)
    r2 = subprocess.run(['java', '-cp', _d, 'Main'], capture_output=True, text=True, timeout=30)
    if r2.stdout: sys.stdout.write(r2.stdout)
    if r2.stderr: sys.stderr.write(r2.stderr)
    sys.exit(r2.returncode)
finally:
    shutil.rmtree(_d, ignore_errors=True)
`, b64)

	case "rust":
		// Rust requires: rustc file.rs -o /tmp/prog && /tmp/prog
		return fmt.Sprintf(`
import base64, subprocess, tempfile, os, sys
_c = base64.b64decode(%q).decode()
with tempfile.NamedTemporaryFile(suffix='.rs', mode='w', delete=False) as f:
    f.write(_c); _fn = f.name
_bin = _fn.replace('.rs', '')
try:
    r1 = subprocess.run(['rustc', _fn, '-o', _bin], capture_output=True, text=True, timeout=60)
    if r1.returncode != 0:
        sys.stderr.write(r1.stderr); sys.exit(r1.returncode)
    r2 = subprocess.run([_bin], capture_output=True, text=True, timeout=30)
    if r2.stdout: sys.stdout.write(r2.stdout)
    if r2.stderr: sys.stderr.write(r2.stderr)
    sys.exit(r2.returncode)
finally:
    for p in [_fn, _bin]:
        try: os.unlink(p)
        except: pass
`, b64)

	case "cpp":
		// C++ requires: g++ file.cpp -o /tmp/prog && /tmp/prog
		return fmt.Sprintf(`
import base64, subprocess, tempfile, os, sys
_c = base64.b64decode(%q).decode()
with tempfile.NamedTemporaryFile(suffix='.cpp', mode='w', delete=False) as f:
    f.write(_c); _fn = f.name
_bin = _fn.replace('.cpp', '')
try:
    r1 = subprocess.run(['g++', _fn, '-o', _bin], capture_output=True, text=True, timeout=60)
    if r1.returncode != 0:
        sys.stderr.write(r1.stderr); sys.exit(r1.returncode)
    r2 = subprocess.run([_bin], capture_output=True, text=True, timeout=30)
    if r2.stdout: sys.stdout.write(r2.stdout)
    if r2.stderr: sys.stderr.write(r2.stderr)
    sys.exit(r2.returncode)
finally:
    for p in [_fn, _bin]:
        try: os.unlink(p)
        except: pass
`, b64)

	default:
		// Generic: write to temp file, run with interpreter args + filename
		return fmt.Sprintf(`
import base64, subprocess, tempfile, os, sys
_c = base64.b64decode(%q).decode()
with tempfile.NamedTemporaryFile(suffix=%q, mode='w', delete=False) as f:
    f.write(_c); _fn = f.name
try:
    p = subprocess.run(%s + [_fn], capture_output=True, text=True, timeout=30)
    if p.stdout: sys.stdout.write(p.stdout)
    if p.stderr: sys.stderr.write(p.stderr)
    sys.exit(p.returncode)
finally:
    os.unlink(_fn)
`, b64, spec.suffix, pyList(spec.args))
	}
}

// e2bInternalSubstrings identifies any line that exposes E2B sandbox internals
// regardless of indentation, line-number gutter, or surrounding traceback chrome.
// Substring (not prefix) match is required because Jupyter tracebacks prepend
// frame indicators like "      4 " or "----> 7 " to source lines.
var e2bInternalSubstrings = []string{
	"E2B_SANDBOX_ID",
	"E2B_TEMPLATE_ID",
}

// e2bIDValuePattern matches the raw sandbox/template ID values that E2B
// sometimes echoes back inside multi-line repr output (lowercase alphanum, 20 chars).
// Conservative: only redacts tokens that look like E2B IDs (i[a-z0-9]{19}|nlhz...).
// We match any 20-char [a-z0-9] token — false-positive risk is acceptable
// because real user output rarely contains such tokens.
var e2bIDValuePattern = regexp.MustCompile(`\b[a-z0-9]{20}\b`)

// stripE2BInternalLines redacts E2B sandbox/template identifiers from any
// stdout/stderr/traceback fragment before it reaches the user.
//
// Two-pass strategy:
//  1. Drop every line containing E2B_SANDBOX_ID or E2B_TEMPLATE_ID — covers
//     the init-cell injection at lines 1-4 of every Jupyter cell.
//  2. Redact any 20-char alphanumeric tokens left over (sandbox/template ID
//     values can appear in repr output, error messages, etc.).
func stripE2BInternalLines(s string) string {
	if s == "" {
		return s
	}
	lines := strings.Split(s, "\n")
	out := lines[:0]
	for _, line := range lines {
		internal := false
		for _, sub := range e2bInternalSubstrings {
			if strings.Contains(line, sub) {
				internal = true
				break
			}
		}
		if !internal {
			out = append(out, line)
		}
	}
	cleaned := strings.Join(out, "\n")
	// Defence in depth: scrub any naked ID values that survived line filtering.
	cleaned = e2bIDValuePattern.ReplaceAllString(cleaned, "<redacted>")
	return strings.TrimSpace(cleaned)
}

func containsStr(s, substr string) bool {
	return len(s) >= len(substr) && containsBytes([]byte(s), []byte(substr))
}

func containsBytes(s, sub []byte) bool {
	for i := 0; i <= len(s)-len(sub); i++ {
		if bytes.Equal(s[i:i+len(sub)], sub) {
			return true
		}
	}
	return false
}
